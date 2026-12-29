// OpenCode telemetry ingestion (SQLite -> Postgres) and read-side analytics.
//
// The local OpenCode SQLite database is the source of truth. We only store
// aggregate usage metadata in Second Brain: no message text, prompts, tool
// inputs or tool outputs ever enter telemetry tables. Re-running sync replaces
// the derived telemetry snapshot atomically.

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { hostname } from "node:os";
import type { Pool, PoolClient } from "pg";
import { withTransaction, type Queryable } from "./db.ts";
import {
  isoFromMs,
  openOpenCodeReadOnly,
  parseJsonObject,
  parseModel,
  resolveOpenCodeDbPath,
  utcDayFromMs,
  type OpenCodeModel,
} from "./opencode.ts";
import { redactSecrets } from "./text.ts";

interface RawSessionRow {
  id: string;
  parent_id: string | null;
  project_id: string | null;
  title: string | null;
  directory: string | null;
  agent: string | null;
  model: string | null;
  version: string | null;
  idle_outcome: string | null;
  time_created: number | null;
  time_updated: number | null;
  time_idle: number | null;
}

interface RawMessageRow {
  id: string;
  session_id: string;
  type: string;
  data: string;
  time_created: number | null;
}

interface RawPartRow {
  session_id: string;
  call_id: string | null;
  message_id: string | null;
  ordinal: number | null;
  data: string;
}

export interface TelemetrySessionRow {
  sessionId: string;
  parentId: string | null;
  rootSessionId: string;
  isSubagent: boolean;
  agent: string;
  title: string;
  directory: string;
  projectId: string;
  version: string | null;
  idleOutcome: string | null;
  model: OpenCodeModel;
  startedAt: string;
  endedAt: string | null;
  lastMessageAt: string | null;
  updatedAt: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolSucceeded: number;
  toolFailed: number;
  toolUnfinished: number;
  tokensInput: number;
  tokensOutput: number;
  tokensReasoning: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  cost: number;
}

export interface TelemetryUsageRow {
  sessionId: string;
  parentId: string | null;
  rootSessionId: string;
  isSubagent: boolean;
  agent: string;
  modelId: string;
  modelProvider: string;
  modelVariant: string;
  day: string;
  steps: number;
  tokensInput: number;
  tokensOutput: number;
  tokensReasoning: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  cost: number;
}

export interface TelemetryToolRow {
  sessionId: string;
  agent: string;
  tool: string;
  calls: number;
  succeeded: number;
  failed: number;
  unfinished: number;
  totalDurationMs: number;
}

export interface TelemetryAggregate {
  sessions: TelemetrySessionRow[];
  usage: TelemetryUsageRow[];
  tools: TelemetryToolRow[];
  totals: {
    sessions: number;
    topLevelSessions: number;
    subagentSessions: number;
    messages: number;
    assistantMessages: number;
    userMessages: number;
    toolCalls: number;
    tokensInput: number;
    tokensOutput: number;
    tokensReasoning: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    cost: number;
  };
}

export type TelemetryTrigger = "manual" | "auto" | "idle";

export interface TelemetrySyncSummary {
  syncId: number;
  syncedAt: string;
  sourceId: string;
  trigger: TelemetryTrigger;
  changed: boolean;
  fingerprint?: string;
  skippedReason?: string;
  sourceDb: string;
  sourceBytes: number;
  durationMs: number;
  sessions: number;
  topLevelSessions: number;
  subagentSessions: number;
  messages: number;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  tokensInput: number;
  tokensOutput: number;
  tokensReasoning: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  cost: number;
}

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function emptyModel(): OpenCodeModel {
  return { id: "", providerID: "", variant: "" };
}

/**
 * Pure SQLite -> aggregate transform. Kept exported so tests can exercise it on
 * a synthetic OpenCode database without touching the live Postgres instance.
 */
