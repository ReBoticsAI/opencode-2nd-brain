// Stage B ontology graph helpers: traverse the combined default pgGraph graph
// for certified ontology objects + linked active items/pages, then hydrate from
// authoritative tables under the caller's existing access policy.

import type { Pool } from "pg";
import { canReadItem, type Access } from "./policy.ts";
import { redactSecrets } from "./text.ts";
import { traverseOntologyAwareGraph } from "./graph.ts";
import {
  ONTOLOGY_EDGE_TYPES,
  type GraphNodeTable,
  type OntologyAwareGraphRow,
  type TypedGraphStart,
} from "./graph-types.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OntologyGraphNodeKind = "term" | "sql_attribute" | "join";

export interface OntologyGraphNode {
  nodeKey: string;
  nodeKind: OntologyGraphNodeKind;
  ontologyKind: OntologyGraphNodeKind;
  ontologyId: string;
  termId: string | null;
  slug: string;
  name: string;
  definition: string;
  sourceSlug: string;
  scopeSlug: string;
  version: number | null;
  certifiedBy: string | null;
  leftEntity?: string;
  rightEntity?: string;
  leftColumns?: string[];
  rightColumns?: string[];
  depth?: number;
  edgePath?: string[];
}

export interface GraphMemorySummary {
  id: string;
  title: string;
  kind: string;
  scopeSlug: string;
  slug?: string;
  depth?: number;
  edgePath?: string[];
}

export interface OntologyGraphExpansion {
  nodes: OntologyGraphNode[];
  items: GraphMemorySummary[];
  pages: GraphMemorySummary[];
}

export interface GraphMemoryTarget {
  targetKind: "item" | "page";
  targetId: string;
}

export function ontologyNodeKey(kind: OntologyGraphNodeKind, id: string): string {
  return `${kind}:${id}`;
}

export function parseOntologyNodeKey(key: unknown): { kind: OntologyGraphNodeKind; id: string } | null {
  const raw = String(key ?? "").trim();
  const idx = raw.indexOf(":");
  if (idx <= 0) return null;
  const kind = raw.slice(0, idx);
  const id = raw.slice(idx + 1);
  if (kind !== "term" && kind !== "sql_attribute" && kind !== "join") return null;
  if (!UUID_RE.test(id)) return null;
  return { kind, id };
}

/**
 * Parse a memory item UUID or prefixed node key:
 *   <uuid> (item, backward compatible), item:<uuid>, page:<uuid>,
 *   term:<uuid>, sql_attribute:<uuid>, join:<uuid>
 */
export function parseGraphNodeRef(rawRef: unknown): TypedGraphStart | null {
  const raw = String(rawRef ?? "").trim();
  if (!raw) return null;
  if (UUID_RE.test(raw)) return { table: "items", id: raw };
  const idx = raw.indexOf(":");
  if (idx <= 0) return null;
  const prefix = raw.slice(0, idx);
  const id = raw.slice(idx + 1);
  if (!UUID_RE.test(id)) return null;
  if (prefix === "item") return { table: "items", id };
  if (prefix === "page") return { table: "pages", id };
  if (prefix === "term" || prefix === "sql_attribute" || prefix === "join") {
    return { table: "ontology_graph_nodes", id: `${prefix}:${id}` };
  }
  return null;
}

export function graphNodeRefKey(start: TypedGraphStart): string {
  return `${start.table}:${start.id}`;
}

function parseKeyOnly(key: string): { kind: "item" | "page" | "ontology" | null; id: string; nodeKey?: string } {
  const parsed = parseGraphNodeRef(key);
  if (!parsed) return { kind: null, id: key };
  if (parsed.table === "items") return { kind: "item", id: parsed.id };
  if (parsed.table === "pages") return { kind: "page", id: parsed.id };
  return { kind: "ontology", id: parsed.id, nodeKey: parsed.id };
}

function redactBounded(value: unknown, max: number): string {
  return redactSecrets(String(value ?? "")).slice(0, max);
}

