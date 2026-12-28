// Native ontology layer: governed definitions, catalog, glossary, links, and
// retrieval over read-only relational sources. Ontology rows live in dedicated
// tables (schema v8); they are never mixed into memory items or pgGraph.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { parse as parseSql } from "pgsql-ast-parser";
import type { Queryable } from "./db.ts";
import { BrainError, errorMessage } from "./errors.ts";
import { defaultConfigPath, loadConfig, type BrainConfig } from "./config.ts";
import { canReadItem, readFilterArrays, type Access } from "./policy.ts";
import { recordAudit } from "./memory.ts";
import { cancelActiveRevisionRequestsForTarget } from "./council-revisions.ts";
import {
  embedQuery,
  embedTexts,
  embeddingStateMatches,
  maybeUpdateEmbeddingState,
  setEmbeddingState,
  vectorLiteral,
} from "./embed.ts";
import { normalizeAliases, redactSecrets, sha256, slugify } from "./text.ts";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface OntologyConfig {
  statementTimeoutMs: number;
  defaultMaxRows: number;
  maxRows: number;
  maxResponseChars: number;
  profileSampleSize: number;
  profileMaxTables: number;
  profileSampleValues: boolean;
  profileMaxRowEstimate: number;
  compileBatchEntities: number;
  compileAgent: string;
  compileModel: string;
  compileTimeoutMs: number;
  scheduledEnabled: boolean;
  scheduleIntervalHours: number;
  scheduleOnSchemaChange: boolean;
  sourcesFile: string;
}

function brainJson(): Record<string, unknown> {
  const path = defaultConfigPath();
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

function cleanModel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*(?:#[A-Za-z0-9._-]+)?$/.test(trimmed) ? trimmed : fallback;
}

function cleanAgent(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) ? trimmed : fallback;
}

function envBool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return undefined;
}

export function loadOntologyConfig(): OntologyConfig {
  const file = brainJson();
  const raw =
    file.ontology && typeof file.ontology === "object" && !Array.isArray(file.ontology)
      ? (file.ontology as Record<string, unknown>)
      : {};
  const defaultOntologyModel = "opencode-go/deepseek-v4.1-flash#max";
  return {
    statementTimeoutMs: clampInt(process.env.BRAIN_ONTOLOGY_STATEMENT_TIMEOUT_MS ?? raw.statementTimeoutMs, 5000, 500, 15000),
    defaultMaxRows: clampInt(process.env.BRAIN_ONTOLOGY_MAX_ROWS ?? raw.defaultMaxRows, 100, 1, 200),
    maxRows: 200,
    maxResponseChars: clampInt(raw.maxResponseChars, 8000, 1000, 30000),
    profileSampleSize: clampInt(raw.profileSampleSize, 1000, 50, 5000),
    profileMaxTables: clampInt(raw.profileMaxTables, 50, 1, 200),
    profileSampleValues: raw.profileSampleValues === true || process.env.BRAIN_ONTOLOGY_PROFILE_SAMPLES === "true",
    profileMaxRowEstimate: clampInt(raw.profileMaxRowEstimate, 50_000_000, 1000, 1_000_000_000),
    compileBatchEntities: clampInt(raw.compileBatchEntities, 20, 1, 100),
    compileAgent: cleanAgent(raw.compileAgent, "ontology-builder"),
    compileModel: cleanModel(process.env.BRAIN_ONTOLOGY_COMPILE_MODEL ?? raw.compileModel, defaultOntologyModel),
    compileTimeoutMs: clampInt(raw.compileTimeoutMs, 180_000, 15_000, 900_000),
    scheduledEnabled:
      envBool(process.env.BRAIN_ONTOLOGY_SCHEDULE_ENABLED) ?? (raw.scheduledEnabled !== false),
    scheduleIntervalHours: clampInt(
      process.env.BRAIN_ONTOLOGY_SCHEDULE_HOURS ?? raw.scheduleIntervalHours,
      24,
      1,
      24 * 30,
    ),
    scheduleOnSchemaChange:
      envBool(process.env.BRAIN_ONTOLOGY_SCHEDULE_ON_SCHEMA_CHANGE) ?? (raw.scheduleOnSchemaChange !== false),
    sourcesFile:
      process.env.BRAIN_ONTOLOGY_SOURCES_FILE ||
      join(dirname(defaultConfigPath()), "..", "brain", "ontology-sources.json"),
  };
}

function sourcesFilePath(config: OntologyConfig): string {
  if (process.env.BRAIN_ONTOLOGY_SOURCES_FILE) return process.env.BRAIN_ONTOLOGY_SOURCES_FILE;
  return join(homedir(), ".config", "brain", "ontology-sources.json");
}

// ---------------------------------------------------------------------------
// Secret-safe error handling and source credentials
// ---------------------------------------------------------------------------

export function sanitizeSourceError(error: unknown): string {
  let message = errorMessage(error);
  message = message.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "postgres://***");
  message = message.replace(/(password|passwd|pwd|secret|token)\s*[=:]\s*[^\s;]+/gi, "$1=***");
  return redactSecrets(message).slice(0, 400);
}

export interface SourceConnectionRow {
  slug: string;
  connection_ref?: string;
  connectionRef?: string;
}

export function resolveOntologySourceUrl(source: SourceConnectionRow): string | null {
  const slugUpper = source.slug.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
  const ref = String(source.connection_ref ?? source.connectionRef ?? "").trim();
  const candidates = new Set<string>();
  candidates.add(`BRAIN_ONTOLOGY_SOURCE_${slugUpper}`);
  if (ref) {
    candidates.add(ref.startsWith("BRAIN_ONTOLOGY_SOURCE_") ? ref : `BRAIN_ONTOLOGY_SOURCE_${ref.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`);
    if (/^[A-Z][A-Z0-9_]*$/.test(ref)) candidates.add(ref);
  }
  for (const name of candidates) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  const filePath = sourcesFilePath(loadOntologyConfig());
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
      for (const key of [ref, source.slug]) {
        const value = key ? parsed[key] : undefined;
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    } catch {
      // ignore malformed local credentials file; missing URL is reported below
    }
  }
  return null;
}

export function hasOntologyConnection(source: SourceConnectionRow): boolean {
  return Boolean(resolveOntologySourceUrl(source));
}

interface SourcePoolEntry {
  url: string;
  pool: Pool;
}

const sourcePools = new Map<string, SourcePoolEntry>();

function getSourcePool(source: SourceConnectionRow): Pool {
  const url = resolveOntologySourceUrl(source);
  if (!url) {
    throw new BrainError(
      "config",
      `No connection configured for ontology source "${source.slug}". Set BRAIN_ONTOLOGY_SOURCE_${source.slug.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()} or add it to ~/.config/brain/ontology-sources.json.`,
    );
  }
  const existing = sourcePools.get(source.slug);
  if (existing && existing.url === url) return existing.pool;
  if (existing) {
    void existing.pool.end().catch(() => undefined);
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 6_000,
    application_name: "second-brain-ontology",
  });
  pool.on("error", (error) => {
    console.error("[brain] ontology source pool error:", sanitizeSourceError(error));
  });
  sourcePools.set(source.slug, { url, pool });
  return pool;
}

export async function withSourceClient<T>(
  source: SourceConnectionRow,
  timeoutMs: number,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  let client: PoolClient;
  try {
    client = await getSourcePool(source).connect();
  } catch (error) {
    throw new BrainError("unavailable", `Ontology source "${source.slug}" unavailable: ${sanitizeSourceError(error)}`);
  }
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${Math.round(timeoutMs)}`);
    await client.query("SET LOCAL lock_timeout = '2s'");
    const result = await fn(client);
    await client.query("ROLLBACK");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    if (error instanceof BrainError) throw error;
    throw new BrainError("db", `Ontology source query failed: ${sanitizeSourceError(error)}`);
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Types and row mappers
// ---------------------------------------------------------------------------

export const ONTOLOGY_STATUSES = ["draft", "pending_review", "certified", "rejected", "deprecated"] as const;
export type OntologyStatus = (typeof ONTOLOGY_STATUSES)[number];
export const TERM_KINDS = ["entity", "dimension", "measure", "metric", "filter", "segment"] as const;
export type TermKind = (typeof TERM_KINDS)[number];
export const COLUMN_ROLES = ["key", "dimension", "measure", "attribute", "time"] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const SCHEMA_NAME_RE = /^[a-z_][a-z0-9_$]*$/i;

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function requireText(value: unknown, name: string, max = 400): string {
  const text = String(value ?? "").trim();
  if (!text) throw new BrainError("invalid", `${name} is required.`);
  return text.slice(0, max);
}

function optionalText(value: unknown, name: string, max = 4000): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BrainError("invalid", `${name} must be a string.`);
  return value.trim().slice(0, max);
}

function requireSensitivity(value: unknown, fallback = 2): number {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new BrainError("invalid", "sensitivity must be 1..4.");
  return n;
}

export interface OntologySourceView {
  id: string;
  slug: string;
  name: string;
  description: string;
  engine: string;
  connectionRef: string;
  allowedSchemas: string[];
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  status: string;
  lastIntrospectedAt: string | null;
  lastProfiledAt: string | null;
  lastCompiledAt: string | null;
  schemaFingerprint: string | null;
  lastScheduledCompileAt: string | null;
  lastScheduledCheckAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  hasConnection: boolean;
  entityCount?: number;
  staleEntityCount?: number;
  columnCount?: number;
  termCount?: number;
  certifiedTermCount?: number;
  pendingCount?: number;
}

interface SourceRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  engine: string;
  connection_ref: string;
  allowed_schemas: string[];
  scope_id: string;
  scope_slug: string;
  sensitivity: number;
  status: string;
  last_introspected_at: unknown;
  last_profiled_at: unknown;
  last_compiled_at: unknown;
  metadata: Record<string, unknown> | null;
  created_at: unknown;
  updated_at: unknown;
  [key: string]: any;
}

function mapSource(row: SourceRow): OntologySourceView {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? "",
    engine: row.engine,
    connectionRef: row.connection_ref,
    allowedSchemas: row.allowed_schemas ?? [],
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    status: row.status,
    lastIntrospectedAt: toIso(row.last_introspected_at),
    lastProfiledAt: toIso(row.last_profiled_at),
    lastCompiledAt: toIso(row.last_compiled_at),
    schemaFingerprint: row.schema_fingerprint ?? null,
    lastScheduledCompileAt: toIso(row.last_scheduled_compile_at),
    lastScheduledCheckAt: toIso(row.last_scheduled_check_at),
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    createdAt: toIso(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date(0).toISOString(),
    hasConnection: hasOntologyConnection({ slug: row.slug, connection_ref: row.connection_ref }),
    ...(row.entity_count !== undefined ? { entityCount: Number(row.entity_count) } : {}),
    ...(row.stale_entity_count !== undefined ? { staleEntityCount: Number(row.stale_entity_count) } : {}),
    ...(row.column_count !== undefined ? { columnCount: Number(row.column_count) } : {}),
    ...(row.term_count !== undefined ? { termCount: Number(row.term_count) } : {}),
    ...(row.certified_term_count !== undefined ? { certifiedTermCount: Number(row.certified_term_count) } : {}),
    ...(row.pending_count !== undefined ? { pendingCount: Number(row.pending_count) } : {}),
  };
}

const SOURCE_SELECT = `
  SELECT s.*, sc.slug AS scope_slug,
    (SELECT count(*) FROM ontology_entities e WHERE e.source_id = s.id AND e.status = 'active') AS entity_count,
    (SELECT count(*) FROM ontology_entities e WHERE e.source_id = s.id AND e.status = 'stale') AS stale_entity_count,
    (SELECT count(*) FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id WHERE e.source_id = s.id AND c.status = 'active') AS column_count,
    (SELECT count(*) FROM ontology_terms t WHERE t.source_id = s.id) AS term_count,
    (SELECT count(*) FROM ontology_terms t WHERE t.source_id = s.id AND t.status = 'certified') AS certified_term_count,
    (
      (SELECT count(*) FROM ontology_terms t WHERE t.source_id = s.id AND t.status = 'pending_review') +
      (SELECT count(*) FROM ontology_joins j WHERE j.source_id = s.id AND j.status = 'pending_review') +
      (SELECT count(*) FROM ontology_sql_attributes a JOIN ontology_terms t ON t.id = a.term_id WHERE t.source_id = s.id AND a.status = 'pending_review')
    ) AS pending_count
  FROM ontology_sources s JOIN scopes sc ON sc.id = s.scope_id`;

function sanitizePublicSource(source: OntologySourceView): OntologySourceView {
  return { ...source, connectionRef: source.connectionRef };
}

export async function loadOntologySource(pool: Queryable, slugOrId: string): Promise<OntologySourceView> {
  const key = String(slugOrId ?? "").trim();
  if (!key) throw new BrainError("invalid", "Source slug or id is required.");
  const result = UUID_RE.test(key)
    ? await pool.query<SourceRow>(`${SOURCE_SELECT} WHERE s.id = $1`, [key])
    : await pool.query<SourceRow>(`${SOURCE_SELECT} WHERE s.slug = $1`, [key]);
  const row = result.rows[0];
  if (!row) throw new BrainError("not_found", `Ontology source not found: ${key}`);
  return mapSource(row);
}

export async function listOntologySources(pool: Queryable): Promise<OntologySourceView[]> {
  const result = await pool.query<SourceRow>(`${SOURCE_SELECT} ORDER BY s.slug`);
  return result.rows.map(mapSource);
}

export async function listOntologySourcesForAgent(
  pool: Queryable,
  access: Access,
): Promise<Array<Record<string, unknown>>> {
  const sources = await listOntologySources(pool);
  return sources
    .filter(
      (source) =>
        source.status === "active" &&
        Number(source.certifiedTermCount ?? 0) > 0 &&
        (access.isOwner || canReadItem(access, source.scopeId, source.sensitivity)),
    )
    .map((source) => ({
      slug: source.slug,
      name: source.name,
      description: source.description,
      engine: source.engine,
      allowedSchemas: source.allowedSchemas,
      entityCount: source.entityCount ?? 0,
      certifiedTermCount: source.certifiedTermCount ?? 0,
      lastIntrospectedAt: source.lastIntrospectedAt,
      lastCompiledAt: source.lastCompiledAt,
    }));
}

export interface AddOntologySourceInput {
  slug?: string;
  name: string;
  description?: string;
  connectionRef: string;
  allowedSchemas?: string[] | string;
  scopeSlug?: string;
  sensitivity?: number;
}

function normalizeSchemas(value: unknown, fallback = ["public"]): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : fallback;
  const schemas = [...new Set(raw.map((s) => String(s).trim()).filter(Boolean))];
  if (schemas.length === 0) schemas.push("public");
  for (const schema of schemas) {
    if (!SCHEMA_NAME_RE.test(schema)) throw new BrainError("invalid", `Invalid schema name: ${schema}`);
  }
  return schemas;
}

export async function addOntologySource(pool: Pool, input: AddOntologySourceInput, actor = "owner"): Promise<OntologySourceView> {
  const slug = slugify(String(input.slug || input.name || ""));
  if (!slug) throw new BrainError("invalid", "slug is required.");
  const name = requireText(input.name, "name", 200);
  const connectionRef = requireText(input.connectionRef, "connectionRef", 200);
  if (/^postgres(?:ql)?:\/\//i.test(connectionRef) || connectionRef.includes("@")) {
    throw new BrainError("invalid", "connectionRef must be a non-secret env/config key, never a connection string.");
  }
  const schemas = normalizeSchemas(input.allowedSchemas);
  const scopeSlug = String(input.scopeSlug || "work").trim();
  const scope = await pool.query<{ id: string; slug: string; default_sensitivity: number }>(
    "SELECT id, slug, default_sensitivity FROM scopes WHERE slug = $1",
    [scopeSlug],
  );
  const scopeRow = scope.rows[0];
  if (!scopeRow) throw new BrainError("invalid", `Unknown scope: ${scopeSlug}`);
  const sensitivity = requireSensitivity(input.sensitivity, 2);
  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO ontology_sources (slug, name, description, connection_ref, allowed_schemas, scope_id, sensitivity)
       VALUES ($1, $2, $3, $4, $5::text[], $6, $7) RETURNING id`,
      [slug, name, optionalText(input.description, "description", 1000) ?? "", connectionRef, schemas, scopeRow.id, sensitivity],
    );
    await recordAudit(pool, {
      agentId: actor,
      action: "ontology.source.add",
      scopeSlug,
      detail: { sourceId: result.rows[0].id, slug, connectionRef, schemas },
    });
    return loadOntologySource(pool, result.rows[0].id);
  } catch (error: any) {
    if (error?.code === "23505") throw new BrainError("conflict", `Ontology source already exists: ${slug}`);
    throw error;
  }
}

