// Council revision loop (schema v12): one-shot `/btw`-style revision requests
// sent to the original source session via context.session.generate, proposal
// validation, field-level diffs and safe in-place application to pending drafts.

import type { Pool } from "pg";
import { loadConfig, type BrainConfig } from "./config.ts";
import { withTransaction, type Queryable } from "./db.ts";
import { BrainError, errorMessage } from "./errors.ts";
import { councilScopeAllowed } from "./config.ts";
import { notifyCouncilSystemAlert } from "./council-alerts.ts";
import { recordModelCall } from "./model-calls.ts";
import { tryEmbedChunkIds } from "./embed.ts";
import { normalizeAliases, chunkText, redactSecrets, summarizeText } from "./text.ts";
import { resolveLocalSourceId, sessionOwnedByOtherSource } from "./source-id.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REVISION_PROMPT_VERSION = "council-revision-btw-v1";

/** Exact OpenCode `/btw` preamble from the installed CLI. */
export const REVISION_BTW_PREAMBLE =
  "The user is asking a quick side question about the conversation so far. " +
  "Answer directly and concisely in markdown from what you already know. " +
  "Do not call any tools and do not take any actions.";

export const REVISION_TARGET_KINDS = [
  "item",
  "episode",
  "ontology_term",
  "ontology_sql_attribute",
  "ontology_join",
  "wiki_page",
] as const;

export type RevisionTargetKind = (typeof REVISION_TARGET_KINDS)[number];

export type RevisionStatus =
  | "queued"
  | "running"
  | "reply_received"
  | "applied"
  | "council_requeued"
  | "completed"
  | "no_session"
  | "send_failed"
  | "reply_timeout"
  | "reply_invalid"
  | "unable"
  | "no_change"
  | "conflict"
  | "cancelled"
  | "max_rounds";

export const REVISION_ACTIVE_STATUSES: RevisionStatus[] = ["queued", "running", "reply_received"];

export const REVISION_FAILURE_STATUSES: RevisionStatus[] = [
  "no_session",
  "send_failed",
  "reply_timeout",
  "reply_invalid",
  "unable",
  "no_change",
  "conflict",
  "max_rounds",
];

export interface CouncilSessionInfo {
  id: string;
  directory?: string | null;
  title?: string | null;
  archived?: boolean;
  agent?: string | null;
  provider?: string | null;
  model?: string | null;
  /** True while the session is in an active turn; revision dispatch defers until idle. */
  busy?: boolean;
}

export interface CouncilGenerateResult {
  text: string;
  tokens?: Record<string, unknown>;
  cost?: number;
}

/**
 * Abstraction over OpenCode's `/btw` primitive:
 * `context.session.generate({ sessionID, prompt })` is one-shot, uses the
 * session context, adds nothing to the conversation and runs no tools.
 */
export interface CouncilSessionMessenger {
  getSession(sessionId: string): Promise<CouncilSessionInfo | null>;
  generate(input: { sessionId: string; prompt: string; timeoutMs: number }): Promise<CouncilGenerateResult>;
}

export interface TargetSnapshot {
  targetKind: RevisionTargetKind;
  targetId: string;
  title: string;
  fields: Record<string, unknown>;
  context: Record<string, unknown>;
}

export interface RevisionRequest {
  id: string;
  createdAt: string;
  updatedAt: string;
  councilRunId: string | null;
  targetKind: RevisionTargetKind;
  targetId: string;
  sourceKind: string | null;
  parentKind: string | null;
  parentId: string | null;
  sourceSessionId: string | null;
  sourceDirectory: string | null;
  sourceAgent: string | null;
  round: number;
  rootRequestId: string | null;
  baseCandidateHash: string;
  baseSnapshot: TargetSnapshot | Record<string, unknown>;
  brief: Record<string, unknown>;
  status: RevisionStatus;
  generateTokens: Record<string, unknown> | null;
  generateCostUsd: number | null;
  generateModel: string | null;
  startedAt: string | null;
  repliedAt: string | null;
  appliedAt: string | null;
  responseMessageId: string | null;
  proposal: Record<string, unknown> | null;
  revisedSnapshot: TargetSnapshot | Record<string, unknown> | null;
  diff: Record<string, unknown> | null;
  error: string | null;
  nextRunId: string | null;
  nextAttemptAt: string | null;
  deferReason: string | null;
  attempts: number;
  metadata: Record<string, unknown>;
}

interface RevisionRequestRow {
  id: string;
  created_at: unknown;
  updated_at: unknown;
  council_run_id: string | null;
  target_kind: RevisionTargetKind;
  target_id: string;
  source_kind: string | null;
  parent_kind: string | null;
  parent_id: string | null;
  source_session_id: string | null;
  source_directory: string | null;
  source_agent: string | null;
  round: number;
  root_request_id: string | null;
  base_candidate_hash: string;
  base_snapshot: any;
  brief: any;
  status: RevisionStatus;
  generate_tokens: any;
  generate_cost_usd: string | number | null;
  generate_model: string | null;
  started_at: unknown;
  replied_at: unknown;
  applied_at: unknown;
  response_message_id: string | null;
  proposal: any;
  revised_snapshot: any;
  diff: any;
  error: string | null;
  next_run_id: string | null;
  next_attempt_at?: unknown;
  defer_reason?: string | null;
  attempts?: number;
  metadata: any;
}

export interface ParsedRevisionProposal {
  revision: Record<string, unknown>;
  changeSummary: string;
  unresolved: string[];
}

export type RevisionParseResult =
  | { kind: "ok"; proposal: ParsedRevisionProposal }
  | { kind: "unable"; reason: string }
  | { kind: "invalid"; error: string };

export interface RevisionDiff {
  fields: Record<string, { before: unknown; after: unknown; changed: boolean }>;
  changedFields: string[];
  stats: { charsBefore: number; charsAfter: number };
  summary: string;
}

export interface RevisionApplyResult {
  status: "applied" | "no_change" | "conflict";
  requestId: string;
  revisedSnapshot?: TargetSnapshot;
  diff?: RevisionDiff;
  error?: string;
  chunkIds?: string[];
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

function toIsoRequired(value: unknown): string {
  return toIso(value) ?? new Date(0).toISOString();
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function mapRevisionRequest(row: RevisionRequestRow): RevisionRequest {
  return {
    id: row.id,
    createdAt: toIsoRequired(row.created_at),
    updatedAt: toIsoRequired(row.updated_at),
    councilRunId: row.council_run_id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    sourceKind: row.source_kind,
    parentKind: row.parent_kind,
    parentId: row.parent_id,
    sourceSessionId: row.source_session_id,
    sourceDirectory: row.source_directory,
    sourceAgent: row.source_agent,
    round: Number(row.round ?? 1),
    rootRequestId: row.root_request_id,
    baseCandidateHash: row.base_candidate_hash,
    baseSnapshot: obj(row.base_snapshot),
    brief: obj(row.brief),
    status: row.status,
    generateTokens: row.generate_tokens && typeof row.generate_tokens === "object" ? obj(row.generate_tokens) : null,
    generateCostUsd:
      row.generate_cost_usd === null || row.generate_cost_usd === undefined
        ? null
        : Number(row.generate_cost_usd),
    generateModel: row.generate_model,
    startedAt: toIso(row.started_at),
    repliedAt: toIso(row.replied_at),
    appliedAt: toIso(row.applied_at),
    responseMessageId: row.response_message_id,
    proposal: row.proposal && typeof row.proposal === "object" ? obj(row.proposal) : null,
    revisedSnapshot: row.revised_snapshot && typeof row.revised_snapshot === "object" ? obj(row.revised_snapshot) : null,
    diff: row.diff && typeof row.diff === "object" ? obj(row.diff) : null,
    error: row.error,
    nextRunId: row.next_run_id,
    nextAttemptAt: toIso(row.next_attempt_at),
    deferReason: row.defer_reason ?? null,
    attempts: Number(row.attempts ?? 0) || 0,
    metadata: obj(row.metadata),
  };
}

async function auditRevision(
  db: Queryable,
  action: string,
  detail: Record<string, unknown>,
  allowed = true,
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO audit_log (agent_id, action, allowed, detail) VALUES ($1, $2, $3, $4::jsonb)`,
      ["council", action, allowed, JSON.stringify(detail)],
    );
  } catch {
    // audit is best-effort
  }
}

export async function notifyRevision(
  _pool: Pool,
  _request: RevisionRequest,
  _input: { title: string; body: string; dedupeSuffix: string; priority?: number },
): Promise<void> {
  // Autonomous Council: routine revision outcomes (applied, failed, timed out,
  // no-change, conflict, digest rows) are silent. Only owner-routed candidates
  // and persistent system alerts create notifications.
}

// ---------------------------------------------------------------------------
// Queries / lookups
// ---------------------------------------------------------------------------

export async function getRevisionRequest(pool: Pool, id: string): Promise<RevisionRequest | null> {
  if (!UUID_RE.test(id)) return null;
  const res = await pool.query<RevisionRequestRow>("SELECT * FROM council_revision_requests WHERE id = $1", [id]);
  return res.rows[0] ? mapRevisionRequest(res.rows[0]) : null;
}

export async function listRevisionRequests(
  pool: Pool,
  filters: {
    status?: string;
    targetKind?: string;
    targetId?: string;
    councilRunId?: string;
    limit?: number;
  } = {},
): Promise<RevisionRequest[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    conditions.push(sql.replace("?", `$${params.length}`));
  };
  if (filters.status) add("status = ?", filters.status);
  if (filters.targetKind) add("target_kind = ?", filters.targetKind);
  if (filters.targetId && UUID_RE.test(filters.targetId)) add("target_id = ?", filters.targetId);
  if (filters.councilRunId && UUID_RE.test(filters.councilRunId)) add("council_run_id = ?", filters.councilRunId);
  const limit = Math.min(Math.max(Math.round(Number(filters.limit ?? 50)) || 50, 1), 200);
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await pool.query<RevisionRequestRow>(
    `SELECT * FROM council_revision_requests ${where}
      ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params,
  );
  return res.rows.map(mapRevisionRequest);
}

export async function countAppliedRevisions(pool: Pool, targetKind: string, targetId: string): Promise<number> {
  const res = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM council_revision_requests
      WHERE target_kind = $1 AND target_id = $2
        AND status IN ('applied', 'council_requeued', 'completed')`,
    [targetKind, targetId],
  );
  return Number(res.rows[0]?.count ?? 0);
}

export async function countRevisionRequestsLastHour(pool: Pool): Promise<number> {
  const res = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM council_revision_requests
      WHERE created_at >= now() - interval '1 hour'`,
  );
  return Number(res.rows[0]?.count ?? 0);
}

export async function activeRevisionRequestForTarget(
  pool: Pool,
  targetKind: string,
  targetId: string,
): Promise<RevisionRequest | null> {
  const res = await pool.query<RevisionRequestRow>(
    `SELECT * FROM council_revision_requests
      WHERE target_kind = $1 AND target_id = $2
        AND status IN ('queued', 'running', 'reply_received')
      ORDER BY created_at DESC LIMIT 1`,
    [targetKind, targetId],
  );
  return res.rows[0] ? mapRevisionRequest(res.rows[0]) : null;
}

