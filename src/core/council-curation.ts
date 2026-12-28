// Curated Council memory feedback (schema v11).
// Builds an owner-reviewable decision note from validated Council outputs and
// stores it as a pending_review item. Never auto-approves; never verified.

import type { Pool } from "pg";
import { loadConfig, type BrainConfig, type CouncilCurationConfig } from "./config.ts";
import { BrainError } from "./errors.ts";
import { linkItems, rememberItem } from "./memory.ts";
import { loadAccess, OWNER_AGENT_ID } from "./policy.ts";
import { redactSecrets, summarizeText } from "./text.ts";
import { COUNCIL_SEAT_DEFS, type CouncilChairmanOutput, type CouncilReviewerOutput } from "./council-policy.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CurationCandidate {
  targetKind: string;
  targetId: string;
  category: string;
  scopeSlug: string | null;
  sensitivity: number | null;
  title: string;
  /** Short draft content/claim snapshot passed through to the review note metadata. */
  content?: string;
  rationale: string;
}

export interface CurationRunInfo {
  id: string;
  mode: string;
  finalAction: string;
  verdict: string | null;
  confidence: number | null;
  policyVersion: string;
}

export interface CurationReview {
  seat: string;
  model: string;
  status: string;
  output: CouncilReviewerOutput | Record<string, unknown> | null;
  summary?: string | null;
  error?: string | null;
}

export interface CurationItemSummary {
  id: string;
  status: string;
  title: string;
}

export interface CurationResult {
  item: CurationItemSummary | null;
  created: boolean;
  skippedReason?: string;
}

export async function findCurationItemForRun(pool: Pool, runId: string): Promise<CurationItemSummary | null> {
  if (!UUID_RE.test(runId)) return null;
  const res = await pool.query<{ id: string; status: string; title: string }>(
    `SELECT id, status, title FROM items
      WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1
      LIMIT 1`,
    [runId],
  );
  const row = res.rows[0];
  return row ? { id: row.id, status: row.status, title: row.title } : null;
}

export function isCurationEligible(
  input: {
    mode: string;
    category: string;
    deterministicBlocked: boolean;
    hasChairman: boolean;
    confidence: number | null;
  },
  cfg: CouncilCurationConfig,
): { eligible: boolean; reason?: string } {
  if (!cfg.enabled) return { eligible: false, reason: "curation disabled" };
  if (!cfg.categories.includes(input.category as any)) {
    return { eligible: false, reason: `category ${input.category} not in curation categories` };
  }
  if (input.mode === "shadow" && !cfg.includeShadow) {
    return { eligible: false, reason: "shadow runs excluded from curation" };
  }
  if (input.deterministicBlocked) {
    return { eligible: false, reason: "deterministic blocker short-circuit (no Chairman synthesis)" };
  }
  if (!input.hasChairman) return { eligible: false, reason: "no Chairman synthesis" };
  if (input.confidence === null || input.confidence < cfg.minConfidence) {
    return { eligible: false, reason: `confidence ${input.confidence ?? "none"} below ${cfg.minConfidence}` };
  }
  return { eligible: true };
}

function seatLabel(seat: string): string {
  return COUNCIL_SEAT_DEFS.find((d) => d.seat === seat)?.label || seat;
}

function asReviewerOutput(value: unknown): CouncilReviewerOutput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.verdict !== "string" || typeof raw.summary !== "string") return null;
  return raw as unknown as CouncilReviewerOutput;
}

export interface CouncilVerdictGuidance {
  key: string;
  titleLabel: string;
  actionLabel: string;
  shortAction: string;
  explanation: string;
}

/** Plain-language meaning of a Council Chairman recommendation (about the reviewed draft). */
export function councilVerdictGuidance(verdict: string | null | undefined): CouncilVerdictGuidance {
  switch (String(verdict || "").toLowerCase()) {
    case "approve":
      return {
        key: "approve",
        titleLabel: "approve",
        actionLabel: "Approve",
        shortAction: "Council recommends approving this draft.",
        explanation: "The draft looks ready to use as written; no blocking issues were found.",
      };
    case "reject":
      return {
        key: "reject",
        titleLabel: "reject",
        actionLabel: "Reject",
        shortAction: "Council recommends rejecting this draft.",
        explanation: "Council judged the draft unsuitable to keep or rely on as written.",
      };
    case "needs_changes":
      return {
        key: "needs_changes",
        titleLabel: "revise first",
        actionLabel: "Revise first",
        shortAction: "Council recommends revising this draft before relying on it.",
        explanation: "The draft is not approved as written; it has specific issues to fix first.",
      };
    case "escalate":
      return {
        key: "escalate",
        titleLabel: "owner decision",
        actionLabel: "Owner decision",
        shortAction: "Council did not settle on a recommendation.",
        explanation: "Reviewers disagreed or evidence was insufficient; owner judgment is needed.",
      };
    default:
      return {
        key: "unknown",
        titleLabel: "review",
        actionLabel: "Review",
        shortAction: "Council review summary.",
        explanation: "No clear Council recommendation was recorded.",
      };
  }
}