export interface UpdateOntologySourceInput {
  name?: string;
  description?: string;
  allowedSchemas?: string[] | string;
  scopeSlug?: string;
  sensitivity?: number;
  status?: string;
}

export async function updateOntologySource(pool: Pool, slugOrId: string, input: UpdateOntologySourceInput, actor = "owner"): Promise<OntologySourceView> {
  const current = await loadOntologySource(pool, slugOrId);
  const sets: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (input.name !== undefined) add("name", requireText(input.name, "name", 200));
  if (input.description !== undefined) add("description", optionalText(input.description, "description", 1000) ?? "");
  if (input.allowedSchemas !== undefined) add("allowed_schemas", normalizeSchemas(input.allowedSchemas));
  if (input.sensitivity !== undefined) add("sensitivity", requireSensitivity(input.sensitivity, current.sensitivity));
  if (input.scopeSlug !== undefined) {
    const scope = await pool.query<{ id: string }>("SELECT id FROM scopes WHERE slug = $1", [input.scopeSlug.trim()]);
    if (!scope.rows[0]) throw new BrainError("invalid", `Unknown scope: ${input.scopeSlug}`);
    add("scope_id", scope.rows[0].id);
  }
  if (input.status !== undefined) {
    const status = String(input.status).trim();
    if (!["active", "disabled"].includes(status)) throw new BrainError("invalid", "status must be active or disabled.");
    add("status", status);
  }
  if (sets.length === 0) return current;
  params.push(current.id);
  await pool.query(`UPDATE ontology_sources SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`, params);
  await recordAudit(pool, {
    agentId: actor,
    action: "ontology.source.update",
    scopeSlug: current.scopeSlug,
    detail: { sourceId: current.id, slug: current.slug, fields: Object.keys(input) },
  });
  return loadOntologySource(pool, current.id);
}

export async function removeOntologySource(pool: Pool, slugOrId: string, actor = "owner"): Promise<{ removed: boolean; slug: string }> {
  const source = await loadOntologySource(pool, slugOrId);
  await pool.query("DELETE FROM ontology_sources WHERE id = $1", [source.id]);
  await recordAudit(pool, {
    agentId: actor,
    action: "ontology.source.remove",
    scopeSlug: source.scopeSlug,
    detail: { sourceId: source.id, slug: source.slug },
  });
  return { removed: true, slug: source.slug };
}