export function aggregateOpenCodeTelemetry(opencodeDbPath?: string): {
  aggregate: TelemetryAggregate;
  path: string;
  bytes: number;
} {
  const { db, path, bytes } = openOpenCodeReadOnly(opencodeDbPath);
  try {
    const sessionRows = db
      .prepare(
        `SELECT id, parent_id, project_id, title, directory, agent, model, version, idle_outcome,
                time_created, time_updated, time_idle
           FROM session_v2`,
      )
      .all() as unknown as RawSessionRow[];

    const sessionAcc = new Map<
      string,
      TelemetrySessionRow & {
        _lastAssistantModel: OpenCodeModel;
        _tools: Map<string, TelemetryToolRow>;
      }
    >();

    for (const row of sessionRows) {
      const startedAt =
        isoFromMs(row.time_created) || isoFromMs(row.time_updated) || new Date().toISOString();
      const updatedAt = isoFromMs(row.time_updated) || startedAt;
      sessionAcc.set(row.id, {
        sessionId: row.id,
        parentId: row.parent_id || null,
        rootSessionId: row.id,
        isSubagent: Boolean(row.parent_id),
        agent: String(row.agent || "").trim() || "unknown",
        title: String(row.title || "").trim(),
        directory: String(row.directory || "").trim(),
        projectId: String(row.project_id || "").trim(),
        version: row.version ? String(row.version) : null,
        idleOutcome: row.idle_outcome ? String(row.idle_outcome) : null,
        model: parseModel(row.model),
        startedAt,
        endedAt: isoFromMs(row.time_idle),
        lastMessageAt: null,
        updatedAt,
        userMessages: 0,
        assistantMessages: 0,
        toolCalls: 0,
        toolSucceeded: 0,
        toolFailed: 0,
        toolUnfinished: 0,
        tokensInput: 0,
        tokensOutput: 0,
        tokensReasoning: 0,
        tokensCacheRead: 0,
        tokensCacheWrite: 0,
        cost: 0,
        _lastAssistantModel: emptyModel(),
        _tools: new Map(),
      });
    }

    // Resolve each session's root ancestor (subagent sessions hang off a top-level session).
    const rootCache = new Map<string, string>();
    const rootOf = (id: string): string => {
      const cached = rootCache.get(id);
      if (cached) return cached;
      const seen = new Set<string>();
      let current = id;
      while (!seen.has(current)) {
        seen.add(current);
        const parentId = sessionAcc.get(current)?.parentId;
        if (!parentId || !sessionAcc.has(parentId)) break;
        current = parentId;
      }
      rootCache.set(id, current);
      return current;
    };
    for (const session of sessionAcc.values()) {
      session.rootSessionId = rootOf(session.sessionId);
    }

    const usageMap = new Map<string, TelemetryUsageRow>();
    const messageAgents = new Map<string, string>();

    const messageRows = db
      .prepare(
        `SELECT id, session_id, type, data, time_created
           FROM session_message
          WHERE type IN ('assistant', 'user')
          ORDER BY time_created ASC`,
      )
      .all() as unknown as RawMessageRow[];

    for (const row of messageRows) {
      const session = sessionAcc.get(row.session_id);
      if (!session) continue;
      const data = parseJsonObject(row.data) ?? {};
      const timeObj =
        data.time && typeof data.time === "object" ? (data.time as Record<string, unknown>) : {};
      const msgTimeMs = asNumber(timeObj.created) || asNumber(row.time_created);
      const msgTimeIso = isoFromMs(msgTimeMs);
      if (msgTimeIso && (!session.lastMessageAt || msgTimeIso > session.lastMessageAt)) {
        session.lastMessageAt = msgTimeIso;
      }

      if (row.type === "user") {
        session.userMessages += 1;
        continue;
      }
      if (row.type !== "assistant") continue;

      session.assistantMessages += 1;
      const agent = String(data.agent || "").trim() || session.agent;
      if (row.id) messageAgents.set(row.id, agent);
      const model = parseModel(data.model);
      const effectiveModel =
        model.id || model.providerID || model.variant ? model : session._lastAssistantModel;
      if (model.id || model.providerID || model.variant) {
        session._lastAssistantModel = model;
      }
      const tokens =
        data.tokens && typeof data.tokens === "object"
          ? (data.tokens as Record<string, unknown>)
          : {};
      const cache =
        tokens.cache && typeof tokens.cache === "object"
          ? (tokens.cache as Record<string, unknown>)
          : {};
      const input = asNumber(tokens.input);
      const output = asNumber(tokens.output);
      const reasoning = asNumber(tokens.reasoning);
      const cacheRead = asNumber(cache.read);
      const cacheWrite = asNumber(cache.write);
      const cost = asNumber(data.cost);

      session.tokensInput += input;
      session.tokensOutput += output;
      session.tokensReasoning += reasoning;
      session.tokensCacheRead += cacheRead;
      session.tokensCacheWrite += cacheWrite;
      session.cost += cost;

      const day = utcDayFromMs(msgTimeMs);
      const key = [
        session.sessionId,
        agent,
        effectiveModel.id,
        effectiveModel.providerID,
        effectiveModel.variant,
        day,
      ].join("\u0000");
      const existing = usageMap.get(key);
      if (existing) {
        existing.steps += 1;
        existing.tokensInput += input;
        existing.tokensOutput += output;
        existing.tokensReasoning += reasoning;
        existing.tokensCacheRead += cacheRead;
        existing.tokensCacheWrite += cacheWrite;
        existing.cost += cost;
      } else {
        usageMap.set(key, {
          sessionId: session.sessionId,
          parentId: session.parentId,
          rootSessionId: session.rootSessionId,
          isSubagent: session.isSubagent,
          agent,
          modelId: effectiveModel.id,
          modelProvider: effectiveModel.providerID,
          modelVariant: effectiveModel.variant,
          day,
          steps: 1,
          tokensInput: input,
          tokensOutput: output,
          tokensReasoning: reasoning,
          tokensCacheRead: cacheRead,
          tokensCacheWrite: cacheWrite,
          cost,
        });
      }
    }

    // Tool parts are re-emitted/duplicated across forks and retries with the same call_id;
    // count each call once globally (latest updated row wins). Rows without call_id fall
    // back to session+message+ordinal.
    const seenToolCalls = new Set<string>();
    const toolRows = db
      .prepare(
        `SELECT session_id, call_id, message_id, ordinal, data
           FROM session_part
          WHERE type = 'tool'
          ORDER BY time_updated DESC, ordinal DESC`,
      )
      .all() as unknown as RawPartRow[];

    for (const row of toolRows) {
      const session = sessionAcc.get(row.session_id);
      if (!session) continue;
      const key = row.call_id || `${row.session_id}\u0000${row.message_id}:${row.ordinal}`;
      if (seenToolCalls.has(key)) continue;
      seenToolCalls.add(key);
      const data = parseJsonObject(row.data) ?? {};
      const name = String(data.name || "").trim() || "unknown";
      const agent = (row.message_id && messageAgents.get(row.message_id)) || session.agent;
      const state =
        data.state && typeof data.state === "object"
          ? (data.state as Record<string, unknown>)
          : {};
      const status = String(state.status || "unknown");
      const timeObj = data.time && typeof data.time === "object" ? data.time : {};
      const t = timeObj as Record<string, unknown>;
      const ran = asNumber(t.ran);
      const completed = asNumber(t.completed);
      const created = asNumber(t.created);
      let duration = 0;
      if (completed && ran && completed >= ran) duration = completed - ran;
      else if (completed && created && completed >= created) duration = completed - created;
      duration = Math.max(0, duration);

      const toolKey = `${agent}\u0000${name}`;
      const tool = session._tools.get(toolKey) ?? {
        sessionId: session.sessionId,
        agent,
        tool: name,
        calls: 0,
        succeeded: 0,
        failed: 0,
        unfinished: 0,
        totalDurationMs: 0,
      };
      tool.calls += 1;
      tool.totalDurationMs += duration;
      session.toolCalls += 1;
      if (status === "completed") {
        tool.succeeded += 1;
        session.toolSucceeded += 1;
      } else if (status === "error") {
        tool.failed += 1;
        session.toolFailed += 1;
      } else {
        tool.unfinished += 1;
        session.toolUnfinished += 1;
      }
      session._tools.set(toolKey, tool);
    }

    const sessions: TelemetrySessionRow[] = [];
    const tools: TelemetryToolRow[] = [];
    const totals: TelemetryAggregate["totals"] = {
      sessions: 0,
      topLevelSessions: 0,
      subagentSessions: 0,
      messages: 0,
      assistantMessages: 0,
      userMessages: 0,
      toolCalls: 0,
      tokensInput: 0,
      tokensOutput: 0,
      tokensReasoning: 0,
      tokensCacheRead: 0,
      tokensCacheWrite: 0,
      cost: 0,
    };

    for (const acc of sessionAcc.values()) {
      const { _lastAssistantModel, _tools, ...session } = acc;
      if (!session.model.id && !session.model.providerID && _lastAssistantModel.id) {
        session.model = _lastAssistantModel;
      }
      sessions.push(session);
      for (const tool of _tools.values()) tools.push(tool);
      totals.sessions += 1;
      if (session.isSubagent) totals.subagentSessions += 1;
      else totals.topLevelSessions += 1;
      totals.userMessages += session.userMessages;
      totals.assistantMessages += session.assistantMessages;
      totals.messages += session.userMessages + session.assistantMessages;
      totals.toolCalls += session.toolCalls;
      totals.tokensInput += session.tokensInput;
      totals.tokensOutput += session.tokensOutput;
      totals.tokensReasoning += session.tokensReasoning;
      totals.tokensCacheRead += session.tokensCacheRead;
      totals.tokensCacheWrite += session.tokensCacheWrite;
      totals.cost += session.cost;
    }

    sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const usage = [...usageMap.values()];
    return { aggregate: { sessions, usage, tools, totals }, path, bytes };
  } finally {
    db.close();
  }
}

