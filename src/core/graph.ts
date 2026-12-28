import type { Pool, PoolClient } from "pg";
import { BrainError, errorMessage } from "./errors.ts";
import {
  ALL_GRAPH_EDGE_TYPES,
  GRAPH_NODE_TABLE_NAMES,
  MEMORY_EDGE_TYPES,
  ONTOLOGY_EDGE_TYPES,
  normalizeGraphNodeTableName,
  type GraphNodeTable,
  type OntologyAwareGraphRow,
  type TypedGraphPathRow,
  type TypedGraphStart,
} from "./graph-types.ts";
import type { Access } from "./policy.ts";

export interface GraphEdgeRegistration {
  label: string;
  labelColumn: string | null;
  fromTable: string;
  toTable: string;
}

export interface GraphProjectionCounts {
  ontologyNodes: number;
  ontologyEdges: number;
  itemLinks: number;
  pageLinks: number;
}

export interface PgGraphStatus {
  extensionVersion: string | null;
  nodeCount: number;
  edgeCount: number;
  schemaStatus: string;
  syncMode: string;
  syncStatus: string;
  pendingSyncRows: number;
  projectionMode: string;
  readOnly: boolean;
  registeredTables: string[];
  registeredEdges: GraphEdgeRegistration[];
  projectionCounts: GraphProjectionCounts;
}

export interface GraphTraversalRow {
  nodeId: string;
  depth: number;
  edgeLabels: string[];
}

export interface GraphPathRow {
  step: number;
  nodeId: string;
  edgeLabel: string | null;
}

export interface GraphBuildResult {
  nodesLoaded: number;
  edgesLoaded: number;
  buildTimeMs: number;
}

function emptyProjectionCounts(): GraphProjectionCounts {
  return { ontologyNodes: 0, ontologyEdges: 0, itemLinks: 0, pageLinks: 0 };
}