export async function testOntologySource(pool: Pool, slugOrId: string): Promise<Record<string, unknown>> {
  const source = await loadOntologySource(pool, slugOrId);
  const started = Date.now();
  try {
    const info = await withSourceClient(source, 8000, async (client) => {
      const version = await client.query<{ version: string; db: string; usr: string; ro: string }>(
        "SELECT version() AS version, current_database() AS db, current_user AS usr, current_setting('transaction_read_only') AS ro",
      );
      const tables = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = ANY($1::text[]) AND table_type IN ('BASE TABLE','VIEW')`,
        [source.allowedSchemas],
      );
      return { ...version.rows[0], accessibleTables: Number(tables.rows[0]?.count ?? 0) };
    });
    return {
      ok: true,
      source: source.slug,
      serverVersion: info.version,
      database: info.db,
      user: info.usr,
      readOnlyConfirmed: info.ro === "on",
      accessibleEntities: info.accessibleTables,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      source: source.slug,
      error: sanitizeSourceError(error),
      latencyMs: Date.now() - started,
    };
  }
}

// ---------------------------------------------------------------------------
// Overview / counts
// ---------------------------------------------------------------------------

export interface OntologyOverview {
  schemaVersion: number;
  sources: OntologySourceView[];
  totals: Record<string, number>;
  pendingReview: number;
  recentCompileRuns: Array<Record<string, unknown>>;
  recentQueries: Array<Record<string, unknown>>;
}

export async function getOntologyOverview(pool: Queryable): Promise<OntologyOverview> {
  const sources = await listOntologySources(pool);
  const counts = await pool.query<any>(`
    SELECT
      (SELECT count(*) FROM ontology_entities WHERE status = 'active')::int AS entities,
      (SELECT count(*) FROM ontology_columns WHERE status = 'active')::int AS columns,
      (SELECT count(*) FROM ontology_terms)::int AS terms,
      (SELECT count(*) FROM ontology_terms WHERE status = 'certified')::int AS certified_terms,
      (SELECT count(*) FROM ontology_terms WHERE status = 'pending_review')::int AS pending_terms,
      (SELECT count(*) FROM ontology_sql_attributes)::int AS sql_attributes,
      (SELECT count(*) FROM ontology_sql_attributes WHERE status = 'certified')::int AS certified_sql_attributes,
      (SELECT count(*) FROM ontology_sql_attributes WHERE status = 'pending_review')::int AS pending_sql_attributes,
      (SELECT count(*) FROM ontology_joins)::int AS joins,
      (SELECT count(*) FROM ontology_joins WHERE status = 'certified')::int AS certified_joins,
      (SELECT count(*) FROM ontology_joins WHERE status = 'pending_review')::int AS pending_joins,
      (SELECT count(*) FROM ontology_search_docs)::int AS search_docs,
      (SELECT count(*) FROM ontology_queries)::int AS queries,
      (SELECT count(*) FROM ontology_compile_runs)::int AS compile_runs
  `);
  const row = counts.rows[0] ?? {};
  const totals: Record<string, number> = {};
  for (const [key, value] of Object.entries(row)) totals[key] = Number(value ?? 0);
  const pendingReview = totals.pending_terms + totals.pending_sql_attributes + totals.pending_joins;
  const runs = await pool.query<any>(
    `SELECT r.*, s.slug AS source_slug, s.name AS source_name
       FROM ontology_compile_runs r JOIN ontology_sources s ON s.id = r.source_id
      ORDER BY r.created_at DESC LIMIT 8`,
  );
  const queries = await pool.query<any>(
    `SELECT q.id, q.source_id, s.slug AS source_slug, q.agent_id, q.session_id, q.sql_text, q.sql_hash,
            q.terms, q.status, q.row_count, q.truncated, q.duration_ms, q.error, q.created_at
       FROM ontology_queries q JOIN ontology_sources s ON s.id = q.source_id
      ORDER BY q.created_at DESC LIMIT 8`,
  );
  return {
    schemaVersion: 8,
    sources: sources.map(sanitizePublicSource),
    totals,
    pendingReview,
    recentCompileRuns: runs.rows.map(mapCompileRun),
    recentQueries: queries.rows.map(mapQueryRow),
  };
}

export function mapQueryRow(row: any): Record<string, unknown> {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceSlug: row.source_slug ?? "",
    agentId: row.agent_id,
    sessionId: row.session_id ?? "",
    question: row.question ?? "",
    sql: row.sql_text,
    sqlHash: row.sql_hash,
    terms: Array.isArray(row.terms) ? row.terms : [],
    status: row.status,
    rowCount: row.row_count === null || row.row_count === undefined ? null : Number(row.row_count),
    truncated: Boolean(row.truncated),
    durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    error: row.error ?? null,
    createdAt: toIso(row.created_at),
  };
}

export function mapCompileRun(row: any): Record<string, unknown> {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceSlug: row.source_slug ?? undefined,
    trigger: row.trigger,
    status: row.status,
    entitiesTotal: Number(row.entities_total ?? 0),
    entitiesProcessed: Number(row.entities_processed ?? 0),
    candidatesCreated: Number(row.candidates_created ?? 0),
    model: row.model ?? "",
    agent: row.agent ?? "",
    attempts: Number(row.attempts ?? 0),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
    error: row.error ?? null,
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    createdAt: toIso(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// Entity / column helpers
// ---------------------------------------------------------------------------

export interface OntologyColumnView {
  id: string;
  entityId: string;
  entityName: string;
  columnName: string;
  ordinal: number;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  description: string;
  sensitivity: number;
  status: string;
  profile?: Record<string, unknown>;
  termIds?: string[];
}

export interface OntologyEntityView {
  id: string;
  sourceId: string;
  sourceSlug: string;
  schemaName: string;
  tableName: string;
  qualifiedName: string;
  entityType: string;
  primaryKeyColumns: string[];
  description: string;
  descriptionSource: string;
  rowEstimate: number | null;
  status: string;
  sensitivity: number | null;
  columns: OntologyColumnView[];
  terms?: Array<Record<string, unknown>>;
  joins?: Array<Record<string, unknown>>;
}

function mapColumnRow(row: any): OntologyColumnView {
  return {
    id: row.id,
    entityId: row.entity_id,
    entityName: row.entity_name ?? `${row.schema_name}.${row.table_name}`,
    columnName: row.column_name,
    ordinal: Number(row.ordinal),
    dataType: row.data_type,
    nullable: Boolean(row.nullable),
    isPrimaryKey: Boolean(row.is_primary_key),
    isForeignKey: Boolean(row.is_foreign_key),
    description: row.description ?? "",
    sensitivity: Number(row.sensitivity),
    status: row.status,
    ...(row.profile !== undefined ? { profile: row.profile ?? {} } : {}),
  };
}

export function suggestColumnSensitivity(columnName: string): number {
  const name = columnName.toLowerCase();
  if (/(password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|ssn|sin|social[_-]?insurance|credit[_-]?card|card[_-]?number|cvv|bank[_-]?account|routing[_-]?number|iban)/.test(name)) {
    return 4;
  }
  // Foreign-key / identifier columns are not personal data by themselves.
  if (name === "id" || name.endsWith("_id") || name.startsWith("id_")) return 2;
  if (/(email|e_mail|phone|mobile|address|street|zip|postal|birth|dob|passport|driver|licen[cs]e|ip[_-]?address|ip_addr|geo|latitude|longitude|lat|lon)/.test(name)) {
    return 3;
  }
  return 2;
}

export async function listOntologyEntities(
  pool: Queryable,
  input: { source?: string; query?: string; status?: string; limit?: number; offset?: number } = {},
): Promise<{ entities: Array<Record<string, unknown>>; total: number }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 200), 1), 500);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.source) {
    params.push(input.source);
    where.push(`(s.slug = $${params.length} OR s.id::text = $${params.length})`);
  }
  if (input.status && input.status !== "all") {
    params.push(input.status);
    where.push(`e.status = $${params.length}`);
  } else if (!input.status) {
    where.push("e.status IN ('active','stale')");
  }
  if (input.query?.trim()) {
    params.push(`%${input.query.trim()}%`);
    where.push(`(e.schema_name || '.' || e.table_name) ILIKE $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalResult = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ontology_entities e JOIN ontology_sources s ON s.id = e.source_id ${whereSql}`,
    params,
  );
  const rows = await pool.query<any>(
    `SELECT e.*, s.slug AS source_slug,
       (SELECT count(*) FROM ontology_columns c WHERE c.entity_id = e.id AND c.status = 'active')::int AS column_count,
       (SELECT count(DISTINCT tc.term_id) FROM ontology_term_columns tc JOIN ontology_columns c ON c.id = tc.column_id WHERE c.entity_id = e.id AND tc.status = 'certified')::int AS term_count
     FROM ontology_entities e JOIN ontology_sources s ON s.id = e.source_id
     ${whereSql}
     ORDER BY e.schema_name, e.table_name
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return {
    total: Number(totalResult.rows[0]?.count ?? 0),
    entities: rows.rows.map((row: any) => ({
      id: row.id,
      sourceId: row.source_id,
      sourceSlug: row.source_slug,
      schemaName: row.schema_name,
      tableName: row.table_name,
      qualifiedName: `${row.schema_name}.${row.table_name}`,
      entityType: row.entity_type,
      primaryKeyColumns: row.primary_key_columns ?? [],
      description: row.description ?? "",
      descriptionSource: row.description_source ?? "none",
      rowEstimate: row.row_estimate === null || row.row_estimate === undefined ? null : Number(row.row_estimate),
      status: row.status,
      sensitivity: row.sensitivity === null || row.sensitivity === undefined ? null : Number(row.sensitivity),
      columnCount: Number(row.column_count ?? 0),
      certifiedTermCount: Number(row.term_count ?? 0),
    })),
  };
}

async function resolveJoinsForEntities(pool: Queryable, entityIds: string[], includeDrafts: boolean): Promise<Array<Record<string, unknown>>> {
  if (entityIds.length === 0) return [];
  const statusSql = includeDrafts ? "" : "AND j.status = 'certified'";
  const rows = await pool.query<any>(
    `SELECT j.*, le.schema_name AS left_schema, le.table_name AS left_table,
            re.schema_name AS right_schema, re.table_name AS right_table
       FROM ontology_joins j
       JOIN ontology_entities le ON le.id = j.left_entity_id
       JOIN ontology_entities re ON re.id = j.right_entity_id
      WHERE (j.left_entity_id = ANY($1::uuid[]) OR j.right_entity_id = ANY($1::uuid[]))
        ${statusSql}
      ORDER BY j.is_default DESC, j.created_at`,
    [entityIds],
  );
  return rows.rows.map((row: any) => ({
    id: row.id,
    sourceId: row.source_id,
    leftEntityId: row.left_entity_id,
    leftEntity: `${row.left_schema}.${row.left_table}`,
    leftColumns: row.left_columns ?? [],
    rightEntityId: row.right_entity_id,
    rightEntity: `${row.right_schema}.${row.right_table}`,
    rightColumns: row.right_columns ?? [],
    joinType: row.join_type,
    origin: row.origin,
    description: row.description ?? "",
    confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
    validation: row.validation ?? {},
    isDefault: Boolean(row.is_default),
    status: row.status,
    certifiedAt: toIso(row.certified_at),
    certifiedBy: row.certified_by ?? null,
  }));
}

export async function getOntologyEntityDetail(
  pool: Queryable,
  access: Access,
  entityId: string,
  options: { includeDrafts?: boolean } = {},
): Promise<Record<string, unknown>> {
  const includeDrafts = Boolean(options.includeDrafts && access.isOwner);
  const result = await pool.query<any>(
    `SELECT e.*, s.slug AS source_slug, s.name AS source_name, s.scope_id AS source_scope_id, s.sensitivity AS source_sensitivity, s.status AS source_status
       FROM ontology_entities e JOIN ontology_sources s ON s.id = e.source_id
      WHERE e.id = $1`,
    [entityId],
  );
  const row = result.rows[0];
  if (!row) throw new BrainError("not_found", "Ontology entity not found.");
  const effectiveSensitivity = row.sensitivity === null || row.sensitivity === undefined ? Number(row.source_sensitivity) : Number(row.sensitivity);
  if (!access.isOwner) {
    if (row.status !== "active" || row.source_status !== "active") throw new BrainError("not_found", "Ontology entity not found.");
    if (!canReadItem(access, row.source_scope_id, effectiveSensitivity)) throw new BrainError("not_found", "Ontology entity not found.");
  }
  const colRows = await pool.query<any>(
    `SELECT c.*, e.schema_name, e.table_name, (e.schema_name || '.' || e.table_name) AS entity_name
       FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id
      WHERE c.entity_id = $1 AND c.status IN ('active','stale')
      ORDER BY c.ordinal`,
    [entityId],
  );
  const columns: OntologyColumnView[] = [];
  for (const col of colRows.rows) {
    if (!access.isOwner && Number(col.sensitivity) > (access.grants.find((g) => g.scope.id === row.source_scope_id)?.maxSensitivity ?? 0)) continue;
    if (!access.isOwner && !canReadItem(access, row.source_scope_id, Number(col.sensitivity))) continue;
    const mapped = await pool.query<any>(
      `SELECT tc.term_id, tc.role FROM ontology_term_columns tc
        WHERE tc.column_id = $1 AND tc.status = 'certified'`,
      [col.id],
    );
    const view = mapColumnRow(col);
    if (!includeDrafts) {
      delete view.profile;
    }
    view.termIds = mapped.rows.map((r: any) => r.term_id);
    columns.push(view);
  }
  const termRows = await pool.query<any>(
    `SELECT DISTINCT t.id, t.slug, t.name, t.kind, t.status, t.definition, t.version
       FROM ontology_term_columns tc
       JOIN ontology_terms t ON t.id = tc.term_id
       JOIN ontology_columns c ON c.id = tc.column_id
      WHERE c.entity_id = $1 AND tc.status IN ('pending_review','certified') ${includeDrafts ? "" : "AND tc.status = 'certified' AND t.status = 'certified'"}
      ORDER BY t.name`,
    [entityId],
  );
  const terms = termRows.rows.filter((t: any) => includeDrafts || t.status === "certified" || access.isOwner).map((t: any) => ({
    id: t.id,
    slug: t.slug,
    name: t.name,
    kind: t.kind,
    status: t.status,
    definition: t.definition,
    version: Number(t.version),
  }));
  const joins = await resolveJoinsForEntities(pool, [entityId], includeDrafts);
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceSlug: row.source_slug,
    sourceName: row.source_name,
    schemaName: row.schema_name,
    tableName: row.table_name,
    qualifiedName: `${row.schema_name}.${row.table_name}`,
    entityType: row.entity_type,
    primaryKeyColumns: row.primary_key_columns ?? [],
    description: row.description ?? "",
    descriptionSource: row.description_source ?? "none",
    rowEstimate: row.row_estimate === null || row.row_estimate === undefined ? null : Number(row.row_estimate),
    status: row.status,
    sensitivity: row.sensitivity === null || row.sensitivity === undefined ? null : Number(row.sensitivity),
    effectiveSensitivity,
    columns,
    terms,
    joins,
  };
}

// ---------------------------------------------------------------------------
// Term detail + search
// ---------------------------------------------------------------------------

export interface TermDetail {
  id: string;
  sourceId: string;
  sourceSlug: string;
  sourceName: string;
  slug: string;
  name: string;
  aliases: string[];
  kind: TermKind;
  definition: string;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  status: OntologyStatus;
  version: number;
  generationStatus: string;
  certifiedAt: string | null;
  certifiedBy: string | null;
  metadata: Record<string, unknown>;
  columns: Array<Record<string, unknown>>;
  sqlAttributes: Array<Record<string, unknown>>;
  joins: Array<Record<string, unknown>>;
  links: Array<Record<string, unknown>>;
  createdAt: string | null;
  updatedAt: string | null;
}

function mapSqlAttribute(row: any): Record<string, unknown> {
  return {
    id: row.id,
    termId: row.term_id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? "",
    sqlExpression: row.sql_expression,
    dialect: row.dialect,
    returnType: row.return_type ?? "",
    dependsOnTerms: row.depends_on_terms ?? [],
    dependsOnJoins: row.depends_on_joins ?? [],
    status: row.status,
    version: Number(row.version),
    certifiedAt: toIso(row.certified_at),
    certifiedBy: row.certified_by ?? null,
    metadata: row.metadata ?? {},
  };
}

export async function getOntologyTermDetail(
  pool: Queryable,
  access: Access,
  termId: string,
  options: { includeDrafts?: boolean } = {},
): Promise<TermDetail> {
  const includeDrafts = Boolean(options.includeDrafts && access.isOwner);
  const result = await pool.query<any>(
    `SELECT t.*, s.slug AS source_slug, s.name AS source_name, s.status AS source_status, sc.slug AS scope_slug
       FROM ontology_terms t
       JOIN ontology_sources s ON s.id = t.source_id
       JOIN scopes sc ON sc.id = t.scope_id
      WHERE t.id = $1`,
    [termId],
  );
  const row = result.rows[0];
  if (!row) throw new BrainError("not_found", "Ontology term not found.");
  if (!access.isOwner) {
    if (row.status !== "certified" || row.source_status !== "active") throw new BrainError("not_found", "Ontology term not found.");
    if (!canReadItem(access, row.scope_id, Number(row.sensitivity))) throw new BrainError("not_found", "Ontology term not found.");
  } else if (!includeDrafts && row.status !== "certified") {
    throw new BrainError("not_found", "Ontology term not found.");
  }
  const colStatusSql = includeDrafts ? "tc.status IN ('certified','pending_review','draft')" : "tc.status = 'certified'";
  const colRows = await pool.query<any>(
    `SELECT tc.id AS mapping_id, tc.term_id, tc.entity_id, tc.column_id, tc.role, tc.description AS mapping_description,
            tc.is_primary, tc.status AS mapping_status,
            e.schema_name, e.table_name, e.status AS entity_status, e.source_id AS entity_source_id,
            c.column_name, c.data_type, c.nullable, c.description AS column_description, c.sensitivity AS column_sensitivity, c.status AS column_status
       FROM ontology_term_columns tc
       JOIN ontology_entities e ON e.id = tc.entity_id
       JOIN ontology_columns c ON c.id = tc.column_id
      WHERE tc.term_id = $1 AND ${colStatusSql}
      ORDER BY tc.is_primary DESC, e.schema_name, e.table_name, c.ordinal`,
    [termId],
  );
  const columns: Array<Record<string, unknown>> = [];
  for (const col of colRows.rows) {
    if (!access.isOwner) {
      if (col.entity_status !== "active" || col.column_status !== "active") continue;
      if (!canReadItem(access, row.scope_id, Number(col.column_sensitivity)) && !canReadItem(access, row.scope_id, Number(row.sensitivity))) continue;
      const grant = access.grants.find((g) => g.scope.id === row.scope_id);
      if (grant && Number(col.column_sensitivity) > grant.maxSensitivity) continue;
    }
    columns.push({
      mappingId: col.mapping_id,
      entityId: col.entity_id,
      columnId: col.column_id,
      entity: `${col.schema_name}.${col.table_name}`,
      schemaName: col.schema_name,
      tableName: col.table_name,
      column: col.column_name,
      dataType: col.data_type,
      nullable: Boolean(col.nullable),
      role: col.role,
      description: col.mapping_description || col.column_description || "",
      isPrimary: Boolean(col.is_primary),
      status: col.mapping_status,
      sensitivity: Number(col.column_sensitivity),
    });
  }
  const sqlStatusSql = includeDrafts ? "status IN ('certified','pending_review','draft')" : "status = 'certified'";
  const sqlRows = await pool.query<any>(
    `SELECT * FROM ontology_sql_attributes WHERE term_id = $1 AND ${sqlStatusSql} ORDER BY name`,
    [termId],
  );
  const entityIds = [...new Set(colRows.rows.filter((c: any) => includeDrafts || (c.entity_status === "active" && c.mapping_status === "certified")).map((c: any) => c.entity_id))];
  const joins = await resolveJoinsForEntities(pool, entityIds, includeDrafts);
  const linkRows = await pool.query<any>(
    `SELECT l.id, l.ontology_kind, l.ontology_id, l.target_kind, l.target_id, l.relation, l.note, l.created_at,
            i.title AS item_title, i.status AS item_status, i.scope_id AS item_scope_id, i.sensitivity AS item_sensitivity,
            p.title AS page_title, p.status AS page_status, p.scope_id AS page_scope_id, p.sensitivity AS page_sensitivity
       FROM ontology_links l
       LEFT JOIN items i ON l.target_kind = 'item' AND i.id = l.target_id
       LEFT JOIN pages p ON l.target_kind = 'page' AND p.id = l.target_id
      WHERE l.ontology_kind = 'term' AND l.ontology_id = $1
      ORDER BY l.created_at`,
    [termId],
  );
  const links: Array<Record<string, unknown>> = [];
  for (const link of linkRows.rows) {
    const isItem = link.target_kind === "item";
    if (isItem && !link.item_title) continue;
    if (!isItem && !link.page_title) continue;
    if (!access.isOwner) {
      const scopeId = isItem ? link.item_scope_id : link.page_scope_id;
      const sensitivity = Number(isItem ? link.item_sensitivity : link.page_sensitivity);
      const status = isItem ? link.item_status : link.page_status;
      if (status !== "active" || !canReadItem(access, scopeId, sensitivity)) continue;
    }
    links.push({
      id: link.id,
      targetKind: link.target_kind,
      targetId: link.target_id,
      title: isItem ? link.item_title : link.page_title,
      relation: link.relation,
      note: link.note ?? "",
      createdAt: toIso(link.created_at),
    });
  }
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceSlug: row.source_slug,
    sourceName: row.source_name,
    slug: row.slug,
    name: row.name,
    aliases: row.aliases ?? [],
    kind: row.kind,
    definition: row.definition ?? "",
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    status: row.status,
    version: Number(row.version),
    generationStatus: row.generation_status ?? "manual",
    certifiedAt: toIso(row.certified_at),
    certifiedBy: row.certified_by ?? null,
    metadata: row.metadata ?? {},
    columns,
    sqlAttributes: sqlRows.rows.map(mapSqlAttribute),
    joins,
    links,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function resolveOntologyTerm(
  pool: Queryable,
  access: Access,
  ref: { id?: string; term?: string; source?: string },
  options: { includeDrafts?: boolean } = {},
): Promise<TermDetail> {
  let termId: string | null = null;
  if (ref.id && UUID_RE.test(ref.id)) {
    termId = ref.id;
  } else if (ref.term) {
    const key = ref.term.trim();
    const params: unknown[] = [key];
    let sql = `SELECT t.id FROM ontology_terms t JOIN ontology_sources s ON s.id = t.source_id
                WHERE (lower(t.slug) = lower($1) OR lower(t.name) = lower($1))`;
    if (ref.source) {
      params.push(ref.source.trim());
      sql += ` AND (s.slug = $2 OR s.id::text = $2)`;
    }
    const includeDrafts = Boolean(options.includeDrafts && access.isOwner);
    if (!includeDrafts) sql += ` AND t.status = 'certified' AND s.status = 'active'`;
    sql += " ORDER BY (t.slug = lower($1)) DESC LIMIT 2";
    const result = await pool.query<{ id: string }>(sql, params);
    if (result.rows.length === 0) throw new BrainError("not_found", `Certified ontology term not found: ${key}`);
    if (result.rows.length > 1) throw new BrainError("invalid", `Multiple ontology terms match "${key}"; pass source.`);
    termId = result.rows[0].id;
  }
  if (!termId) throw new BrainError("invalid", "Provide a term id or term slug/name.");
  return getOntologyTermDetail(pool, access, termId, options);
}

export async function describeOntologyObject(
  pool: Queryable,
  access: Access,
  ref: { id?: string; term?: string; source?: string },
  options: { includeDrafts?: boolean } = {},
): Promise<Record<string, unknown>> {
  const includeDrafts = Boolean(options.includeDrafts && access.isOwner);
  if (ref.term) {
    const detail = await resolveOntologyTerm(pool, access, ref, options);
    return { objectKind: "term", ...detail };
  }
  const id = String(ref.id ?? "").trim();
  if (!UUID_RE.test(id)) throw new BrainError("invalid", "id must be a UUID, or pass term.");
  // Try term first.
  try {
    const detail = await getOntologyTermDetail(pool, access, id, options);
    return { objectKind: "term", ...detail };
  } catch (error) {
    if (!(error instanceof BrainError) || error.code !== "not_found") throw error;
  }
  // SQL attribute -> return attribute with parent term summary.
  const attr = await pool.query<any>(`SELECT * FROM ontology_sql_attributes WHERE id = $1`, [id]);
  if (attr.rows[0]) {
    const a = attr.rows[0];
    if (!includeDrafts && a.status !== "certified") throw new BrainError("not_found", "Ontology SQL attribute not found.");
    const term = await getOntologyTermDetail(pool, access, a.term_id, options);
    return { objectKind: "sql_attribute", sqlAttribute: mapSqlAttribute(a), term };
  }
  // Entity.
  return { objectKind: "entity", entity: await getOntologyEntityDetail(pool, access, id, options) };
}

export interface OntologySearchHit {
  kind: string;
  score: number;
  id: string;
  termId?: string;
  slug?: string;
  name?: string;
  termKind?: string;
  definition?: string;
  aliases?: string[];
  version?: number;
  status?: string;
  sourceSlug?: string;
  sqlExpression?: string;
  description?: string;
  columns?: Array<Record<string, unknown>>;
  sqlAttributes?: Array<Record<string, unknown>>;
  joins?: Array<Record<string, unknown>>;
  links?: Array<Record<string, unknown>>;
  entity?: Record<string, unknown>;
  docKind: string;
  refId: string;
}

const TERM_KIND_SET = new Set<string>(TERM_KINDS);

export async function searchOntology(
  pool: Queryable,
  access: Access,
  input: { query?: string; source?: string; kinds?: string[]; limit?: number; includeDrafts?: boolean } = {},
): Promise<{ hits: OntologySearchHit[]; query: string; includeDrafts: boolean }> {
  const query = String(input.query ?? "").trim().slice(0, 300);
  const includeDrafts = Boolean(input.includeDrafts && access.isOwner);
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 8), 1), 20);
  const kinds = [...new Set((input.kinds ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
  let docKinds: string[] = [];
  let termKinds: string[] = [];
  if (kinds.length > 0) {
    if (kinds.includes("term") || kinds.some((k) => TERM_KIND_SET.has(k))) docKinds.push("term");
    if (kinds.includes("sql_attribute")) docKinds.push("sql_attribute");
    if (kinds.includes("entity")) docKinds.push("entity");
    if (kinds.includes("column")) docKinds.push("column");
    termKinds = kinds.filter((k) => TERM_KIND_SET.has(k));
    if (docKinds.length === 0) throw new BrainError("invalid", "Unknown ontology kinds filter.");
  } else {
    docKinds = ["term", "sql_attribute", "entity", "column"];
  }
  let embedding: number[] | null = null;
  if (query) {
    try {
      const config = loadConfig();
      if (await embeddingStateMatches(pool, "ontology_docs", config)) {
        embedding = await embedQuery(query, config, 5_000, {
          db: pool,
          telemetry: { feature: "ontology_search", operation: "embed_query", actor: access.agentId },
        });
      }
    } catch {
      embedding = null;
    }
  }
  const params: unknown[] = [query, embedding ? vectorLiteral(embedding) : null];
  const where: string[] = ["d.doc_kind = ANY($3::text[])"];
  params.push(docKinds);
  if (input.source?.trim()) {
    params.push(input.source.trim());
    where.push(`(s.slug = $${params.length} OR s.id::text = $${params.length})`);
  }
  if (termKinds.length > 0) {
    params.push(termKinds);
    where.push(`(d.doc_kind <> 'term' OR d.metadata->>'termKind' = ANY($${params.length}::text[]))`);
  }
  if (!includeDrafts) {
    where.push("d.status = 'certified'");
    where.push("s.status = 'active'");
  }
  if (!access.isOwner) {
    const arrays = readFilterArrays(access);
    params.push(arrays.scopeIds, arrays.maxSensitivities);
    where.push(`EXISTS (
      SELECT 1 FROM unnest($${params.length - 1}::uuid[], $${params.length}::smallint[]) AS g(scope_id, max_sens)
       WHERE g.scope_id = d.scope_id AND d.sensitivity <= g.max_sens
    )`);
  }
  params.push(limit);
  const limitParam = params.length;
  const scoreExpr = `
    (CASE WHEN $1 = '' THEN 0
          WHEN lower(d.title) = lower($1) THEN 2.0
          WHEN d.title ILIKE '%' || $1 || '%' THEN 0.8
          WHEN d.body ILIKE '%' || $1 || '%' THEN 0.3
          ELSE 0 END)
    + (CASE WHEN $1 = '' THEN 0 ELSE ts_rank_cd(d.tsv, websearch_to_tsquery('english', $1)) * 1.5 END)
    + (CASE WHEN $1 = '' THEN 0 ELSE similarity(d.title, $1) * 0.8 END)
    + (CASE WHEN $1 = '' THEN 0 ELSE similarity(left(d.body, 800), $1) * 0.25 END)
    + (CASE WHEN $1 <> '' AND $2::vector IS NOT NULL AND d.embedding IS NOT NULL
            THEN GREATEST(0, (1 - (d.embedding <=> $2::vector))) * 1.2 ELSE 0 END)
  `;
  const rows = await pool.query<any>(
    `SELECT d.doc_kind, d.ref_id, d.title, d.body, d.status, d.source_id, d.scope_id, d.sensitivity, d.metadata,
            s.slug AS source_slug, (${scoreExpr}) AS score
       FROM ontology_search_docs d JOIN ontology_sources s ON s.id = d.source_id
      WHERE ${where.join(" AND ")}
        AND (($1 = '') OR (${scoreExpr}) > 0.08 OR ($2::vector IS NOT NULL AND d.embedding IS NOT NULL AND (1 - (d.embedding <=> $2::vector)) > 0.28))
      ORDER BY score DESC, d.updated_at DESC, d.title
      LIMIT $${limitParam}`,
    params,
  );
  const hits: OntologySearchHit[] = [];
  for (const row of rows.rows) {
    const score = Math.round(Number(row.score ?? 0) * 1000) / 1000;
    if (row.doc_kind === "term") {
      try {
        const detail = await getOntologyTermDetail(pool, access, row.ref_id, { includeDrafts });
        hits.push({
          kind: "term",
          docKind: "term",
          refId: row.ref_id,
          score,
          id: detail.id,
          termId: detail.id,
          slug: detail.slug,
          name: detail.name,
          termKind: detail.kind,
          definition: detail.definition,
          aliases: detail.aliases,
          version: detail.version,
          status: detail.status,
          sourceSlug: detail.sourceSlug,
          columns: detail.columns,
          sqlAttributes: detail.sqlAttributes,
          joins: detail.joins,
          links: detail.links,
        });
      } catch {
        // stale index doc for deleted/inaccessible row
      }
    } else if (row.doc_kind === "sql_attribute") {
      const attr = await pool.query<any>(
        `SELECT a.*, t.slug AS term_slug, t.name AS term_name, t.scope_id, t.sensitivity, t.status AS term_status
           FROM ontology_sql_attributes a JOIN ontology_terms t ON t.id = a.term_id
          WHERE a.id = $1`,
        [row.ref_id],
      );
      const a = attr.rows[0];
      if (!a) continue;
      if (!includeDrafts && (a.status !== "certified" || a.term_status !== "certified")) continue;
      if (!access.isOwner && !canReadItem(access, a.scope_id, Number(a.sensitivity))) continue;
      let attrLinks: Array<Record<string, unknown>> | undefined;
      try {
        const termDetail = await getOntologyTermDetail(pool, access, a.term_id, { includeDrafts });
        attrLinks = termDetail.links;
      } catch {
        attrLinks = undefined;
      }
      hits.push({
        kind: "sql_attribute",
        docKind: "sql_attribute",
        refId: row.ref_id,
        score,
        id: a.id,
        termId: a.term_id,
        slug: a.slug,
        name: a.name,
        termKind: undefined,
        definition: a.description ?? "",
        description: a.description ?? "",
        sqlExpression: a.sql_expression,
        version: Number(a.version),
        status: a.status,
        sourceSlug: row.source_slug,
        ...(attrLinks ? { links: attrLinks } : {}),
      });
    } else if (row.doc_kind === "entity") {
      try {
        const detail = await getOntologyEntityDetail(pool, access, row.ref_id, { includeDrafts });
        hits.push({
          kind: "entity",
          docKind: "entity",
          refId: row.ref_id,
          score,
          id: detail.id as string,
          name: `${detail.schemaName}.${detail.tableName}`,
          definition: detail.description as string,
          status: detail.status as string,
          sourceSlug: detail.sourceSlug as string,
          entity: {
            id: detail.id,
            schemaName: detail.schemaName,
            tableName: detail.tableName,
            qualifiedName: detail.qualifiedName,
            entityType: detail.entityType,
            description: detail.description,
            primaryKeyColumns: detail.primaryKeyColumns,
            rowEstimate: detail.rowEstimate,
          },
        });
      } catch {
        // skip inaccessible
      }
    } else if (row.doc_kind === "column") {
      const col = await pool.query<any>(
        `SELECT c.*, e.id AS entity_id, e.schema_name, e.table_name, e.status AS entity_status, e.sensitivity AS entity_sensitivity,
                s.slug AS source_slug, s.scope_id AS source_scope_id, s.sensitivity AS source_sensitivity, s.status AS source_status
           FROM ontology_columns c
           JOIN ontology_entities e ON e.id = c.entity_id
           JOIN ontology_sources s ON s.id = e.source_id
          WHERE c.id = $1`,
        [row.ref_id],
      );
      const c = col.rows[0];
      if (!c) continue;
      if (!includeDrafts && (c.status !== "active" || c.entity_status !== "active" || c.source_status !== "active")) continue;
      if (!access.isOwner && !canReadItem(access, c.source_scope_id, Number(c.sensitivity))) continue;
      hits.push({
        kind: "column",
        docKind: "column",
        refId: row.ref_id,
        score,
        id: c.id,
        name: `${c.schema_name}.${c.table_name}.${c.column_name}`,
        description: c.description ?? "",
        definition: c.description ?? "",
        status: c.status,
        sourceSlug: c.source_slug,
        entity: {
          id: c.entity_id,
          schemaName: c.schema_name,
          tableName: c.table_name,
          column: c.column_name,
          dataType: c.data_type,
          sensitivity: Number(c.sensitivity),
        },
      });
    }
  }
  return { hits, query, includeDrafts };
}

// ---------------------------------------------------------------------------
// Search index maintenance
// ---------------------------------------------------------------------------

export async function rebuildOntologySearchDocs(
  pool: Pool,
  sourceId: string,
  options: { reembedAll?: boolean; config?: BrainConfig } = {},
): Promise<{ docs: number; embedded: number; embeddingError?: string }> {
  const sourceResult = await pool.query<any>("SELECT id, slug, scope_id, sensitivity FROM ontology_sources WHERE id = $1", [sourceId]);
  const source = sourceResult.rows[0];
  if (!source) return { docs: 0, embedded: 0 };
  const [terms, termCols, attrs, entities, columns] = await Promise.all([
    pool.query<any>("SELECT * FROM ontology_terms WHERE source_id = $1 ORDER BY name", [sourceId]),
    pool.query<any>(
      `SELECT tc.*, e.schema_name, e.table_name, c.column_name, c.data_type
         FROM ontology_term_columns tc
         JOIN ontology_entities e ON e.id = tc.entity_id
         JOIN ontology_columns c ON c.id = tc.column_id
         JOIN ontology_terms t ON t.id = tc.term_id
        WHERE t.source_id = $1
        ORDER BY tc.is_primary DESC, e.schema_name, e.table_name, c.ordinal`,
      [sourceId],
    ),
    pool.query<any>(
      `SELECT a.*, t.slug AS term_slug, t.name AS term_name, t.scope_id, t.sensitivity
         FROM ontology_sql_attributes a JOIN ontology_terms t ON t.id = a.term_id
        WHERE t.source_id = $1
        ORDER BY a.name`,
      [sourceId],
    ),
    pool.query<any>("SELECT * FROM ontology_entities WHERE source_id = $1 AND status IN ('active','stale') ORDER BY schema_name, table_name", [sourceId]),
    pool.query<any>(
      `SELECT c.*, e.schema_name, e.table_name, e.status AS entity_status, e.sensitivity AS entity_sensitivity, e.source_id
         FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id
        WHERE e.source_id = $1 AND c.status IN ('active','stale')
        ORDER BY e.schema_name, e.table_name, c.ordinal`,
      [sourceId],
    ),
  ]);
  const colsByTerm = new Map<string, any[]>();
  for (const tc of termCols.rows) {
    if (tc.status === "rejected" || tc.status === "deprecated") continue;
    const list = colsByTerm.get(tc.term_id) ?? [];
    list.push(tc);
    colsByTerm.set(tc.term_id, list);
  }
  const attrsByTerm = new Map<string, any[]>();
  for (const a of attrs.rows) {
    if (a.status === "rejected" || a.status === "deprecated") continue;
    const list = attrsByTerm.get(a.term_id) ?? [];
    list.push(a);
    attrsByTerm.set(a.term_id, list);
  }
  const docs: Array<{ docKind: string; refId: string; scopeId: string; sensitivity: number; status: string; title: string; body: string; metadata: Record<string, unknown> }> = [];
  for (const t of terms.rows) {
    if (t.status === "rejected" || t.status === "deprecated") continue;
    const cols = colsByTerm.get(t.id) ?? [];
    const sqls = attrsByTerm.get(t.id) ?? [];
    const parts = [
      t.definition ?? "",
      (t.aliases ?? []).length ? `Aliases: ${(t.aliases as string[]).join(", ")}` : "",
      cols.length ? `Columns: ${cols.map((c: any) => `${c.schema_name}.${c.table_name}.${c.column_name} (${c.role})${c.mapping_description || c.description ? ` - ${c.mapping_description || c.description}` : ""}`).join("; ")}` : "",
      sqls.length ? `Calculations: ${sqls.map((a: any) => `${a.name} = ${a.sql_expression}${a.description ? ` - ${a.description}` : ""}`).join("; ")}` : "",
    ].filter(Boolean);
    const maxColSens = cols.reduce((max: number, c: any) => Math.max(max, Number(c.sensitivity ?? 2)), Number(t.sensitivity ?? 2));
    docs.push({
      docKind: "term",
      refId: t.id,
      scopeId: t.scope_id,
      sensitivity: Math.max(Number(t.sensitivity), maxColSens, Number(source.sensitivity)),
      status: t.status,
      title: t.name,
      body: parts.join("\n").slice(0, 4000),
      metadata: { slug: t.slug, kind: t.kind, termKind: t.kind, aliases: t.aliases ?? [] },
    });
  }
  for (const t of terms.rows) {
    for (const a of attrsByTerm.get(t.id) ?? []) {
      docs.push({
        docKind: "sql_attribute",
        refId: a.id,
        scopeId: a.scope_id,
        sensitivity: Math.max(Number(a.sensitivity), Number(source.sensitivity)),
        status: a.status === "certified" && t.status === "certified" ? "certified" : a.status === "pending_review" || t.status === "pending_review" ? "pending_review" : a.status,
        title: `${a.term_name}: ${a.name}`,
        body: `${a.description ?? ""}\nSQL: ${a.sql_expression}`.trim(),
        metadata: { termId: a.term_id, termSlug: t.slug, slug: a.slug, aliases: [] },
      });
    }
  }
  for (const e of entities.rows) {
    const ecols = columns.rows.filter((c: any) => c.entity_id === e.id);
    docs.push({
      docKind: "entity",
      refId: e.id,
      scopeId: source.scope_id,
      sensitivity: Math.max(Number(e.sensitivity ?? source.sensitivity), Number(source.sensitivity)),
      status: "certified",
      title: `${e.schema_name}.${e.table_name}`,
      body: [e.description ?? "", ecols.map((c: any) => `${c.column_name} ${c.data_type}${c.description ? `: ${c.description}` : ""}`).join("; ")].filter(Boolean).join("\n").slice(0, 4000),
      metadata: { schema: e.schema_name, table: e.table_name, entityId: e.id, aliases: [] },
    });
  }
  for (const c of columns.rows) {
    docs.push({
      docKind: "column",
      refId: c.id,
      scopeId: source.scope_id,
      sensitivity: Math.max(Number(c.sensitivity), Number(source.sensitivity)),
      status: "certified",
      title: `${c.schema_name}.${c.table_name}.${c.column_name}`,
      body: [c.data_type, c.description ?? ""].filter(Boolean).join(" "),
      metadata: { entityId: c.entity_id, column: c.column_name, aliases: [] },
    });
  }
  const keep = new Set<string>();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (options.reembedAll) {
      await client.query("UPDATE ontology_search_docs SET embedding = NULL WHERE source_id = $1", [sourceId]);
    }
    for (const doc of docs) {
      // Only index rows that are certified or pending/draft for owner preview; rejected/deprecated stay out.
      if (doc.status === "rejected" || doc.status === "deprecated" || doc.status === "removed" || doc.status === "stale") continue;
      keep.add(`${doc.docKind}:${doc.refId}`);
      await client.query(
        `INSERT INTO ontology_search_docs (source_id, doc_kind, ref_id, scope_id, sensitivity, status, title, body, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (doc_kind, ref_id) DO UPDATE SET
           source_id = EXCLUDED.source_id, scope_id = EXCLUDED.scope_id, sensitivity = EXCLUDED.sensitivity,
           status = EXCLUDED.status, title = EXCLUDED.title, body = EXCLUDED.body, metadata = EXCLUDED.metadata,
           embedding = CASE
             WHEN ontology_search_docs.source_id = EXCLUDED.source_id
              AND ontology_search_docs.title = EXCLUDED.title
              AND ontology_search_docs.body = EXCLUDED.body
             THEN ontology_search_docs.embedding
             ELSE NULL
           END,
           updated_at = now()`,
        [sourceId, doc.docKind, doc.refId, doc.scopeId, doc.sensitivity, doc.status, doc.title.slice(0, 300), doc.body, JSON.stringify(doc.metadata)],
      );
    }
    const existing = await client.query<{ id: string; doc_kind: string; ref_id: string }>(
      "SELECT id, doc_kind, ref_id FROM ontology_search_docs WHERE source_id = $1",
      [sourceId],
    );
    const removeIds = existing.rows.filter((row) => !keep.has(`${row.doc_kind}:${row.ref_id}`)).map((row) => row.id);
    if (removeIds.length > 0) {
      await client.query("DELETE FROM ontology_search_docs WHERE id = ANY($1::uuid[])", [removeIds]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  // Best-effort embeddings using the active embedding provider.
  let embedded = 0;
  let embeddingError: string | undefined;
  try {
    const pending = await pool.query<{ id: string; title: string; body: string }>(
      "SELECT id, title, body FROM ontology_search_docs WHERE source_id = $1 AND embedding IS NULL ORDER BY updated_at",
      [sourceId],
    );
    const config = options.config ?? loadConfig();
    for (let i = 0; i < pending.rows.length; i += 16) {
      const batch = pending.rows.slice(i, i + 16);
      const inputs = batch.map((r) => `${r.title}\n${r.body}`.slice(0, 800));
      const vectors = await embedTexts(inputs, config, 15_000, {
        db: pool,
        telemetry: {
          feature: "embedding_ontology",
          operation: "embed_ontology_docs",
          metadata: { docs: inputs.length },
        },
      });
      for (let j = 0; j < batch.length; j++) {
        await pool.query("UPDATE ontology_search_docs SET embedding = $1::vector WHERE id = $2", [vectorLiteral(vectors[j]), batch[j].id]);
      }
      embedded += batch.length;
    }
    const remaining = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM ontology_search_docs WHERE source_id = $1 AND embedding IS NULL",
      [sourceId],
    );
    if (Number(remaining.rows[0]?.count ?? 0) === 0) {
      await maybeUpdateEmbeddingState(pool, "ontology_docs", config).catch(() => undefined);
    }
  } catch (error) {
    embeddingError = sanitizeSourceError(error);
  }
  const countResult = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM ontology_search_docs WHERE source_id = $1", [sourceId]);
  return { docs: Number(countResult.rows[0]?.count ?? 0), embedded, ...(embeddingError ? { embeddingError } : {}) };
}

/** Full re-embed of every ontology search doc, then mark ontology_docs state. */
export async function reembedOntologySearchDocs(
  pool: Pool,
  config: BrainConfig = loadConfig(),
): Promise<{ sources: number; docs: number; embedded: number; remaining: number; embeddingError?: string }> {
  const sources = await pool.query<{ id: string }>("SELECT id FROM ontology_sources ORDER BY slug");
  let docs = 0;
  let embedded = 0;
  const errors: string[] = [];
  for (const row of sources.rows) {
    try {
      const result = await rebuildOntologySearchDocs(pool, row.id, { reembedAll: true, config });
      docs += result.docs;
      embedded += result.embedded;
      if (result.embeddingError) errors.push(`${row.id}: ${result.embeddingError}`);
    } catch (error) {
      errors.push(sanitizeSourceError(error));
    }
  }
  const pending = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM ontology_search_docs WHERE embedding IS NULL",
  );
  const remaining = Number(pending.rows[0]?.count ?? 0);
  if (remaining === 0) {
    await setEmbeddingState(pool, "ontology_docs", config);
  }
  return {
    sources: sources.rows.length,
    docs,
    embedded,
    remaining,
    ...(errors.length ? { embeddingError: errors.join("; ") } : {}),
  };
}

// ---------------------------------------------------------------------------
// Glossary writes + certification
// ---------------------------------------------------------------------------

async function snapshotVersion(
  client: PoolClient,
  entityType: "term" | "sql_attribute" | "join" | "term_column",
  entityId: string,
  version: number,
  snapshot: Record<string, unknown>,
  actor: string,
): Promise<void> {
  await client.query(
    `INSERT INTO ontology_versions (entity_type, entity_id, version, snapshot, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (entity_type, entity_id, version) DO NOTHING`,
    [entityType, entityId, version, JSON.stringify(snapshot), actor],
  );
}

export interface TermColumnInput {
  entityId?: string;
  columnId?: string;
  column?: string;
  role?: string;
  description?: string;
  isPrimary?: boolean;
}

export interface SaveTermInput {
  id?: string;
  sourceId?: string;
  source?: string;
  slug?: string;
  name: string;
  aliases?: string[];
  kind?: string;
  definition?: string;
  scopeSlug?: string;
  sensitivity?: number;
  columns?: TermColumnInput[];
  generationStatus?: string;
}

async function resolveColumnRef(pool: Queryable, columnId: string | undefined, columnRef: string | undefined): Promise<{ columnId: string; entityId: string }> {
  if (columnId && UUID_RE.test(columnId)) {
    const res = await pool.query<{ id: string; entity_id: string }>("SELECT id, entity_id FROM ontology_columns WHERE id = $1", [columnId]);
    if (!res.rows[0]) throw new BrainError("invalid", `Column not found: ${columnId}`);
    return { columnId: res.rows[0].id, entityId: res.rows[0].entity_id };
  }
  if (columnRef) {
    const parts = columnRef.split(".").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const res = await pool.query<{ id: string; entity_id: string }>(
        `SELECT c.id, c.entity_id FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id
          WHERE e.table_name = $1 AND c.column_name = $2 ORDER BY e.created_at LIMIT 1`,
        [parts[0], parts[1]],
      );
      if (res.rows[0]) return { columnId: res.rows[0].id, entityId: res.rows[0].entity_id };
    } else if (parts.length === 3) {
      const res = await pool.query<{ id: string; entity_id: string }>(
        `SELECT c.id, c.entity_id FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id
          WHERE e.schema_name = $1 AND e.table_name = $2 AND c.column_name = $3`,
        [parts[0], parts[1], parts[2]],
      );
      if (res.rows[0]) return { columnId: res.rows[0].id, entityId: res.rows[0].entity_id };
    }
  }
  throw new BrainError("invalid", `Invalid column reference: ${columnRef ?? columnId ?? ""}`);
}

export async function saveOntologyTerm(pool: Pool, input: SaveTermInput, actor = "owner"): Promise<TermDetail> {
  const name = requireText(input.name, "name", 160);
  const kind = (input.kind ? String(input.kind).trim().toLowerCase() : "entity") as TermKind;
  if (!TERM_KINDS.includes(kind)) throw new BrainError("invalid", `Invalid term kind: ${kind}`);
  const aliases = normalizeAliases(input.aliases ?? []);
  const definition = optionalText(input.definition, "definition", 4000) ?? "";
  const sensitivityInput = input.sensitivity === undefined ? undefined : requireSensitivity(input.sensitivity);
  const generationStatus = ["manual", "llm", "fallback"].includes(String(input.generationStatus))
    ? String(input.generationStatus)
    : "manual";
  let source: OntologySourceView;
  let existing: any = null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (input.id && UUID_RE.test(input.id)) {
      const cur = await client.query<any>(`SELECT * FROM ontology_terms WHERE id = $1 FOR UPDATE`, [input.id]);
      existing = cur.rows[0];
      if (!existing) throw new BrainError("not_found", "Ontology term not found.");
      if (input.sourceId || input.source) {
        // keep original source when editing; cross-source moves are not supported
      }
      source = await loadOntologySource(client, existing.source_id);
    } else {
      if (!input.sourceId && !input.source) throw new BrainError("invalid", "sourceId or source is required.");
      source = await loadOntologySource(client, String(input.sourceId || input.source));
    }
    const slug = slugify(String(input.slug || (existing ? existing.slug : input.name)));
    if (!slug) throw new BrainError("invalid", "slug is required.");
    let scopeId = existing ? existing.scope_id : source.scopeId;
    if (input.scopeSlug) {
      const sc = await client.query<{ id: string }>("SELECT id FROM scopes WHERE slug = $1", [input.scopeSlug.trim()]);
      if (!sc.rows[0]) throw new BrainError("invalid", `Unknown scope: ${input.scopeSlug}`);
      scopeId = sc.rows[0].id;
    }
    const sensitivity = sensitivityInput ?? (existing ? Number(existing.sensitivity) : source.sensitivity);
    // Resolve columns before writing.
    let mappings: Array<{ columnId: string; entityId: string; role: ColumnRole; description: string; isPrimary: boolean }> | undefined;
    if (input.columns !== undefined) {
      mappings = [];
      const seen = new Set<string>();
      for (const entry of input.columns ?? []) {
        const resolved = await resolveColumnRef(client, entry.columnId, entry.column);
        if (seen.has(resolved.columnId)) continue;
        seen.add(resolved.columnId);
        const role = (entry.role ? String(entry.role).trim().toLowerCase() : "attribute") as ColumnRole;
        if (!COLUMN_ROLES.includes(role)) throw new BrainError("invalid", `Invalid column role: ${role}`);
        mappings.push({
          columnId: resolved.columnId,
          entityId: resolved.entityId,
          role,
          description: optionalText(entry.description, "columns.description", 1000) ?? "",
          isPrimary: Boolean(entry.isPrimary),
        });
      }
    }
    let termId = existing?.id as string | undefined;
    if (existing) {
      if (existing.status === "certified") {
        const oldCols = await client.query("SELECT term_id, entity_id, column_id, role, description, is_primary, status FROM ontology_term_columns WHERE term_id = $1 ORDER BY created_at", [existing.id]);
        await snapshotVersion(client, "term", existing.id, Number(existing.version), { term: existing, columns: oldCols.rows }, actor);
      }
      const nextStatus = existing.status === "certified" ? "pending_review" : existing.status === "deprecated" ? "pending_review" : existing.status === "rejected" ? "pending_review" : "pending_review";
      const nextVersion = existing.status === "certified" ? Number(existing.version) + 1 : Number(existing.version);
      const dup = await client.query<{ id: string }>("SELECT id FROM ontology_terms WHERE source_id = $1 AND slug = $2 AND id <> $3", [source.id, slug, existing.id]);
      if (dup.rows[0]) throw new BrainError("conflict", `Term slug already exists in ${source.slug}: ${slug}`);
      await client.query(
        `UPDATE ontology_terms SET slug = $1, name = $2, aliases = $3::text[], kind = $4, definition = $5,
                scope_id = $6, sensitivity = $7, status = $8, version = $9, generation_status = $10, updated_at = now()
          WHERE id = $11`,
        [slug, name, aliases, kind, definition, scopeId, sensitivity, nextStatus, nextVersion, generationStatus, existing.id],
      );
    } else {
      const dup = await client.query<{ id: string }>("SELECT id FROM ontology_terms WHERE source_id = $1 AND slug = $2", [source.id, slug]);
      if (dup.rows[0]) throw new BrainError("conflict", `Term slug already exists in ${source.slug}: ${slug}`);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO ontology_terms (source_id, slug, name, aliases, kind, definition, scope_id, sensitivity, status, version, generation_status)
         VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, 'pending_review', 1, $9) RETURNING id`,
        [source.id, slug, name, aliases, kind, definition, scopeId, sensitivity, generationStatus],
      );
      termId = inserted.rows[0].id;
    }
    if (mappings !== undefined && termId) {
      await client.query("DELETE FROM ontology_term_columns WHERE term_id = $1", [termId]);
      for (const m of mappings) {
        await client.query(
          `INSERT INTO ontology_term_columns (term_id, entity_id, column_id, role, description, is_primary, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'pending_review')`,
          [termId, m.entityId, m.columnId, m.role, m.description, m.isPrimary],
        );
      }
    }
    await client.query("COMMIT");
    if (!termId) throw new BrainError("db", "Unable to save ontology term.");
    await recordAudit(pool, {
      agentId: actor,
      action: "ontology.term.save",
      scopeSlug: source.scopeSlug,
      detail: { termId, sourceId: source.id, slug, name, kind },
    });
    await rebuildOntologySearchDocs(pool, source.id);
    return getOntologyTermDetail(pool, await ownerAccessFor(pool), termId, { includeDrafts: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof BrainError) throw error;
    throw error;
  } finally {
    client.release();
  }
}

async function ownerAccessFor(pool: Queryable): Promise<Access> {
  const scopes = await pool.query<any>("SELECT id, slug, name, description, default_sensitivity, exportable FROM scopes ORDER BY slug");
  return {
    agentId: "owner",
    isOwner: true,
    grants: scopes.rows.map((row: any) => ({
      scope: {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        defaultSensitivity: Number(row.default_sensitivity),
        exportable: Boolean(row.exportable),
      },
      canRead: true,
      canWrite: true,
      requireReview: false,
      maxSensitivity: 4,
    })),
  };
}

export async function getOntologyTermDetailOwner(pool: Pool, termId: string): Promise<TermDetail> {
  return getOntologyTermDetail(pool, await ownerAccessFor(pool), termId, { includeDrafts: true });
}

export async function reviewOntologyTerm(pool: Pool, termId: string, action: "certify" | "reject" | "deprecate", actor = "owner", reason = ""): Promise<TermDetail> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cur = await client.query<any>("SELECT * FROM ontology_terms WHERE id = $1 FOR UPDATE", [termId]);
    const row = cur.rows[0];
    if (!row) throw new BrainError("not_found", "Ontology term not found.");
    const source = await loadOntologySource(client, row.source_id);
    if (action === "certify") {
      await client.query("UPDATE ontology_terms SET status = 'certified', certified_at = now(), certified_by = $1, updated_at = now() WHERE id = $2", [actor, termId]);
      await client.query(
        `UPDATE ontology_term_columns SET status = 'certified', certified_at = now(), certified_by = $1, updated_at = now()
          WHERE term_id = $2 AND status IN ('pending_review','draft')`,
        [actor, termId],
      );
    } else if (action === "reject") {
      await client.query("UPDATE ontology_terms SET status = 'rejected', updated_at = now() WHERE id = $1", [termId]);
    } else if (action === "deprecate") {
      if (row.status === "certified") {
        const oldCols = await client.query("SELECT term_id, entity_id, column_id, role, description, is_primary, status FROM ontology_term_columns WHERE term_id = $1 ORDER BY created_at", [termId]);
        await snapshotVersion(client, "term", termId, Number(row.version), { term: row, columns: oldCols.rows }, actor);
      }
      await client.query("UPDATE ontology_terms SET status = 'deprecated', updated_at = now() WHERE id = $1", [termId]);
    } else {
      throw new BrainError("invalid", "Unknown review action.");
    }
    await client.query("COMMIT");
    await recordAudit(pool, {
      agentId: actor,
      action: `ontology.term.${action}`,
      scopeSlug: source.scopeSlug,
      detail: { termId, slug: row.slug, version: Number(row.version), ...(reason ? { reason: reason.slice(0, 300) } : {}) },
    });
    await cancelActiveRevisionRequestsForTarget(pool, "ontology_term", termId, `owner ${action} term`);
    await rebuildOntologySearchDocs(pool, source.id);
    return getOntologyTermDetail(pool, await ownerAccessFor(pool), termId, { includeDrafts: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function validateSqlExpression(expression: string): void {
  const expr = String(expression ?? "").trim();
  if (!expr) throw new BrainError("invalid", "sqlExpression is required.");
  if (expr.length > 2000) throw new BrainError("invalid", "sqlExpression is too long (max 2000 chars).");
  if (/;/.test(expr)) throw new BrainError("invalid", "sqlExpression must be a single expression (no semicolons).");
  let ast: any;
  try {
    ast = parseSql(`SELECT ${expr}`);
  } catch (error: any) {
    throw new BrainError("invalid", `Invalid SQL expression: ${String(error?.message ?? error).split("\n")[0]}`);
  }
  if (!Array.isArray(ast) || ast.length !== 1) throw new BrainError("invalid", "sqlExpression must be one SELECT expression.");
  const stmt = ast[0];
  if (stmtsContainsForbidden(stmt)) throw new BrainError("invalid", "sqlExpression contains a disallowed construct.");
  if (stmt.type !== "select" || (stmt.from && stmt.from.length > 0)) {
    throw new BrainError("invalid", "sqlExpression must be a single expression over the term's mapped columns, without FROM.");
  }
}

function stmtsContainsForbidden(node: any): boolean {
  const forbidden = new Set([
    "insert", "update", "delete", "create table", "create view", "alter table", "drop table", "truncate",
    "copy", "do", "set", "transaction", "prepare", "execute", "deallocate", "explain", "vacuum",
    "notify", "listen", "unlisten", "grant", "revoke",
  ]);
  let found = false;
  const walk = (value: any) => {
    if (found || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value.type === "string" && forbidden.has(value.type.toLowerCase())) {
      found = true;
      return;
    }
    for (const v of Object.values(value)) walk(v);
  };
  walk(node);
  return found;
}

export interface SaveSqlAttributeInput {
  id?: string;
  termId: string;
  name: string;
  slug?: string;
  description?: string;
  sqlExpression: string;
  returnType?: string;
  dependsOnTerms?: string[];
  dependsOnJoins?: string[];
  certified?: boolean;
}

export async function saveOntologySqlAttribute(pool: Pool, input: SaveSqlAttributeInput, actor = "owner"): Promise<Record<string, unknown>> {
  const name = requireText(input.name, "name", 160);
  const expression = String(input.sqlExpression ?? "").trim();
  validateSqlExpression(expression);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let termId = String(input.termId ?? "").trim();
    let existing: any = null;
    let termRow: any;
    if (input.id && UUID_RE.test(input.id)) {
      const cur = await client.query<any>("SELECT * FROM ontology_sql_attributes WHERE id = $1 FOR UPDATE", [input.id]);
      existing = cur.rows[0];
      if (!existing) throw new BrainError("not_found", "Ontology SQL attribute not found.");
      termId = existing.term_id;
      termRow = (await client.query<any>("SELECT * FROM ontology_terms WHERE id = $1", [termId])).rows[0];
    } else {
      termRow = (await client.query<any>("SELECT * FROM ontology_terms WHERE id = $1", [termId])).rows[0];
      if (!termRow) throw new BrainError("not_found", "Ontology term not found.");
    }
    if (!termRow) throw new BrainError("not_found", "Ontology term not found.");
    const source = await loadOntologySource(client, termRow.source_id);
    const slug = slugify(String(input.slug || (existing ? existing.slug : name)));
    if (!slug) throw new BrainError("invalid", "slug is required.");
    const description = optionalText(input.description, "description", 2000) ?? "";
    const returnType = optionalText(input.returnType, "returnType", 80) ?? "";
    const dependsTerms = Array.isArray(input.dependsOnTerms) ? input.dependsOnTerms.filter((v) => UUID_RE.test(String(v))) : existing?.depends_on_terms ?? [];
    const dependsJoins = Array.isArray(input.dependsOnJoins) ? input.dependsOnJoins.filter((v) => UUID_RE.test(String(v))) : existing?.depends_on_joins ?? [];
    let attrId: string;
    if (existing) {
      if (existing.status === "certified") {
        await snapshotVersion(client, "sql_attribute", existing.id, Number(existing.version), existing, actor);
      }
      const nextStatus = existing.status === "certified" ? "pending_review" : "pending_review";
      const nextVersion = existing.status === "certified" ? Number(existing.version) + 1 : Number(existing.version);
      const dup = await client.query<{ id: string }>("SELECT id FROM ontology_sql_attributes WHERE term_id = $1 AND slug = $2 AND id <> $3", [termId, slug, existing.id]);
      if (dup.rows[0]) throw new BrainError("conflict", `SQL attribute slug already exists for this term: ${slug}`);
      await client.query(
        `UPDATE ontology_sql_attributes SET name = $1, slug = $2, description = $3, sql_expression = $4, return_type = $5,
                depends_on_terms = $6::uuid[], depends_on_joins = $7::uuid[], status = $8, version = $9, updated_at = now()
          WHERE id = $10`,
        [name, slug, description, expression, returnType, dependsTerms, dependsJoins, nextStatus, nextVersion, existing.id],
      );
      attrId = existing.id;
    } else {
      const dup = await client.query<{ id: string }>("SELECT id FROM ontology_sql_attributes WHERE term_id = $1 AND slug = $2", [termId, slug]);
      if (dup.rows[0]) throw new BrainError("conflict", `SQL attribute slug already exists for this term: ${slug}`);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO ontology_sql_attributes (term_id, name, slug, description, sql_expression, return_type, depends_on_terms, depends_on_joins, status, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8::uuid[], 'pending_review', 1) RETURNING id`,
        [termId, name, slug, description, expression, returnType, dependsTerms, dependsJoins],
      );
      attrId = inserted.rows[0].id;
    }
    await client.query("COMMIT");
    await recordAudit(pool, {
      agentId: actor,
      action: "ontology.sql_attribute.save",
      scopeSlug: source.scopeSlug,
      detail: { sqlAttributeId: attrId, termId, slug, name },
    });
    await rebuildOntologySearchDocs(pool, source.id);
    const row = (await pool.query<any>("SELECT * FROM ontology_sql_attributes WHERE id = $1", [attrId])).rows[0];
    return mapSqlAttribute(row);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function reviewOntologySqlAttribute(
  pool: Pool,
  id: string,
  action: "certify" | "reject" | "deprecate",
  actor = "owner",
): Promise<Record<string, unknown>> {
  const cur = await pool.query<any>("SELECT * FROM ontology_sql_attributes WHERE id = $1", [id]);
  const row = cur.rows[0];
  if (!row) throw new BrainError("not_found", "Ontology SQL attribute not found.");
  const term = await pool.query<any>("SELECT * FROM ontology_terms WHERE id = $1", [row.term_id]);
  const source = await loadOntologySource(pool, term.rows[0].source_id);
  if (action === "certify") {
    if (term.rows[0].status !== "certified") throw new BrainError("conflict", "Certify the parent term before certifying its SQL attribute.");
    await pool.query("UPDATE ontology_sql_attributes SET status = 'certified', certified_at = now(), certified_by = $1, updated_at = now() WHERE id = $2", [actor, id]);
  } else if (action === "reject") {
    await pool.query("UPDATE ontology_sql_attributes SET status = 'rejected', updated_at = now() WHERE id = $1", [id]);
  } else {
    await pool.query("UPDATE ontology_sql_attributes SET status = 'deprecated', updated_at = now() WHERE id = $1", [id]);
  }
  await recordAudit(pool, {
    agentId: actor,
    action: `ontology.sql_attribute.${action}`,
    scopeSlug: source.scopeSlug,
    detail: { sqlAttributeId: id, termId: row.term_id, slug: row.slug },
  });
  await cancelActiveRevisionRequestsForTarget(pool, "ontology_sql_attribute", id, `owner ${action} SQL attribute`);
  await rebuildOntologySearchDocs(pool, source.id);
  const updated = await pool.query<any>("SELECT * FROM ontology_sql_attributes WHERE id = $1", [id]);
  return mapSqlAttribute(updated.rows[0]);
}

export async function listOntologyTerms(
  pool: Queryable,
  input: { source?: string; status?: string; kind?: string; query?: string; limit?: number; offset?: number } = {},
): Promise<{ terms: Array<Record<string, unknown>>; total: number }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 100), 1), 300);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.source) {
    params.push(input.source);
    where.push(`(s.slug = $${params.length} OR s.id::text = $${params.length})`);
  }
  if (input.status && input.status !== "all") {
    params.push(input.status);
    where.push(`t.status = $${params.length}`);
  }
  if (input.kind && input.kind !== "all") {
    params.push(input.kind);
    where.push(`t.kind = $${params.length}`);
  }
  if (input.query?.trim()) {
    params.push(`%${input.query.trim()}%`);
    where.push(`(t.name ILIKE $${params.length} OR t.slug ILIKE $${params.length} OR t.definition ILIKE $${params.length} OR array_to_string(t.aliases, ' ') ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ontology_terms t JOIN ontology_sources s ON s.id = t.source_id ${whereSql}`,
    params,
  );
  const rows = await pool.query<any>(
    `SELECT t.*, s.slug AS source_slug, s.name AS source_name, sc.slug AS scope_slug,
       (SELECT count(*) FROM ontology_term_columns tc WHERE tc.term_id = t.id)::int AS column_count,
       (SELECT count(*) FROM ontology_sql_attributes a WHERE a.term_id = t.id)::int AS sql_count,
       (SELECT count(*) FROM ontology_sql_attributes a WHERE a.term_id = t.id AND a.status = 'certified')::int AS certified_sql_count
     FROM ontology_terms t
     JOIN ontology_sources s ON s.id = t.source_id
     JOIN scopes sc ON sc.id = t.scope_id
     ${whereSql}
     ORDER BY (t.status = 'pending_review') DESC, t.updated_at DESC, t.name
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return {
    total: Number(total.rows[0]?.count ?? 0),
    terms: rows.rows.map((row: any) => ({
      id: row.id,
      sourceId: row.source_id,
      sourceSlug: row.source_slug,
      sourceName: row.source_name,
      slug: row.slug,
      name: row.name,
      aliases: row.aliases ?? [],
      kind: row.kind,
      definition: row.definition ?? "",
      scopeId: row.scope_id,
      scopeSlug: row.scope_slug,
      sensitivity: Number(row.sensitivity),
      status: row.status,
      version: Number(row.version),
      generationStatus: row.generation_status ?? "manual",
      certifiedAt: toIso(row.certified_at),
      certifiedBy: row.certified_by ?? null,
      columnCount: Number(row.column_count ?? 0),
      sqlAttributeCount: Number(row.sql_count ?? 0),
      certifiedSqlAttributeCount: Number(row.certified_sql_count ?? 0),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    })),
  };
}

export async function listOntologyJoins(
  pool: Queryable,
  input: { source?: string; status?: string; limit?: number; offset?: number } = {},
): Promise<{ joins: Array<Record<string, unknown>>; total: number }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 150), 1), 500);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.source) {
    params.push(input.source);
    where.push(`(s.slug = $${params.length} OR s.id = $${params.length})`);
  }
  if (input.status && input.status !== "all") {
    params.push(input.status);
    where.push(`j.status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ontology_joins j JOIN ontology_sources s ON s.id = j.source_id ${whereSql}`,
    params,
  );
  const rows = await pool.query<any>(
    `SELECT j.*, s.slug AS source_slug, le.schema_name AS left_schema, le.table_name AS left_table,
            re.schema_name AS right_schema, re.table_name AS right_table
       FROM ontology_joins j
       JOIN ontology_sources s ON s.id = j.source_id
       JOIN ontology_entities le ON le.id = j.left_entity_id
       JOIN ontology_entities re ON re.id = j.right_entity_id
       ${whereSql}
      ORDER BY (j.status = 'pending_review') DESC, s.slug, le.table_name, re.table_name
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return {
    total: Number(total.rows[0]?.count ?? 0),
    joins: rows.rows.map((row: any) => ({
      id: row.id,
      sourceId: row.source_id,
      sourceSlug: row.source_slug,
      leftEntityId: row.left_entity_id,
      leftEntity: `${row.left_schema}.${row.left_table}`,
      leftColumns: row.left_columns ?? [],
      rightEntityId: row.right_entity_id,
      rightEntity: `${row.right_schema}.${row.right_table}`,
      rightColumns: row.right_columns ?? [],
      joinType: row.join_type,
      origin: row.origin,
      description: row.description ?? "",
      confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
      validation: row.validation ?? {},
      isDefault: Boolean(row.is_default),
      status: row.status,
      certifiedAt: toIso(row.certified_at),
      certifiedBy: row.certified_by ?? null,
    })),
  };
}

export async function saveOntologyJoin(
  pool: Pool,
  input: {
    id?: string;
    sourceId?: string;
    source?: string;
    leftEntityId: string;
    leftColumns: string[];
    rightEntityId: string;
    rightColumns: string[];
    joinType?: string;
    description?: string;
    isDefault?: boolean;
  },
  actor = "owner",
): Promise<Record<string, unknown>> {
  const leftCols = Array.isArray(input.leftColumns) ? input.leftColumns.map(String).filter(Boolean) : [];
  const rightCols = Array.isArray(input.rightColumns) ? input.rightColumns.map(String).filter(Boolean) : [];
  if (leftCols.length === 0 || leftCols.length !== rightCols.length) throw new BrainError("invalid", "leftColumns and rightColumns must be non-empty arrays of equal length.");
  const joinType = String(input.joinType || "many_to_one").trim();
  if (!["one_to_one", "one_to_many", "many_to_one", "many_to_many"].includes(joinType)) throw new BrainError("invalid", "Invalid joinType.");
  const left = await pool.query<any>(
    `SELECT e.id, e.source_id, e.schema_name, e.table_name, s.scope_id, s.sensitivity FROM ontology_entities e JOIN ontology_sources s ON s.id = e.source_id WHERE e.id = $1`,
    [input.leftEntityId],
  );
  const right = await pool.query<any>(
    `SELECT e.id, e.source_id, e.schema_name, e.table_name FROM ontology_entities e WHERE e.id = $1`,
    [input.rightEntityId],
  );
  if (!left.rows[0] || !right.rows[0]) throw new BrainError("invalid", "Entity not found.");
  if (left.rows[0].source_id !== right.rows[0].source_id) throw new BrainError("invalid", "Join entities must belong to the same source.");
  const sourceId = left.rows[0].source_id as string;
  // Validate referenced columns exist on their entities.
  const leftCheck = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM ontology_columns WHERE entity_id = $1 AND column_name = ANY($2::text[])",
    [input.leftEntityId, leftCols],
  );
  const rightCheck = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM ontology_columns WHERE entity_id = $1 AND column_name = ANY($2::text[])",
    [input.rightEntityId, rightCols],
  );
  if (Number(leftCheck.rows[0]?.count ?? 0) !== leftCols.length || Number(rightCheck.rows[0]?.count ?? 0) !== rightCols.length) {
    throw new BrainError("invalid", "Join references unknown columns.");
  }
  const id = input.id && UUID_RE.test(input.id) ? input.id : null;
  if (id) {
    const cur = await pool.query<any>("SELECT * FROM ontology_joins WHERE id = $1", [id]);
    if (!cur.rows[0]) throw new BrainError("not_found", "Ontology join not found.");
    await pool.query(
      `UPDATE ontology_joins SET left_entity_id = $1, left_columns = $2::text[], right_entity_id = $3, right_columns = $4::text[],
              join_type = $5, description = $6, is_default = $7, status = 'pending_review', updated_at = now() WHERE id = $8`,
      [input.leftEntityId, leftCols, input.rightEntityId, rightCols, joinType, optionalText(input.description, "description", 1000) ?? "", Boolean(input.isDefault), id],
    );
  } else {
    await pool.query(
      `INSERT INTO ontology_joins (source_id, left_entity_id, left_columns, right_entity_id, right_columns, join_type, origin, description, is_default, status)
       VALUES ($1, $2, $3::text[], $4, $5::text[], $6, 'inferred_owner', $7, $8, 'pending_review')`,
      [sourceId, input.leftEntityId, leftCols, input.rightEntityId, rightCols, joinType, optionalText(input.description, "description", 1000) ?? "", Boolean(input.isDefault)],
    );
  }
  const source = await loadOntologySource(pool, sourceId);
  await recordAudit(pool, { agentId: actor, action: "ontology.join.save", scopeSlug: source.scopeSlug, detail: { sourceId, leftEntityId: input.leftEntityId, rightEntityId: input.rightEntityId } });
  await rebuildOntologySearchDocs(pool, sourceId);
  const saved = await pool.query<any>("SELECT * FROM ontology_joins WHERE source_id = $1 AND left_entity_id = $2 AND right_entity_id = $3 ORDER BY created_at DESC LIMIT 1", [sourceId, input.leftEntityId, input.rightEntityId]);
  return saved.rows[0] ?? {};
}

