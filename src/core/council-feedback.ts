// Council owner-decision feedback + calibration (schema v11).
// Kept free of memory imports so memory.ts can call it for approve/reject/restore
// without creating a module cycle.

import type { Pool } from "pg";
import type { Queryable } from "./db.ts";
import { redactSecrets } from "./text.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CouncilDecisionAction =
  | "approve"
  | "reject"
  | "revise"
  | "restore"
  | "retract"
  | "auto_approve"
  | "auto_reject";

export type CouncilAlignment =
  | "followed"
  | "overridden"
  | "resolved_escalation"
  | "no_recommendation";

export interface CouncilRunSnapshot {
  id: string;
  verdict: string | null;
  confidence: number | null;
  finalAction: string | null;
}

export interface CouncilDecisionEvent {
  id: string;
  createdAt: string;
  councilRunId: string | null;
  targetKind: string;
  targetId: string;
  actor: string;
  action: string;
  recommendation: string | null;
  confidence: number | null;
  alignment: CouncilAlignment;
  metadata: Record<string, unknown>;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value ?? ""));
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function safeMetadata(value: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    const raw = redactSecrets(JSON.stringify(value));
    if (raw.length > 2_000) return { truncated: true, bytes: raw.length };
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function latestCompletedCouncilRun(
  db: Queryable,
  targetKind: string,
  targetId: string,
): Promise<CouncilRunSnapshot | null> {
  if (!UUID_RE.test(targetId)) return null;
  try {
    const res = await db.query<{
      id: string;
      verdict: string | null;
      confidence: string | number | null;
      final_action: string | null;
    }>(
      `SELECT id, verdict, confidence, final_action
         FROM council_runs
        WHERE target_kind = $1 AND target_id = $2
          AND status = 'completed' AND verdict IS NOT NULL
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [targetKind, targetId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      verdict: row.verdict,
      confidence: nullableNumber(row.confidence),
      finalAction: row.final_action,
    };
  } catch {
    return null;
  }
}

export function computeAlignment(action: CouncilDecisionAction, run: CouncilRunSnapshot | null): CouncilAlignment {
  if (action === "auto_approve" || action === "auto_reject") return "followed";
  if (!run || !run.verdict) return "no_recommendation";
  if (action === "approve") {
    if (run.verdict === "approve") return "followed";
    if (run.verdict === "reject") return "overridden";
    return "resolved_escalation";
  }
  if (action === "reject") {
    if (run.verdict === "reject") return "followed";
    if (run.verdict === "approve") return "overridden";
    return "resolved_escalation";
  }
  // revise / restore / retract override the prior recommendation when a run exists.
  return "overridden";
}

export function decisionMetadataForOwner(
  run: CouncilRunSnapshot | null,
  action: CouncilDecisionAction,
  at = new Date().toISOString(),
): Record<string, unknown> | null {
  if (!run) return null;
  return {
    runId: run.id,
    recommendation: run.verdict,
    confidence: run.confidence,
    alignment: computeAlignment(action, run),
    at,
  };
}

export interface RecordCouncilDecisionInput {
  targetKind: string;
  targetId: string;
  actor: string;
  action: CouncilDecisionAction;
  /** Explicit run snapshot (auto actions pass the run they applied). */
  run?: CouncilRunSnapshot | null;
  /** When true, use provided run instead of looking up the latest completed run. */
  explicitRun?: boolean;
  metadata?: Record<string, unknown>;
}

/** Record a decision event best-effort (never breaks the review/auto action). */
export async function recordCouncilDecisionEvent(
  db: Queryable,
  input: RecordCouncilDecisionInput,
): Promise<CouncilDecisionEvent | null> {
  if (!UUID_RE.test(input.targetId)) return null;
  try {
    const run =
      input.explicitRun !== undefined
        ? input.run ?? null
        : (input.run ?? (await latestCompletedCouncilRun(db, input.targetKind, input.targetId)));
    const alignment = computeAlignment(input.action, run);
    const metadata = safeMetadata(input.metadata);
    const res = await db.query<{
      id: string;
      created_at: unknown;
      council_run_id: string | null;
      target_kind: string;
      target_id: string;
      actor: string;
      action: string;
      recommendation: string | null;
      confidence: string | number | null;
      alignment: CouncilAlignment;
      metadata: Record<string, unknown> | null;
    }>(
      `INSERT INTO council_decision_events
         (council_run_id, target_kind, target_id, actor, action, recommendation, confidence, alignment, metadata)
       VALUES ((SELECT id FROM council_runs WHERE id = $1::uuid), $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       RETURNING *`,
      [
        run?.id && UUID_RE.test(run.id) ? run.id : null,
        input.targetKind,
        input.targetId,
        input.actor,
        input.action,
        run?.verdict ?? null,
        run?.confidence ?? null,
        alignment,
        JSON.stringify(metadata),
      ],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      createdAt: toIso(row.created_at),
      councilRunId: row.council_run_id,
      targetKind: row.target_kind,
      targetId: row.target_id,
      actor: row.actor,
      action: row.action,
      recommendation: row.recommendation,
      confidence: nullableNumber(row.confidence),
      alignment: row.alignment,
      metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    };
  } catch (error) {
    console.error(`[brain] council feedback warning: ${(error as Error).message?.slice(0, 180)}`);
    return null;
  }
}

export interface CouncilCalibrationResult {
  days: number;
  totals: {
    events: number;
    followed: number;
    overridden: number;
    resolvedEscalation: number;
    noRecommendation: number;
    followRate: number | null;
  };
  byRecommendation: Array<{
    recommendation: string;
    alignment: CouncilAlignment;
    count: number;
  }>;
  recent: CouncilDecisionEvent[];
}

export async function getCouncilCalibration(
  pool: Pool,
  days = 30,
): Promise<CouncilCalibrationResult> {
  const clampedDays = Math.min(Math.max(Math.round(Number(days) || 30), 1), 3650);
  const cutoff = new Date(Date.now() - clampedDays * 24 * 60 * 60 * 1000).toISOString();
  const totalsRes = await pool.query<{
    events: number;
    followed: number;
    overridden: number;
    resolved_escalation: number;
    no_recommendation: number;
  }>(
    `SELECT count(*)::int AS events,
            count(*) FILTER (WHERE alignment = 'followed')::int AS followed,
            count(*) FILTER (WHERE alignment = 'overridden')::int AS overridden,
            count(*) FILTER (WHERE alignment = 'resolved_escalation')::int AS resolved_escalation,
            count(*) FILTER (WHERE alignment = 'no_recommendation')::int AS no_recommendation
       FROM council_decision_events
      WHERE created_at >= $1::timestamptz`,
    [cutoff],
  );
  const t = totalsRes.rows[0];
  const followed = Number(t?.followed ?? 0);
  const overridden = Number(t?.overridden ?? 0);
  const denom = followed + overridden;
  const byRecRes = await pool.query<{ recommendation: string | null; alignment: CouncilAlignment; count: number }>(
    `SELECT recommendation, alignment, count(*)::int AS count
       FROM council_decision_events
      WHERE created_at >= $1::timestamptz
      GROUP BY recommendation, alignment
      ORDER BY count(*) DESC, recommendation NULLS LAST, alignment`,
    [cutoff],
  );
  const recentRes = await pool.query<{
    id: string;
    created_at: unknown;
    council_run_id: string | null;
    target_kind: string;
    target_id: string;
    actor: string;
    action: string;
    recommendation: string | null;
    confidence: string | number | null;
    alignment: CouncilAlignment;
    metadata: Record<string, unknown> | null;
  }>(
    `SELECT * FROM council_decision_events
      WHERE created_at >= $1::timestamptz
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
    [cutoff],
  );
  return {
    days: clampedDays,
    totals: {
      events: Number(t?.events ?? 0),
      followed,
      overridden,
      resolvedEscalation: Number(t?.resolved_escalation ?? 0),
      noRecommendation: Number(t?.no_recommendation ?? 0),
      followRate: denom > 0 ? Math.round((followed / denom) * 1000) / 1000 : null,
    },
    byRecommendation: byRecRes.rows.map((row) => ({
      recommendation: row.recommendation ?? "none",
      alignment: row.alignment,
      count: Number(row.count ?? 0),
    })),
    recent: recentRes.rows.map((row) => ({
      id: row.id,
      createdAt: toIso(row.created_at),
      councilRunId: row.council_run_id,
      targetKind: row.target_kind,
      targetId: row.target_id,
      actor: row.actor,
      action: row.action,
      recommendation: row.recommendation,
      confidence: nullableNumber(row.confidence),
      alignment: row.alignment,
      metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    })),
  };
}
