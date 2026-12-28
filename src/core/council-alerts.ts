// Owner-facing alerts for the autonomous Council:
// - owner-routed candidates (privacy/owner routing rules configured by the owner)
// - persistent system errors (provider/circuit/cost/scheduler) so the owner can
//   change provider/model/limits.
// Routine auto-approve/reject/revise/reconsider/retry outcomes create no notifications.

import type { Pool } from "pg";
import { loadConfig, type BrainConfig } from "./config.ts";
import { createNotification } from "./notifications.ts";

/** True when Council is in autonomous auto mode (routine review notifications are suppressed). */
export function autonomousCouncilActive(cfg?: BrainConfig | null): boolean {
  try {
    const c = cfg ?? loadConfig();
    return Boolean(c.council.enabled && c.council.mode === "auto");
  } catch {
    return false;
  }
}

export type CouncilSystemAlertKind = "provider" | "circuit" | "budget" | "quota" | "scheduler" | "db";

export async function notifyOwnerRoutedCandidate(
  pool: Pool,
  input: {
    targetKind: string;
    targetId: string;
    title?: string | null;
    scopeSlug?: string | null;
    reason: string;
    ruleId?: string | null;
    sessionId?: string | null;
  },
): Promise<void> {
  try {
    await createNotification(pool, {
      kind: "review_pending",
      title: "Owner routing: candidate waiting for you",
      body: `${input.targetKind} ${input.title ? `"${String(input.title).slice(0, 120)}"` : input.targetId.slice(0, 8)} routed to owner: ${String(input.reason || "owner routing rule").slice(0, 240)}`,
      sessionId: input.sessionId ?? null,
      scopeSlug: input.scopeSlug ?? null,
      deepLink: { view: "review", targetKind: input.targetKind, targetId: input.targetId },
      dedupeKey: `owner-route:${input.targetKind}:${input.targetId}`,
      priority: 2,
      payload: {
        targetKind: input.targetKind,
        targetId: input.targetId,
        reason: input.reason,
        ruleId: input.ruleId ?? null,
      },
    });
  } catch {
    // best effort
  }
}

export async function notifyCouncilSystemAlert(
  pool: Pool,
  input: {
    kind: CouncilSystemAlertKind;
    title: string;
    body: string;
    dedupeKey: string;
    payload?: Record<string, unknown>;
    priority?: number;
  },
): Promise<void> {
  try {
    await createNotification(pool, {
      kind: "system",
      title: input.title.slice(0, 160),
      body: input.body.slice(0, 2_000),
      deepLink: { view: "council", errorKind: input.kind },
      dedupeKey: input.dedupeKey,
      priority: input.priority ?? 1,
      payload: { alertKind: input.kind, ...(input.payload ?? {}) },
    });
  } catch {
    // best effort
  }
}