export async function reviewOntologyJoin(pool: Pool, id: string, action: "certify" | "reject" | "deprecate", actor = "owner"): Promise<Record<string, unknown>> {
  const cur = await pool.query<any>("SELECT * FROM ontology_joins WHERE id = $1", [id]);
  const row = cur.rows[0];
  if (!row) throw new BrainError("not_found", "Ontology join not found.");
  const source = await loadOntologySource(pool, row.source_id);
  if (action === "certify") {
    await pool.query("UPDATE ontology_joins SET status = 'certified', certified_at = now(), certified_by = $1, updated_at = now() WHERE id = $2", [actor, id]);
  } else if (action === "reject") {
    await pool.query("UPDATE ontology_joins SET status = 'rejected', updated_at = now() WHERE id = $1", [id]);
  } else {
    await pool.query("UPDATE ontology_joins SET status = 'deprecated', updated_at = now() WHERE id = $1", [id]);
  }
  await recordAudit(pool, { agentId: actor, action: `ontology.join.${action}`, scopeSlug: source.scopeSlug, detail: { joinId: id } });
  await cancelActiveRevisionRequestsForTarget(pool, "ontology_join", id, `owner ${action} join`);
  await rebuildOntologySearchDocs(pool, source.id);
  const updated = await pool.query<any>("SELECT * FROM ontology_joins WHERE id = $1", [id]);
  return updated.rows[0] ?? {};
}

