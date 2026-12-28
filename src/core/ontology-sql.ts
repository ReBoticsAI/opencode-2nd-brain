// Guarded read-only SQL execution for the ontology layer.
//
// The active agent writes SQL, but the server validates it deterministically:
// single SELECT/WITH only, relations/columns derived from certified grounding
// terms plus certified joins, allowlisted functions, no parameters, read-only
// transaction, timeout, row cap and audit logging.

import type { Pool } from "pg";
import { parse as parseSql } from "pgsql-ast-parser";
import { BrainError } from "./errors.ts";
import { canReadItem, type Access } from "./policy.ts";
import {
  loadOntologyConfig,
  loadOntologySource,
  recordOntologyQuery,
  sanitizeSourceError,
  withSourceClient,
  type OntologySourceView,
} from "./ontology.ts";
import { recordAudit } from "./memory.ts";
import { redactSecrets } from "./text.ts";

export const ONTOLOGY_FUNCTIONS = new Set([
  "count", "sum", "avg", "min", "max", "round", "floor", "ceil", "ceiling", "abs", "mod",
  "power", "sqrt", "exp", "ln", "log", "log10", "sign", "trunc",
  "coalesce", "nullif", "greatest", "least",
  "lower", "upper", "length", "char_length", "character_length", "trim", "btrim", "ltrim",
  "rtrim", "substring", "substr", "replace", "concat", "concat_ws", "left", "right", "position",
  "strpos", "split_part", "initcap", "lpad", "rpad",
  "date_trunc", "date_part", "age", "to_char", "to_date", "to_timestamp", "to_number",
  "make_date", "make_timestamp", "make_interval", "date_bin", "isfinite",
  "stddev", "stddev_pop", "stddev_samp", "variance", "var_pop", "var_samp",
  "percentile_cont", "percentile_disc", "array_agg", "string_agg", "bool_and", "bool_or", "every",
  "now", "array_length", "cardinality", "unnest",
]);

const FORBIDDEN_NODE_TYPES = new Set([
  "insert", "update", "delete", "create", "create table", "alter", "alter table", "drop", "drop table",
  "truncate", "grant", "revoke", "transaction", "start transaction", "commit", "rollback", "savepoint",
  "release savepoint", "set", "reset", "copy", "do", "prepare", "execute", "deallocate",
  "explain", "vacuum", "analyze", "comment", "lock", "notify", "listen", "unlisten", "merge",
  "refresh", "import", "export", "parameter",
]);

export interface PreparedOntologyQuery {
  source: OntologySourceView;
  terms: Array<{ id: string; slug: string; name: string; version: number; kind: string }>;
  executedSql: string;
  maxRows: number;
  relations: string[];
  columns: string[];
}

interface AllowedColumn {
  name: string;
  sensitivity: number;
  allowed: boolean;
  mapped: boolean;
  joinKey: boolean;
}

interface AllowedEntity {
  id: string;
  schema: string;
  table: string;
  key: string;
  columns: Map<string, AllowedColumn>;
  starSafe: boolean;
}

type ScopeEntry =
  | { kind: "entity"; alias: string; entity: AllowedEntity }
  | { kind: "derived"; alias: string; columns: Set<string> | null };

interface ResolvedColumns {
  entities: Map<string, AllowedEntity>;
  byTable: Map<string, AllowedEntity[]>;
  groundingTerms: Array<{ id: string; slug: string; name: string; version: number; kind: string }>;
  relations: string[];
  allowedColumnCount: number;
}