function graphError(error: unknown): BrainError {
  if (error instanceof BrainError) return error;
  return new BrainError("db", `pgGraph: ${errorMessage(error)}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getGraphStatus(pool: Pool): Promise<PgGraphStatus> {
  try {
    const ext = await pool.query<{ extversion: string }>(
      "SELECT extversion FROM pg_extension WHERE extname = 'graph'",
    );
    const extensionVersion = ext.rows[0]?.extversion ?? null;
    if (!extensionVersion) {
      return {
        extensionVersion: null,
        nodeCount: 0,
        edgeCount: 0,
        schemaStatus: "missing",
        syncMode: "none",
        syncStatus: "missing",
        pendingSyncRows: 0,
        projectionMode: "none",
        readOnly: false,
        registeredTables: [],
        registeredEdges: [],
        projectionCounts: emptyProjectionCounts(),
      };
    }
    // Load the persisted projection and apply pending trigger rows in this backend
    // before reporting counts (status alone does not trigger auto-load).
    await pool.query("SELECT * FROM graph.apply_sync()");
    const statusRes = await pool.query<{
      node_count: number;
      edge_count: number;
      schema_status: string;
      sync_mode: string;
      sync_status: string;
      pending_sync_rows: number;
      projection_mode: string;
      read_only: boolean;
    }>(
      `SELECT node_count::int AS node_count,
              edge_count::int AS edge_count,
              schema_status::text AS schema_status,
              sync_mode::text AS sync_mode,
              sync_status::text AS sync_status,
              pending_sync_rows::int AS pending_sync_rows,
              projection_mode::text AS projection_mode,
              read_only
         FROM graph.status()`,
    );
    const status = statusRes.rows[0];
    const tableRows = await pool.query<{ table_name: string }>(
      "SELECT table_name::text AS table_name FROM graph.registered_tables() ORDER BY table_name::text",
    );
    const edgeRows = await pool.query<{
      label: string;
      label_column: string | null;
      from_table: string;
      to_table: string;
    }>(
      `SELECT label::text AS label,
              label_column::text AS label_column,
              from_table::text AS from_table,
              to_table::text AS to_table
         FROM graph.registered_edges()
        ORDER BY label::text`,
    );
    let projectionCounts = emptyProjectionCounts();
    try {
      const counts = await pool.query<GraphProjectionCounts>(
        `SELECT (SELECT count(*) FROM ontology_graph_nodes)::int AS "ontologyNodes",
                (SELECT count(*) FROM ontology_graph_edges)::int AS "ontologyEdges",
                (SELECT count(*) FROM ontology_graph_item_links)::int AS "itemLinks",
                (SELECT count(*) FROM ontology_graph_page_links)::int AS "pageLinks"`,
      );
      if (counts.rows[0]) projectionCounts = counts.rows[0];
    } catch {
      projectionCounts = emptyProjectionCounts();
    }
    return {
      extensionVersion,
      nodeCount: Number(status?.node_count ?? 0),
      edgeCount: Number(status?.edge_count ?? 0),
      schemaStatus: String(status?.schema_status ?? "unknown"),
      syncMode: String(status?.sync_mode ?? "unknown"),
      syncStatus: String(status?.sync_status ?? "unknown"),
      pendingSyncRows: Number(status?.pending_sync_rows ?? 0),
      projectionMode: String(status?.projection_mode ?? "unknown"),
      readOnly: Boolean(status?.read_only),
      registeredTables: tableRows.rows.map((row) => row.table_name),
      registeredEdges: edgeRows.rows.map((row) => ({
        label: row.label,
        labelColumn: row.label_column,
        fromTable: row.from_table,
        toTable: row.to_table,
      })),
      projectionCounts,
    };
  } catch (error) {
    throw graphError(error);
  }
}

export async function refreshOntologyGraphProjection(pool: Pool): Promise<void> {
  try {
    const exists = await pool.query<{ fn: string | null }>(
      "SELECT to_regprocedure('public.refresh_ontology_graph_projection()')::text AS fn",
    );
    if (!exists.rows[0]?.fn) return;
    await pool.query("SELECT public.refresh_ontology_graph_projection()");
  } catch (error) {
    throw graphError(error);
  }
}

export async function buildGraphProjection(pool: Pool): Promise<GraphBuildResult> {
  try {
    await refreshOntologyGraphProjection(pool);
    const result = await pool.query<{ nodes_loaded: number; edges_loaded: number; build_time_ms: number }>(
      `SELECT nodes_loaded::int AS nodes_loaded,
              edges_loaded::int AS edges_loaded,
              build_time_ms::float8 AS build_time_ms
         FROM graph.build()`,
    );
    const row = result.rows[0];
    return {
      nodesLoaded: Number(row?.nodes_loaded ?? 0),
      edgesLoaded: Number(row?.edges_loaded ?? 0),
      buildTimeMs: Number(row?.build_time_ms ?? 0),
    };
  } catch (error) {
    throw graphError(error);
  }
}

/**
 * Run pgGraph reads with RLS enforced as `brain_graph_reader`.
 *
 * The owner connection first applies pending trigger-sync rows to this backend's
 * derived projection; the role switch then restricts reads to readable active
 * rows. `query_freshness` is turned off for the restricted query so it never
 * touches pgGraph's internal catalogs.
 */
async function withGraphReader<T>(
  pool: Pool,
  access: Access,
  fn: (client: PoolClient) => Promise<T>,
  options: { ownerPrepare?: (client: PoolClient) => Promise<void> } = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT * FROM graph.apply_sync()");
      if (options.ownerPrepare) await options.ownerPrepare(client);
      await client.query("SET LOCAL ROLE brain_graph_reader");
      await client.query("SET LOCAL graph.query_freshness = 'off'");
      if (access.isOwner) {
        await client.query("SELECT set_config('brain.is_owner', 'on', true)");
      } else {
        await client.query("SELECT set_config('brain.agent_id', $1, true)", [access.agentId]);
      }
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      lastError = error;
      await client.query("ROLLBACK").catch(() => undefined);
      const code = (error as { code?: string }).code;
      if (code === "55P03" && attempt < 2) {
        await sleep(100 * (attempt + 1));
        continue;
      }
      throw graphError(error);
    } finally {
      client.release();
    }
  }
  throw graphError(lastError);
}

function canTraverseGraph(access: Access): boolean {
  return access.isOwner || access.grants.some((grant) => grant.canRead);
}

async function presentEdgeLabels(client: PoolClient): Promise<Set<string>> {
  const memoryRes = await client.query<{ label: string }>(
    `SELECT DISTINCT type::text AS label FROM edges WHERE type IS NOT NULL AND btrim(type) <> ''`,
  );
  const ontologyRes = await client.query<{ label: string }>(
    `SELECT DISTINCT relation::text AS label FROM ontology_graph_edges
     UNION
     SELECT DISTINCT relation::text AS label FROM ontology_graph_item_links
     UNION
     SELECT DISTINCT relation::text AS label FROM ontology_graph_page_links`,
  );
  return new Set([
    ...memoryRes.rows.map((row) => row.label),
    ...ontologyRes.rows.map((row) => row.label),
  ]);
}

async function presentGraphEdgeLabels(
  client: PoolClient,
  includeOntology: boolean,
  requested?: string[],
): Promise<string[]> {
  const present = await presentEdgeLabels(client);
  const allowed = new Set<string>(includeOntology ? ALL_GRAPH_EDGE_TYPES : MEMORY_EDGE_TYPES);
  const requestedSet = requested && requested.length > 0 ? new Set(requested) : null;
  return Array.from(present).filter(
    (label) => allowed.has(label) && (!requestedSet || requestedSet.has(label)),
  );
}

export async function traverseMemoryGraph(
  pool: Pool,
  access: Access,
  startIds: string[],
  options: { maxDepth?: number; edgeTypes?: string[]; maxRows?: number; includeStart?: boolean } = {},
): Promise<GraphTraversalRow[]> {
  const starts = Array.from(new Set(startIds.map((id) => String(id ?? "").trim()).filter(Boolean)));
  if (starts.length === 0) return [];
  if (!canTraverseGraph(access)) return [];
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 2, 1), 6);
  // Memory traversal always restricts to memory edge labels actually present in
  // the graph, so ontology/page edges in the combined graph never leak into
  // memory-only output and absent label types do not raise pgGraph filter errors.
  const requestedEdgeTypes = options.edgeTypes && options.edgeTypes.length > 0 ? options.edgeTypes : undefined;
  let edgeTypes: string[] = [];
  const maxRows = Math.min(Math.max(options.maxRows ?? 100, 1), 300);
  const includeStart = Boolean(options.includeStart);
  return withGraphReader(
    pool,
    access,
    async (client) => {
      if (edgeTypes.length === 0) return [];
      const result = await client.query<{ node_id: string; depth: number; edge_path: unknown }>(
        `SELECT node_id,
                depth::int AS depth,
                edge_path
           FROM graph.traverse(
             start_tables := ARRAY(SELECT 'public.items'::regclass FROM unnest($1::text[])),
             start_ids := $1::text[],
             max_depth := $2::int,
             edge_types := $3::text[],
             direction := 'any',
             node_tables := ARRAY['public.items'::regclass],
             filter := graph.eq('status', 'active'),
             hydrate := false,
             include_start := $4::boolean,
             max_rows := $5::int,
             strategy := 'bfs',
             uniqueness := 'node_global',
             max_nodes := 50000,
             max_frontier := 50000
           )`,
        [starts, maxDepth, edgeTypes, includeStart, maxRows],
      );
      return result.rows.map((row) => ({
        nodeId: String(row.node_id),
        depth: Number(row.depth),
        edgeLabels: Array.isArray(row.edge_path) ? (row.edge_path as unknown[]).map(String) : [],
      }));
    },
    {
      ownerPrepare: async (client) => {
        edgeTypes = await presentGraphEdgeLabels(client, false, requestedEdgeTypes);
      },
    },
  );
}

export async function traverseOntologyAwareGraph(
  pool: Pool,
  access: Access,
  starts: TypedGraphStart[],
  options: {
    maxDepth?: number;
    edgeTypes?: string[];
    maxRows?: number;
    includeStart?: boolean;
    nodeTables?: GraphNodeTable[];
  } = {},
): Promise<OntologyAwareGraphRow[]> {
  const unique = new Map<string, TypedGraphStart>();
  for (const start of starts) {
    const id = String(start?.id ?? "").trim();
    if (!id) continue;
    if (!(start.table in GRAPH_NODE_TABLE_NAMES)) continue;
    unique.set(`${start.table}:${id}`, { table: start.table, id });
  }
  const deduped = Array.from(unique.values());
  if (deduped.length === 0) return [];
  if (!canTraverseGraph(access)) return [];
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 2, 1), 5);
  const maxRows = Math.min(Math.max(options.maxRows ?? 80, 1), 200);
  const includeStart = Boolean(options.includeStart);
  const requestedEdgeTypes =
    Array.isArray(options.edgeTypes) && options.edgeTypes.length > 0
      ? options.edgeTypes
      : [...ONTOLOGY_EDGE_TYPES];
  let edgeTypes: string[] = [];
  const requestedTables = (options.nodeTables && options.nodeTables.length > 0
    ? options.nodeTables
    : (["items", "pages", "ontology_graph_nodes"] as GraphNodeTable[]))
    .filter((table) => table in GRAPH_NODE_TABLE_NAMES);
  if (requestedTables.length === 0) return [];
  const startTableNames = deduped.map((start) => GRAPH_NODE_TABLE_NAMES[start.table]);
  const startIds = deduped.map((start) => start.id);
  const nodeTableNames = requestedTables.map((table) => GRAPH_NODE_TABLE_NAMES[table]);
  return withGraphReader(
    pool,
    access,
    async (client) => {
      if (edgeTypes.length === 0) return [];
      const result = await client.query<{
        node_table_name: string;
        node_id: string;
        depth: number;
        edge_path: unknown;
      }>(
        `SELECT node_table_name::text AS node_table_name,
                node_id,
                depth::int AS depth,
                edge_path
           FROM graph.traverse(
             start_tables := ARRAY(SELECT x::regclass FROM unnest($1::text[]) AS x),
             start_ids := $2::text[],
             max_depth := $3::int,
             edge_types := $4::text[],
             direction := 'any',
             node_tables := ARRAY(SELECT x::regclass FROM unnest($5::text[]) AS x),
             filter := NULL,
             hydrate := false,
             include_start := $6::boolean,
             max_rows := $7::int,
             strategy := 'bfs',
             uniqueness := 'node_global',
             max_nodes := 50000,
             max_frontier := 50000
           )`,
        [startTableNames, startIds, maxDepth, edgeTypes, nodeTableNames, includeStart, maxRows],
      );
      const rows: OntologyAwareGraphRow[] = [];
      for (const row of result.rows) {
        const nodeTable = normalizeGraphNodeTableName(row.node_table_name);
        if (!nodeTable) continue;
        rows.push({
          nodeTable,
          nodeId: String(row.node_id),
          depth: Number(row.depth),
          edgeLabels: Array.isArray(row.edge_path) ? (row.edge_path as unknown[]).map(String) : [],
        });
      }
      return rows;
    },
    {
      ownerPrepare: async (client) => {
        const present = await presentEdgeLabels(client);
        edgeTypes = Array.from(new Set(requestedEdgeTypes)).filter((label) => present.has(label));
      },
    },
  );
}

export async function shortestMemoryPath(
  pool: Pool,
  access: Access,
  fromId: string,
  toId: string,
  options: { maxDepth?: number; edgeTypes?: string[] } = {},
): Promise<GraphPathRow[]> {
  if (!canTraverseGraph(access)) return [];
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 6, 1), 12);
  let edgeTypes: string[] = [];
  return withGraphReader(
    pool,
    access,
    async (client) => {
      if (edgeTypes.length === 0) return [];
      const result = await client.query<{ step: number; node_id: string; edge_label: string | null }>(
        `SELECT step::int AS step,
                node_id,
                edge_label::text AS edge_label
           FROM graph.shortest_path(
             'public.items'::regclass,
             $1::text,
             'public.items'::regclass,
             $2::text,
             max_depth := $3::int,
             hydrate := false,
             edge_types := $4::text[]
           )
          ORDER BY step`,
        [fromId, toId, maxDepth, edgeTypes],
      );
      return result.rows.map((row) => ({
        step: Number(row.step),
        nodeId: String(row.node_id),
        edgeLabel: row.edge_label === null || row.edge_label === undefined ? null : String(row.edge_label),
      }));
    },
    {
      ownerPrepare: async (client) => {
        edgeTypes = await presentGraphEdgeLabels(client, false, options.edgeTypes);
      },
    },
  );
}

export async function shortestGraphPath(
  pool: Pool,
  access: Access,
  from: TypedGraphStart,
  to: TypedGraphStart,
  options: { maxDepth?: number; edgeTypes?: string[]; includeOntology?: boolean } = {},
): Promise<TypedGraphPathRow[]> {
  if (!canTraverseGraph(access)) return [];
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 6, 1), 12);
  const includeOntology = options.includeOntology !== false;
  if (!(from.table in GRAPH_NODE_TABLE_NAMES) || !(to.table in GRAPH_NODE_TABLE_NAMES)) return [];
  let edgeTypes: string[] = [];
  return withGraphReader(
    pool,
    access,
    async (client) => {
      if (edgeTypes.length === 0) return [];
      const result = await client.query<{
        step: number;
        node_table_name: string;
        node_id: string;
        edge_label: string | null;
      }>(
        `SELECT step::int AS step,
                node_table_name::text AS node_table_name,
                node_id,
                edge_label::text AS edge_label
           FROM graph.shortest_path(
             $1::text::regclass,
             $2::text,
             $3::text::regclass,
             $4::text,
             max_depth := $5::int,
             hydrate := false,
             edge_types := $6::text[]
           )
          ORDER BY step`,
        [
          GRAPH_NODE_TABLE_NAMES[from.table],
          from.id,
          GRAPH_NODE_TABLE_NAMES[to.table],
          to.id,
          maxDepth,
          edgeTypes,
        ],
      );
      const rows: TypedGraphPathRow[] = [];
      for (const row of result.rows) {
        const nodeTable = normalizeGraphNodeTableName(row.node_table_name);
        if (!nodeTable) continue;
        rows.push({
          step: Number(row.step),
          nodeTable,
          nodeId: String(row.node_id),
          edgeLabel: row.edge_label === null || row.edge_label === undefined ? null : String(row.edge_label),
        });
      }
      return rows;
    },
    {
      ownerPrepare: async (client) => {
        edgeTypes = await presentGraphEdgeLabels(client, includeOntology, options.edgeTypes);
      },
    },
  );
}