export async function listOntologySqlAttributes(
  pool: Queryable,
  input: { termId?: string; status?: string } = {},
): Promise<Array<Record<string, unknown>>> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.termId) {
    params.push(input.termId);
    where.push(`a.term_id = $${params.length}`);
  }
  if (input.status && input.status !== "all") {
    params.push(input.status);
    where.push(`a.status = $${params.length}`);
  }
  const rows = await pool.query<any>(
    `SELECT a.* FROM ontology_sql_attributes a ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY (a.status = 'pending_review') DESC, a.name`,
    params,
  );
  return rows.rows.map(mapSqlAttribute);
}

export async function listOntologyLinks(pool: Queryable, input: { ontologyKind: string; ontologyId: string }): Promise<Array<Record<string, unknown>>> {
  const rows = await pool.query<any>(
    `SELECT l.*, COALESCE(i.title, p.title) AS title
       FROM ontology_links l
       LEFT JOIN items i ON l.target_kind = 'item' AND i.id = l.target_id
       LEFT JOIN pages p ON l.target_kind = 'page' AND p.id = l.target_id
      WHERE l.ontology_kind = $1 AND l.ontology_id = $2
      ORDER BY l.created_at`,
    [input.ontologyKind, input.ontologyId],
  );
  return rows.rows.map((row: any) => ({
    id: row.id,
    ontologyKind: row.ontology_kind,
    ontologyId: row.ontology_id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    title: row.title ?? "",
    relation: row.relation,
    note: row.note ?? "",
    createdBy: row.created_by ?? "owner",
    createdAt: toIso(row.created_at),
  }));
}

