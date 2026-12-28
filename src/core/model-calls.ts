// Owner-only model-call telemetry ledger (schema v11).
// Records metadata only (provider/model/tokens/cost/latency/links), never
// prompts, memory content, embeddings or secrets. Writes are best-effort and
// must never break the primary embedding/decision/Council operation.

import type { Pool } from "pg";
import { getPool, type Queryable } from "./db.ts";
import { BrainError } from "./errors.ts";
import {
  MODEL_PRICING_AS_OF,
  estimateCallCost,
  normalizeModelId,
  normalizeOpenCodeTokens,
  type CostSource,
  type TokenSource,
} from "./model-pricing.ts";
import { sanitizeProviderError } from "./model-providers.ts";
import { redactSecrets } from "./text.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ModelCallContext {
  feature: string;
  operation?: string;
  actor?: string | null;
  agent?: string | null;
  councilRunId?: string | null;
  councilSeat?: string | null;
  sourceKind?: string | null;
  sourceId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ModelCallInput extends ModelCallContext {
  provider: string;
  model: string;
  requestedModel?: string | null;
  status: "ok" | "error";
  latencyMs: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  tokenSource?: TokenSource;
  inputCount?: number | null;
  inputChars?: number | null;
  reportedCost?: number | null;
  costUsd?: number | null;
  costSource?: CostSource;
  error?: unknown;
}

export interface ModelCall {
  id: string;
  createdAt: string;
  feature: string;
  operation: string;
  provider: string;
  model: string;
  requestedModel: string | null;
  agent: string | null;
  actor: string | null;
  status: "ok" | "error";
  errorCode: string | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  tokenSource: TokenSource;
  inputCount: number | null;
  inputChars: number | null;
  costUsd: number;
  costSource: CostSource;
  currency: string;
  councilRunId: string | null;
  councilSeat: string | null;
  sourceKind: string | null;
  sourceId: string | null;
  metadata: Record<string, unknown>;
}

export interface ModelCallTotals {
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  estimatedCostCalls: number;
  reportedCostCalls: number;
  freeCalls: number;
  unknownCostCalls: number;
  avgLatencyMs: number;
}

export interface ModelCallGroup {
  key: string;
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  avgLatencyMs: number;
  estimatedCostCalls: number;
  unknownCostCalls: number;
}

export interface ModelCallQueryOptions {
  days?: number;
  feature?: string;
  provider?: string;
  model?: string;
  councilRunId?: string;
  groupBy?: "feature" | "model" | "provider";
  limit?: number;
}

export interface ModelCallQueryResult {
  days: number;
  filters: { feature: string | null; provider: string | null; model: string | null; councilRunId: string | null };
  groupBy: "feature" | "model" | "provider";
  totals: ModelCallTotals;
  groups: ModelCallGroup[];
  recent: ModelCall[];
  pricingAsOf: string;
  retentionDays: number;
}

interface ModelCallRow {
  id: string;
  created_at: unknown;
  feature: string;
  operation: string;
  provider: string;
  model: string;
  requested_model: string | null;
  agent: string | null;
  actor: string | null;
  status: "ok" | "error";
  error_code: string | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  token_source: TokenSource;
  input_count: number | null;
  input_chars: number | null;
  cost_usd: string | number;
  cost_source: CostSource;
  currency: string;
  council_run_id: string | null;
  council_seat: string | null;
  source_kind: string | null;
  source_id: string | null;
  metadata: Record<string, unknown> | null;
}

export function defaultModelCallRetentionDays(): number {
  const n = Number(process.env.BRAIN_MODEL_CALL_RETENTION_DAYS ?? 90);
  if (!Number.isFinite(n)) return 90;
  return Math.min(Math.max(Math.round(n), 1), 3650);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value ?? ""));
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
}