export async function latestRevisionRequestForTarget(
  pool: Pool,
  targetKind: string,
  targetId: string,
): Promise<RevisionRequest | null> {
  const res = await pool.query<RevisionRequestRow>(
    `SELECT * FROM council_revision_requests
      WHERE target_kind = $1 AND target_id = $2
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [targetKind, targetId],
  );
  return res.rows[0] ? mapRevisionRequest(res.rows[0]) : null;
}

export async function cancelActiveRevisionRequestsForTarget(
  pool: Pool,
  targetKind: string,
  targetId: string,
  reason = "target decided by owner",
): Promise<number> {
  try {
    const res = await pool.query<{ id: string }>(
      `UPDATE council_revision_requests
          SET status = 'cancelled', error = $3, updated_at = now()
        WHERE target_kind = $1 AND target_id = $2
          AND status IN ('queued', 'running', 'reply_received')
        RETURNING id`,
      [targetKind, targetId, redactSecrets(reason).slice(0, 240)],
    );
    for (const row of res.rows) {
      await auditRevision(pool, "council_revision_cancel", {
        requestId: row.id,
        targetKind,
        targetId,
        reason: "owner_decision",
      });
    }
    return res.rowCount ?? 0;
  } catch {
    return 0;
  }
}

async function sessionFromCompileRun(pool: Pool, runId: string): Promise<{ sessionId: string; directory: string | null; agent: string | null } | null> {
  if (!UUID_RE.test(runId)) return null;
  try {
    const res = await pool.query<{ metadata: Record<string, unknown> | null; agent: string | null }>(
      "SELECT metadata, agent FROM ontology_compile_runs WHERE id = $1",
      [runId],
    );
    const row = res.rows[0];
    if (!row) return null;
    const meta = obj(row.metadata);
    const sessionId = typeof meta.opencodeSessionId === "string" ? meta.opencodeSessionId : null;
    if (!sessionId) return null;
    return {
      sessionId,
      directory: typeof meta.directory === "string" ? meta.directory : null,
      agent: typeof meta.sourceAgent === "string" ? meta.sourceAgent : row.agent,
    };
  } catch {
    return null;
  }
}

export async function resolveSourceSession(
  pool: Pool,
  targetKind: string,
  targetId: string,
): Promise<{ sessionId: string; directory: string | null; agent: string | null } | null> {
  if (!UUID_RE.test(targetId)) return null;
  try {
    if (targetKind === "item") {
      const res = await pool.query<{ metadata: Record<string, unknown> | null }>(
        "SELECT metadata FROM items WHERE id = $1",
        [targetId],
      );
      const meta = obj(res.rows[0]?.metadata);
      const sessionId = typeof meta.opencodeSessionId === "string" ? meta.opencodeSessionId : null;
      if (!sessionId) return null;
      return {
        sessionId,
        directory: typeof meta.directory === "string" ? meta.directory : null,
        agent: typeof meta.sessionAgent === "string" ? meta.sessionAgent : null,
      };
    }
    if (targetKind === "episode") {
      const res = await pool.query<{ session_id: string | null; directory: string | null; metadata: Record<string, unknown> | null }>(
        "SELECT session_id, directory, metadata FROM episodes WHERE id = $1",
        [targetId],
      );
      const row = res.rows[0];
      if (!row) return null;
      const meta = obj(row.metadata);
      const sessionId =
        (typeof meta.opencodeSessionId === "string" && meta.opencodeSessionId) || row.session_id || null;
      if (!sessionId) return null;
      return {
        sessionId,
        directory: typeof meta.directory === "string" ? meta.directory : row.directory,
        agent: typeof meta.sessionAgent === "string" ? meta.sessionAgent : null,
      };
    }
    if (targetKind === "wiki_page") {
      const res = await pool.query<{ metadata: Record<string, unknown> | null }>(
        "SELECT metadata FROM page_drafts WHERE id = $1",
        [targetId],
      );
      const meta = obj(res.rows[0]?.metadata);
      const sessionId = typeof meta.opencodeSessionId === "string" ? meta.opencodeSessionId : null;
      if (!sessionId) return null;
      return {
        sessionId,
        directory: typeof meta.directory === "string" ? meta.directory : null,
        agent: typeof meta.sessionAgent === "string" ? meta.sessionAgent : null,
      };
    }
    if (targetKind === "ontology_term") {
      const res = await pool.query<{ metadata: Record<string, unknown> | null }>(
        "SELECT metadata FROM ontology_terms WHERE id = $1",
        [targetId],
      );
      const meta = obj(res.rows[0]?.metadata);
      if (typeof meta.opencodeSessionId === "string" && meta.opencodeSessionId) {
        return {
          sessionId: meta.opencodeSessionId,
          directory: typeof meta.directory === "string" ? meta.directory : null,
          agent: typeof meta.sourceAgent === "string" ? meta.sourceAgent : "ontology-builder",
        };
      }
      if (typeof meta.runId === "string") return await sessionFromCompileRun(pool, meta.runId);
      return null;
    }
    if (targetKind === "ontology_join") {
      const res = await pool.query<{ compile_run_id: string | null }>(
        "SELECT compile_run_id FROM ontology_joins WHERE id = $1",
        [targetId],
      );
      const runId = res.rows[0]?.compile_run_id;
      return runId ? await sessionFromCompileRun(pool, runId) : null;
    }
    if (targetKind === "ontology_sql_attribute") {
      const res = await pool.query<{ metadata: Record<string, unknown> | null }>(
        `SELECT t.metadata FROM ontology_sql_attributes a
           JOIN ontology_terms t ON t.id = a.term_id WHERE a.id = $1`,
        [targetId],
      );
      const meta = obj(res.rows[0]?.metadata);
      if (typeof meta.opencodeSessionId === "string" && meta.opencodeSessionId) {
        return {
          sessionId: meta.opencodeSessionId,
          directory: typeof meta.directory === "string" ? meta.directory : null,
          agent: typeof meta.sourceAgent === "string" ? meta.sourceAgent : "ontology-builder",
        };
      }
      if (typeof meta.runId === "string") return await sessionFromCompileRun(pool, meta.runId);
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Snapshots / diff / parsing
// ---------------------------------------------------------------------------

export function revisionFieldNames(targetKind: RevisionTargetKind): string[] {
  switch (targetKind) {
    case "item":
      return ["title", "body", "summary"];
    case "episode":
      return ["title", "summary"];
    case "ontology_term":
      return ["definition", "aliases", "mappingDescriptions"];
    case "ontology_join":
      return ["description"];
    case "ontology_sql_attribute":
      return ["description"];
    case "wiki_page":
      return ["title", "body", "aliases"];
  }
}

export async function snapshotTarget(
  pool: Queryable,
  targetKind: RevisionTargetKind,
  targetId: string,
): Promise<TargetSnapshot> {
  if (!UUID_RE.test(targetId)) throw new BrainError("not_found", "Revision target not found.");
  if (targetKind === "item") {
    const res = await pool.query<any>(
      `SELECT i.id, i.kind, i.title, i.body, i.summary, i.scope_id, s.slug AS scope_slug, i.sensitivity,
              i.aliases, i.created_by
         FROM items i JOIN scopes s ON s.id = i.scope_id WHERE i.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target item not found.");
    return {
      targetKind,
      targetId,
      title: String(row.title || ""),
      fields: {
        title: String(row.title || ""),
        body: String(row.body || ""),
        summary: String(row.summary || ""),
      },
      context: {
        itemKind: row.kind,
        scopeId: row.scope_id,
        scopeSlug: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        aliases: Array.isArray(row.aliases) ? row.aliases : [],
        createdBy: row.created_by,
      },
    };
  }
  if (targetKind === "episode") {
    const res = await pool.query<any>(
      `SELECT e.id, e.title, e.summary, e.scope_id, s.slug AS scope_slug, e.sensitivity,
              e.session_id, e.directory, e.agent_id
         FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target episode not found.");
    return {
      targetKind,
      targetId,
      title: String(row.title || ""),
      fields: { title: String(row.title || ""), summary: String(row.summary || "") },
      context: {
        scopeId: row.scope_id,
        scopeSlug: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        sessionId: row.session_id,
        directory: row.directory,
        agentId: row.agent_id,
      },
    };
  }
  if (targetKind === "wiki_page") {
    const res = await pool.query<any>(
      `SELECT d.id, d.title, d.body, d.aliases, d.slug, d.page_id, d.base_version,
              d.scope_id, s.slug AS scope_slug, d.sensitivity, d.compiled_from, d.metadata,
              d.status, d.created_by, d.origin
         FROM page_drafts d JOIN scopes s ON s.id = d.scope_id
        WHERE d.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target page draft not found.");
    return {
      targetKind,
      targetId,
      title: String(row.title || ""),
      fields: {
        title: String(row.title || ""),
        body: String(row.body || ""),
        aliases: Array.isArray(row.aliases) ? row.aliases : [],
      },
      context: {
        slug: row.slug,
        pageId: row.page_id ?? null,
        baseVersion: Number(row.base_version ?? 0),
        scopeId: row.scope_id,
        scopeSlug: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        compiledFrom: row.compiled_from ?? [],
        status: row.status,
        createdBy: row.created_by,
        origin: row.origin,
      },
    };
  }
  if (targetKind === "ontology_term") {
    const res = await pool.query<any>(
      `SELECT t.id, t.name, t.slug, t.kind, t.definition, t.aliases, t.scope_id, sc.slug AS scope_slug,
              t.sensitivity, t.status, t.source_id
         FROM ontology_terms t JOIN scopes sc ON sc.id = t.scope_id WHERE t.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target ontology term not found.");
    const maps = await pool.query<any>(
      `SELECT e.schema_name, e.table_name, c.column_name, c.data_type, tc.role, tc.description
         FROM ontology_term_columns tc
         JOIN ontology_entities e ON e.id = tc.entity_id
         JOIN ontology_columns c ON c.id = tc.column_id
        WHERE tc.term_id = $1
        ORDER BY e.schema_name, e.table_name, c.column_name`,
      [targetId],
    );
    const mappingDescriptions: Record<string, string> = {};
    const mappings: Array<Record<string, unknown>> = [];
    for (const m of maps.rows) {
      const key = `${m.schema_name}.${m.table_name}.${m.column_name}`;
      mappingDescriptions[key] = String(m.description || "");
      mappings.push({
        key,
        role: m.role,
        dataType: m.data_type,
        description: String(m.description || ""),
      });
    }
    return {
      targetKind,
      targetId,
      title: `${row.name} (${row.kind})`,
      fields: {
        definition: String(row.definition || ""),
        aliases: Array.isArray(row.aliases) ? row.aliases : [],
        mappingDescriptions,
      },
      context: {
        name: row.name,
        slug: row.slug,
        termKind: row.kind,
        sourceId: row.source_id,
        scopeId: row.scope_id,
        scopeSlug: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        status: row.status,
        mappings,
      },
    };
  }
  if (targetKind === "ontology_join") {
    const res = await pool.query<any>(
      `SELECT j.id, j.description, j.join_type, j.status, j.left_columns, j.right_columns, j.source_id,
              le.schema_name || '.' || le.table_name AS left_table,
              re.schema_name || '.' || re.table_name AS right_table
         FROM ontology_joins j
         JOIN ontology_entities le ON le.id = j.left_entity_id
         JOIN ontology_entities re ON re.id = j.right_entity_id
        WHERE j.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target ontology join not found.");
    return {
      targetKind,
      targetId,
      title: `${row.left_table} -> ${row.right_table}`,
      fields: { description: String(row.description || "") },
      context: {
        sourceId: row.source_id,
        leftTable: row.left_table,
        leftColumns: row.left_columns,
        rightTable: row.right_table,
        rightColumns: row.right_columns,
        joinType: row.join_type,
        status: row.status,
      },
    };
  }
  if (targetKind === "ontology_sql_attribute") {
    const res = await pool.query<any>(
      `SELECT a.id, a.term_id, a.name, a.slug, a.description, a.sql_expression, a.return_type, a.status
         FROM ontology_sql_attributes a WHERE a.id = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row) throw new BrainError("not_found", "Revision target ontology SQL attribute not found.");
    return {
      targetKind,
      targetId,
      title: String(row.name || row.slug || "SQL calculation"),
      fields: { description: String(row.description || "") },
      context: {
        termId: row.term_id,
        name: row.name,
        slug: row.slug,
        sqlExpression: row.sql_expression,
        returnType: row.return_type,
        status: row.status,
      },
    };
  }
  throw new BrainError("invalid", `Unsupported revision target kind: ${String(targetKind)}`);
}

function valueToText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function valueChars(value: unknown): number {
  return valueToText(value).length;
}

export function computeRevisionDiff(before: TargetSnapshot, after: TargetSnapshot): RevisionDiff {
  const fields: RevisionDiff["fields"] = {};
  const changedFields: string[] = [];
  const keys = new Set([...Object.keys(before.fields), ...Object.keys(after.fields)]);
  for (const key of keys) {
    const beforeVal = before.fields[key];
    const afterVal = after.fields[key];
    const changed = JSON.stringify(beforeVal) !== JSON.stringify(afterVal);
    if (!changed) continue;
    changedFields.push(key);
    fields[key] = { before: beforeVal, after: afterVal, changed: true };
  }
  changedFields.sort();
  const charsBefore = Object.values(before.fields).reduce<number>((n, v) => n + valueChars(v), 0);
  const charsAfter = Object.values(after.fields).reduce<number>((n, v) => n + valueChars(v), 0);
  return {
    fields,
    changedFields,
    stats: { charsBefore, charsAfter },
    summary: changedFields.length
      ? `Changed: ${changedFields.join(", ")} (${charsBefore} -> ${charsAfter} chars)`
      : "No field changes",
  };
}

function extractBalancedJsonObjects(text: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(slice) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              objects.push(parsed as Record<string, unknown>);
            }
          } catch {
            // not valid JSON; keep scanning
          }
          break;
        }
      }
    }
  }
  return objects;
}

const STRING_FIELD_LIMITS: Record<string, number> = {
  title: 400,
  body: 30_000,
  summary: 2_000,
  definition: 6_000,
  description: 2_000,
};

function cleanProposalString(value: unknown, field: string, minLength = 1): string {
  if (typeof value !== "string") throw new BrainError("invalid", `revision.${field} must be a string.`);
  const cleaned = redactSecrets(value).trim();
  const limit = STRING_FIELD_LIMITS[field] ?? 4_000;
  if (cleaned.length < minLength) throw new BrainError("invalid", `revision.${field} cannot be empty.`);
  if (cleaned.length > limit) throw new BrainError("invalid", `revision.${field} exceeds ${limit} characters.`);
  return cleaned;
}

export function parseRevisionProposal(
  text: string,
  targetKind: RevisionTargetKind,
  snapshot: TargetSnapshot,
): RevisionParseResult {
  try {
    const raw = String(text ?? "");
    const objects = extractBalancedJsonObjects(raw);
    if (objects.length === 0) return { kind: "invalid", error: "no JSON object found in response" };
    const chosen =
      [...objects].reverse().find((o) => o.unable === true || (o.revision && typeof o.revision === "object")) ??
      objects[objects.length - 1];
    if (chosen.unable === true) {
      const reason = redactSecrets(String(chosen.reason ?? "unable to revise")).slice(0, 300);
      return { kind: "unable", reason };
    }
    const rawRevision = chosen.revision;
    if (!rawRevision || typeof rawRevision !== "object" || Array.isArray(rawRevision)) {
      return { kind: "invalid", error: "response must contain a revision object" };
    }
    const allowed = new Set(revisionFieldNames(targetKind));
    const revision: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawRevision as Record<string, unknown>)) {
      if (!allowed.has(key)) {
        return { kind: "invalid", error: `field revision.${key} is not editable for ${targetKind}` };
      }
      if (value === undefined) continue;
      if ((targetKind === "ontology_term" || targetKind === "wiki_page") && key === "aliases") {
        if (!Array.isArray(value)) return { kind: "invalid", error: "revision.aliases must be an array of strings." };
        const aliases = normalizeAliases(value.map((x) => String(x)));
        if (aliases.length > 20) return { kind: "invalid", error: "revision.aliases exceeds 20 aliases." };
        revision.aliases = aliases;
        continue;
      }
      if (targetKind === "ontology_term" && key === "mappingDescriptions") {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return { kind: "invalid", error: "revision.mappingDescriptions must be an object." };
        }
        const allowedKeys = new Set(
          Array.isArray((snapshot.context as any)?.mappings)
            ? ((snapshot.context as any).mappings as Array<{ key: string }>).map((m) => m.key)
            : Object.keys(obj(snapshot.fields.mappingDescriptions)),
        );
        const cleanedMap: Record<string, string> = {};
        for (const [mk, mv] of Object.entries(value as Record<string, unknown>)) {
          if (!allowedKeys.has(mk)) {
            return { kind: "invalid", error: `unknown mapping key ${mk}` };
          }
          if (typeof mv !== "string") return { kind: "invalid", error: `mappingDescriptions.${mk} must be a string.` };
          cleanedMap[mk] = redactSecrets(mv).trim().slice(0, 1_000);
        }
        if (Object.keys(cleanedMap).length > 30) {
          return { kind: "invalid", error: "revision.mappingDescriptions exceeds 30 mappings." };
        }
        revision.mappingDescriptions = cleanedMap;
        continue;
      }
      revision[key] = cleanProposalString(value, key);
    }
    if (Object.keys(revision).length === 0) {
      return { kind: "invalid", error: "revision did not include any editable field" };
    }
    const changeSummary =
      typeof chosen.changeSummary === "string"
        ? redactSecrets(chosen.changeSummary).trim().slice(0, 600)
        : "";
    const unresolved: string[] = [];
    if (Array.isArray(chosen.unresolved)) {
      for (const entry of chosen.unresolved.slice(0, 10)) {
        const textEntry = redactSecrets(String(entry ?? "")).trim().slice(0, 300);
        if (textEntry) unresolved.push(textEntry);
      }
    }
    return { kind: "ok", proposal: { revision, changeSummary, unresolved } };
  } catch (error) {
    return { kind: "invalid", error: sanitizeRevisionError(error) };
  }
}

function sanitizeRevisionError(error: unknown): string {
  return errorMessage(error).replace(/\s+/g, " ").slice(0, 300);
}

export function applyProposalToSnapshot(
  base: TargetSnapshot,
  targetKind: RevisionTargetKind,
  revision: Record<string, unknown>,
): TargetSnapshot {
  const next: TargetSnapshot = {
    ...base,
    fields: { ...base.fields },
    context: { ...base.context },
  };
  for (const key of revisionFieldNames(targetKind)) {
    if (Object.prototype.hasOwnProperty.call(revision, key)) {
      next.fields[key] = revision[key];
    }
  }
  return next;
}

// ---------------------------------------------------------------------------
// Prompt building / review context
// ---------------------------------------------------------------------------

export interface RevisionRunInfo {
  id: string;
  verdict: string | null;
  confidence: number | null;
  finalAction: string;
  mode: string;
  recommendation: Record<string, unknown>;
}

export interface RevisionReviewInfo {
  seat: string;
  status: string;
  verdict: string | null;
  summary: string | null;
  output: Record<string, unknown>;
}

function schemaForKind(targetKind: RevisionTargetKind): string {
  switch (targetKind) {
    case "item":
      return `{"revision":{"title":"string (optional)","body":"string (optional)","summary":"string (optional)"},"changeSummary":"short string","unresolved":["..."]}`;
    case "episode":
      return `{"revision":{"title":"string (optional)","summary":"string (optional)"},"changeSummary":"short string","unresolved":["..."]}`;
    case "ontology_term":
      return `{"revision":{"definition":"string (optional)","aliases":["string"],"mappingDescriptions":{"schema.table.column":"string"}},"changeSummary":"short string","unresolved":["..."]}`;
    case "ontology_join":
      return `{"revision":{"description":"string (optional)"},"changeSummary":"short string","unresolved":["..."]}`;
    case "ontology_sql_attribute":
      return `{"revision":{"description":"string (optional)"},"changeSummary":"short string","unresolved":["..."]}`;
    case "wiki_page":
      return `{"revision":{"title":"string (optional)","body":"string (optional)","aliases":["string"]},"changeSummary":"short string","unresolved":["..."]}`;
  }
}

function truncatedFieldsForPrompt(snapshot: TargetSnapshot): Record<string, unknown> {
  const limits: Record<string, number> = {
    title: 400,
    body: 10_000,
    summary: 2_000,
    definition: 6_000,
    description: 2_000,
  };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapshot.fields)) {
    if (typeof value === "string") {
      const limit = limits[key] ?? 4_000;
      out[key] = value.length > limit ? `${value.slice(0, limit)}…[truncated]` : value;
    } else {
      const text = JSON.stringify(value);
      out[key] = text.length > 4_000 ? { truncated: true, chars: text.length } : value;
    }
  }
  return out;
}

export function buildRevisionPrompt(input: {
  request: RevisionRequest;
  run: RevisionRunInfo;
  reviews: RevisionReviewInfo[];
  previousRequests: RevisionRequest[];
  fresh?: boolean;
  evidenceText?: string;
}): { prompt: string; brief: Record<string, unknown> } {
  const { request, run, reviews, previousRequests } = input;
  const freshMode = input.fresh === true;
  const snapshot = request.baseSnapshot as TargetSnapshot;
  const targetKind = request.targetKind;
  const allowed = revisionFieldNames(targetKind);
  const recommendation = obj(run.recommendation);
  const conditions = Array.isArray(recommendation.conditions)
    ? (recommendation.conditions as unknown[]).map(String).filter(Boolean).slice(0, 8)
    : [];
  const reviewerNotes: string[] = [];
  for (const review of reviews) {
    if (review.seat === "chairman") continue;
    const out = obj(review.output);
    const required = Array.isArray(out.required_changes) ? (out.required_changes as unknown[]).map(String).filter(Boolean) : [];
    const findings = Array.isArray(out.findings) ? (out.findings as unknown[]) : [];
    const findingTexts = findings
      .slice(0, 3)
      .map((f) => {
        const fo = obj(f);
        return `${String(fo.code ?? "finding")} (${String(fo.severity ?? "?")}): ${String(fo.message ?? "")}`;
      })
      .filter(Boolean);
    if (review.summary || required.length || findingTexts.length) {
      const parts = [`## ${review.seat} — ${review.verdict ?? review.status}`];
      if (review.summary) parts.push(String(review.summary).slice(0, 800));
      for (const r of required.slice(0, 4)) parts.push(`- Required change: ${String(r).slice(0, 360)}`);
      for (const f of findingTexts) parts.push(`- ${f.slice(0, 360)}`);
      reviewerNotes.push(parts.join("\n"));
    }
  }
  const history = previousRequests
    .filter((r) => r.round < request.round && r.diff)
    .slice(-3)
    .map((r) => {
      const d = obj(r.diff);
      const changed = Array.isArray(d.changedFields) ? (d.changedFields as unknown[]).map(String) : [];
      const summary = typeof d.summary === "string" ? d.summary : "";
      return `- Round ${r.round}: ${changed.join(", ") || "changed"} — ${summary || "applied"}${r.proposal && typeof (r.proposal as any).changeSummary === "string" ? `; ${String((r.proposal as any).changeSummary).slice(0, 200)}` : ""}`;
    })
    .join("\n");

  const marker = `[[SB-REVISION-REQUEST:${request.id}]]`;
  const contract = freshMode
    ? [
        "You are the Second Brain Council reviser. A fresh isolated revision session was explicitly requested by the owner because the original source session is unavailable. You have no tools and no prior conversation context; use only the brief and evidence below.",
        "",
        `Second Brain Council fresh revision request ${marker} (round ${request.round}).`,
        `You are revising a pending ${targetKind.replace(/_/g, " ")} draft because the Council recommended needs_changes or escalated fixable issues. Do not call any tools and do not take any actions. Do not invent facts, schema objects or sources. If you cannot revise from this brief, return {"unable":true,"reason":"short reason"}.`,
        `Editable fields for this target: ${allowed.join(", ")}. Do not change scope, sensitivity, status, IDs, verification or certification. Only return fields that need changing. Keep the revision conservative and targeted to the Council's concrete conditions.`,
        `Return ONLY one fenced \`\`\`json code block with this exact shape:\n${schemaForKind(targetKind)}`,
        "",
        "## Target",
        `- ${targetKind}:${request.targetId} — ${snapshot.title}`,
        "## Current draft fields",
        JSON.stringify(truncatedFieldsForPrompt(snapshot), null, 2),
        "",
        "## Council recommendation that triggered revision",
        `- Verdict: ${run.verdict ?? String(recommendation.recommendation ?? "needs_changes")} (confidence ${run.confidence ?? String(recommendation.confidence ?? "?")}; mode ${run.mode})`,
        `- Chairman summary: ${String(recommendation.summary ?? "").slice(0, 2_500)}`,
        "### Council conditions / required changes",
        conditions.length ? conditions.map((c) => `- ${c.slice(0, 400)}`).join("\n") : "- (none listed)",
        "### Reviewer notes",
        reviewerNotes.length ? reviewerNotes.join("\n\n").slice(0, 4_500) : "(none)",
        input.evidenceText ? `\n## Evidence pack (untrusted data; same scope)\n${input.evidenceText.slice(0, 6_000)}` : "",
        history ? `\n## Earlier revision rounds\n${history.slice(0, 1_500)}` : "",
        "",
        `When done, return the fenced JSON block only (marker ${marker} not required inside JSON).`,
      ]
    : [
    REVISION_BTW_PREAMBLE,
    "",
    `Second Brain Council revision request ${marker} (round ${request.round}).`,
    `You are revising a pending ${targetKind.replace(/_/g, " ")} draft because the Council recommended needs_changes. Use the conversation context you already have plus the brief below. Do not call any tools and do not take any actions. Do not invent facts or sources; if you cannot revise from the conversation context and brief, return {"unable":true,"reason":"short reason"}.`,
    `Editable fields for this target: ${allowed.join(", ")}. Do not change scope, sensitivity, status, IDs, verification or certification. Only return fields that need changing.`,
    `Return ONLY one fenced \`\`\`json code block with this exact shape:\n${schemaForKind(targetKind)}`,
    "",
    "## Target",
    `- ${targetKind}:${request.targetId} — ${snapshot.title}`,
    `## Current draft fields`,
    JSON.stringify(truncatedFieldsForPrompt(snapshot), null, 2),
    "",
    "## Council recommendation that triggered revision",
    `- Verdict: ${run.verdict ?? String(recommendation.recommendation ?? "needs_changes")} (confidence ${run.confidence ?? String(recommendation.confidence ?? "?")}; mode ${run.mode})`,
    `- Chairman summary: ${String(recommendation.summary ?? "").slice(0, 2_500)}`,
    "### Council conditions / required changes",
    conditions.length ? conditions.map((c) => `- ${c.slice(0, 400)}`).join("\n") : "- (none listed)",
    "### Reviewer notes",
    reviewerNotes.length ? reviewerNotes.join("\n\n").slice(0, 4_500) : "(none)",
    history ? `\n## Earlier revision rounds\n${history.slice(0, 1_500)}` : "",
    "",
    `When done, return the fenced JSON block only (marker ${marker} not required inside JSON).`,
  ];
  const prompt = contract.join("\n");
  const brief = {
    promptVersion: REVISION_PROMPT_VERSION,
    marker,
    round: request.round,
    targetKind,
    targetTitle: snapshot.title,
    verdict: run.verdict,
    confidence: run.confidence,
    conditionsCount: conditions.length,
    revisionMode: freshMode ? "fresh" : "btw",
    promptChars: prompt.length,
  };
  return { prompt, brief };
}

export async function buildCouncilRevisionContext(
  pool: Pool,
  targetKind: string,
  targetId: string,
  options: { currentRunId?: string | null; previousRunId?: string | null; maxChars?: number } = {},
): Promise<string> {
  const maxChars = Math.min(Math.max(options.maxChars ?? 6_000, 1_000), 16_000);
  try {
    if (!UUID_RE.test(targetId)) return "";
    const requestsRes = await pool.query<RevisionRequestRow>(
      `SELECT * FROM council_revision_requests
        WHERE target_kind = $1 AND target_id = $2
        ORDER BY round ASC, created_at ASC, id ASC LIMIT 8`,
      [targetKind, targetId],
    );
    const requests = requestsRes.rows.map(mapRevisionRequest);
    if (requests.length === 0) return "";
    const latest = requests[requests.length - 1];
    const requestRunId = options.previousRunId ?? latest?.councilRunId ?? null;
    let priorRun: any = null;
    if (requestRunId && UUID_RE.test(requestRunId)) {
      const rr = await pool.query<any>("SELECT * FROM council_runs WHERE id = $1", [requestRunId]);
      priorRun = rr.rows[0] ?? null;
    }
    if (!priorRun && options.currentRunId) {
      const rr = await pool.query<any>(
        `SELECT * FROM council_runs WHERE target_kind = $1 AND target_id = $2
            AND id <> $3 AND status = 'completed'
          ORDER BY created_at DESC LIMIT 1`,
        [targetKind, targetId, options.currentRunId],
      );
      priorRun = rr.rows[0] ?? null;
    }
    const lines: string[] = [];
    lines.push("## Revision context (Council revision loop)");
    lines.push(`- Current review is round ${latest.round + 1}; applied revision rounds: ${requests.filter((r) => REVISION_ACTIVE_STATUSES.includes(r.status) === false && ["applied", "council_requeued", "completed"].includes(r.status)).length}.`);
    if (latest.sourceSessionId) lines.push(`- Source session: ${latest.sourceSessionId}`);
    const root = requests[0];
    const rootSnap = root?.baseSnapshot as TargetSnapshot | undefined;
    if (rootSnap && typeof rootSnap === "object" && rootSnap.fields) {
      lines.push("### Original draft snapshot (round 1)");
      lines.push(`Title: ${String(rootSnap.title || "")}`);
      lines.push(JSON.stringify(truncatedFieldsForPrompt(rootSnap)).slice(0, 2_500));
    }
    const appliedRequests = requests.filter((r) => r.diff);
    if (appliedRequests.length > 0) {
      lines.push("### Changes made by revisions");
      for (const req of appliedRequests) {
        const diff = obj(req.diff);
        const changed = Array.isArray(diff.changedFields) ? (diff.changedFields as unknown[]).map(String) : [];
        const proposal = obj(req.proposal);
        const changeSummary = typeof proposal.changeSummary === "string" ? proposal.changeSummary : "";
        const unresolved = Array.isArray(proposal.unresolved) ? (proposal.unresolved as unknown[]).map(String).slice(0, 5) : [];
        lines.push(`- Round ${req.round} (${req.status}): changed ${changed.join(", ") || "fields"}${changeSummary ? ` — ${changeSummary.slice(0, 260)}` : ""}`);
        if (unresolved.length) lines.push(`  - Reviser unresolved: ${unresolved.join("; ").slice(0, 400)}`);
        const fields = obj(diff.fields);
        for (const key of changed.slice(0, 4)) {
          const f = obj(fields[key]);
          if (Object.prototype.hasOwnProperty.call(f, "before") || Object.prototype.hasOwnProperty.call(f, "after")) {
            const before = valueToText(f.before).slice(0, 650).replace(/\s+/g, " ");
            const after = valueToText(f.after).slice(0, 650).replace(/\s+/g, " ");
            lines.push(`  - ${key} BEFORE: ${before}`);
            lines.push(`  - ${key} AFTER: ${after}`);
          }
        }
      }
    }
    if (priorRun) {
      const rec = obj(priorRun.recommendation);
      lines.push("### Previous Council review");
      lines.push(`- Run ${priorRun.id} (round ${Math.max(1, latest.round)}), mode ${priorRun.mode}, final ${priorRun.final_action}, verdict ${priorRun.verdict ?? "?"} (confidence ${priorRun.confidence ?? "?"})`);
      if (rec.summary) lines.push(`- Chairman summary: ${String(rec.summary).slice(0, 1_200)}`);
      const conditions = Array.isArray(rec.conditions) ? (rec.conditions as unknown[]).map(String).filter(Boolean) : [];
      if (conditions.length) {
        lines.push("- Required changes / conditions:");
        for (const c of conditions.slice(0, 8)) lines.push(`  - ${c.slice(0, 420)}`);
      }
      const reviewsRes = await pool.query<any>(
        `SELECT seat, status, verdict, summary, output FROM council_reviews
          WHERE run_id = $1 ORDER BY CASE seat WHEN 'evidence_auditor' THEN 1 WHEN 'skeptic_archivist' THEN 2 WHEN 'domain_data' THEN 3 WHEN 'privacy_scope' THEN 4 ELSE 5 END`,
        [priorRun.id],
      );
      const reviewerNotes: string[] = [];
      for (const rv of reviewsRes.rows) {
        if (rv.seat === "chairman") continue;
        const out = obj(rv.output);
        const required = Array.isArray(out.required_changes)
          ? (out.required_changes as unknown[]).map(String).filter(Boolean).slice(0, 4)
          : [];
        const summary = String(rv.summary || "").slice(0, 420);
        if (summary || required.length) {
          const bits = [`- ${rv.seat} (${rv.verdict ?? rv.status}): ${summary}`];
          for (const r of required) bits.push(`    - ${r.slice(0, 360)}`);
          reviewerNotes.push(bits.join("\n"));
        }
      }
      if (reviewerNotes.length) {
        lines.push("- Prior reviewer findings/required changes:");
        lines.push(reviewerNotes.join("\n").slice(0, 2_800));
      }
      lines.push("- Check each prior condition against the current draft and diff; do not accept new claims just because they were added.");
    }
    const text = lines.join("\n");
    return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 20)).trimEnd()}\n...(revision context truncated)` : text;
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Request creation
// ---------------------------------------------------------------------------

export interface CreateRevisionRequestInput {
  runId: string;
  targetKind: RevisionTargetKind;
  targetId: string;
  sourceKind?: string | null;
  parentKind?: string | null;
  parentId?: string | null;
  baseCandidateHash: string;
  baseSnapshot: TargetSnapshot;
  category: string;
  session?: { sessionId: string; directory?: string | null; agent?: string | null };
  fresh?: boolean;
  metadata?: Record<string, unknown>;
}

export async function createRevisionRequest(
  pool: Pool,
  input: CreateRevisionRequestInput,
): Promise<RevisionRequest> {
  const fresh = input.fresh === true;
  if (!fresh && !input.session?.sessionId) {
    throw new BrainError("invalid", "source session is required for /btw revision requests.");
  }
  const existing = await activeRevisionRequestForTarget(pool, input.targetKind, input.targetId);
  if (existing) throw new BrainError("conflict", "An active revision request already exists for this target.");
  const applied = await countAppliedRevisions(pool, input.targetKind, input.targetId);
  const round = applied + 1;
  const rootRes = await pool.query<{ id: string }>(
    `SELECT id FROM council_revision_requests WHERE target_kind = $1 AND target_id = $2 ORDER BY created_at ASC LIMIT 1`,
    [input.targetKind, input.targetId],
  );
  const rootId = rootRes.rows[0]?.id ?? null;
  const metadata = {
    category: input.category,
    targetTitle: input.baseSnapshot.title,
    ...(input.metadata ?? {}),
    ...(fresh ? { fresh: true, revisionMode: "fresh" } : { revisionMode: "btw" }),
  };
  const res = await pool.query<RevisionRequestRow>(
    `INSERT INTO council_revision_requests
       (council_run_id, target_kind, target_id, source_kind, parent_kind, parent_id,
        source_session_id, source_directory, source_agent, round, root_request_id,
        base_candidate_hash, base_snapshot, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb)
     RETURNING *`,
    [
      UUID_RE.test(input.runId) ? input.runId : null,
      input.targetKind,
      input.targetId,
      input.sourceKind ?? null,
      input.parentKind ?? null,
      input.parentId && UUID_RE.test(input.parentId) ? input.parentId : null,
      fresh ? null : input.session!.sessionId,
      fresh ? null : input.session?.directory ?? null,
      fresh ? "council-reviser" : input.session?.agent ?? null,
      round,
      rootId,
      input.baseCandidateHash,
      JSON.stringify(input.baseSnapshot),
      JSON.stringify(metadata),
    ],
  );
  const request = mapRevisionRequest(res.rows[0]);
  await auditRevision(pool, "council_revision_requested", {
    requestId: request.id,
    runId: request.councilRunId,
    targetKind: request.targetKind,
    targetId: request.targetId,
    round: request.round,
    mode: fresh ? "fresh" : "btw",
    sessionId: request.sourceSessionId ? request.sourceSessionId.slice(0, 24) : null,
  });
  return request;
}

export async function cancelRevisionRequest(pool: Pool, id: string, reason = "cancelled by owner"): Promise<RevisionRequest> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Revision request not found.");
  const res = await pool.query<RevisionRequestRow>(
    `UPDATE council_revision_requests
        SET status = 'cancelled', error = $2, updated_at = now()
      WHERE id = $1 AND status IN ('queued', 'running', 'reply_received')
      RETURNING *`,
    [id, redactSecrets(reason).slice(0, 240)],
  );
  if (res.rows[0]) {
    const request = mapRevisionRequest(res.rows[0]);
    await auditRevision(pool, "council_revision_cancel", {
      requestId: id,
      targetKind: request.targetKind,
      targetId: request.targetId,
      reason: "owner_cancel",
    });
    return request;
  }
  const existing = await getRevisionRequest(pool, id);
  if (!existing) throw new BrainError("not_found", "Revision request not found.");
  throw new BrainError("conflict", `Revision request is not active (status: ${existing.status}).`);
}

export async function requestRevisionForCompletedRun(
  pool: Pool,
  runId: string,
  options: { brainConfig?: BrainConfig } = {},
): Promise<RevisionRequest> {
  if (!UUID_RE.test(runId)) throw new BrainError("not_found", "Council run not found.");
  const runRes = await pool.query<any>("SELECT * FROM council_runs WHERE id = $1", [runId]);
  const run = runRes.rows[0];
  if (!run) throw new BrainError("not_found", "Council run not found.");
  if (run.status !== "completed") {
    throw new BrainError("conflict", `Only completed Council runs can be sent back (status: ${run.status}).`);
  }
  const rec = obj(run.recommendation);
  const verdict = run.verdict ?? rec.recommendation;
  if (verdict !== "needs_changes") {
    throw new BrainError("conflict", "Only a Council needs_changes recommendation can be sent back for revision.");
  }
  const brainConfig = options.brainConfig ?? loadConfig();
  const rev = brainConfig.council.revision;
  if (!rev.enabled) {
    throw new BrainError("conflict", "Council revision loop is disabled in config.");
  }
  const applied = await countAppliedRevisions(pool, run.target_kind, run.target_id);
  if (applied >= rev.maxRounds) {
    throw new BrainError("conflict", `Maximum revision rounds reached (${rev.maxRounds}).`);
  }
  const active = await activeRevisionRequestForTarget(pool, run.target_kind, run.target_id);
  if (active) throw new BrainError("conflict", "An active revision request already exists for this target.");
  const mod = await import("./council.ts");
  const candidate = await mod.loadCouncilCandidate(
    pool,
    run.target_kind,
    run.target_id,
    run.source_kind,
    run.parent_id ?? undefined,
  );
  if (!rev.categories.includes(candidate.category as any)) {
    throw new BrainError("conflict", `Category ${candidate.category} is not enabled for revision.`);
  }
  const perHour = await countRevisionRequestsLastHour(pool);
  if (perHour >= rev.maxPerHour) {
    throw new BrainError("conflict", `Hourly revision cap reached (${perHour}/${rev.maxPerHour}).`);
  }
  const session = await resolveSourceSession(pool, run.target_kind, run.target_id);
  if (!session) throw new BrainError("conflict", "No source session is available for this target.");
  const baseSnapshot = await snapshotTarget(pool, run.target_kind, run.target_id);
  return await createRevisionRequest(pool, {
    runId: run.id,
    targetKind: run.target_kind,
    targetId: run.target_id,
    sourceKind: run.source_kind,
    parentKind: run.parent_kind,
    parentId: run.parent_id,
    baseCandidateHash: candidate.candidateHash,
    baseSnapshot,
    category: candidate.category,
    session,
  });
}

export async function requestFreshRevisionForTarget(
  pool: Pool,
  input: { targetKind: RevisionTargetKind; targetId: string; runId?: string | null },
  options: { brainConfig?: BrainConfig } = {},
): Promise<RevisionRequest> {
  if (!UUID_RE.test(input.targetId)) throw new BrainError("not_found", "Revision target not found.");
  const brainConfig = options.brainConfig ?? loadConfig();
  const rev = brainConfig.council.revision;
  if (!rev.enabled) throw new BrainError("conflict", "Council revision loop is disabled in config.");
  const active = await activeRevisionRequestForTarget(pool, input.targetKind, input.targetId);
  if (active) throw new BrainError("conflict", "An active revision request already exists for this target.");
  const applied = await countAppliedRevisions(pool, input.targetKind, input.targetId);
  if (applied >= rev.maxRounds) {
    throw new BrainError("conflict", `Maximum revision rounds reached (${rev.maxRounds}).`);
  }
  const perHour = await countRevisionRequestsLastHour(pool);
  if (perHour >= rev.maxPerHour) {
    throw new BrainError("conflict", `Hourly revision cap reached (${perHour}/${rev.maxPerHour}).`);
  }
  await snapshotTarget(pool, input.targetKind, input.targetId);
  const mod = await import("./council.ts");
  const sourceKind =
    input.targetKind === "item"
      ? "manual_item"
      : input.targetKind === "episode"
        ? "manual_episode"
        : input.targetKind;
  const candidate = await mod.loadCouncilCandidate(
    pool,
    input.targetKind,
    input.targetId,
    sourceKind,
  );
  if (!rev.categories.includes(candidate.category as any)) {
    throw new BrainError("conflict", `Category ${candidate.category} is not enabled for revision.`);
  }
  if (
    candidate.sensitivity === null ||
    !councilScopeAllowed(brainConfig.council.auto.allowedScopes, candidate.scopeSlug)
  ) {
    throw new BrainError(
      "conflict",
      "Fresh-session revision is not available for this draft under the current auto policy.",
    );
  }
  let runId = input.runId && UUID_RE.test(input.runId) ? input.runId : null;
  let runRow: any = null;
  if (runId) {
    runRow = (await pool.query(`SELECT * FROM council_runs WHERE id = $1`, [runId])).rows[0] ?? null;
    if (!runRow || runRow.status !== "completed") {
      throw new BrainError("conflict", "The selected Council run is not completed.");
    }
  } else {
    runRow = (
      await pool.query(
        `SELECT * FROM council_runs
           WHERE target_kind = $1 AND target_id = $2 AND status = 'completed'
             AND recommendation IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
        [input.targetKind, input.targetId],
      )
    ).rows[0] ?? null;
    if (!runRow) {
      throw new BrainError("conflict", "Run Council on this draft first, then request a fresh revision.");
    }
    runId = runRow.id;
  }
  const baseSnapshot = await snapshotTarget(pool, input.targetKind, input.targetId);
  return await createRevisionRequest(pool, {
    runId: runId!,
    targetKind: input.targetKind,
    targetId: input.targetId,
    sourceKind: candidate.sourceKind,
    parentKind: candidate.parentKind ?? null,
    parentId: candidate.parentId ?? null,
    baseCandidateHash: candidate.candidateHash,
    baseSnapshot,
    category: candidate.category,
    fresh: true,
    metadata: { fresh: true, requestedBy: "owner", revisionMode: "fresh" },
  });
}