export async function hydrateOntologyNodesByKeys(
  pool: Pool,
  access: Access,
  nodeKeys: string[],
): Promise<Map<string, OntologyGraphNode>> {
  const map = new Map<string, OntologyGraphNode>();
  const termIds = new Set<string>();
  const attrIds = new Set<string>();
  const joinIds = new Set<string>();
  for (const key of Array.from(new Set(nodeKeys))) {
    const parsed = parseOntologyNodeKey(key);
    if (!parsed) continue;
    if (parsed.kind === "term") termIds.add(parsed.id);
    else if (parsed.kind === "sql_attribute") attrIds.add(parsed.id);
    else joinIds.add(parsed.id);
  }
  if (termIds.size > 0) {
    const rows = await pool.query<any>(
      `SELECT t.id, t.slug, t.name, t.definition, t.version, t.certified_by, t.scope_id, t.sensitivity,
              s.slug AS source_slug, s.status AS source_status, sc.slug AS scope_slug
         FROM ontology_terms t
         JOIN ontology_sources s ON s.id = t.source_id
         JOIN scopes sc ON sc.id = t.scope_id
        WHERE t.id = ANY($1::uuid[]) AND t.status = 'certified' AND s.status = 'active'`,
      [Array.from(termIds)],
    );
    for (const row of rows.rows) {
      if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) continue;
      const nodeKey = ontologyNodeKey("term", String(row.id));
      map.set(nodeKey, {
        nodeKey,
        nodeKind: "term",
        ontologyKind: "term",
        ontologyId: String(row.id),
        termId: String(row.id),
        slug: String(row.slug ?? ""),
        name: String(row.name ?? row.slug ?? ""),
        definition: redactBounded(row.definition, 800),
        sourceSlug: String(row.source_slug ?? ""),
        scopeSlug: String(row.scope_slug ?? ""),
        version: row.version === null || row.version === undefined ? null : Number(row.version),
        certifiedBy: row.certified_by ?? null,
      });
    }
  }
  if (attrIds.size > 0) {
    const rows = await pool.query<any>(
      `SELECT a.id, a.name, a.slug, a.description, a.version, a.certified_by, a.term_id,
              t.scope_id, t.sensitivity, t.slug AS term_slug, t.name AS term_name,
              s.slug AS source_slug, s.status AS source_status, sc.slug AS scope_slug
         FROM ontology_sql_attributes a
         JOIN ontology_terms t ON t.id = a.term_id
         JOIN ontology_sources s ON s.id = t.source_id
         JOIN scopes sc ON sc.id = t.scope_id
        WHERE a.id = ANY($1::uuid[]) AND a.status = 'certified' AND t.status = 'certified' AND s.status = 'active'`,
      [Array.from(attrIds)],
    );
    for (const row of rows.rows) {
      if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) continue;
      const nodeKey = ontologyNodeKey("sql_attribute", String(row.id));
      map.set(nodeKey, {
        nodeKey,
        nodeKind: "sql_attribute",
        ontologyKind: "sql_attribute",
        ontologyId: String(row.id),
        termId: row.term_id ? String(row.term_id) : null,
        slug: String(row.slug ?? ""),
        name: String(row.name ?? row.slug ?? ""),
        definition: redactBounded(row.description, 800),
        sourceSlug: String(row.source_slug ?? ""),
        scopeSlug: String(row.scope_slug ?? ""),
        version: row.version === null || row.version === undefined ? null : Number(row.version),
        certifiedBy: row.certified_by ?? null,
      });
    }
  }
  if (joinIds.size > 0) {
    const rows = await pool.query<any>(
      `SELECT j.id, j.description, j.left_columns, j.right_columns, j.certified_by,
              s.slug AS source_slug, s.status AS source_status, s.scope_id, s.sensitivity AS source_sensitivity,
              sc.slug AS scope_slug,
              le.schema_name AS left_schema, le.table_name AS left_table, le.status AS left_status, le.sensitivity AS left_sensitivity,
              re.schema_name AS right_schema, re.table_name AS right_table, re.status AS right_status, re.sensitivity AS right_sensitivity
         FROM ontology_joins j
         JOIN ontology_sources s ON s.id = j.source_id
         JOIN scopes sc ON sc.id = s.scope_id
         JOIN ontology_entities le ON le.id = j.left_entity_id AND le.source_id = j.source_id
         JOIN ontology_entities re ON re.id = j.right_entity_id AND re.source_id = j.source_id
        WHERE j.id = ANY($1::uuid[]) AND j.status = 'certified' AND s.status = 'active'
          AND le.status = 'active' AND re.status = 'active'`,
      [Array.from(joinIds)],
    );
    for (const row of rows.rows) {
      const effectiveSensitivity = Math.max(
        Number(row.source_sensitivity),
        row.left_sensitivity === null || row.left_sensitivity === undefined
          ? Number(row.source_sensitivity)
          : Number(row.left_sensitivity),
        row.right_sensitivity === null || row.right_sensitivity === undefined
          ? Number(row.source_sensitivity)
          : Number(row.right_sensitivity),
      );
      if (!access.isOwner && !canReadItem(access, String(row.scope_id), effectiveSensitivity)) continue;
      const leftEntity = `${row.left_schema}.${row.left_table}`;
      const rightEntity = `${row.right_schema}.${row.right_table}`;
      const leftColumns = Array.isArray(row.left_columns) ? row.left_columns.map(String) : [];
      const rightColumns = Array.isArray(row.right_columns) ? row.right_columns.map(String) : [];
      const columnsText = `${leftColumns.join(",")} = ${rightColumns.join(",")}`;
      const nodeKey = ontologyNodeKey("join", String(row.id));
      map.set(nodeKey, {
        nodeKey,
        nodeKind: "join",
        ontologyKind: "join",
        ontologyId: String(row.id),
        termId: null,
        slug: `${leftEntity}->${rightEntity}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        name: `${leftEntity} -> ${rightEntity}`,
        definition: redactBounded(row.description, 800) || columnsText,
        sourceSlug: String(row.source_slug ?? ""),
        scopeSlug: String(row.scope_slug ?? ""),
        version: null,
        certifiedBy: row.certified_by ?? null,
        leftEntity,
        rightEntity,
        leftColumns,
        rightColumns,
      });
    }
  }
  return map;
}

export async function hydratePagesByIds(
  pool: Pool,
  access: Access,
  ids: string[],
): Promise<Map<string, GraphMemorySummary>> {
  const map = new Map<string, GraphMemorySummary>();
  const unique = Array.from(new Set(ids.filter((id) => UUID_RE.test(id))));
  if (unique.length === 0) return map;
  const rows = await pool.query<any>(
    `SELECT p.id, p.slug, p.title, p.scope_id, p.sensitivity, p.status, s.slug AS scope_slug
       FROM pages p JOIN scopes s ON s.id = p.scope_id
      WHERE p.id = ANY($1::uuid[]) AND p.status = 'active'`,
    [unique],
  );
  for (const row of rows.rows) {
    if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) continue;
    map.set(String(row.id), {
      id: String(row.id),
      title: String(row.title ?? row.slug ?? ""),
      kind: "page",
      scopeSlug: String(row.scope_slug ?? ""),
      slug: String(row.slug ?? ""),
    });
  }
  return map;
}

async function hydrateItemsByIds(
  pool: Pool,
  access: Access,
  ids: string[],
): Promise<Map<string, GraphMemorySummary>> {
  const map = new Map<string, GraphMemorySummary>();
  const unique = Array.from(new Set(ids.filter((id) => UUID_RE.test(id))));
  if (unique.length === 0) return map;
  const rows = await pool.query<any>(
    `SELECT i.id, i.title, i.kind, i.scope_id, i.sensitivity, i.status, s.slug AS scope_slug
       FROM items i JOIN scopes s ON s.id = i.scope_id
      WHERE i.id = ANY($1::uuid[]) AND i.status = 'active'`,
    [unique],
  );
  for (const row of rows.rows) {
    if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) continue;
    map.set(String(row.id), {
      id: String(row.id),
      title: String(row.title ?? ""),
      kind: String(row.kind ?? "note"),
      scopeSlug: String(row.scope_slug ?? ""),
    });
  }
  return map;
}

export interface HydratedGraphRowsOptions {
  exclude?: Array<{ table: GraphNodeTable; id: string }>;
  maxOntologyNodes?: number;
  maxMemoryNodes?: number;
}

export async function hydrateMixedGraphRows(
  pool: Pool,
  access: Access,
  rows: OntologyAwareGraphRow[],
  options: HydratedGraphRowsOptions = {},
): Promise<OntologyGraphExpansion> {
  const excludeSet = new Set((options.exclude ?? []).map((ref) => graphNodeRefKey(ref)));
  const maxOntologyNodes = Math.min(Math.max(Math.round(options.maxOntologyNodes ?? 20) || 20, 1), 80);
  const maxMemoryNodes = Math.min(Math.max(Math.round(options.maxMemoryNodes ?? 15) || 15, 1), 60);
  const ontologyRows = new Map<string, OntologyAwareGraphRow>();
  const itemRows = new Map<string, OntologyAwareGraphRow>();
  const pageRows = new Map<string, OntologyAwareGraphRow>();
  const consider = (map: Map<string, OntologyAwareGraphRow>, row: OntologyAwareGraphRow) => {
    const key = graphNodeRefKey({ table: row.nodeTable, id: row.nodeId });
    if (excludeSet.has(key)) return;
    const prev = map.get(row.nodeId);
    if (!prev || row.depth < prev.depth) map.set(row.nodeId, row);
  };
  for (const row of rows) {
    if (row.nodeTable === "ontology_graph_nodes") consider(ontologyRows, row);
    else if (row.nodeTable === "items") consider(itemRows, row);
    else if (row.nodeTable === "pages") consider(pageRows, row);
  }
  const ontologyKeys = Array.from(ontologyRows.keys());
  const itemIds = Array.from(itemRows.keys());
  const pageIds = Array.from(pageRows.keys());
  const [ontologyMap, itemMap, pageMap] = await Promise.all([
    hydrateOntologyNodesByKeys(pool, access, ontologyKeys),
    hydrateItemsByIds(pool, access, itemIds),
    hydratePagesByIds(pool, access, pageIds),
  ]);
  const nodes: OntologyGraphNode[] = [];
  for (const key of ontologyKeys) {
    const node = ontologyMap.get(key);
    const row = ontologyRows.get(key);
    if (!node || !row) continue;
    nodes.push({ ...node, depth: row.depth, edgePath: row.edgeLabels });
  }
  nodes.sort((a, b) => {
    const da = a.depth ?? 0;
    const db = b.depth ?? 0;
    if (da !== db) return da - db;
    const ka = a.nodeKind.localeCompare(b.nodeKind);
    if (ka !== 0) return ka;
    return a.name.localeCompare(b.name);
  });
  const items: GraphMemorySummary[] = [];
  for (const id of itemIds) {
    const item = itemMap.get(id);
    const row = itemRows.get(id);
    if (!item || !row) continue;
    items.push({ ...item, depth: row.depth, edgePath: row.edgeLabels });
  }
  items.sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0) || a.title.localeCompare(b.title));
  const pages: GraphMemorySummary[] = [];
  for (const id of pageIds) {
    const page = pageMap.get(id);
    const row = pageRows.get(id);
    if (!page || !row) continue;
    pages.push({ ...page, depth: row.depth, edgePath: row.edgeLabels });
  }
  pages.sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0) || a.title.localeCompare(b.title));
  return {
    nodes: nodes.slice(0, maxOntologyNodes),
    items: items.slice(0, maxMemoryNodes),
    pages: pages.slice(0, maxMemoryNodes),
  };
}

export async function exploreOntologyForTargets(
  pool: Pool,
  access: Access,
  targets: GraphMemoryTarget[],
  options: {
    maxDepth?: number;
    maxRows?: number;
    maxOntologyNodes?: number;
    maxMemoryNodes?: number;
  } = {},
): Promise<OntologyGraphExpansion> {
  const starts: TypedGraphStart[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const id = String(target?.targetId ?? "").trim();
    if (!UUID_RE.test(id)) continue;
    const table: GraphNodeTable = target.targetKind === "page" ? "pages" : "items";
    const key = `${table}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    starts.push({ table, id });
  }
  if (starts.length === 0) return { nodes: [], items: [], pages: [] };
  if (!access.isOwner && !access.grants.some((grant) => grant.canRead)) {
    return { nodes: [], items: [], pages: [] };
  }
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 2, 1), 4);
  const maxRows = Math.min(Math.max(options.maxRows ?? 80, 1), 200);
  const rows = await traverseOntologyAwareGraph(pool, access, starts, {
    maxDepth,
    maxRows,
    edgeTypes: [...ONTOLOGY_EDGE_TYPES],
    includeStart: false,
    nodeTables: ["items", "pages", "ontology_graph_nodes"],
  });
  return hydrateMixedGraphRows(pool, access, rows, {
    exclude: starts,
    maxOntologyNodes: options.maxOntologyNodes ?? 20,
    maxMemoryNodes: options.maxMemoryNodes ?? 15,
  });
}