function lower(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function maxSensitivityFor(access: Access, scopeId: string): number {
  if (access.isOwner) return 4;
  const grant = access.grants.find((g) => g.scope.id === scopeId && g.canRead);
  return grant ? grant.maxSensitivity : 0;
}

async function resolveGroundingColumns(
  pool: Pool,
  access: Access,
  source: OntologySourceView,
  termRefs: string[],
): Promise<ResolvedColumns> {
  const refs = [...new Set(termRefs.map((r) => String(r ?? "").trim()).filter(Boolean))];
  if (refs.length === 0) {
    throw new BrainError("invalid", "terms is required: pass one or more certified ontology term ids or slugs that ground the query.");
  }
  const termRows = await pool.query<any>(
    `SELECT id, slug, name, version, kind, status, scope_id, sensitivity
       FROM ontology_terms
      WHERE source_id = $1
        AND (id::text = ANY($2::text[]) OR lower(slug) = ANY($3::text[]) OR lower(name) = ANY($3::text[]))`,
    [source.id, refs, refs.map((r) => r.toLowerCase())],
  );
  const resolved: Array<{ id: string; slug: string; name: string; version: number; kind: string; status: string; scope_id: string; sensitivity: number }> = [];
  const missing: string[] = [];
  for (const ref of refs) {
    const lref = ref.toLowerCase();
    const match = termRows.rows.find(
      (row) => row.id === ref || lower(row.slug) === lref || lower(row.name) === lref,
    );
    if (!match || match.status !== "certified" || !canReadItem(access, match.scope_id, Number(match.sensitivity))) {
      missing.push(ref);
      continue;
    }
    if (!resolved.some((r) => r.id === match.id)) {
      resolved.push({
        id: match.id,
        slug: match.slug,
        name: match.name,
        version: Number(match.version),
        kind: match.kind,
        status: match.status,
        scope_id: match.scope_id,
        sensitivity: Number(match.sensitivity),
      });
    }
  }
  if (missing.length > 0) {
    throw new BrainError("invalid", `No certified, readable ontology term matches: ${missing.join(", ")}. Use ontology_search to find certified terms; do not guess.`);
  }
  const termIds = resolved.map((r) => r.id);
  const mappings = await pool.query<any>(
    `SELECT tc.term_id, tc.entity_id, tc.column_id, tc.role, tc.status AS mapping_status,
            e.schema_name, e.table_name, e.status AS entity_status,
            c.column_name, c.sensitivity AS column_sensitivity, c.status AS column_status
       FROM ontology_term_columns tc
       JOIN ontology_columns c ON c.id = tc.column_id
       JOIN ontology_entities e ON e.id = tc.entity_id
      WHERE tc.term_id = ANY($1::uuid[])`,
    [termIds],
  );
  const mappedByEntity = new Map<string, Set<string>>();
  const joinKeyByEntity = new Map<string, Set<string>>();
  const entityIds = new Set<string>();
  const missingMappings: string[] = [];
  for (const term of resolved) {
    const termMappings = mappings.rows.filter(
      (m) => m.term_id === term.id && m.mapping_status === "certified" && m.entity_status === "active" && m.column_status === "active",
    );
    if (termMappings.length === 0) missingMappings.push(term.slug);
    for (const m of termMappings) {
      entityIds.add(m.entity_id);
      const set = mappedByEntity.get(m.entity_id) ?? new Set<string>();
      set.add(lower(m.column_name));
      mappedByEntity.set(m.entity_id, set);
    }
  }
  if (missingMappings.length > 0) {
    throw new BrainError(
      "invalid",
      `Certified term(s) have no certified column mappings: ${missingMappings.join(", ")}. Certify column mappings on those terms first.`,
    );
  }
  const groundingEntityIds = [...entityIds];
  const joins = await pool.query<any>(
    `SELECT * FROM ontology_joins
      WHERE status = 'certified'
        AND (left_entity_id = ANY($1::uuid[]) OR right_entity_id = ANY($1::uuid[]))`,
    [groundingEntityIds],
  );
  for (const j of joins.rows) {
    entityIds.add(j.left_entity_id);
    entityIds.add(j.right_entity_id);
    for (const side of [
      { entityId: j.left_entity_id as string, cols: (j.left_columns ?? []) as string[] },
      { entityId: j.right_entity_id as string, cols: (j.right_columns ?? []) as string[] },
    ]) {
      const keys = joinKeyByEntity.get(side.entityId) ?? new Set<string>();
      for (const c of side.cols) keys.add(lower(c));
      joinKeyByEntity.set(side.entityId, keys);
    }
  }
  const allEntityIds = [...entityIds];
  const [entitiesResult, columnsResult] = await Promise.all([
    pool.query<any>(
      `SELECT id, schema_name, table_name FROM ontology_entities WHERE id = ANY($1::uuid[]) AND status = 'active'`,
      [allEntityIds],
    ),
    pool.query<any>(
      `SELECT id, entity_id, column_name, sensitivity, status FROM ontology_columns
        WHERE entity_id = ANY($1::uuid[]) AND status = 'active'`,
      [allEntityIds],
    ),
  ]);
  const maxSens = maxSensitivityFor(access, source.scopeId);
  const entities = new Map<string, AllowedEntity>();
  const entitiesById = new Map<string, AllowedEntity>();
  for (const e of entitiesResult.rows) {
    const entity: AllowedEntity = {
      id: e.id,
      schema: e.schema_name,
      table: e.table_name,
      key: `${e.schema_name}.${e.table_name}`,
      columns: new Map(),
      starSafe: true,
    };
    entitiesById.set(e.id, entity);
    entities.set(entity.key.toLowerCase(), entity);
  }
  for (const c of columnsResult.rows) {
    const entity = entitiesById.get(c.entity_id);
    if (!entity) continue;
    const name = lower(c.column_name);
    const mapped = Boolean(mappedByEntity.get(c.entity_id)?.has(name));
    const joinKey = Boolean(joinKeyByEntity.get(c.entity_id)?.has(name));
    const sensitivity = Number(c.sensitivity);
    const allowed = (mapped || joinKey) && sensitivity <= maxSens;
    entity.columns.set(name, { name, sensitivity, allowed, mapped, joinKey });
  }
  const byTable = new Map<string, AllowedEntity[]>();
  let allowedColumnCount = 0;
  for (const entity of entities.values()) {
    entity.starSafe = [...entity.columns.values()].length > 0 && [...entity.columns.values()].every((c) => c.allowed);
    allowedColumnCount += [...entity.columns.values()].filter((c) => c.allowed).length;
    const list = byTable.get(lower(entity.table)) ?? [];
    list.push(entity);
    byTable.set(lower(entity.table), list);
  }
  return {
    entities,
    byTable,
    groundingTerms: resolved.map((r) => ({ id: r.id, slug: r.slug, name: r.name, version: r.version, kind: r.kind })),
    relations: [...entities.values()].map((e) => e.key).sort(),
    allowedColumnCount,
  };
}

function outputColumnsOf(node: any): Set<string> | null {
  if (!node || typeof node !== "object") return null;
  if (node.type === "select") {
    let hasStar = false;
    const cols = new Set<string>();
    for (const col of node.columns ?? []) {
      if (col.expr?.type === "ref" && col.expr.name === "*") {
        hasStar = true;
        continue;
      }
      const alias = col.alias?.name ?? col.alias;
      if (alias) cols.add(lower(alias));
      else if (col.expr?.type === "ref" && col.expr.name) cols.add(lower(col.expr.name));
    }
    return hasStar ? null : cols;
  }
  if (node.type === "with") return outputColumnsOf(node.in);
  if (node.type === "union" || node.type === "union all") return outputColumnsOf(node.left);
  return null;
}

function validateSqlAst(sql: string, resolved: ResolvedColumns): void {
  const text = sql.trim().replace(/;+\s*$/, "");
  if (!text) throw new BrainError("invalid", "sql is required.");
  let parsed: any[];
  try {
    parsed = parseSql(text) as any[];
  } catch (error: any) {
    const firstLine = String(error?.message ?? error).split("\n")[0];
    throw new BrainError("invalid", `SQL parse error: ${firstLine.slice(0, 240)}`);
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new BrainError("invalid", "Only one SQL statement is allowed.");
  }
  const root = parsed[0];
  const rootType = lower(root?.type);
  if (!["select", "with", "union", "union all"].includes(rootType)) {
    throw new BrainError("invalid", "Only read-only SELECT or WITH ... SELECT queries are allowed.");
  }

  function fail(message: string): never {
    throw new BrainError("invalid", message);
  }

  function resolveEntityTable(nameObj: any, ctes: Map<string, Set<string> | null>): { kind: "entity"; entity: AllowedEntity } | { kind: "derived"; columns: Set<string> | null } | null {
    const schema = nameObj?.schema ? lower(nameObj.schema) : "";
    const table = lower(nameObj?.name);
    if (!table) return null;
    if (!schema && ctes.has(table)) return { kind: "derived", columns: ctes.get(table) ?? null };
    if (schema) {
      const entity = resolved.entities.get(`${schema}.${table}`) ?? null;
      return entity ? { kind: "entity", entity } : null;
    }
    const candidates = resolved.byTable.get(table) ?? [];
    if (candidates.length === 1) return { kind: "entity", entity: candidates[0] };
    if (candidates.length === 0) return null;
    return null;
  }

  function describeEntityColumn(entity: AllowedEntity, colName: string): string {
    const col = entity.columns.get(colName);
    if (!col) return `Column "${colName}" does not exist in certified relation ${entity.key}.`;
    if (!col.allowed) {
      if (col.sensitivity > 4) return `Column ${entity.key}.${colName} is not readable.`;
      if (!col.mapped && !col.joinKey) {
        return `Column ${entity.key}.${colName} is not certified for the grounding terms. Map and certify it on an ontology term first.`;
      }
      return `Column ${entity.key}.${colName} is above your sensitivity grant.`;
    }
    return "";
  }

  function validateStatement(node: any, outerScopes: Array<Map<string, ScopeEntry>>, ctes: Map<string, Set<string> | null>): void {
    if (!node || typeof node !== "object") fail("Empty SQL statement.");
    const t = lower(node.type);
    if (t === "with") {
      if (node.recursive) fail("Recursive CTEs are not allowed.");
      const localCtes = new Map(ctes);
      for (const bind of node.bind ?? []) {
        const name = lower(bind.alias?.name ?? bind.alias);
        if (!name) fail("CTE is missing a name.");
        validateStatement(bind.statement, outerScopes, localCtes);
        localCtes.set(name, outputColumnsOf(bind.statement));
      }
      validateStatement(node.in, outerScopes, localCtes);
      return;
    }
    if (t === "union" || t === "union all") {
      if (node.all !== undefined && t === "union") {
        // parser encodes union all as its own type; keep both accepted
      }
      validateStatement(node.left, outerScopes, ctes);
      validateStatement(node.right, outerScopes, ctes);
      return;
    }
    if (t === "select") {
      validateSelect(node, outerScopes, ctes);
      return;
    }
    fail(`Unsupported SQL statement type: ${node.type}`);
  }

  function validateSelect(node: any, outerScopes: Array<Map<string, ScopeEntry>>, ctes: Map<string, Set<string> | null>): void {
    if (node.into) fail("SELECT INTO is not allowed.");
    if (node.for) fail("Row-locking SELECT clauses are not allowed.");
    if (node.limit && node.limit.limit?.type === "parameter") fail("SQL parameters are not allowed.");
    const local = new Map<string, ScopeEntry>();
    const scopes = [...outerScopes, local];
    // FROM items: validate subqueries with outer scopes, register aliases, validate joins.
    for (const item of node.from ?? []) {
      const itemType = lower(item.type);
      if (itemType === "table") {
        const name = item.name ?? {};
        const alias = lower(name.alias ?? name.name);
        const resolvedTable = resolveEntityTable(name, ctes);
        if (!resolvedTable) {
          const display = name.schema ? `${name.schema}.${name.name}` : name.name;
          fail(`Table "${display}" is not available from the certified grounding terms. Call ontology_search/describe to find certified terms and joins.`);
        }
        if (resolvedTable.kind === "entity") {
          local.set(alias, { kind: "entity", alias, entity: resolvedTable.entity });
          // Also allow the bare table name as a qualifier when no explicit alias was given.
          if (!name.alias) local.set(lower(name.name), { kind: "entity", alias: lower(name.name), entity: resolvedTable.entity });
        } else {
          local.set(alias, { kind: "derived", alias, columns: resolvedTable.columns });
        }
      } else if (itemType === "statement") {
        validateStatement(item.statement, outerScopes, ctes);
        const aliasRaw = item.alias?.name ?? item.alias;
        if (aliasRaw) local.set(lower(aliasRaw), { kind: "derived", alias: lower(aliasRaw), columns: outputColumnsOf(item.statement) });
      } else {
        fail(`Unsupported FROM item type: ${item.type}. Only tables/views, CTEs and subqueries are allowed.`);
      }
      if (item.join) {
        if (item.join.on) validateExpr(item.join.on, scopes, ctes, new Set(), 0);
        else if (item.join.type && !/cross/i.test(String(item.join.type))) {
          // USING joins are resolved by name below; validate USING column names.
          if (Array.isArray(item.join.using)) {
            for (const u of item.join.using) validateExpr({ type: "ref", name: u?.name ?? u }, scopes, ctes, new Set(), 0);
          }
        }
      }
    }
    const outputAliases = new Set<string>();
    for (const col of node.columns ?? []) {
      const alias = col.alias?.name ?? col.alias;
      if (alias) outputAliases.add(lower(alias));
    }
    for (const col of node.columns ?? []) {
      validateExpr(col.expr, scopes, ctes, outputAliases, 0);
    }
    if (node.where) validateExpr(node.where, scopes, ctes, outputAliases, 0);
    if (node.having) validateExpr(node.having, scopes, ctes, outputAliases, 0);
    for (const g of node.groupBy ?? []) validateExpr(g, scopes, ctes, outputAliases, 0);
    for (const o of node.orderBy ?? []) {
      if (o.by) validateExpr(o.by, scopes, ctes, outputAliases, 0);
    }
    if (node.distinct && typeof node.distinct === "object" && Array.isArray(node.distinct.distinctOn)) {
      for (const d of node.distinct.distinctOn) validateExpr(d, scopes, ctes, outputAliases, 0);
    }
  }

  function findScopeEntry(tableName: string, scopes: Array<Map<string, ScopeEntry>>): ScopeEntry | null {
    const key = lower(tableName);
    for (let i = scopes.length - 1; i >= 0; i--) {
      const entry = scopes[i].get(key);
      if (entry) return entry;
    }
    return null;
  }

  function validateRef(node: any, scopes: Array<Map<string, ScopeEntry>>, outputAliases: Set<string>): void {
    const colName = lower(node.name);
    const tableName = node.table?.name ?? "";
    if (colName === "*") {
      if (tableName) {
        const entry = findScopeEntry(tableName, scopes);
        if (!entry) fail(`Unknown table alias in ${tableName}.*.`);
        if (entry && entry.kind === "entity" && !entry.entity.starSafe) {
          fail(`SELECT ${tableName}.* is not allowed because ${entry.entity.key} has columns that are not certified/readable; list columns explicitly.`);
        }
        return;
      }
      // Bare *: every base entity in current scopes must be star-safe.
      const current = scopes[scopes.length - 1] ?? new Map<string, ScopeEntry>();
      const entries = current.size > 0 ? [...current.values()] : [];
      for (const entry of entries) {
        if (entry.kind === "entity" && !entry.entity.starSafe) {
          fail(`SELECT * is not allowed because ${entry.entity.key} has columns that are not certified/readable; list columns explicitly.`);
        }
      }
      return;
    }
    if (tableName) {
      const entry = findScopeEntry(tableName, scopes);
      if (!entry) fail(`Unknown table alias "${tableName}" in column reference ${tableName}.${node.name}.`);
      if (entry.kind === "entity") {
        const reason = describeEntityColumn(entry.entity, colName);
        if (reason) fail(reason);
      } else if (entry.columns && !entry.columns.has(colName)) {
        fail(`Column "${node.name}" is not available from ${tableName}.`);
      }
      return;
    }
    if (outputAliases.has(colName)) return;
    const restrictedReasons: string[] = [];
    for (let i = scopes.length - 1; i >= 0; i--) {
      for (const entry of scopes[i].values()) {
        if (entry.kind === "entity") {
          const col = entry.entity.columns.get(colName);
          if (col) {
            if (col.allowed) return;
            restrictedReasons.push(describeEntityColumn(entry.entity, colName));
          }
        } else if (entry.columns === null || entry.columns.has(colName)) {
          return;
        }
      }
    }
    if (restrictedReasons.length > 0) fail(restrictedReasons[0]);
    fail(`Column "${node.name}" is not certified for the grounding terms or unknown in scope.`);
  }

  function validateExpr(value: any, scopes: Array<Map<string, ScopeEntry>>, ctes: Map<string, Set<string> | null>, outputAliases: Set<string>, depth: number): void {
    if (depth > 80) fail("SQL expression is too deeply nested.");
    if (value === null || value === undefined || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) validateExpr(item, scopes, ctes, outputAliases, depth + 1);
      return;
    }
    const t = lower(value.type);
    if (t && FORBIDDEN_NODE_TYPES.has(t)) fail(`Disallowed SQL construct: ${value.type}.`);
    if (t === "ref") {
      validateRef(value, scopes, outputAliases);
      return;
    }
    if (t === "call") {
      const schema = lower(value.function?.schema);
      const fn = lower(value.function?.name);
      if (schema && schema !== "pg_catalog") fail(`Function schema not allowed: ${value.function?.schema}.${fn}`);
      if (!ONTOLOGY_FUNCTIONS.has(fn)) fail(`Function not allowed: ${value.function?.schema ? `${value.function.schema}.` : ""}${fn}.`);
      for (const arg of value.args ?? []) {
        // count(*) and similar aggregate wildcards are not SELECT-list star expansions.
        if (arg && typeof arg === "object" && arg.type === "ref" && arg.name === "*" && !arg.table) continue;
        validateExpr(arg, scopes, ctes, outputAliases, depth + 1);
      }
      for (const key of ["filter", "over"]) {
        if (value[key]) validateExpr(value[key], scopes, ctes, outputAliases, depth + 1);
      }
      return;
    }
    if (t === "select" || t === "with" || t === "union" || t === "union all") {
      validateStatement(value, scopes, ctes);
      return;
    }
    if (t === "parameter") fail("SQL parameters are not allowed; inline literal values only.");
    for (const [key, child] of Object.entries(value)) {
      if (key === "type") continue;
      if (child && typeof child === "object") validateExpr(child, scopes, ctes, outputAliases, depth + 1);
    }
  }

  validateStatement(root, [], new Map());
}