async function insertBatches(
  client: PoolClient,
  table: string,
  columns: string[],
  rows: unknown[][],
): Promise<void> {
  const chunkSize = 100;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const params: unknown[] = [];
    const tuples: string[] = [];
    for (const row of chunk) {
      const placeholders = row.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      tuples.push(`(${placeholders.join(", ")})`);
    }
    await client.query(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")}`,
      params,
    );
  }
}

export function resolveTelemetrySourceId(explicit?: string, opencodeDbPath?: string): string {
  const valid = (value: string | undefined): string =>
    value && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value.trim()) ? value.trim() : "";
  const chosen = valid(explicit) || valid(process.env.BRAIN_TELEMETRY_SOURCE_ID);
  if (chosen) return chosen;
  const host =
    hostname()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "host";
  const dbPath = resolveOpenCodeDbPath(opencodeDbPath);
  const suffix = createHash("sha256").update(dbPath).digest("hex").slice(0, 8);
  return `${host}-${suffix}`;
}

export function opencodeDbFingerprint(opencodeDbPath?: string): string | null {
  const dbPath = resolveOpenCodeDbPath(opencodeDbPath);
  try {
    const stats = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]
      .map((file) => {
        if (!existsSync(file)) return null;
        const st = statSync(file);
        return { file: file === dbPath ? "db" : file.endsWith("-wal") ? "wal" : "shm", size: st.size, mtimeMs: Math.round(st.mtimeMs) };
      })
      .filter(Boolean);
    if (!stats.some((entry) => entry && entry.file === "db")) return null;
    return createHash("sha256").update(JSON.stringify(stats)).digest("hex");
  } catch {
    return null;
  }
}

export function hasLocalOpenCodeDb(opencodeDbPath?: string, explicitDbPath?: string): boolean {
  const raw = explicitDbPath?.trim() || process.env.BRAIN_OPENCODE_DB?.trim() || opencodeDbPath?.trim();
  return existsSync(raw || resolveOpenCodeDbPath());
}