export function buildCouncilTargetSnapshot(candidate: CurationCandidate): { title: string; summary: string } {
  return {
    title: summarizeText(redactSecrets(String(candidate.title || "candidate").replace(/\s+/g, " ").trim()), 200),
    summary: summarizeText(
      redactSecrets(String(candidate.content || candidate.rationale || candidate.title || "").replace(/\s+/g, " ").trim()),
      320,
    ),
  };
}

export function collectCouncilSuggestedActions(
  recommendation: CouncilChairmanOutput,
  reviews: CurationReview[],
): string[] {
  const actions: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const text = summarizeText(redactSecrets(String(value ?? "").replace(/\s+/g, " ").trim()), 240);
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    actions.push(text);
  };
  for (const condition of recommendation.conditions || []) {
    if (actions.length >= 4) break;
    add(condition);
  }
  if (actions.length === 0) {
    for (const review of reviews) {
      const out = asReviewerOutput(review.output);
      for (const change of out?.required_changes || []) {
        if (actions.length >= 4) break;
        add(change);
      }
      if (actions.length >= 4) break;
    }
  }
  return actions.slice(0, 4);
}

/** Short, scannable display title for a reviewed target (drops long subtitles after a colon). */
export function cleanCouncilTargetTitle(value: string, maxChars = 120): string {
  let title = String(value || "").replace(/\s+/g, " ").trim();
  if (!title) title = "candidate";
  const colon = title.indexOf(":");
  // Drop a long trailing subtitle after a descriptive prefix, but keep the
  // full title (including "Name: ..." titles) up to maxChars instead of
  // truncating distinguishing words at 72 characters.
  if (colon >= 16 && title.length > 72) title = title.slice(0, colon).trim();
  return summarizeText(redactSecrets(title), maxChars);
}

export function buildCouncilCurationTitle(
  candidate: CurationCandidate,
  _runId: string,
  _verdict?: string | null,
): string {
  const base = cleanCouncilTargetTitle(candidate.title, 120);
  const raw = `Council review: ${base}`;
  return redactSecrets(raw).replace(/[\r\n]+/g, " ").slice(0, 180);
}