export async function addOntologyLink(
  pool: Pool,
  input: { ontologyKind: string; ontologyId: string; targetKind: string; targetId: string; relation?: string; note?: string },
  actor = "owner",
): Promise<Record<string, unknown>> {
  const ontologyKind = String(input.ontologyKind || "").trim();
  if (!["term", "sql_attribute", "join", "entity"].includes(ontologyKind)) throw new BrainError("invalid", "Invalid ontologyKind.");
  const targetKind = String(input.targetKind || "").trim();
  if (!["item", "page"].includes(targetKind)) throw new BrainError("invalid", "targetKind must be item or page.");
  if (!UUID_RE.test(String(input.ontologyId || "")) || !UUID_RE.test(String(input.targetId || ""))) throw new BrainError("invalid", "Invalid id.");
  const relation = String(input.relation || "rationale").trim();
  if (!["rationale", "decision", "pitfall", "example", "source", "wiki"].includes(relation)) throw new BrainError("invalid", "Invalid relation.");
  const target = targetKind === "item"
    ? await pool.query("SELECT id FROM items WHERE id = $1", [input.targetId])
    : await pool.query("SELECT id FROM pages WHERE id = $1", [input.targetId]);
  if (!target.rows[0]) throw new BrainError("not_found", `${targetKind} not found.`);
  const onto = ontologyKind === "term" ? "ontology_terms" : ontologyKind === "sql_attribute" ? "ontology_sql_attributes" : ontologyKind === "join" ? "ontology_joins" : "ontology_entities";
  const exists = await pool.query(`SELECT id FROM ${onto} WHERE id = $1`, [input.ontologyId]);
  if (!exists.rows[0]) throw new BrainError("not_found", "Ontology object not found.");
  try {
    const inserted = await pool.query<any>(
      `INSERT INTO ontology_links (ontology_kind, ontology_id, target_kind, target_id, relation, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [ontologyKind, input.ontologyId, targetKind, input.targetId, relation, optionalText(input.note, "note", 1000) ?? "", actor],
    );
    await recordAudit(pool, { agentId: actor, action: "ontology.link.add", detail: { ontologyKind, ontologyId: input.ontologyId, targetKind, targetId: input.targetId, relation } });
    return inserted.rows[0];
  } catch (error: any) {
    if (error?.code === "23505") throw new BrainError("conflict", "That ontology link already exists.");
    throw error;
  }
}

export async function removeOntologyLink(pool: Pool, id: string, actor = "owner"): Promise<{ removed: boolean }> {
  if (!UUID_RE.test(id)) throw new BrainError("invalid", "Invalid link id.");
  const removed = await pool.query("DELETE FROM ontology_links WHERE id = $1 RETURNING id", [id]);
  if (!removed.rows[0]) throw new BrainError("not_found", "Ontology link not found.");
  await recordAudit(pool, { agentId: actor, action: "ontology.link.remove", detail: { linkId: id } });
  return { removed: true };
}

export async function listOntologyQueries(
  pool: Queryable,
  input: { source?: string; status?: string; limit?: number; offset?: number } = {},
): Promise<{ queries: Array<Record<string, unknown>>; total: number }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 50), 1), 200);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.source) {
    params.push(input.source);
    where.push(`(s.slug = $${params.length} OR s.id::text = $${params.length})`);
  }
  if (input.status && input.status !== "all") {
    params.push(input.status);
    where.push(`q.status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ontology_queries q JOIN ontology_sources s ON s.id = q.source_id ${whereSql}`,
    params,
  );
  const rows = await pool.query<any>(
    `SELECT q.*, s.slug AS source_slug FROM ontology_queries q JOIN ontology_sources s ON s.id = q.source_id
     ${whereSql} ORDER BY q.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return { total: Number(total.rows[0]?.count ?? 0), queries: rows.rows.map(mapQueryRow) };
}

export async function listOntologyCompileRuns(
  pool: Queryable,
  input: { source?: string; limit?: number; offset?: number } = {},
): Promise<{ runs: Array<Record<string, unknown>>; total: number }> {
  const limit = Math.min(Math.max(Math.floor(input.limit ?? 20), 1), 100);
  const offset = Math.max(Math.floor(input.offset ?? 0), 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.source) {
    params.push(input.source);
    where.push(`(s.slug = $${params.length} OR s.id::text = $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM ontology_compile_runs r JOIN ontology_sources s ON s.id = r.source_id ${whereSql}`,
    params,
  );
  const rows = await pool.query<any>(
    `SELECT r.*, s.slug AS source_slug, s.name AS source_name
       FROM ontology_compile_runs r JOIN ontology_sources s ON s.id = r.source_id
       ${whereSql} ORDER BY r.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset],
  );
  return { total: Number(rows.rows[0]?.total ?? total.rows[0]?.count ?? 0), runs: rows.rows.map(mapCompileRun) };
}

export async function getOntologyCompileRun(pool: Queryable, runId?: string): Promise<Record<string, unknown> | null> {
  if (runId && UUID_RE.test(runId)) {
    const row = await pool.query<any>(
      `SELECT r.*, s.slug AS source_slug, s.name AS source_name FROM ontology_compile_runs r JOIN ontology_sources s ON s.id = r.source_id WHERE r.id = $1`,
      [runId],
    );
    return row.rows[0] ? mapCompileRun(row.rows[0]) : null;
  }
  const row = await pool.query<any>(
    `SELECT r.*, s.slug AS source_slug, s.name AS source_name FROM ontology_compile_runs r JOIN ontology_sources s ON s.id = r.source_id ORDER BY r.created_at DESC LIMIT 1`,
  );
  return row.rows[0] ? mapCompileRun(row.rows[0]) : null;
}

export async function recordOntologyQuery(
  pool: Queryable,
  entry: {
    sourceId: string;
    agentId: string;
    sessionId?: string;
    question?: string;
    sql: string;
    terms: Array<Record<string, unknown>>;
    status: "ok" | "error" | "rejected";
    rowCount?: number | null;
    truncated?: boolean;
    durationMs?: number | null;
    error?: string | null;
  },
): Promise<string> {
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO ontology_queries (source_id, agent_id, session_id, question, sql_text, sql_hash, terms, status, row_count, truncated, duration_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12) RETURNING id`,
    [
      entry.sourceId,
      entry.agentId.slice(0, 120),
      (entry.sessionId ?? "").slice(0, 200),
      (entry.question ?? "").slice(0, 1000),
      entry.sql,
      sha256(entry.sql),
      JSON.stringify(entry.terms),
      entry.status,
      entry.rowCount ?? null,
      Boolean(entry.truncated),
      entry.durationMs ?? null,
      entry.error ? redactSecrets(entry.error).slice(0, 1000) : null,
    ],
  );
  return inserted.rows[0].id;
}