export async function prepareOntologyQuery(
  pool: Pool,
  access: Access,
  input: { source: string; sql: string; terms: string[]; maxRows?: number },
): Promise<PreparedOntologyQuery> {
  const source = await loadOntologySource(pool, input.source);
  if (source.status !== "active") {
    throw new BrainError("invalid", `Ontology source is disabled: ${source.slug}`);
  }
  if (!access.isOwner && !canReadItem(access, source.scopeId, source.sensitivity)) {
    throw new BrainError("invalid", `Ontology source is not readable by this agent: ${source.slug}`);
  }
  const config = loadOntologyConfig();
  const maxRows = Math.min(Math.max(Math.floor(Number(input.maxRows ?? config.defaultMaxRows)), 1), config.maxRows);
  const resolved = await resolveGroundingColumns(pool, access, source, input.terms);
  const sqlText = String(input.sql ?? "").trim().replace(/;+\s*$/, "");
  validateSqlAst(sqlText, resolved);
  const executedSql = `SELECT * FROM (${sqlText}) AS _brain_q LIMIT ${maxRows + 1}`;
  return {
    source,
    terms: resolved.groundingTerms,
    executedSql,
    maxRows,
    relations: resolved.relations,
    columns: [...resolved.entities.keys()],
  };
}

function serializeCell(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return "[binary]";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value.length > 2000 ? `${value.slice(0, 2000)}...` : value;
  if (typeof value === "object") {
    try {
      const text = JSON.stringify(value);
      return text.length > 2000 ? `${text.slice(0, 2000)}...` : value;
    } catch {
      return String(value);
    }
  }
  return value;
}