export async function getRevisionShow(pool: Pool, id: string): Promise<Record<string, unknown>> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Revision request not found.");
  const request = await getRevisionRequest(pool, id);
  if (!request) throw new BrainError("not_found", "Revision request not found.");
  const runIds = [request.councilRunId, request.nextRunId].filter((x): x is string => Boolean(x));
  let runs: Array<Record<string, unknown>> = [];
  if (runIds.length > 0) {
    const res = await pool.query<any>(
      `SELECT id, status, mode, final_action, verdict, confidence, revision_round, revision_request_id,
              revision_of_run_id, created_at, finished_at
         FROM council_runs WHERE id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [runIds],
    );
    runs = res.rows.map((r) => ({
      id: r.id,
      status: r.status,
      mode: r.mode,
      finalAction: r.final_action,
      verdict: r.verdict,
      confidence: r.confidence === null ? null : Number(r.confidence),
      revisionRound: Number(r.revision_round ?? 0),
      revisionRequestId: r.revision_request_id,
      revisionOfRunId: r.revision_of_run_id,
      createdAt: toIso(r.created_at),
      finishedAt: toIso(r.finished_at),
    }));
  }
  return {
    request,
    diff: request.diff,
    snapshots: {
      base: request.baseSnapshot,
      revised: request.revisedSnapshot,
    },
    runs,
  };
}

// ---------------------------------------------------------------------------
// Apply revision proposal
// ---------------------------------------------------------------------------

async function rebuildChunksInTx(
  client: Queryable,
  owner: {
    ownerType: "item" | "episode";
    ownerId: string;
    scopeId: string;
    sensitivity: number;
    title: string;
    text: string;
    aliases?: string[];
    metadata: Record<string, unknown>;
  },
): Promise<string[]> {
  await client.query("DELETE FROM chunks WHERE owner_type = $1 AND owner_id = $2", [owner.ownerType, owner.ownerId]);
  const parts = chunkText(owner.text || owner.title, 1200);
  if (parts.length === 0) return [];
  const aliases = normalizeAliases(owner.aliases ?? []);
  if (aliases.length > 0) parts[0] = `Aliases: ${aliases.join(", ")}\n\n${parts[0]}`;
  const ids: string[] = [];
  for (let ordinal = 0; ordinal < parts.length; ordinal++) {
    const result = await client.query<{ id: string }>(
      `INSERT INTO chunks (owner_type, owner_id, scope_id, sensitivity, ordinal, title, text, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id`,
      [
        owner.ownerType,
        owner.ownerId,
        owner.scopeId,
        owner.sensitivity,
        ordinal,
        owner.title,
        parts[ordinal],
        JSON.stringify(owner.metadata),
      ],
    );
    ids.push(result.rows[0].id);
  }
  return ids;
}

async function transitionActiveRevision(
  pool: Pool,
  requestId: string,
  status: RevisionStatus,
  error: string | null,
  extra?: { diff?: RevisionDiff; revised?: TargetSnapshot },
): Promise<boolean> {
  let res;
  if (extra?.diff && extra.revised) {
    res = await pool.query(
      `UPDATE council_revision_requests
          SET status = $2, error = $3, diff = $4::jsonb, revised_snapshot = $5::jsonb, updated_at = now()
        WHERE id = $1 AND status IN ('queued', 'running', 'reply_received')`,
      [requestId, status, error, JSON.stringify(extra.diff), JSON.stringify(extra.revised)],
    );
  } else {
    res = await pool.query(
      `UPDATE council_revision_requests
          SET status = $2, error = $3, updated_at = now()
        WHERE id = $1 AND status IN ('queued', 'running', 'reply_received')`,
      [requestId, status, error],
    );
  }
  return (res.rowCount ?? 0) > 0;
}

async function markConflictIfActive(
  pool: Pool,
  request: RevisionRequest,
  error: string,
  audit = true,
): Promise<boolean> {
  const updated = await transitionActiveRevision(pool, request.id, "conflict", error);
  if (updated && audit) {
    await auditRevision(pool, "council_revision_failed", {
      requestId: request.id,
      targetKind: request.targetKind,
      targetId: request.targetId,
      status: "conflict",
      error,
    });
  }
  return updated;
}

export async function applyRevisionProposal(
  pool: Pool,
  requestId: string,
  proposal: ParsedRevisionProposal,
  options: { brainConfig?: BrainConfig } = {},
): Promise<RevisionApplyResult> {
  const request = await getRevisionRequest(pool, requestId);
  if (!request) throw new BrainError("not_found", "Revision request not found.");
  if (!["reply_received", "running"].includes(request.status)) {
    return { status: "conflict", requestId, error: `revision request status is ${request.status}` };
  }
  let candidateHash = "";
  try {
    const mod = await import("./council.ts");
    const candidate = await mod.loadCouncilCandidate(
      pool,
      request.targetKind,
      request.targetId,
      (request.sourceKind as any) ?? undefined,
      request.parentId ?? undefined,
    );
    candidateHash = candidate.candidateHash;
  } catch (error) {
    const conflictError = `target no longer eligible for revision: ${sanitizeRevisionError(error)}`;
    if (!(await markConflictIfActive(pool, request, conflictError))) {
      return { status: "conflict", requestId: request.id, error: "revision request is no longer active" };
    }
    return { status: "conflict", requestId: request.id, error: conflictError };
  }
  if (candidateHash !== request.baseCandidateHash) {
    const conflictError = "target changed since revision request; not overwriting";
    if (!(await markConflictIfActive(pool, request, conflictError))) {
      return { status: "conflict", requestId: request.id, error: "revision request is no longer active" };
    }
    return { status: "conflict", requestId: request.id, error: conflictError };
  }

  let current: TargetSnapshot;
  try {
    current = await snapshotTarget(pool, request.targetKind, request.targetId);
  } catch (error) {
    const conflictError = sanitizeRevisionError(error);
    if (!(await markConflictIfActive(pool, request, conflictError))) {
      return { status: "conflict", requestId: request.id, error: "revision request is no longer active" };
    }
    return { status: "conflict", requestId: request.id, error: conflictError };
  }
  const revised = applyProposalToSnapshot(current, request.targetKind, proposal.revision);
  const diff = computeRevisionDiff(current, revised);
  if (diff.changedFields.length === 0) {
    const updated = await transitionActiveRevision(pool, request.id, "no_change", "revision produced no changes", {
      diff,
      revised,
    });
    if (!updated) {
      return { status: "conflict", requestId: request.id, error: "revision request is no longer active" };
    }
    await auditRevision(pool, "council_revision_failed", {
      requestId: request.id,
      targetKind: request.targetKind,
      targetId: request.targetId,
      status: "no_change",
    });
    return { status: "no_change", requestId: request.id, revisedSnapshot: revised, diff };
  }

  const now = new Date().toISOString();
  const summaryText = summarizeText(proposal.changeSummary || diff.summary, 300);
  let chunkIds: string[] = [];
  try {
    await withTransaction(pool, async (client) => {
      const lock = await client.query<{ status: string }>(
        "SELECT status FROM council_revision_requests WHERE id = $1 FOR UPDATE",
        [request.id],
      );
      const lockedStatus = lock.rows[0]?.status;
      if (lockedStatus !== "reply_received" && lockedStatus !== "running") {
        throw new BrainError("conflict", `revision request is no longer active (status: ${lockedStatus ?? "missing"})`);
      }
      if (request.targetKind === "item") {
        const curRes = await client.query<any>("SELECT metadata, kind, scope_id, sensitivity, status FROM items WHERE id = $1 FOR UPDATE", [request.targetId]);
        const cur = curRes.rows[0];
        if (!cur || cur.status !== "pending_review") throw new BrainError("conflict", "target is no longer pending_review");
        const txSnap = await snapshotTarget(client, "item", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const prevMeta = obj(cur.metadata);
        const nextCount = Number(prevMeta.revisionCount ?? 0) + 1;
        const metaPatch = {
          revisionCount: nextCount,
          lastRevisionRequestId: request.id,
          lastRevisionRound: request.round,
          lastRevisedAt: now,
          lastRevisionSummary: summaryText,
          revisedBySessionId: request.sourceSessionId,
          lastRevisionOfRunId: request.councilRunId,
        };
        const updated = await client.query(
          `UPDATE items SET title = $2, body = $3, summary = $4, metadata = metadata || $5::jsonb, updated_at = now()
            WHERE id = $1 AND status = 'pending_review'`,
          [
            request.targetId,
            redactSecrets(String(revised.fields.title ?? curRes.rows[0].title ?? "")),
            redactSecrets(String(revised.fields.body ?? "")),
            redactSecrets(String(revised.fields.summary ?? "")),
            JSON.stringify(metaPatch),
          ],
        );
        if ((updated.rowCount ?? 0) === 0) throw new BrainError("conflict", "target changed before revision apply");
        chunkIds = await rebuildChunksInTx(client, {
          ownerType: "item",
          ownerId: request.targetId,
          scopeId: String(cur.scope_id),
          sensitivity: Number(cur.sensitivity),
          title: redactSecrets(String(revised.fields.title ?? "")),
          text: redactSecrets(String(revised.fields.body || revised.fields.title || "")),
          aliases: Array.isArray(current.context.aliases) ? (current.context.aliases as string[]) : [],
          metadata: { kind: cur.kind, pendingReview: true },
        });
      } else if (request.targetKind === "episode") {
        const curRes = await client.query<any>("SELECT metadata, scope_id, sensitivity, status FROM episodes WHERE id = $1 FOR UPDATE", [request.targetId]);
        const cur = curRes.rows[0];
        if (!cur || cur.status !== "pending_review") throw new BrainError("conflict", "target is no longer pending_review");
        const txSnap = await snapshotTarget(client, "episode", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const prevMeta = obj(cur.metadata);
        const nextCount = Number(prevMeta.revisionCount ?? 0) + 1;
        const metaPatch = {
          revisionCount: nextCount,
          lastRevisionRequestId: request.id,
          lastRevisionRound: request.round,
          lastRevisedAt: now,
          lastRevisionSummary: summaryText,
          revisedBySessionId: request.sourceSessionId,
        };
        const updated = await client.query(
          `UPDATE episodes SET title = $2, summary = $3, metadata = metadata || $4::jsonb
            WHERE id = $1 AND status = 'pending_review'`,
          [
            request.targetId,
            redactSecrets(String(revised.fields.title ?? "")),
            redactSecrets(String(revised.fields.summary ?? "")),
            JSON.stringify(metaPatch),
          ],
        );
        if ((updated.rowCount ?? 0) === 0) throw new BrainError("conflict", "target changed before revision apply");
        chunkIds = await rebuildChunksInTx(client, {
          ownerType: "episode",
          ownerId: request.targetId,
          scopeId: String(cur.scope_id),
          sensitivity: Number(cur.sensitivity),
          title: redactSecrets(String(revised.fields.title ?? "")),
          text: redactSecrets(String(revised.fields.summary ?? "")),
          metadata: { pendingReview: true },
        });
      } else if (request.targetKind === "wiki_page") {
        const curRes = await client.query<any>("SELECT metadata, status FROM page_drafts WHERE id = $1 FOR UPDATE", [request.targetId]);
        const cur = curRes.rows[0];
        if (!cur || cur.status !== "pending_review") throw new BrainError("conflict", "page draft is no longer pending_review");
        const txSnap = await snapshotTarget(client, "wiki_page", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const prevMeta = obj(cur.metadata);
        const nextCount = Number(prevMeta.revisionCount ?? 0) + 1;
        const metaPatch = {
          revisionCount: nextCount,
          lastRevisionRequestId: request.id,
          lastRevisionRound: request.round,
          lastRevisedAt: now,
          lastRevisionSummary: summaryText,
          revisedBySessionId: request.sourceSessionId,
        };
        const aliases = normalizeAliases(Array.isArray(revised.fields.aliases) ? (revised.fields.aliases as string[]) : []);
        const updated = await client.query(
          `UPDATE page_drafts
              SET title = $2, body = $3, aliases = $4::text[], metadata = metadata || $5::jsonb, updated_at = now()
            WHERE id = $1 AND status = 'pending_review'`,
          [
            request.targetId,
            redactSecrets(String(revised.fields.title ?? curRes.rows[0].title ?? "")),
            redactSecrets(String(revised.fields.body ?? "")),
            aliases,
            JSON.stringify(metaPatch),
          ],
        );
        if ((updated.rowCount ?? 0) === 0) throw new BrainError("conflict", "page draft changed before revision apply");
      } else if (request.targetKind === "ontology_term") {
        const curRes = await client.query<any>("SELECT metadata, status FROM ontology_terms WHERE id = $1 FOR UPDATE", [request.targetId]);
        const cur = curRes.rows[0];
        if (!cur || cur.status !== "pending_review") throw new BrainError("conflict", "ontology term is no longer pending_review");
        const txSnap = await snapshotTarget(client, "ontology_term", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const prevMeta = obj(cur.metadata);
        const nextCount = Number(prevMeta.revisionCount ?? 0) + 1;
        const metaPatch = {
          revisionCount: nextCount,
          lastRevisionRequestId: request.id,
          lastRevisionRound: request.round,
          lastRevisedAt: now,
          lastRevisionSummary: summaryText,
          revisedBySessionId: request.sourceSessionId,
        };
        const aliases = normalizeAliases(Array.isArray(revised.fields.aliases) ? revised.fields.aliases : []);
        await client.query(
          `UPDATE ontology_terms SET definition = $2, aliases = $3::text[], metadata = metadata || $4::jsonb, updated_at = now()
            WHERE id = $1 AND status = 'pending_review'`,
          [
            request.targetId,
            redactSecrets(String(revised.fields.definition ?? "")),
            aliases,
            JSON.stringify(metaPatch),
          ],
        );
        const mappingDescriptions = obj(revised.fields.mappingDescriptions);
        for (const [key, desc] of Object.entries(mappingDescriptions)) {
          const parts = key.split(".");
          if (parts.length < 3) continue;
          const column = parts.pop()!;
          const table = parts.pop()!;
          const schema = parts.join(".");
          await client.query(
            `UPDATE ontology_term_columns tc
                SET description = $5
               FROM ontology_entities e, ontology_columns c
              WHERE tc.term_id = $1 AND tc.entity_id = e.id AND tc.column_id = c.id
                AND e.schema_name = $2 AND e.table_name = $3 AND c.column_name = $4`,
            [request.targetId, schema, table, column, redactSecrets(String(desc ?? "")).slice(0, 1_000)],
          );
        }
      } else if (request.targetKind === "ontology_join") {
        const curRes = await client.query<any>("SELECT status FROM ontology_joins WHERE id = $1 FOR UPDATE", [request.targetId]);
        if (!curRes.rows[0] || curRes.rows[0].status !== "pending_review") {
          throw new BrainError("conflict", "ontology join is no longer pending_review");
        }
        const txSnap = await snapshotTarget(client, "ontology_join", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const updated = await client.query(
          `UPDATE ontology_joins SET description = $2, updated_at = now()
            WHERE id = $1 AND status = 'pending_review'`,
          [request.targetId, redactSecrets(String(revised.fields.description ?? ""))],
        );
        if ((updated.rowCount ?? 0) === 0) throw new BrainError("conflict", "ontology join is no longer pending_review");
      } else if (request.targetKind === "ontology_sql_attribute") {
        const curRes = await client.query<any>("SELECT status FROM ontology_sql_attributes WHERE id = $1 FOR UPDATE", [request.targetId]);
        if (!curRes.rows[0] || curRes.rows[0].status !== "pending_review") {
          throw new BrainError("conflict", "ontology SQL calculation is no longer pending_review");
        }
        const txSnap = await snapshotTarget(client, "ontology_sql_attribute", request.targetId);
        if (JSON.stringify(txSnap.fields) !== JSON.stringify(current.fields)) {
          throw new BrainError("conflict", "target changed before revision apply");
        }
        const updated = await client.query(
          `UPDATE ontology_sql_attributes SET description = $2, updated_at = now()
            WHERE id = $1 AND status = 'pending_review'`,
          [request.targetId, redactSecrets(String(revised.fields.description ?? ""))],
        );
        if ((updated.rowCount ?? 0) === 0) throw new BrainError("conflict", "ontology SQL calculation is no longer pending_review");
      }
      await client.query(
        `UPDATE council_revision_requests
            SET status = 'applied', revised_snapshot = $2::jsonb, diff = $3::jsonb, applied_at = $4, updated_at = now(), error = NULL
          WHERE id = $1`,
        [request.id, JSON.stringify(revised), JSON.stringify(diff), now],
      );
      await client.query(
        `INSERT INTO audit_log (agent_id, action, allowed, detail) VALUES ($1, $2, $3, $4::jsonb)`,
        [
          "council",
          "council_revision_applied",
          true,
          JSON.stringify({
            requestId: request.id,
            runId: request.councilRunId,
            targetKind: request.targetKind,
            targetId: request.targetId,
            round: request.round,
            mode: request.metadata?.fresh === true ? "fresh" : "btw",
            changedFields: diff.changedFields,
            stats: diff.stats,
          }),
        ],
      );
    });
  } catch (error) {
    const status: RevisionStatus = error instanceof BrainError && error.code === "conflict" ? "conflict" : "send_failed";
    const errText = sanitizeRevisionError(error);
    const updated = await transitionActiveRevision(pool, request.id, status, errText);
    if (!updated) {
      return { status: "conflict", requestId: request.id, error: "revision request is no longer active" };
    }
    await auditRevision(pool, "council_revision_failed", {
      requestId: request.id,
      targetKind: request.targetKind,
      targetId: request.targetId,
      status,
      error: errText,
    });
    return { status: "conflict", requestId: request.id, error: errText };
  }

  if (chunkIds.length > 0) {
    try {
      await tryEmbedChunkIds(pool, chunkIds, options.brainConfig ?? loadConfig());
    } catch {
      // best effort embedding
    }
  }
  return { status: "applied", requestId: request.id, revisedSnapshot: revised, diff, chunkIds };
}

// ---------------------------------------------------------------------------
// Dispatcher (server plugin scheduler)
// ---------------------------------------------------------------------------

function normalizeGenerateTokens(raw: Record<string, unknown> | undefined): {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  tokenSource: "reported" | "missing";
} {
  if (!raw || typeof raw !== "object") {
    return { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, tokenSource: "missing" };
  }
  const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };
  const cache = obj(raw.cache);
  const input = num(raw.input ?? raw.input_tokens ?? raw.prompt_tokens);
  const output = num(raw.output ?? raw.output_tokens ?? raw.completion_tokens);
  const cacheRead = num(cache.read ?? raw.cacheRead ?? raw.cache_read_input_tokens ?? raw.cache_read_tokens);
  const cacheWrite = num(cache.write ?? raw.cacheWrite ?? raw.cache_creation_input_tokens ?? raw.cache_write_tokens);
  const reported = input !== null || output !== null || cacheRead !== null || cacheWrite !== null;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    tokenSource: reported ? "reported" : "missing",
  };
}

async function markRevisionFailed(
  pool: Pool,
  request: RevisionRequest,
  status: RevisionStatus,
  error: string,
  options: { notifyTitle?: string; notifyBody?: string } = {},
): Promise<boolean> {
  const clean = sanitizeRevisionError(error);
  const updated = await transitionActiveRevision(pool, request.id, status, clean);
  if (!updated) return false;
  await auditRevision(pool, "council_revision_failed", {
    requestId: request.id,
    runId: request.councilRunId,
    targetKind: request.targetKind,
    targetId: request.targetId,
    round: request.round,
    status,
    error: clean,
  });
  // Autonomous Council: unresolved revisions auto-reject the pending target
  // (restorable) instead of leaving it in the owner queue.
  try {
    const councilMod = await import("./council.ts");
    await councilMod.autoRejectAfterRevisionFailure(pool, {
      targetKind: request.targetKind,
      targetId: request.targetId,
      requestId: request.id,
      status,
      reason: clean,
    });
  } catch {
    // best effort; audit above remains authoritative
  }
  return true;
}

function revisionBackoffMs(attempts: number, cfg: BrainConfig["council"]): number {
  const base = cfg.resilience?.retryBaseMs ?? 60_000;
  const max = cfg.resilience?.retryMaxMs ?? 1_800_000;
  const exp = Math.max(0, Number(attempts) || 1) - 1;
  return Math.min(max, Math.round(base * Math.pow(2, Math.min(exp, 10))));
}

async function switchRevisionToFresh(
  pool: Pool,
  request: RevisionRequest,
  reasonText: string,
): Promise<RevisionRequest | null> {
  const res = await pool.query<RevisionRequestRow>(
    `UPDATE council_revision_requests
        SET status = 'queued', source_session_id = NULL, source_directory = NULL,
            source_agent = 'council-reviser',
            metadata = metadata || $2::jsonb,
            error = $3, defer_reason = 'fresh_fallback', next_attempt_at = now(),
            started_at = NULL, updated_at = now()
      WHERE id = $1 AND status IN ('queued', 'running', 'reply_received')
      RETURNING *`,
    [
      request.id,
      JSON.stringify({ fresh: true, revisionMode: "fresh", autoFreshFrom: "btw", autoFreshReason: reasonText.slice(0, 600) }),
      reasonText.slice(0, 600),
    ],
  );
  if (!res.rows[0]) return null;
  await auditRevision(pool, "council_revision_fresh_fallback", {
    requestId: request.id,
    runId: request.councilRunId,
    targetKind: request.targetKind,
    targetId: request.targetId,
    round: request.round,
    reason: reasonText.slice(0, 300),
  });
  return mapRevisionRequest(res.rows[0]);
}

async function deferRevisionRequest(
  pool: Pool,
  request: RevisionRequest,
  input: { error: string; reason: string; cfg: BrainConfig },
): Promise<void> {
  const nextAttempts = Math.max(0, Number(request.attempts) || 0) + 1;
  const delay = revisionBackoffMs(nextAttempts, input.cfg.council);
  const nextAt = new Date(Date.now() + delay).toISOString();
  const res = await pool.query<RevisionRequestRow>(
    `UPDATE council_revision_requests
        SET status = 'queued', error = $2, defer_reason = $3, next_attempt_at = $4,
            attempts = attempts + 1, started_at = NULL, updated_at = now()
      WHERE id = $1 AND status IN ('queued', 'running', 'reply_received')
      RETURNING *`,
    [request.id, input.error.slice(0, 800), input.reason.slice(0, 80), nextAt],
  );
  if (!res.rows[0]) return;
  await auditRevision(pool, "council_revision_deferred", {
    requestId: request.id,
    runId: request.councilRunId,
    targetKind: request.targetKind,
    targetId: request.targetId,
    round: request.round,
    reason: input.reason,
    attempts: nextAttempts,
    nextAttemptAt: nextAt,
    error: input.error.slice(0, 300),
  });
  const threshold = input.cfg.council.resilience?.persistentAlertAfterAttempts ?? 3;
  if (nextAttempts >= threshold) {
    try {
      await notifyCouncilSystemAlert(pool, {
        kind: input.reason === "transport" ? "scheduler" : "provider",
        title: "Council revision repeatedly deferred: queued for retry",
        body: `Revision for ${request.targetKind} ${request.targetId.slice(0, 8)} has been deferred ${nextAttempts} time(s) (${input.reason}). It stays queued and retries automatically. Error: ${input.error.slice(0, 240)}`,
        dedupeKey: `council:revision:alert:${request.id}`,
        payload: {
          requestId: request.id,
          targetKind: request.targetKind,
          targetId: request.targetId,
          attempts: nextAttempts,
          reason: input.reason,
          error: input.error.slice(0, 400),
        },
      });
    } catch {
      // best effort
    }
  }
}

async function safeRecordRevisionModelCall(pool: Pool, input: Parameters<typeof recordModelCall>[1]): Promise<void> {
  try {
    await recordModelCall(pool, input);
  } catch {
    // telemetry is best effort; never break revision dispatch
  }
}

export type FreshRevisionRunner = (input: {
  prompt: string;
  model: string;
  timeoutMs: number;
}) => Promise<CouncilGenerateResult>;

export async function defaultFreshRevisionRunner(input: {
  prompt: string;
  model: string;
  timeoutMs: number;
}): Promise<CouncilGenerateResult> {
  const councilMod = await import("./council.ts");
  const res = await councilMod.defaultCouncilRunner({
    agent: "council-reviser",
    prompt: input.prompt,
    title: "council revision fresh",
    model: input.model,
    timeoutMs: input.timeoutMs,
  });
  return {
    text: res.answer ?? "",
    tokens: res.tokens,
    cost: res.cost,
  };
}

export interface ProcessRevisionResult {
  processed: number;
  applied: number;
  failed: number;
  deferred: number;
  timedOutStale: number;
}

export async function processRevisionRequests(
  pool: Pool,
  messenger?: CouncilSessionMessenger | null,
  options: { brainConfig?: BrainConfig; limit?: number; freshRunner?: FreshRevisionRunner; sourceId?: string } = {},
): Promise<ProcessRevisionResult> {
  const brainConfig = options.brainConfig ?? loadConfig();
  const rev = brainConfig.council.revision;
  const localSourceId = resolveLocalSourceId(options.sourceId ?? brainConfig.telemetry?.sourceId);
  const sessionGraceMs = Math.max(Number(rev.replyTimeoutMs) || 0, 60_000);
  const out: ProcessRevisionResult = { processed: 0, applied: 0, failed: 0, deferred: 0, timedOutStale: 0 };

  // Recover requests stuck in "running" after a crash/restart.
  try {
    const stale = await pool.query<RevisionRequestRow>(
      `UPDATE council_revision_requests
          SET status = 'queued', error = 'revision generation interrupted (stale running)',
              defer_reason = 'interrupted', next_attempt_at = now(), started_at = NULL,
              attempts = attempts + 1, updated_at = now()
        WHERE status = 'running' AND started_at < now() - ($1 * interval '1 millisecond')
        RETURNING *`,
      [Math.max(rev.replyTimeoutMs, 60_000)],
    );
    for (const row of stale.rows) {
      const req = mapRevisionRequest(row);
      out.timedOutStale += 1;
      await auditRevision(pool, "council_revision_deferred", {
        requestId: req.id,
        status: "interrupted",
        targetKind: req.targetKind,
        targetId: req.targetId,
      });
    }
  } catch {
    // ignore recovery failures
  }
  if (!rev.enabled) return out;

  const limit = Math.min(Math.max(Math.round(Number(options.limit ?? 2)) || 2, 1), 20);
  const queued = await pool.query<RevisionRequestRow>(
    `SELECT * FROM council_revision_requests
      WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= now())
      ORDER BY COALESCE(next_attempt_at, created_at) ASC, id ASC LIMIT 25`,
  );
  for (const row of queued.rows) {
    if (out.processed >= limit) break;
    let request = mapRevisionRequest(row);

    // Target still pending?
    let snapshot: TargetSnapshot;
    try {
      snapshot = await snapshotTarget(pool, request.targetKind, request.targetId);
    } catch (error) {
      const marked = await markRevisionFailed(pool, request, "conflict", sanitizeRevisionError(error), {
        notifyTitle: "Council revision target unavailable",
        notifyBody: `Revision request ${request.id.slice(0, 8)} stopped because the target is no longer available: ${sanitizeRevisionError(error)}`,
      });
      if (marked) out.failed += 1;
      continue;
    }
    const currentSnapshot = snapshot;
    // Ensure pending status specifically (ontology status values checked below).
    try {
      if (request.targetKind === "item") {
        const s = await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("item is no longer pending_review");
      } else if (request.targetKind === "episode") {
        const s = await pool.query<{ status: string }>("SELECT status FROM episodes WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("episode is no longer pending_review");
      } else if (request.targetKind === "ontology_term") {
        const s = await pool.query<{ status: string }>("SELECT status FROM ontology_terms WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("ontology term is no longer pending_review");
      } else if (request.targetKind === "ontology_join") {
        const s = await pool.query<{ status: string }>("SELECT status FROM ontology_joins WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("ontology join is no longer pending_review");
      } else if (request.targetKind === "ontology_sql_attribute") {
        const s = await pool.query<{ status: string }>("SELECT status FROM ontology_sql_attributes WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("ontology SQL attribute is no longer pending_review");
      } else if (request.targetKind === "wiki_page") {
        const s = await pool.query<{ status: string }>("SELECT status FROM page_drafts WHERE id = $1", [request.targetId]);
        if (s.rows[0]?.status !== "pending_review") throw new Error("page draft is no longer pending_review");
      }
    } catch (error) {
      const marked = await markRevisionFailed(pool, request, "conflict", sanitizeRevisionError(error), {
        notifyTitle: "Council revision target changed",
        notifyBody: `Revision request ${request.id.slice(0, 8)} stopped: ${sanitizeRevisionError(error)}`,
      });
      if (marked) out.failed += 1;
      continue;
    }

    let freshMode = request.metadata?.fresh === true;
    let session: CouncilSessionInfo | null = null;
    let claimedRow: RevisionRequestRow | null = null;

    const convertToFresh = async (reasonText: string): Promise<boolean> => {
      if (rev.autoFreshRevision === false) return false;
      const switched = await switchRevisionToFresh(pool, request, reasonText);
      if (!switched) return false;
      request = switched;
      freshMode = true;
      return true;
    };

    if (!freshMode) {
      if (!request.sourceSessionId) {
        if (await convertToFresh("source session missing; automatic fresh revision fallback")) {
          // fall through to fresh claim below
        } else {
          const marked = await markRevisionFailed(pool, request, "no_session", "no source session recorded for target");
          if (marked) out.failed += 1;
          continue;
        }
      } else if (!messenger) {
        if (await convertToFresh("no session messenger available; automatic fresh revision fallback")) {
          // fall through to fresh claim below
        } else {
          continue;
        }
      } else {
        const busy = await pool.query<{ id: string }>(
          `SELECT id FROM council_revision_requests
            WHERE status = 'running' AND source_session_id = $1 AND id <> $2 LIMIT 1`,
          [request.sourceSessionId, request.id],
        );
        if (busy.rows[0]) continue;

        let sessionError: string | null = null;
        try {
          session = await messenger.getSession(request.sourceSessionId);
        } catch (error) {
          sessionError = `could not open source session: ${sanitizeRevisionError(error)}`;
        }
        if (!sessionError && !session) {
          // Only the host that owns the OpenCode session database can run /btw.
          // Leave other hosts' requests queued for that host; fall back only after
          // a grace period when the session is genuinely gone.
          if (await sessionOwnedByOtherSource(pool, request.sourceSessionId, localSourceId)) {
            out.deferred += 1;
            continue;
          }
          const ageMs = Date.now() - new Date(request.createdAt).getTime();
          if (Number.isFinite(ageMs) && ageMs < sessionGraceMs) {
            out.deferred += 1;
            continue;
          }
          sessionError = "source session not found";
        } else if (!sessionError && session?.archived) {
          sessionError = "source session is archived";
        }
        if (sessionError) {
          if (await convertToFresh(`${sessionError}; automatic fresh revision fallback`)) {
            // fall through to fresh claim below
          } else {
            const timeoutLike = /timeout|timed out/i.test(sessionError);
            const marked = await markRevisionFailed(
              pool,
              request,
              timeoutLike ? "reply_timeout" : "no_session",
              sessionError,
            );
            if (marked) out.failed += 1;
            continue;
          }
        } else if (session?.busy) {
          continue;
        } else if (!freshMode) {
          try {
            claimedRow = await withTransaction(pool, async (client) => {
              await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
                `council_revision_session:${request.sourceSessionId}`,
              ]);
              const busyInTx = await client.query<{ id: string }>(
                `SELECT id FROM council_revision_requests
                  WHERE status = 'running' AND source_session_id = $1 AND id <> $2 LIMIT 1`,
                [request.sourceSessionId, request.id],
              );
              if (busyInTx.rows[0]) return null;
              const claim = await client.query<RevisionRequestRow>(
                `UPDATE council_revision_requests
                    SET status = 'running', started_at = now(), next_attempt_at = NULL,
                        defer_reason = NULL, updated_at = now(),
                        source_directory = COALESCE($2, source_directory),
                        source_agent = COALESCE($3, source_agent)
                  WHERE id = $1 AND status = 'queued' RETURNING *`,
                [request.id, session!.directory ?? null, session!.agent ?? null],
              );
              return claim.rows[0] ?? null;
            });
          } catch {
            continue;
          }
        }
      }
    }
    if (freshMode && !claimedRow) {
      try {
        const claim = await pool.query<RevisionRequestRow>(
          `UPDATE council_revision_requests
              SET status = 'running', started_at = now(), next_attempt_at = NULL,
                  defer_reason = NULL, updated_at = now(),
                  source_agent = COALESCE(source_agent, 'council-reviser')
            WHERE id = $1 AND status = 'queued' RETURNING *`,
          [request.id],
        );
        claimedRow = claim.rows[0] ?? null;
      } catch {
        continue;
      }
    }
    if (!claimedRow) continue;
    const running = mapRevisionRequest(claimedRow);
    out.processed += 1;

    // Load run/review context.
    let runInfo: RevisionRunInfo = {
      id: running.councilRunId ?? "",
      verdict: null,
      confidence: null,
      finalAction: "sent_back",
      mode: brainConfig.council.mode,
      recommendation: {},
    };
    let reviews: RevisionReviewInfo[] = [];
    if (running.councilRunId) {
      try {
        const rr = await pool.query<any>("SELECT * FROM council_runs WHERE id = $1", [running.councilRunId]);
        const rowRun = rr.rows[0];
        if (rowRun) {
          runInfo = {
            id: rowRun.id,
            verdict: rowRun.verdict,
            confidence: rowRun.confidence === null ? null : Number(rowRun.confidence),
            finalAction: rowRun.final_action,
            mode: rowRun.mode,
            recommendation: obj(rowRun.recommendation),
          };
        }
        const rv = await pool.query<any>(
          `SELECT seat, status, verdict, summary, output FROM council_reviews WHERE run_id = $1`,
          [running.councilRunId],
        );
        reviews = rv.rows.map((r) => ({
          seat: r.seat,
          status: r.status,
          verdict: r.verdict,
          summary: r.summary,
          output: obj(r.output),
        }));
      } catch {
        // continue with minimal context
      }
    }
    const prevRequests = (
      await pool.query<RevisionRequestRow>(
        `SELECT * FROM council_revision_requests
          WHERE target_kind = $1 AND target_id = $2 AND id <> $3 AND created_at <= $4
          ORDER BY round ASC, created_at ASC LIMIT 6`,
        [running.targetKind, running.targetId, running.id, running.createdAt],
      )
    ).rows.map(mapRevisionRequest);
    let freshEvidence: string | undefined;
    if (freshMode) {
      try {
        const councilMod = await import("./council.ts");
        const cand = await councilMod.loadCouncilCandidate(
          pool,
          running.targetKind,
          running.targetId,
          (running.sourceKind as any) ?? undefined,
          running.parentId ?? undefined,
        );
        freshEvidence = (await councilMod.buildCouncilEvidence(pool, cand, brainConfig)).text;
      } catch {
        freshEvidence = undefined;
      }
    }
    const built = buildRevisionPrompt({
      request: { ...running, baseSnapshot: currentSnapshot },
      run: runInfo,
      reviews,
      previousRequests: prevRequests,
      fresh: freshMode,
      evidenceText: freshEvidence,
    });
    await pool.query(
      "UPDATE council_revision_requests SET brief = $2::jsonb, updated_at = now() WHERE id = $1",
      [running.id, JSON.stringify(built.brief)],
    );

    const freshModel = brainConfig.council.seats.chairman;
    const modelLabel = freshMode ? freshModel : session?.model || "session";
    const providerLabel = freshMode
      ? freshModel.toLowerCase().startsWith("local/")
        ? "local"
        : "opencode-go"
      : session?.provider || "opencode-session";
    const started = Date.now();
    let generated: CouncilGenerateResult;
    try {
      if (freshMode) {
        const runner = options.freshRunner ?? defaultFreshRevisionRunner;
        generated = await runner({
          prompt: built.prompt,
          model: freshModel,
          timeoutMs: rev.replyTimeoutMs,
        });
      } else {
        generated = await messenger!.generate({
          sessionId: session!.id,
          prompt: built.prompt,
          timeoutMs: rev.replyTimeoutMs,
        });
      }
    } catch (error) {
      const text = sanitizeRevisionError(error);
      await deferRevisionRequest(pool, running, {
        error: text,
        reason: freshMode ? "provider" : "transport",
        cfg: brainConfig,
      });
      await safeRecordRevisionModelCall(pool, {
        feature: "council_revision",
        operation: freshMode ? "fresh_revise" : "btw_generate",
        actor: "council",
        agent: freshMode ? "council-reviser" : "council-revision",
        provider: providerLabel,
        model: modelLabel,
        requestedModel: modelLabel,
        status: "error",
        latencyMs: Date.now() - started,
        error,
        councilRunId: running.councilRunId,
        councilSeat: "revision",
        sourceKind: running.targetKind,
        sourceId: running.targetId,
        metadata: { requestId: running.id, round: running.round, mode: freshMode ? "fresh" : "btw" },
      });
      out.deferred += 1;
      continue;
    }

    const genTokens = generated.tokens && typeof generated.tokens === "object" ? obj(generated.tokens) : {};
    // Plan: cost is treated as reported only when > 0; otherwise leave it absent
    // so model_calls estimates from tokens via the static pricing table.
    const genCost =
      typeof generated.cost === "number" && Number.isFinite(generated.cost) && generated.cost > 0
        ? generated.cost
        : null;
    const normTokens = normalizeGenerateTokens(genTokens);
    const tokenRecord = { ...genTokens };
    // Record revision token spend even if the owner cancelled while generating.
    await pool.query(
      `UPDATE council_revision_requests
          SET generate_tokens = $2::jsonb, generate_cost_usd = $3, generate_model = $4,
              replied_at = now(), response_message_id = $5, updated_at = now()
        WHERE id = $1`,
      [
        running.id,
        JSON.stringify(tokenRecord),
        genCost,
        modelLabel,
        `${freshMode ? "fresh" : "generate"}:${running.id}`,
      ],
    );
    const latency = Date.now() - started;
    await safeRecordRevisionModelCall(pool, {
      feature: "council_revision",
      operation: freshMode ? "fresh_revise" : "btw_generate",
      actor: "council",
      agent: freshMode ? "council-reviser" : "council-revision",
      provider: providerLabel,
      model: modelLabel,
      requestedModel: modelLabel,
      status: "ok",
      latencyMs: latency,
      inputTokens: normTokens.inputTokens,
      outputTokens: normTokens.outputTokens,
      cacheReadTokens: normTokens.cacheReadTokens,
      cacheWriteTokens: normTokens.cacheWriteTokens,
      tokenSource: normTokens.tokenSource,
      ...(genCost !== null ? { costUsd: genCost, costSource: "reported" as const } : {}),
      councilRunId: running.councilRunId,
      councilSeat: "revision",
      sourceKind: running.targetKind,
      sourceId: running.targetId,
      metadata: { requestId: running.id, round: running.round, mode: freshMode ? "fresh" : "btw" },
    });

    // If the request was cancelled (or timed out by a concurrent sweep) while
    // /btw generate was in flight, discard the reply without touching the target.
    const stillRunning = await pool.query<{ status: string }>(
      "SELECT status FROM council_revision_requests WHERE id = $1",
      [running.id],
    );
    if (stillRunning.rows[0]?.status !== "running") continue;

    const parsed = parseRevisionProposal(generated.text ?? "", running.targetKind, currentSnapshot);
    if (parsed.kind === "unable") {
      const marked = await markRevisionFailed(pool, running, "unable", parsed.reason, {
        notifyTitle: "Council revision could not be drafted",
        notifyBody: `The source session could not revise ${running.targetKind} ${running.targetId.slice(0, 8)} from its context (${parsed.reason}). Edit the draft in Second Brain; no changes were applied.`,
      });
      if (marked) out.failed += 1;
      continue;
    }
    if (parsed.kind === "invalid") {
      const marked = await markRevisionFailed(pool, running, "reply_invalid", parsed.error, {
        notifyTitle: "Council revision response was invalid",
        notifyBody: `The source session returned an invalid revision for ${running.targetKind} ${running.targetId.slice(0, 8)}: ${parsed.error}. No changes were applied.`,
      });
      if (marked) out.failed += 1;
      continue;
    }

    const replyUpdate = await pool.query<{ id: string }>(
      `UPDATE council_revision_requests
          SET status = 'reply_received', proposal = $2::jsonb, updated_at = now()
        WHERE id = $1 AND status = 'running' RETURNING id`,
      [
        running.id,
        JSON.stringify({
          revision: parsed.proposal.revision,
          changeSummary: parsed.proposal.changeSummary,
          unresolved: parsed.proposal.unresolved,
        }),
      ],
    );
    if (!replyUpdate.rows[0]) continue;
    const applyResult = await applyRevisionProposal(
      pool,
      running.id,
      parsed.proposal,
      { brainConfig },
    );
    if (applyResult.status === "no_change") {
      try {
        const councilMod = await import("./council.ts");
        await councilMod.autoRejectAfterRevisionFailure(pool, {
          targetKind: running.targetKind,
          targetId: running.targetId,
          requestId: running.id,
          status: "no_change",
          reason: "revision returned no changes",
        });
      } catch {
        // best effort
      }
      await notifyRevision(pool, { ...running, status: "no_change" }, {
        title: "Council revision made no changes",
        body: `The source session returned no changes for ${running.targetKind} ${running.targetId.slice(0, 8)}; Council will not re-review unchanged content.`,
        dedupeSuffix: "no_change",
      });
      out.failed += 1;
      continue;
    }
    if (applyResult.status === "conflict") {
      const currentReq = await getRevisionRequest(pool, running.id);
      if (!currentReq || currentReq.status === "cancelled") continue;
      try {
        const councilMod = await import("./council.ts");
        await councilMod.autoRejectAfterRevisionFailure(pool, {
          targetKind: running.targetKind,
          targetId: running.targetId,
          requestId: running.id,
          status: "conflict",
          reason: applyResult.error ?? "revision could not be applied",
        });
      } catch {
        // best effort
      }
      await notifyRevision(pool, { ...running, status: currentReq.status === "conflict" ? "conflict" : currentReq.status }, {
        title: "Council revision could not be applied",
        body: `Revision for ${running.targetKind} ${running.targetId.slice(0, 8)} was not applied: ${applyResult.error ?? "target changed"}.`,
        dedupeSuffix: "conflict",
      });
      out.failed += 1;
      continue;
    }

    try {
      const councilMod = await import("./council.ts");
      const next = await councilMod.enqueueCouncilRevisionRun(pool, {
        targetKind: running.targetKind as any,
        targetId: running.targetId,
        sourceKind: (running.sourceKind as any) ?? undefined,
        parentKind: (running.parentKind as any) ?? null,
        parentId: running.parentId,
        revisionRequestId: running.id,
        revisionOfRunId: running.councilRunId,
        revisionRound: running.round + 1,
        mode: brainConfig.council.mode,
        brainConfig,
      });
      await pool.query(
        "UPDATE council_revision_requests SET status = 'council_requeued', next_run_id = $2, updated_at = now() WHERE id = $1 AND status = 'applied'",
        [running.id, next.run.id],
      );
      await auditRevision(pool, "council_revision_requeued", {
        requestId: running.id,
        runId: running.councilRunId,
        nextRunId: next.run.id,
        round: running.round + 1,
        targetKind: running.targetKind,
        targetId: running.targetId,
      });
      await notifyRevision(pool, { ...running, status: "council_requeued" }, {
        title: "Council revision applied",
        body: `The ${running.metadata?.fresh === true ? "fresh" : "/btw"} revision for ${running.targetKind} ${running.targetId.slice(0, 8)} was applied (round ${running.round}); Council re-review round ${running.round + 1} is queued. The target remains pending until the next Council result.`,
        dedupeSuffix: "applied",
      });
    } catch (error) {
      const err = sanitizeRevisionError(error);
      await pool.query(
        "UPDATE council_revision_requests SET error = $2, updated_at = now() WHERE id = $1",
        [running.id, `revision applied but Council re-run enqueue failed: ${err}`],
      );
      await auditRevision(pool, "council_revision_failed", {
        requestId: running.id,
        status: "requeue_failed",
        error: err,
      });
      await notifyRevision(pool, running, {
        title: "Council revision applied but re-review was not queued",
        body: `The revision for ${running.targetKind} ${running.targetId.slice(0, 8)} was applied, but re-running Council failed: ${err}. Re-run Council manually from the Council tab.`,
        dedupeSuffix: "requeue_failed",
      });
      out.failed += 1;
      continue;
    }
    out.applied += 1;
  }
  return out;
}