export function buildCouncilCurationBody(
  run: CurationRunInfo,
  candidate: CurationCandidate,
  reviews: CurationReview[],
  recommendation: CouncilChairmanOutput,
  revision?: { round?: number; summary?: string },
): string {
  const guidance = councilVerdictGuidance(recommendation.recommendation);
  const targetSnapshot = buildCouncilTargetSnapshot(candidate);
  const displayTitle = cleanCouncilTargetTitle(candidate.title, 110);
  const suggestedActions = collectCouncilSuggestedActions(recommendation, reviews);
  const lines: string[] = [
    `# Council review: ${displayTitle}`,
    "",
    "**What this is:** A Council synthesis review summary of the draft below. It is not independent evidence and is unverified until the owner verifies it.",
    "",
    "## Council recommendation",
    `**${guidance.actionLabel}** — ${guidance.shortAction}`,
    "",
    `- Verdict: ${recommendation.recommendation} (Chairman confidence ${recommendation.confidence.toFixed(2)})`,
    `- ${guidance.explanation}`,
    "- This recommendation applies to the draft being reviewed, not to this review note.",
    `- Policy: ${run.finalAction} (${run.mode} mode; policy ${run.policyVersion || "?"})`,
    `- Target: ${candidate.targetKind}:${candidate.targetId} — ${candidate.title}`,
    `- Run: ${run.id}`,
    "",
    "## Draft reviewed",
    `- Title: ${targetSnapshot.title}`,
    `- Claim / content snapshot: ${targetSnapshot.summary}`,
    "",
    "## What Council suggests",
  ];
  if (suggestedActions.length > 0) {
    for (const action of suggestedActions) lines.push(`- ${action}`);
  } else {
    lines.push("- No specific conditions were listed; read the Chairman synthesis below.");
  }
  if (revision && (revision.summary || revision.round)) {
    lines.push("## Revision history");
    if (revision.round) lines.push(`- Review round: ${revision.round}`);
    if (revision.summary) lines.push(`- ${summarizeText(redactSecrets(revision.summary), 900)}`);
    lines.push("");
  }
  lines.push(
    "",
    "## Chairman synthesis",
    recommendation.summary || "(no summary)",
    "",
  );
  const listSection = (title: string, items: string[]) => {
    lines.push(`### ${title}`);
    if (items.length === 0) lines.push("- (none)");
    else for (const item of items) lines.push(`- ${item}`);
    lines.push("");
  };
  listSection("Agreements", recommendation.agreements);
  listSection("Disagreements", recommendation.disagreements);
  listSection("Blind spots", recommendation.blind_spots);
  listSection("Conditions", recommendation.conditions);
  lines.push("### Dissent");
  lines.push(recommendation.dissent || "(none)");
  lines.push("");
  lines.push("## Reviewer findings");
  lines.push("");
  const seatOrder: Record<string, number> = {
    evidence_auditor: 1,
    skeptic_archivist: 2,
    domain_data: 3,
    privacy_scope: 4,
  };
  const sortedReviews = reviews
    .filter((review) => review.seat !== "chairman")
    .sort((a, b) => (seatOrder[a.seat] ?? 9) - (seatOrder[b.seat] ?? 9));
  for (const review of sortedReviews) {
    const out = asReviewerOutput(review.output);
    lines.push(
      `### ${seatLabel(review.seat)} — ${out?.verdict ?? review.status}${out ? ` (confidence ${out.confidence.toFixed(2)})` : ""}`,
    );
    if (review.model) lines.push(`Model: ${review.model}`);
    const summary = out?.summary || review.summary || review.error || "";
    if (summary) lines.push(summary);
    if (out?.findings?.length) {
      for (const finding of out.findings.slice(0, 5)) {
        lines.push(`- [${finding.severity}] ${finding.code}: ${finding.message}`);
      }
    }
    if (out?.required_changes?.length) {
      for (const change of out.required_changes.slice(0, 5)) lines.push(`- Required change: ${change}`);
    }
    lines.push("");
  }
  if (recommendation.evidence_refs.length > 0) {
    lines.push("## Evidence references");
    for (const ref of recommendation.evidence_refs.slice(0, 20)) lines.push(`- ${ref}`);
    lines.push("");
  }
  const footer =
    `Generated by the Second Brain Autonomy Review Council (run ${run.id}). ` +
    "Council synthesis is not independent evidence and is unverified until the owner verifies it.";
  const footerBlock = `\n\n---\n${footer}`;
  const main = redactSecrets(lines.join("\n")).trimEnd();
  const budget = 8_000 - footerBlock.length;
  const trimmed = main.length > budget ? `${main.slice(0, Math.max(0, budget - 1)).trimEnd()}…` : main;
  return redactSecrets(`${trimmed}${footerBlock}`);
}