export interface OntologyQueryResult {
  queryId: string;
  source: string;
  sourceName: string;
  sql: string;
  terms: Array<{ id: string; slug: string; name: string; version: number; kind: string }>;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  maxRows: number;
}

export async function runOntologyQuery(
  pool: Pool,
  access: Access,
  input: {
    source: string;
    sql: string;
    terms: string[];
    maxRows?: number;
    question?: string;
    sessionId?: string;
    agentId?: string;
  },
): Promise<OntologyQueryResult> {
  const agentId = String(input.agentId ?? access.agentId ?? "owner");
  const sessionId = String(input.sessionId ?? "");
  const source = await loadOntologySource(pool, input.source);
  const sqlText = String(input.sql ?? "").trim();
  const config = loadOntologyConfig();
  const started = Date.now();
  const logTermRefs = (input.terms ?? []).map((t) => ({ ref: String(t) }));

  let prepared: PreparedOntologyQuery;
  try {
    prepared = await prepareOntologyQuery(pool, access, input);
  } catch (error) {
    if (error instanceof BrainError) {
      await recordOntologyQuery(pool, {
        sourceId: source.id,
        agentId,
        sessionId,
        question: input.question,
        sql: sqlText.slice(0, 10_000),
        terms: logTermRefs,
        status: "rejected",
        error: error.message,
      }).catch(() => undefined);
      await recordAudit(pool, {
        agentId,
        sessionId,
        action: "ontology.query",
        scopeSlug: source.scopeSlug,
        query: sqlText.slice(0, 480),
        allowed: false,
        detail: { source: source.slug, status: "rejected", reason: error.message.slice(0, 300) },
      });
    }
    throw error;
  }

  try {
    const result = await withSourceClient(prepared.source, config.statementTimeoutMs, async (client) => {
      return client.query(prepared.executedSql);
    });
    const fetched = result.rows ?? [];
    const truncated = fetched.length > prepared.maxRows;
    const limited = truncated ? fetched.slice(0, prepared.maxRows) : fetched;
    const columns: string[] = (result.fields ?? []).map((f: any) => f.name);
    const rows = limited.map((row: any) => {
      const out: Record<string, unknown> = {};
      for (const col of columns) out[col] = serializeCell(row[col]);
      return out;
    });
    const durationMs = Date.now() - started;
    const queryId = await recordOntologyQuery(pool, {
      sourceId: prepared.source.id,
      agentId,
      sessionId,
      question: input.question,
      sql: prepared.executedSql,
      terms: prepared.terms,
      status: "ok",
      rowCount: rows.length,
      truncated,
      durationMs,
    });
    await recordAudit(pool, {
      agentId,
      sessionId,
      action: "ontology.query",
      scopeSlug: prepared.source.scopeSlug,
      query: input.sql.slice(0, 480),
      allowed: true,
      detail: {
        queryId,
        source: prepared.source.slug,
        status: "ok",
        rowCount: rows.length,
        truncated,
        durationMs,
        terms: prepared.terms.map((t) => `${t.slug}@${t.version}`),
      },
    });
    return {
      queryId,
      source: prepared.source.slug,
      sourceName: prepared.source.name,
      sql: prepared.executedSql,
      terms: prepared.terms,
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      durationMs,
      maxRows: prepared.maxRows,
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const message = error instanceof BrainError ? error.message : sanitizeSourceError(error);
    await recordOntologyQuery(pool, {
      sourceId: prepared.source.id,
      agentId,
      sessionId,
      question: input.question,
      sql: prepared.executedSql,
      terms: prepared.terms,
      status: "error",
      durationMs,
      error: message,
    }).catch(() => undefined);
    await recordAudit(pool, {
      agentId,
      sessionId,
      action: "ontology.query",
      scopeSlug: prepared.source.scopeSlug,
      query: input.sql.slice(0, 480),
      allowed: false,
      detail: { source: prepared.source.slug, status: "error", durationMs, error: message.slice(0, 300) },
    });
    throw new BrainError("db", redactSecrets(message).slice(0, 500));
  }
}

export function formatOntologyQueryResult(result: OntologyQueryResult, maxChars = 8000): string {
  const lines: string[] = [];
  lines.push(`Source: ${result.source}`);
  lines.push(`Terms: ${result.terms.map((t) => `${t.slug}@${t.version}`).join(", ")}`);
  lines.push(`SQL: ${result.sql}`);
  lines.push(`Rows: ${result.rowCount}${result.truncated ? ` (truncated at ${result.maxRows})` : ""} | ${result.durationMs}ms`);
  if (result.rows.length > 0) {
    const cols = result.columns;
    lines.push(cols.join(" | "));
    for (const row of result.rows) {
      lines.push(cols.map((c) => {
        const v = row[c];
        if (v === null || v === undefined) return "NULL";
        if (typeof v === "object") return JSON.stringify(v);
        return String(v).replace(/\s+/g, " ");
      }).join(" | "));
    }
  } else {
    lines.push("(no rows)");
  }
  const text = lines.join("\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n... (output truncated at ${maxChars} chars)` : text;
}