function safeMetadata(value: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    const raw = redactSecrets(JSON.stringify(value));
    if (raw.length > 4_000) return { truncated: true, bytes: raw.length };
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeErrorText(error: unknown): string | null {
  if (error === null || error === undefined || error === "") return null;
  return sanitizeProviderError(error).slice(0, 240);
}

function normalizeProvider(provider: string): string {
  return String(provider || "unknown").trim().toLowerCase() || "unknown";
}

export async function recordModelCall(
  db: Queryable | undefined,
  input: ModelCallInput,
): Promise<void> {
  try {
    let queryable: Queryable | undefined = db;
    if (!queryable) {
      try {
        queryable = getPool();
      } catch {
        return;
      }
    }
    const latency = Number.isFinite(Number(input.latencyMs)) ? Math.max(0, Math.round(Number(input.latencyMs))) : 0;
    const normalizedModel = normalizeModelId(input.model) || String(input.model || "unknown");
    const requestedModel = input.requestedModel ?? input.model ?? normalizedModel;
    const cost =
      input.costUsd !== undefined && input.costUsd !== null && input.costSource
        ? { costUsd: Number(input.costUsd), costSource: input.costSource }
        : estimateCallCost({
            provider: input.provider,
            model: input.model,
            inputTokens: input.inputTokens ?? null,
            outputTokens: input.outputTokens ?? null,
            cacheReadTokens: input.cacheReadTokens ?? null,
            cacheWriteTokens: input.cacheWriteTokens ?? null,
            reportedCost: input.reportedCost ?? null,
          });
    const runId = input.councilRunId && UUID_RE.test(input.councilRunId) ? input.councilRunId : null;
    const sourceId = input.sourceId && UUID_RE.test(input.sourceId) ? input.sourceId : null;
    const metadata = safeMetadata(input.metadata);
    const errorCode = input.status === "error" ? safeErrorText(input.error ?? "error") ?? "error" : safeErrorText(input.error);
    await queryable.query(
      `INSERT INTO model_calls
         (feature, operation, provider, model, requested_model, agent, actor, status, error_code,
          latency_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, token_source,
          input_count, input_chars, cost_usd, cost_source, currency, council_run_id, council_seat,
          source_kind, source_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'USD', $20, $21, $22, $23, $24::jsonb)`,
      [
        String(input.feature || "unknown").slice(0, 80),
        String(input.operation || "call").slice(0, 80),
        normalizeProvider(input.provider),
        normalizedModel.slice(0, 160),
        requestedModel ? String(requestedModel).slice(0, 200) : null,
        input.agent ? String(input.agent).slice(0, 120) : null,
        input.actor ? String(input.actor).slice(0, 80) : null,
        input.status === "error" ? "error" : "ok",
        errorCode,
        latency,
        nullableInt(input.inputTokens),
        nullableInt(input.outputTokens),
        nullableInt(input.cacheReadTokens),
        nullableInt(input.cacheWriteTokens),
        input.tokenSource ?? "missing",
        nullableInt(input.inputCount),
        nullableInt(input.inputChars),
        cost.costUsd,
        cost.costSource,
        runId,
        input.councilSeat ? String(input.councilSeat).slice(0, 60) : null,
        input.sourceKind ? String(input.sourceKind).slice(0, 60) : null,
        sourceId,
        JSON.stringify(metadata),
      ],
    );
  } catch (error) {
    console.error(`[brain] model-calls warning: ${sanitizeProviderError(error).slice(0, 200)}`);
  }
}

function mapModelCall(row: ModelCallRow): ModelCall {
  return {
    id: row.id,
    createdAt: toIso(row.created_at),
    feature: row.feature,
    operation: row.operation,
    provider: row.provider,
    model: row.model,
    requestedModel: row.requested_model,
    agent: row.agent,
    actor: row.actor,
    status: row.status,
    errorCode: row.error_code,
    latencyMs: Number(row.latency_ms ?? 0),
    inputTokens: row.input_tokens === null || row.input_tokens === undefined ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null || row.output_tokens === undefined ? null : Number(row.output_tokens),
    cacheReadTokens: row.cache_read_tokens === null || row.cache_read_tokens === undefined ? null : Number(row.cache_read_tokens),
    cacheWriteTokens: row.cache_write_tokens === null || row.cache_write_tokens === undefined ? null : Number(row.cache_write_tokens),
    tokenSource: row.token_source,
    inputCount: row.input_count === null || row.input_count === undefined ? null : Number(row.input_count),
    inputChars: row.input_chars === null || row.input_chars === undefined ? null : Number(row.input_chars),
    costUsd: Number(row.cost_usd ?? 0),
    costSource: row.cost_source,
    currency: row.currency || "USD",
    councilRunId: row.council_run_id,
    councilSeat: row.council_seat,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
  };
}

export async function queryModelCalls(
  pool: Pool,
  options: ModelCallQueryOptions = {},
): Promise<ModelCallQueryResult> {
  const days = Math.min(Math.max(Math.round(Number(options.days ?? 7)) || 7, 1), 365);
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const params: unknown[] = [cutoff];
  const conditions: string[] = ["created_at >= $1::timestamptz"];
  const add = (column: string, value: string) => {
    params.push(value);
    conditions.push(`${column} = $${params.length}`);
  };
  const feature = options.feature?.trim() || null;
  const provider = options.provider?.trim().toLowerCase() || null;
  const model = options.model?.trim() || null;
  const councilRunId = options.councilRunId && UUID_RE.test(options.councilRunId) ? options.councilRunId : null;
  if (feature) add("feature", feature);
  if (provider) add("provider", provider);
  if (model) add("model", normalizeModelId(model) || model);
  if (councilRunId) add("council_run_id", councilRunId);
  const where = `WHERE ${conditions.join(" AND ")}`;
  const groupColumn = options.groupBy === "model" || options.groupBy === "provider" ? options.groupBy : "feature";
  const limit = Math.min(Math.max(Math.round(Number(options.limit ?? 50)) || 50, 1), 200);

  const totalsRes = await pool.query<{
    calls: number;
    errors: number;
    input_tokens: string | number;
    output_tokens: string | number;
    cache_read_tokens: string | number;
    cache_write_tokens: string | number;
    cost_usd: string | number;
    estimated_cost_calls: number;
    reported_cost_calls: number;
    free_calls: number;
    unknown_cost_calls: number;
    avg_latency_ms: string | number | null;
  }>(
    `SELECT count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            COALESCE(sum(input_tokens), 0) AS input_tokens,
            COALESCE(sum(output_tokens), 0) AS output_tokens,
            COALESCE(sum(cache_read_tokens), 0) AS cache_read_tokens,
            COALESCE(sum(cache_write_tokens), 0) AS cache_write_tokens,
            COALESCE(sum(cost_usd), 0) AS cost_usd,
            count(*) FILTER (WHERE cost_source = 'estimated')::int AS estimated_cost_calls,
            count(*) FILTER (WHERE cost_source = 'reported')::int AS reported_cost_calls,
            count(*) FILTER (WHERE cost_source = 'free')::int AS free_calls,
            count(*) FILTER (WHERE cost_source = 'unknown')::int AS unknown_cost_calls,
            COALESCE(round(avg(latency_ms)), 0) AS avg_latency_ms
       FROM model_calls ${where}`,
    params,
  );
  const t = totalsRes.rows[0];
  const totals: ModelCallTotals = {
    calls: Number(t?.calls ?? 0),
    errors: Number(t?.errors ?? 0),
    inputTokens: Number(t?.input_tokens ?? 0),
    outputTokens: Number(t?.output_tokens ?? 0),
    cacheReadTokens: Number(t?.cache_read_tokens ?? 0),
    cacheWriteTokens: Number(t?.cache_write_tokens ?? 0),
    costUsd: Number(t?.cost_usd ?? 0),
    estimatedCostCalls: Number(t?.estimated_cost_calls ?? 0),
    reportedCostCalls: Number(t?.reported_cost_calls ?? 0),
    freeCalls: Number(t?.free_calls ?? 0),
    unknownCostCalls: Number(t?.unknown_cost_calls ?? 0),
    avgLatencyMs: Number(t?.avg_latency_ms ?? 0),
  };

  const groupRes = await pool.query<{
    key: string;
    calls: number;
    errors: number;
    input_tokens: string | number;
    output_tokens: string | number;
    cost_usd: string | number;
    avg_latency_ms: string | number | null;
    estimated_cost_calls: number;
    unknown_cost_calls: number;
  }>(
    `SELECT ${groupColumn} AS key,
            count(*)::int AS calls,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            COALESCE(sum(input_tokens), 0) AS input_tokens,
            COALESCE(sum(output_tokens), 0) AS output_tokens,
            COALESCE(sum(cost_usd), 0) AS cost_usd,
            COALESCE(round(avg(latency_ms)), 0) AS avg_latency_ms,
            count(*) FILTER (WHERE cost_source = 'estimated')::int AS estimated_cost_calls,
            count(*) FILTER (WHERE cost_source = 'unknown')::int AS unknown_cost_calls
       FROM model_calls ${where}
      GROUP BY ${groupColumn}
      ORDER BY sum(cost_usd) DESC, count(*) DESC, ${groupColumn} ASC
      LIMIT 100`,
    params,
  );
  const groups: ModelCallGroup[] = groupRes.rows.map((row) => ({
    key: row.key,
    calls: Number(row.calls ?? 0),
    errors: Number(row.errors ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    costUsd: Number(row.cost_usd ?? 0),
    avgLatencyMs: Number(row.avg_latency_ms ?? 0),
    estimatedCostCalls: Number(row.estimated_cost_calls ?? 0),
    unknownCostCalls: Number(row.unknown_cost_calls ?? 0),
  }));

  const recentRes = await pool.query<ModelCallRow>(
    `SELECT * FROM model_calls ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1}`,
    [...params, limit],
  );
  return {
    days,
    filters: { feature, provider, model, councilRunId },
    groupBy: groupColumn,
    totals,
    groups,
    recent: recentRes.rows.map(mapModelCall),
    pricingAsOf: MODEL_PRICING_AS_OF,
    retentionDays: defaultModelCallRetentionDays(),
  };
}

export async function pruneModelCalls(pool: Pool, retentionDays = defaultModelCallRetentionDays()): Promise<number> {
  const days = Math.min(Math.max(Math.round(Number(retentionDays)) || 90, 1), 3650);
  const res = await pool.query("DELETE FROM model_calls WHERE created_at < now() - ($1 * interval '1 day')", [days]);
  return res.rowCount ?? 0;
}

function providerForModel(model: string): string {
  const raw = String(model || "");
  if (raw.toLowerCase().startsWith("local/")) return "local";
  return "opencode-go";
}

function agentForCouncilSeat(seat: string): string {
  const map: Record<string, string> = {
    evidence_auditor: "council-evidence-auditor",
    skeptic_archivist: "council-skeptic-archivist",
    domain_data: "council-domain-data",
    privacy_scope: "council-privacy-scope",
    chairman: "council-chairman",
    triage: "jev",
  };
  return map[seat] || "council";
}

/**
 * Idempotently backfill model_calls rows + cost estimates for existing Council
 * reviews that predate telemetry (for example the first live shadow runs).
 */
export async function backfillModelCalls(pool: Pool): Promise<{ inserted: number; runsUpdated: number }> {
  const rows = await pool.query<{
    review_id: string;
    run_id: string;
    seat: string;
    model: string;
    status: "completed" | "failed";
    error: string | null;
    latency_ms: number | null;
    tokens: Record<string, unknown> | null;
    cost: string | number | null;
    source_kind: string | null;
    target_id: string | null;
    created_at: unknown;
  }>(
    `SELECT r.id AS review_id, r.run_id, r.seat, r.model, r.status, r.error, r.latency_ms, r.tokens, r.cost,
            cr.source_kind, cr.target_id, r.created_at
       FROM council_reviews r
       JOIN council_runs cr ON cr.id = r.run_id
       LEFT JOIN model_calls m ON m.council_run_id = r.run_id AND m.council_seat = r.seat
      WHERE m.id IS NULL
      ORDER BY r.created_at ASC`,
  );
  let inserted = 0;
  const runIds = new Set<string>();
  for (const row of rows.rows) {
    const usage = normalizeOpenCodeTokens(row.tokens ?? {});
    const provider = providerForModel(row.model);
    const reported = Number(row.cost ?? 0);
    const cost = estimateCallCost({
      provider,
      model: row.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      reportedCost: Number.isFinite(reported) && reported > 0 ? reported : null,
    });
    const isChair = row.seat === "chairman";
    const sourceKind = row.source_kind;
    const sourceId =
      sourceKind &&
      ["item", "episode", "ontology_term", "ontology_sql_attribute", "ontology_join"].includes(sourceKind) &&
      row.target_id
        ? row.target_id
        : null;
    await recordModelCall(pool, {
      feature: isChair ? "council_chairman" : "council_reviewer",
      operation: isChair ? "chairman" : "review",
      actor: "council",
      agent: agentForCouncilSeat(row.seat),
      provider,
      model: row.model,
      requestedModel: row.model,
      status: row.status === "completed" ? "ok" : "error",
      latencyMs: Number(row.latency_ms ?? 0),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      tokenSource: usage.tokenSource,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      councilRunId: row.run_id,
      councilSeat: row.seat,
      sourceKind,
      sourceId,
      error: row.error,
      metadata: {
        source: "council_backfill",
        reviewId: row.review_id,
        originalStatus: row.status,
      },
    });
    await pool.query("UPDATE council_reviews SET cost = $2 WHERE id = $1", [row.review_id, cost.costUsd]);
    runIds.add(row.run_id);
    inserted += 1;
  }
  for (const runId of runIds) {
    await pool.query(
      `UPDATE council_runs
          SET cost = COALESCE((SELECT sum(cost) FROM council_reviews WHERE run_id = $1), 0),
              updated_at = now()
        WHERE id = $1`,
      [runId],
    );
  }
  return { inserted, runsUpdated: runIds.size };
}

export function assertValidModelCallDays(days: number): number {
  if (!Number.isFinite(days) || days < 1 || days > 365) {
    throw new BrainError("invalid", "days must be between 1 and 365.");
  }
  return Math.round(days);
}