export async function createCouncilCurationItem(
  pool: Pool,
  input: {
    run: CurationRunInfo;
    candidate: CurationCandidate;
    reviews: CurationReview[];
    recommendation: CouncilChairmanOutput;
    brainConfig?: BrainConfig;
    force?: boolean;
    activate?: boolean;
    revision?: { round: number; requestId?: string | null; summary?: string };
  },
): Promise<CurationResult> {
  const brainConfig = input.brainConfig ?? loadConfig();
  const activate = input.activate === true;
  const existing = await findCurationItemForRun(pool, input.run.id);
  if (existing) return { item: existing, created: false, skippedReason: "already curated" };
  if (!input.force) {
    const check = isCurationEligible(
      {
        mode: input.run.mode,
        category: input.candidate.category,
        deterministicBlocked: false,
        hasChairman: true,
        confidence: input.recommendation.confidence,
      },
      brainConfig.council.curation,
    );
    if (!check.eligible) return { item: null, created: false, skippedReason: check.reason };
  }
  if (!input.candidate.scopeSlug) {
    return { item: null, created: false, skippedReason: "candidate has no scope" };
  }
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const guidance = councilVerdictGuidance(input.recommendation.recommendation);
  const targetSnapshot = buildCouncilTargetSnapshot(input.candidate);
  const suggestedActions = collectCouncilSuggestedActions(input.recommendation, input.reviews);
  const title = buildCouncilCurationTitle(input.candidate, input.run.id, input.recommendation.recommendation);
  const body = buildCouncilCurationBody(
    input.run,
    input.candidate,
    input.reviews,
    input.recommendation,
    input.revision ? { round: input.revision.round, summary: input.revision.summary } : undefined,
  );
  const reviewerModels: Record<string, string> = {};
  let chairmanModel: string | null = null;
  for (const review of input.reviews) {
    if (!review.seat || !review.model) continue;
    if (review.seat === "chairman") chairmanModel = review.model;
    else reviewerModels[review.seat] = review.model;
  }
  const metadata: Record<string, unknown> = {
    source: "council",
    provenance: "council_synthesis",
    councilRunId: input.run.id,
    councilTargetKind: input.candidate.targetKind,
    councilTargetId: input.candidate.targetId,
    councilTargetTitle: targetSnapshot.title,
    councilTargetSummary: targetSnapshot.summary,
    councilVerdict: input.recommendation.recommendation,
    councilConfidence: input.recommendation.confidence,
    councilRecommendationSummary: summarizeText(redactSecrets(input.recommendation.summary || ""), 500),
    councilSuggestedActions: suggestedActions,
    councilPolicyVersion: input.run.policyVersion,
    councilMode: input.run.mode,
    councilFinalAction: input.run.finalAction,
    chairmanModel,
    reviewerModels,
    councilCurationVersion: 1,
    ...(input.revision
      ? {
          revisionRound: input.revision.round,
          revisionRequestId: input.revision.requestId ?? null,
          revisionHistorySummary: input.revision.summary ?? null,
        }
      : {}),
  };
  let saved: Awaited<ReturnType<typeof rememberItem>>;
  try {
    saved = await rememberItem(pool, owner, {
      kind: "decision",
      title,
      body,
      summary: summarizeText(
        `${guidance.shortAction.replace(/\.$/, "")} (Chairman confidence ${input.recommendation.confidence.toFixed(2)}): ${input.recommendation.summary}`,
        300,
      ),
      scope: input.candidate.scopeSlug,
      sensitivity: input.candidate.sensitivity ?? 2,
      confidence: input.recommendation.confidence,
      importance: 4,
      aliases: ["council review", summarizeText(input.candidate.title, 100)],
      attributes: {
        source: "council",
        councilRunId: input.run.id,
        councilTargetKind: input.candidate.targetKind,
        councilTargetId: input.candidate.targetId,
        councilTargetTitle: targetSnapshot.title,
        councilVerdict: input.recommendation.recommendation,
        councilRecommendationAction: guidance.actionLabel,
      },
      metadata: {
        ...metadata,
        ...(activate ? { councilActivatedAt: new Date().toISOString() } : {}),
      },
      forceReview: !activate,
      verificationTags: activate ? ["council_verified"] : [],
      createdBy: "council",
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "23505") {
      const raced = await findCurationItemForRun(pool, input.run.id);
      if (raced) return { item: raced, created: false, skippedReason: "already curated" };
    }
    throw error instanceof BrainError ? error : new BrainError("db", `Could not create Council note: ${(error as Error).message}`);
  }
  if (input.candidate.targetKind === "item" && UUID_RE.test(input.candidate.targetId)) {
    try {
      await linkItems(pool, owner, {
        fromId: saved.item.id,
        toId: input.candidate.targetId,
        type: "derived_from",
        note: `Council review of target (run ${input.run.id})`,
      });
    } catch {
      // Linking is best-effort; metadata still points at the target and run.
    }
    try {
      await pool.query(
        `UPDATE items
            SET metadata = metadata || $2::jsonb, updated_at = now()
          WHERE id = $1`,
        [
          input.candidate.targetId,
          JSON.stringify({
            latestCouncilSynthesisId: saved.item.id,
            latestCouncilSynthesisRunId: input.run.id,
          }),
        ],
      );
    } catch {
      // best effort rationale pointer
    }
  } else if (input.candidate.targetKind === "episode" && UUID_RE.test(input.candidate.targetId)) {
    try {
      await pool.query(
        `UPDATE episodes
            SET metadata = metadata || $2::jsonb
          WHERE id = $1`,
        [
          input.candidate.targetId,
          JSON.stringify({
            latestCouncilSynthesisId: saved.item.id,
            latestCouncilSynthesisRunId: input.run.id,
          }),
        ],
      );
    } catch {
      // best effort
    }
  } else if (input.candidate.targetKind === "wiki_page" && UUID_RE.test(input.candidate.targetId)) {
    try {
      const pointer = JSON.stringify({
        latestCouncilSynthesisId: saved.item.id,
        latestCouncilSynthesisRunId: input.run.id,
        latestCouncilDecision: guidance.actionLabel,
      });
      await pool.query(
        `UPDATE page_drafts
            SET metadata = metadata || $2::jsonb, updated_at = now()
          WHERE id = $1`,
        [input.candidate.targetId, pointer],
      );
      // If the draft was approved earlier in this run, propagate the rationale
      // pointer to the live page as well.
      await pool.query(
        `UPDATE pages p
            SET metadata = COALESCE(p.metadata, '{}'::jsonb) || $2::jsonb
          FROM page_drafts d
         WHERE d.id = $1 AND d.page_id = p.id`,
        [input.candidate.targetId, pointer],
      );
    } catch {
      // best effort
    }
  }
  return {
    item: { id: saved.item.id, status: saved.item.status, title: saved.item.title },
    created: true,
  };
}