export async function exploreOntologyFromNode(
  pool: Pool,
  access: Access,
  nodeKey: string,
  options: {
    maxDepth?: number;
    maxRows?: number;
    maxOntologyNodes?: number;
    maxMemoryNodes?: number;
  } = {},
): Promise<OntologyGraphExpansion & { seed: OntologyGraphNode | null }> {
  const parsed = parseOntologyNodeKey(nodeKey);
  if (!parsed) return { nodes: [], items: [], pages: [], seed: null };
  const seedMap = await hydrateOntologyNodesByKeys(pool, access, [nodeKey]);
  const seed = seedMap.get(nodeKey) ?? null;
  if (!seed) return { nodes: [], items: [], pages: [], seed: null };
  if (!access.isOwner && !access.grants.some((grant) => grant.canRead)) {
    return { nodes: [], items: [], pages: [], seed };
  }
  const maxDepth = Math.min(Math.max(options.maxDepth ?? 2, 1), 4);
  const maxRows = Math.min(Math.max(options.maxRows ?? 80, 1), 200);
  const start: TypedGraphStart = { table: "ontology_graph_nodes", id: nodeKey };
  const rows = await traverseOntologyAwareGraph(pool, access, [start], {
    maxDepth,
    maxRows,
    edgeTypes: [...ONTOLOGY_EDGE_TYPES],
    includeStart: false,
    nodeTables: ["items", "pages", "ontology_graph_nodes"],
  });
  const expansion = await hydrateMixedGraphRows(pool, access, rows, {
    exclude: [start],
    maxOntologyNodes: options.maxOntologyNodes ?? 24,
    maxMemoryNodes: options.maxMemoryNodes ?? 16,
  });
  return { ...expansion, seed };
}