async function upsertTelemetrySource(
  db: Queryable,
  input: {
    sourceId: string;
    dbPath: string;
    checkedAt: string;
    syncedAt?: string;
    bytes?: number;
    fingerprint?: string | null;
    error?: string | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO telemetry_sources
       (source_id, hostname, db_path, last_checked_at, last_synced_at, last_source_bytes,
        last_fingerprint, last_error, updated_at)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::bigint, 0), $7, $8, now())
     ON CONFLICT (source_id) DO UPDATE SET
       hostname = EXCLUDED.hostname,
       db_path = EXCLUDED.db_path,
       last_checked_at = EXCLUDED.last_checked_at,
       last_synced_at = COALESCE(EXCLUDED.last_synced_at, telemetry_sources.last_synced_at),
       last_source_bytes = COALESCE($6::bigint, telemetry_sources.last_source_bytes),
       last_fingerprint = COALESCE($7, telemetry_sources.last_fingerprint),
       last_error = EXCLUDED.last_error,
       updated_at = now()`,
    [
      input.sourceId,
      hostname(),
      input.dbPath,
      input.checkedAt,
      input.syncedAt ?? null,
      input.bytes ?? null,
      input.fingerprint ?? null,
      input.error ?? null,
    ],
  );
}

function summaryFromSyncRun(row: any, sourceId: string, trigger: TelemetryTrigger, changed: boolean, skippedReason?: string): TelemetrySyncSummary {
  return {
    syncId: Number(row.id),
    syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : String(row.synced_at),
    sourceId,
    trigger,
    changed,
    ...(row.fingerprint ? { fingerprint: String(row.fingerprint) } : {}),
    ...(skippedReason ? { skippedReason } : {}),
    sourceDb: String(row.source_db || ""),
    sourceBytes: Number(row.source_bytes || 0),
    durationMs: Number(row.duration_ms || 0),
    sessions: Number(row.sessions || 0),
    topLevelSessions: Number(row.top_level_sessions || 0),
    subagentSessions: Number(row.subagent_sessions || 0),
    messages: Number(row.messages || 0),
    userMessages: Number(row.messages || 0),
    assistantMessages: 0,
    toolCalls: Number(row.tool_calls || 0),
    tokensInput: 0,
    tokensOutput: 0,
    tokensReasoning: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    cost: 0,
  };
}

/**
 * Schema v16 backfilled pre-existing telemetry rows with source_id='local'.
 * The first sync from a real local OpenCode DB adopts those legacy rows so
 * source-scoped replacement and session_id primary keys do not collide.
 */
async function claimLegacyTelemetryRows(client: Queryable, sourceId: string): Promise<void> {
  if (sourceId === "local") return;
  const legacy = await client.query<{ has_legacy: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM telemetry_sessions WHERE source_id = 'local')
       OR EXISTS (SELECT 1 FROM telemetry_usage WHERE source_id = 'local')
       OR EXISTS (SELECT 1 FROM telemetry_tools WHERE source_id = 'local')
       OR EXISTS (SELECT 1 FROM telemetry_sync_runs WHERE source_id = 'local')
       OR EXISTS (SELECT 1 FROM telemetry_sources WHERE source_id = 'local')
     ) AS has_legacy`,
  );
  if (!legacy.rows[0]?.has_legacy) return;
  await client.query(
    "UPDATE telemetry_sources SET source_id = $1 WHERE source_id = 'local' AND NOT EXISTS (SELECT 1 FROM telemetry_sources WHERE source_id = $1)",
    [sourceId],
  );
  await client.query("DELETE FROM telemetry_sources WHERE source_id = 'local'");
  await client.query("UPDATE telemetry_sync_runs SET source_id = $1 WHERE source_id = 'local'", [sourceId]);
  await client.query("UPDATE telemetry_tools SET source_id = $1 WHERE source_id = 'local'", [sourceId]);
  await client.query("UPDATE telemetry_usage SET source_id = $1 WHERE source_id = 'local'", [sourceId]);
  await client.query("UPDATE telemetry_sessions SET source_id = $1 WHERE source_id = 'local'", [sourceId]);
}