export async function resolveOntologyGraphSeed(
  pool: Pool,
  access: Access,
  input: { id?: string; term?: string; source?: string },
): Promise<string | null> {
  const raw = String(input.term ?? input.id ?? "").trim();
  if (!raw) return null;
  const directKey = raw.includes(":") ? parseOntologyNodeKey(raw) : null;
  if (directKey) {
    const map = await hydrateOntologyNodesByKeys(pool, access, [`${directKey.kind}:${directKey.id}`]);
    return map.has(`${directKey.kind}:${directKey.id}`) ? `${directKey.kind}:${directKey.id}` : null;
  }
  if (UUID_RE.test(raw)) {
    for (const kind of ["term", "sql_attribute", "join"] as const) {
      const key = `${kind}:${raw}`;
      const map = await hydrateOntologyNodesByKeys(pool, access, [key]);
      if (map.has(key)) return key;
    }
    return null;
  }
  const params: unknown[] = [raw];
  let sourceClause = "";
  if (input.source?.trim()) {
    params.push(input.source.trim());
    sourceClause = ` AND (s.slug = $2 OR s.id::text = $2)`;
  }
  const res = await pool.query<any>(
    `SELECT t.id FROM ontology_terms t
       JOIN ontology_sources s ON s.id = t.source_id
      WHERE t.status = 'certified' AND s.status = 'active'
        AND (lower(t.slug) = lower($1) OR lower(t.name) = lower($1))${sourceClause}
      ORDER BY (lower(t.slug) = lower($1)) DESC, t.name
      LIMIT 5`,
    params,
  );
  for (const row of res.rows) {
    const key = `term:${row.id}`;
    const map = await hydrateOntologyNodesByKeys(pool, access, [key]);
    if (map.has(key)) return key;
  }
  return null;
}

export async function resolveReadablePathNode(
  pool: Pool,
  access: Access,
  rawRef: string,
): Promise<{ start: TypedGraphStart; title: string; scopeSlug: string; nodeKind: string } | null> {
  const parsed = parseGraphNodeRef(rawRef);
  if (!parsed) return null;
  if (parsed.table === "items") {
    const res = await pool.query<any>(
      `SELECT i.id, i.title, i.kind, i.scope_id, i.sensitivity, i.status, s.slug AS scope_slug
         FROM items i JOIN scopes s ON s.id = i.scope_id WHERE i.id = $1`,
      [parsed.id],
    );
    const row = res.rows[0];
    if (!row || row.status !== "active") return null;
    if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) return null;
    return {
      start: parsed,
      title: String(row.title ?? ""),
      scopeSlug: String(row.scope_slug ?? ""),
      nodeKind: String(row.kind ?? "note"),
    };
  }
  if (parsed.table === "pages") {
    const res = await pool.query<any>(
      `SELECT p.id, p.slug, p.title, p.scope_id, p.sensitivity, p.status, s.slug AS scope_slug
         FROM pages p JOIN scopes s ON s.id = p.scope_id WHERE p.id = $1`,
      [parsed.id],
    );
    const row = res.rows[0];
    if (!row || row.status !== "active") return null;
    if (!access.isOwner && !canReadItem(access, String(row.scope_id), Number(row.sensitivity))) return null;
    return {
      start: parsed,
      title: String(row.title ?? row.slug ?? ""),
      scopeSlug: String(row.scope_slug ?? ""),
      nodeKind: "page",
    };
  }
  const map = await hydrateOntologyNodesByKeys(pool, access, [parsed.id]);
  const node = map.get(parsed.id);
  if (!node) return null;
  return {
    start: parsed,
    title: node.name,
    scopeSlug: node.scopeSlug,
    nodeKind: node.nodeKind,
  };
}

export { parseKeyOnly };