export async function syncTelemetry(
  pool: Pool,
  options: {
    opencodeDbPath?: string;
    sourceId?: string;
    trigger?: TelemetryTrigger;
    force?: boolean;
  } = {},
): Promise<TelemetrySyncSummary> {
  const started = Date.now();
  const trigger: TelemetryTrigger =
    options.trigger === "auto" || options.trigger === "idle" ? options.trigger : "manual";
  const dbPath = resolveOpenCodeDbPath(options.opencodeDbPath);
  const sourceId = resolveTelemetrySourceId(options.sourceId, options.opencodeDbPath);
  const fingerprint = opencodeDbFingerprint(options.opencodeDbPath);
  const checkedAt = new Date().toISOString();

  // Fast path: unchanged local OpenCode SQLite snapshot. Update only the
  // source check timestamp and return the latest sync summary.
  if (!options.force && fingerprint) {
    const source = await pool.query<{ last_fingerprint: string | null }>(
      "SELECT last_fingerprint FROM telemetry_sources WHERE source_id = $1",
      [sourceId],
    );
    if (source.rows[0]?.last_fingerprint === fingerprint) {
      await upsertTelemetrySource(pool, { sourceId, dbPath, checkedAt, fingerprint });
      const lastRun = await pool.query<any>(
        "SELECT * FROM telemetry_sync_runs WHERE source_id = $1 ORDER BY id DESC LIMIT 1",
        [sourceId],
      );
      if (lastRun.rows[0]) {
        return summaryFromSyncRun(lastRun.rows[0], sourceId, trigger, false, "unchanged");
      }
    }
  }

  let aggregateResult: ReturnType<typeof aggregateOpenCodeTelemetry>;
  try {
    aggregateResult = aggregateOpenCodeTelemetry(options.opencodeDbPath);
  } catch (error) {
    await upsertTelemetrySource(pool, {
      sourceId,
      dbPath,
      checkedAt,
      error: redactSecrets(String((error as Error)?.message ?? error)).slice(0, 500),
    }).catch(() => undefined);
    throw error;
  }
  const { aggregate, path, bytes } = aggregateResult;
  const durationMs = Date.now() - started;

  try {
    const summary = await withTransaction(pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('brain_telemetry_sync'))");
      await claimLegacyTelemetryRows(client, sourceId);
      await client.query("DELETE FROM telemetry_tools WHERE source_id = $1", [sourceId]);
      await client.query("DELETE FROM telemetry_usage WHERE source_id = $1", [sourceId]);
      await client.query("DELETE FROM telemetry_sessions WHERE source_id = $1", [sourceId]);

      await insertBatches(
        client,
        "telemetry_sessions",
        [
          "session_id",
          "parent_id",
          "root_session_id",
          "is_subagent",
          "agent",
          "title",
          "directory",
          "project_id",
          "version",
          "idle_outcome",
          "model_id",
          "model_provider",
          "model_variant",
          "started_at",
          "ended_at",
          "last_message_at",
          "updated_at",
          "user_messages",
          "assistant_messages",
          "tool_calls",
          "tool_succeeded",
          "tool_failed",
          "tool_unfinished",
          "tokens_input",
          "tokens_output",
          "tokens_reasoning",
          "tokens_cache_read",
          "tokens_cache_write",
          "cost",
          "synced_at",
          "source_id",
        ],
        aggregate.sessions.map((s) => [
          s.sessionId,
          s.parentId,
          s.rootSessionId,
          s.isSubagent,
          s.agent,
          s.title,
          s.directory,
          s.projectId,
          s.version,
          s.idleOutcome,
          s.model.id,
          s.model.providerID,
          s.model.variant,
          s.startedAt,
          s.endedAt,
          s.lastMessageAt,
          s.updatedAt,
          s.userMessages,
          s.assistantMessages,
          s.toolCalls,
          s.toolSucceeded,
          s.toolFailed,
          s.toolUnfinished,
          s.tokensInput,
          s.tokensOutput,
          s.tokensReasoning,
          s.tokensCacheRead,
          s.tokensCacheWrite,
          s.cost,
          checkedAt,
          sourceId,
        ]),
      );

      await insertBatches(
        client,
        "telemetry_usage",
        [
          "session_id",
          "parent_id",
          "root_session_id",
          "is_subagent",
          "agent",
          "model_id",
          "model_provider",
          "model_variant",
          "day",
          "steps",
          "tokens_input",
          "tokens_output",
          "tokens_reasoning",
          "tokens_cache_read",
          "tokens_cache_write",
          "cost",
          "source_id",
        ],
        aggregate.usage.map((u) => [
          u.sessionId,
          u.parentId,
          u.rootSessionId,
          u.isSubagent,
          u.agent,
          u.modelId,
          u.modelProvider,
          u.modelVariant,
          u.day,
          u.steps,
          u.tokensInput,
          u.tokensOutput,
          u.tokensReasoning,
          u.tokensCacheRead,
          u.tokensCacheWrite,
          u.cost,
          sourceId,
        ]),
      );

      await insertBatches(
        client,
        "telemetry_tools",
        [
          "session_id",
          "agent",
          "tool",
          "calls",
          "succeeded",
          "failed",
          "unfinished",
          "total_duration_ms",
          "source_id",
        ],
        aggregate.tools.map((t) => [
          t.sessionId,
          t.agent,
          t.tool,
          t.calls,
          t.succeeded,
          t.failed,
          t.unfinished,
          t.totalDurationMs,
          sourceId,
        ]),
      );

      const run = await client.query<{ id: string; synced_at: string | Date }>(
        `INSERT INTO telemetry_sync_runs
           (source_db, source_bytes, sessions, top_level_sessions, subagent_sessions,
            messages, tool_calls, duration_ms, source_id, trigger, changed, fingerprint)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, $11)
         RETURNING id, synced_at`,
        [
          path,
          bytes,
          aggregate.totals.sessions,
          aggregate.totals.topLevelSessions,
          aggregate.totals.subagentSessions,
          aggregate.totals.messages,
          aggregate.totals.toolCalls,
          durationMs,
          sourceId,
          trigger,
          fingerprint,
        ],
      );
      const row = run.rows[0];
      await upsertTelemetrySource(client, {
        sourceId,
        dbPath: path,
        checkedAt,
        syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : String(row.synced_at),
        bytes,
        fingerprint,
        error: null,
      });
      return {
        syncId: Number(row.id),
        syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : String(row.synced_at),
        sourceId,
        trigger,
        changed: true,
        ...(fingerprint ? { fingerprint } : {}),
        sourceDb: path,
        sourceBytes: bytes,
        durationMs,
        sessions: aggregate.totals.sessions,
        topLevelSessions: aggregate.totals.topLevelSessions,
        subagentSessions: aggregate.totals.subagentSessions,
        messages: aggregate.totals.messages,
        userMessages: aggregate.totals.userMessages,
        assistantMessages: aggregate.totals.assistantMessages,
        toolCalls: aggregate.totals.toolCalls,
        tokensInput: aggregate.totals.tokensInput,
        tokensOutput: aggregate.totals.tokensOutput,
        tokensReasoning: aggregate.totals.tokensReasoning,
        tokensCacheRead: aggregate.totals.tokensCacheRead,
        tokensCacheWrite: aggregate.totals.tokensCacheWrite,
        cost: aggregate.totals.cost,
      } satisfies TelemetrySyncSummary;
    });
    return summary;
  } catch (error) {
    await upsertTelemetrySource(pool, {
      sourceId,
      dbPath,
      checkedAt,
      error: redactSecrets(String((error as Error)?.message ?? error)).slice(0, 500),
    }).catch(() => undefined);
    throw error;
  }
}

export async function listTelemetrySources(db: Queryable): Promise<Array<Record<string, unknown>>> {
  const res = await db.query(
    `SELECT source_id, hostname, db_path, last_checked_at, last_synced_at, last_source_bytes,
            last_fingerprint, last_error, updated_at
       FROM telemetry_sources
      ORDER BY updated_at DESC, source_id ASC`,
  );
  return res.rows as Array<Record<string, unknown>>;
}

export interface TelemetrySummaryOptions {
  days?: number;
  project?: string;
  agent?: string;
  sourceId?: string;
}

function clampDays(value: number | undefined): number {
  const days = Math.floor(Number(value ?? 30));
  if (!Number.isFinite(days)) return 30;
  return Math.min(Math.max(days, 1), 3650);
}

function filterClauses(
  params: unknown[],
  options: { project?: string; agent?: string; sourceId?: string },
  alias = "s",
): string {
  const clauses: string[] = [];
  if (options.project) {
    params.push(options.project);
    clauses.push(`${alias}.directory = $${params.length}`);
  }
  if (options.agent) {
    params.push(options.agent);
    clauses.push(`${alias}.agent = $${params.length}`);
  }
  if (options.sourceId) {
    params.push(options.sourceId);
    clauses.push(`${alias}.source_id = $${params.length}`);
  }
  return clauses.map((clause) => ` AND ${clause}`).join("");
}

export async function getTelemetrySummary(
  db: Queryable,
  options: TelemetrySummaryOptions = {},
): Promise<Record<string, unknown>> {
  const days = clampDays(options.days);
  const project = (options.project || "").trim();
  const agent = (options.agent || "").trim();
  const sourceId = (options.sourceId || "").trim();

  const sParams: unknown[] = [days];
  let sWhere = `s.started_at >= now() - ($1::int * interval '1 day')`;
  sWhere += filterClauses(sParams, { project, agent, sourceId }, "s");

  const uParams: unknown[] = [days];
  let uWhere = `u.day >= (current_date - ($1::int - 1))`;
  uWhere += filterClauses(uParams, { project, agent, sourceId }, "s");

  const toolWhere = sWhere;
  const toolParams = [...sParams];

  const latestSync = await db.query(
    `SELECT id, synced_at, source_id, trigger, changed, source_db, source_bytes::float8 AS source_bytes, sessions,
            top_level_sessions, subagent_sessions, messages, tool_calls, duration_ms
       FROM telemetry_sync_runs
      WHERE ($1 = '' OR source_id = $1)
      ORDER BY id DESC LIMIT 1`,
    [sourceId],
  );

  const statsResult = await db.query(
    `SELECT
       count(*) FILTER (WHERE NOT s.is_subagent)::int AS top_level_sessions,
       count(*) FILTER (WHERE s.is_subagent)::int AS subagent_sessions,
       COALESCE(sum(s.user_messages) FILTER (WHERE NOT s.is_subagent), 0)::int AS prompts,
       COALESCE(sum(s.user_messages), 0)::int AS all_user_messages,
       COALESCE(sum(s.assistant_messages), 0)::int AS steps,
       COALESCE(sum(s.tool_calls), 0)::int AS tool_calls,
       COALESCE(sum(s.tool_succeeded), 0)::int AS tool_succeeded,
       COALESCE(sum(s.tool_failed), 0)::int AS tool_failed,
       COALESCE(sum(s.tool_unfinished), 0)::int AS tool_unfinished,
       COALESCE(sum(s.tokens_input), 0)::float8 AS tokens_input,
       COALESCE(sum(s.tokens_output), 0)::float8 AS tokens_output,
       COALESCE(sum(s.tokens_reasoning), 0)::float8 AS tokens_reasoning,
       COALESCE(sum(s.tokens_cache_read), 0)::float8 AS tokens_cache_read,
       COALESCE(sum(s.tokens_cache_write), 0)::float8 AS tokens_cache_write,
       COALESCE(sum(s.cost), 0)::float8 AS cost
     FROM telemetry_sessions s
     WHERE ${sWhere}`,
    sParams,
  );
  const stats = statsResult.rows[0] ?? {};
  const toolCalls = Number(stats.tool_calls ?? 0);
  const toolSucceeded = Number(stats.tool_succeeded ?? 0);

  const activeDaysResult = await db.query(
    `SELECT count(DISTINCT u.day)::int AS active_days
       FROM telemetry_usage u
       JOIN telemetry_sessions s ON s.session_id = u.session_id AND s.source_id = u.source_id
      WHERE ${uWhere}`,
    uParams,
  );

  const byAgentSessions = await db.query<{
    agent: string;
    top_level_sessions: number;
    subagent_sessions: number;
    prompts: number;
    last_active: unknown;
  }>(
    `SELECT s.agent,
            count(*) FILTER (WHERE NOT s.is_subagent)::int AS top_level_sessions,
            count(*) FILTER (WHERE s.is_subagent)::int AS subagent_sessions,
            COALESCE(sum(s.user_messages), 0)::int AS prompts,
            max(s.updated_at) AS last_active
       FROM telemetry_sessions s
      WHERE ${sWhere}
      GROUP BY s.agent`,
    sParams,
  );
  const byAgentUsage = await db.query<{
    agent: string;
    steps: number;
    tokens_input: number;
    tokens_output: number;
    tokens_reasoning: number;
    tokens_cache_read: number;
    tokens_cache_write: number;
    cost: number;
  }>(
    `SELECT u.agent,
            COALESCE(sum(u.steps), 0)::int AS steps,
            COALESCE(sum(u.tokens_input), 0)::float8 AS tokens_input,
            COALESCE(sum(u.tokens_output), 0)::float8 AS tokens_output,
            COALESCE(sum(u.tokens_reasoning), 0)::float8 AS tokens_reasoning,
            COALESCE(sum(u.tokens_cache_read), 0)::float8 AS tokens_cache_read,
            COALESCE(sum(u.tokens_cache_write), 0)::float8 AS tokens_cache_write,
            COALESCE(sum(u.cost), 0)::float8 AS cost
       FROM telemetry_usage u
       JOIN telemetry_sessions s ON s.session_id = u.session_id AND s.source_id = u.source_id
      WHERE ${uWhere}
      GROUP BY u.agent`,
    uParams,
  );
  const byAgentTools = await db.query<{
    agent: string;
    tool_calls: number;
    tool_succeeded: number;
    tool_failed: number;
  }>(
    `SELECT t.agent,
            COALESCE(sum(t.calls), 0)::int AS tool_calls,
            COALESCE(sum(t.succeeded), 0)::int AS tool_succeeded,
            COALESCE(sum(t.failed), 0)::int AS tool_failed
       FROM telemetry_tools t
       JOIN telemetry_sessions s ON s.session_id = t.session_id AND s.source_id = t.source_id
      WHERE ${sWhere}
      GROUP BY t.agent`,
    sParams,
  );
  const agentMap = new Map<string, Record<string, unknown>>();
  const ensureAgent = (agent: string) => {
    let row = agentMap.get(agent);
    if (!row) {
      row = {
        agent,
        top_level_sessions: 0,
        subagent_sessions: 0,
        prompts: 0,
        steps: 0,
        tool_calls: 0,
        tool_succeeded: 0,
        tool_failed: 0,
        tokens_input: 0,
        tokens_output: 0,
        tokens_reasoning: 0,
        tokens_cache_read: 0,
        tokens_cache_write: 0,
        cost: 0,
        last_active: null,
      };
      agentMap.set(agent, row);
    }
    return row;
  };
  for (const row of byAgentSessions.rows) {
    Object.assign(ensureAgent(row.agent), {
      top_level_sessions: Number(row.top_level_sessions),
      subagent_sessions: Number(row.subagent_sessions),
      prompts: Number(row.prompts),
      last_active: row.last_active,
    });
  }
  for (const row of byAgentUsage.rows) {
    Object.assign(ensureAgent(row.agent), {
      steps: Number(row.steps),
      tokens_input: Number(row.tokens_input),
      tokens_output: Number(row.tokens_output),
      tokens_reasoning: Number(row.tokens_reasoning),
      tokens_cache_read: Number(row.tokens_cache_read),
      tokens_cache_write: Number(row.tokens_cache_write),
      cost: Number(row.cost),
    });
  }
  for (const row of byAgentTools.rows) {
    Object.assign(ensureAgent(row.agent), {
      tool_calls: Number(row.tool_calls),
      tool_succeeded: Number(row.tool_succeeded),
      tool_failed: Number(row.tool_failed),
    });
  }
  const byAgentRows = [...agentMap.values()].sort((a, b) => {
    const diff = Number(b.steps) - Number(a.steps);
    return diff !== 0 ? diff : String(a.agent).localeCompare(String(b.agent));
  });

  const byModel = await db.query(
    `SELECT u.model_id, u.model_provider, u.model_variant,
            COALESCE(sum(u.steps), 0)::int AS steps,
            COALESCE(sum(u.tokens_input), 0)::float8 AS tokens_input,
            COALESCE(sum(u.tokens_output), 0)::float8 AS tokens_output,
            COALESCE(sum(u.tokens_reasoning), 0)::float8 AS tokens_reasoning,
            COALESCE(sum(u.tokens_cache_read), 0)::float8 AS tokens_cache_read,
            COALESCE(sum(u.tokens_cache_write), 0)::float8 AS tokens_cache_write,
            COALESCE(sum(u.cost), 0)::float8 AS cost
       FROM telemetry_usage u
       JOIN telemetry_sessions s ON s.session_id = u.session_id AND s.source_id = u.source_id
      WHERE ${uWhere}
      GROUP BY u.model_id, u.model_provider, u.model_variant
      ORDER BY COALESCE(sum(u.steps), 0) DESC, u.model_id, u.model_variant`,
    uParams,
  );

  const byProject = await db.query(
    `SELECT s.directory,
            count(*)::int AS sessions,
            count(*) FILTER (WHERE s.is_subagent)::int AS subagents,
            COALESCE(sum(s.user_messages), 0)::int AS prompts,
            COALESCE(sum(s.assistant_messages), 0)::int AS steps,
            COALESCE(sum(s.tokens_input), 0)::float8 AS tokens_input,
            COALESCE(sum(s.tokens_output), 0)::float8 AS tokens_output,
            COALESCE(sum(s.tokens_cache_read), 0)::float8 AS tokens_cache_read,
            COALESCE(sum(s.cost), 0)::float8 AS cost,
            max(s.updated_at) AS last_active
       FROM telemetry_sessions s
      WHERE ${sWhere}
      GROUP BY s.directory
      ORDER BY COALESCE(sum(s.tokens_input + s.tokens_output), 0) DESC, s.directory
      LIMIT 30`,
    sParams,
  );

  const byDay = await db.query(
    `SELECT to_char(u.day, 'YYYY-MM-DD') AS day,
            COALESCE(sum(u.steps), 0)::int AS steps,
            COALESCE(sum(u.tokens_input), 0)::float8 AS tokens_input,
            COALESCE(sum(u.tokens_output), 0)::float8 AS tokens_output,
            COALESCE(sum(u.tokens_cache_read), 0)::float8 AS tokens_cache_read,
            COALESCE(sum(u.tokens_reasoning), 0)::float8 AS tokens_reasoning,
            COALESCE(sum(u.cost), 0)::float8 AS cost
       FROM telemetry_usage u
       JOIN telemetry_sessions s ON s.session_id = u.session_id AND s.source_id = u.source_id
      WHERE ${uWhere}
      GROUP BY u.day
      ORDER BY u.day`,
    uParams,
  );

  const tools = await db.query(
    `SELECT t.tool,
            COALESCE(sum(t.calls), 0)::int AS calls,
            COALESCE(sum(t.succeeded), 0)::int AS succeeded,
            COALESCE(sum(t.failed), 0)::int AS failed,
            COALESCE(sum(t.unfinished), 0)::int AS unfinished,
            CASE WHEN sum(t.calls) > 0
                 THEN round((100.0 * sum(t.succeeded) / sum(t.calls))::numeric, 2)::float8
                 ELSE 0 END AS success_rate,
            CASE WHEN sum(t.calls) > 0
                 THEN round((sum(t.total_duration_ms)::numeric / sum(t.calls))::numeric, 1)::float8
                 ELSE 0 END AS avg_ms
       FROM telemetry_tools t
       JOIN telemetry_sessions s ON s.session_id = t.session_id AND s.source_id = t.source_id
      WHERE ${toolWhere}
      GROUP BY t.tool
      ORDER BY COALESCE(sum(t.calls), 0) DESC, t.tool
      LIMIT 40`,
    toolParams,
  );

  const recentSessions = await db.query(
    `SELECT s.session_id, s.parent_id, s.is_subagent, s.agent, s.title, s.directory,
            s.model_id, s.model_provider, s.model_variant, s.started_at, s.updated_at,
            s.last_message_at, s.user_messages, s.assistant_messages, s.tool_calls,
            s.tool_failed, s.tokens_input, s.tokens_output, s.tokens_reasoning,
            s.tokens_cache_read, s.cost, s.idle_outcome
       FROM telemetry_sessions s
      WHERE ${sWhere}
      ORDER BY s.updated_at DESC
      LIMIT 30`,
    sParams,
  );

  const projectsResult = await db.query(
    "SELECT DISTINCT directory FROM telemetry_sessions WHERE directory <> '' ORDER BY directory LIMIT 100",
  );
  const agentsResult = await db.query(
    "SELECT DISTINCT agent FROM telemetry_sessions WHERE agent <> '' ORDER BY agent LIMIT 100",
  );

  return {
    filters: {
      days,
      project,
      agent,
      sourceId,
      projects: projectsResult.rows.map((row) => String((row as { directory: string }).directory)),
      agents: agentsResult.rows.map((row) => String((row as { agent: string }).agent)),
    },
    lastSync: latestSync.rows[0] ?? null,
    stats: {
      topLevelSessions: Number(stats.top_level_sessions ?? 0),
      subagentSessions: Number(stats.subagent_sessions ?? 0),
      prompts: Number(stats.prompts ?? 0),
      allUserMessages: Number(stats.all_user_messages ?? 0),
      steps: Number(stats.steps ?? 0),
      toolCalls,
      toolSucceeded,
      toolFailed: Number(stats.tool_failed ?? 0),
      toolUnfinished: Number(stats.tool_unfinished ?? 0),
      toolSuccessRate: toolCalls > 0 ? Number(((toolSucceeded / toolCalls) * 100).toFixed(2)) : 0,
      tokensInput: Number(stats.tokens_input ?? 0),
      tokensOutput: Number(stats.tokens_output ?? 0),
      tokensReasoning: Number(stats.tokens_reasoning ?? 0),
      tokensCacheRead: Number(stats.tokens_cache_read ?? 0),
      tokensCacheWrite: Number(stats.tokens_cache_write ?? 0),
      cost: Number(stats.cost ?? 0),
      activeDays: Number(activeDaysResult.rows[0]?.active_days ?? 0),
    },
    byAgent: byAgentRows,
    byModel: byModel.rows,
    byProject: byProject.rows,
    byDay: byDay.rows,
    tools: tools.rows,
    recentSessions: recentSessions.rows,
  };
}

export function formatTelemetrySummary(summary: TelemetrySyncSummary): string {
  const head = summary.changed
    ? `Telemetry synced (${summary.durationMs} ms): ${summary.sessions} sessions (${summary.topLevelSessions} top-level, ${summary.subagentSessions} subagents), ${summary.messages} messages, ${summary.toolCalls} tool calls`
    : `Telemetry unchanged (source ${summary.sourceId}, skipped: ${summary.skippedReason ?? "unchanged"}): ${summary.sessions} sessions, ${summary.messages} messages, ${summary.toolCalls} tool calls`;
  return [
    head,
    `  tokens: in=${summary.tokensInput} out=${summary.tokensOutput} reasoning=${summary.tokensReasoning} cacheRead=${summary.tokensCacheRead} cacheWrite=${summary.tokensCacheWrite} cost=$${summary.cost.toFixed(4)}`,
    `  source: ${summary.sourceDb} (${summary.sourceBytes} bytes) | sourceId=${summary.sourceId} trigger=${summary.trigger}`,
  ].join("\n");
}
