// Pure Council types, output validation and deterministic policy evaluation.
// No database or model calls live here so the policy matrix is easy to test.

import {
  councilScopeAllowed,
  type CouncilAutoCategory,
  type CouncilAutoConfig,
  type CouncilConfig,
  type CouncilMode,
  type CouncilOwnerRoutingConfig,
  type CouncilOwnerRoutingRule,
  type CouncilRevisionConfig,
  type CouncilSeatsConfig,
} from "./config.ts";
import { BrainError } from "./errors.ts";
import { sha256 } from "./text.ts";

export type CouncilReviewerSeat =
  | "evidence_auditor"
  | "skeptic_archivist"
  | "domain_data"
  | "privacy_scope";
export type CouncilSeatName = CouncilReviewerSeat | "chairman";

export interface CouncilSeatDef {
  seat: CouncilSeatName;
  configKey: keyof CouncilSeatsConfig;
  agent: string;
  label: string;
}

export const COUNCIL_SEAT_DEFS: CouncilSeatDef[] = [
  {
    seat: "evidence_auditor",
    configKey: "evidenceAuditor",
    agent: "council-evidence-auditor",
    label: "Evidence Auditor",
  },
  {
    seat: "skeptic_archivist",
    configKey: "skepticArchivist",
    agent: "council-skeptic-archivist",
    label: "Skeptic / Archivist",
  },
  {
    seat: "domain_data",
    configKey: "domainData",
    agent: "council-domain-data",
    label: "Domain / Data Reviewer",
  },
  {
    seat: "privacy_scope",
    configKey: "privacyScope",
    agent: "council-privacy-scope",
    label: "Privacy / Scope Guardian",
  },
  {
    seat: "chairman",
    configKey: "chairman",
    agent: "council-chairman",
    label: "Chairman",
  },
];

export const COUNCIL_REVIEWER_SEATS: CouncilReviewerSeat[] = [
  "evidence_auditor",
  "skeptic_archivist",
  "domain_data",
  "privacy_scope",
];

export const COUNCIL_PROMPT_VERSION = "review-v5";

export type CouncilVerdict = "approve" | "reject" | "escalate" | "needs_changes";
export type CouncilFinalAction =
  | "none"
  | "shadow_recorded"
  | "escalated"
  | "auto_approved"
  | "auto_rejected"
  | "sent_back"
  | "skipped"
  | "deferred";

export const COUNCIL_REVIEWER_VERDICTS = ["accept", "reject", "escalate", "abstain"] as const;
export type CouncilReviewerVerdict = (typeof COUNCIL_REVIEWER_VERDICTS)[number];
export const COUNCIL_SEVERITIES = ["none", "low", "medium", "high", "critical"] as const;
export type CouncilSeverity = (typeof COUNCIL_SEVERITIES)[number];
export const COUNCIL_RECOMMENDATIONS = ["approve", "reject", "escalate", "needs_changes"] as const;

export interface CouncilFinding {
  code: string;
  message: string;
  severity?: CouncilSeverity | string;
  evidence?: string[];
}

export interface CouncilDeterministicResult {
  ok: boolean;
  blockers: CouncilFinding[];
  warnings: CouncilFinding[];
  checks: Record<string, unknown>;
}

export interface CouncilReviewerFinding {
  code: string;
  severity: CouncilSeverity;
  message: string;
  evidence: string[];
}

export interface CouncilReviewerOutput {
  verdict: CouncilReviewerVerdict;
  confidence: number;
  severity: CouncilSeverity;
  summary: string;
  findings: CouncilReviewerFinding[];
  required_changes: string[];
  evidence_refs: string[];
}

export interface CouncilChairmanOutput {
  recommendation: CouncilVerdict;
  confidence: number;
  risk_level: CouncilSeverity;
  summary: string;
  /** One concise plain sentence summarizing the main reason for the recommendation (for compact UI cards). */
  summaryBrief?: string;
  agreements: string[];
  disagreements: string[];
  blind_spots: string[];
  conditions: string[];
  dissent: string;
  evidence_refs: string[];
}

export interface CouncilTriageSignals {
  enabled: boolean;
  provider?: string;
  model?: string;
  requestedModel?: string;
  latencyMs?: number;
  riskLevel?: string;
  riskProbabilities?: Record<string, number>;
  needsOwner?: number;
  autoEligible?: number;
  answers?: Record<string, unknown>;
  usage?: Record<string, unknown>;
  inputTokens?: number | null;
  outputTokens?: number | null;
  tokenSource?: string;
  error?: string;
}

export interface CouncilSeatResult {
  status: "completed" | "failed";
  output?: CouncilReviewerOutput;
  error?: string;
}

export interface CouncilChairmanResult {
  status: "completed" | "failed";
  output?: CouncilChairmanOutput;
  error?: string;
}

export interface CouncilPolicySnapshot {
  schema: 1 | 2;
  promptVersion: string;
  mode: CouncilMode;
  triageEnabled: boolean;
  seats: CouncilSeatsConfig;
  auto: CouncilAutoConfig;
  revision?: CouncilRevisionConfig;
}

export function buildCouncilPolicySnapshot(
  config: CouncilConfig,
  modeOverride?: CouncilMode,
): CouncilPolicySnapshot {
  return {
    schema: 2,
    promptVersion: COUNCIL_PROMPT_VERSION,
    mode: modeOverride ?? config.mode,
    triageEnabled: config.triageEnabled,
    seats: { ...config.seats },
    auto: { ...config.auto, categories: [...config.auto.categories] },
    revision: { ...config.revision, categories: [...config.revision.categories] },
  };
}

export function councilPolicyVersion(snapshot: CouncilPolicySnapshot): string {
  return sha256(JSON.stringify(snapshot)).slice(0, 16);
}

export function councilPolicySnapshotFromUnknown(value: unknown): CouncilPolicySnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.mode !== "shadow" && raw.mode !== "auto") return null;
  if (!raw.seats || typeof raw.seats !== "object" || Array.isArray(raw.seats)) return null;
  if (!raw.auto || typeof raw.auto !== "object" || Array.isArray(raw.auto)) return null;
  return raw as unknown as CouncilPolicySnapshot;
}

export interface CouncilRevisionPolicyInput {
  eligible: boolean;
  round: number;
  maxRounds: number;
  reason?: string;
}

export interface CouncilPolicyInput {
  snapshot: CouncilPolicySnapshot;
  category: CouncilAutoCategory;
  sensitivity: number | null;
  scopeSlug?: string | null;
  sourceSlug?: string | null;
  dailyCostUsd?: number;
  deterministic: CouncilDeterministicResult;
  triage: CouncilTriageSignals | null;
  reviewers: Partial<Record<CouncilReviewerSeat, CouncilSeatResult>>;
  chairman: CouncilChairmanResult | null;
  autoActionsLastHour: number;
  circuitOpen?: boolean;
  targetPending?: boolean;
  revision?: CouncilRevisionPolicyInput;
  ownerRouting?: CouncilOwnerRoutingConfig;
  providerFailure?: boolean;
}

export interface CouncilOwnerRoutingContext {
  category?: CouncilAutoCategory;
  scopeSlug?: string | null;
  sensitivity?: number | null;
  sourceSlug?: string | null;
}

export function matchOwnerRoutingRule(
  ownerRouting: CouncilOwnerRoutingConfig | undefined | null,
  context: CouncilOwnerRoutingContext,
): CouncilOwnerRoutingRule | null {
  if (!ownerRouting || ownerRouting.enabled === false) return null;
  for (const rule of ownerRouting.rules ?? []) {
    if (!rule || rule.enabled === false) continue;
    if (Array.isArray(rule.scopes) && rule.scopes.length > 0) {
      if (!context.scopeSlug || !rule.scopes.includes(String(context.scopeSlug))) continue;
    }
    if (Array.isArray(rule.categories) && rule.categories.length > 0) {
      if (!context.category || !rule.categories.includes(context.category)) continue;
    }
    if (rule.minSensitivity !== undefined || rule.maxSensitivity !== undefined) {
      if (context.sensitivity === null || context.sensitivity === undefined) continue;
      if (rule.minSensitivity !== undefined && context.sensitivity < rule.minSensitivity) continue;
      if (rule.maxSensitivity !== undefined && context.sensitivity > rule.maxSensitivity) continue;
    }
    if (Array.isArray(rule.sourceSlugs) && rule.sourceSlugs.length > 0) {
      if (!context.sourceSlug || !rule.sourceSlugs.includes(String(context.sourceSlug))) continue;
    }
    return rule;
  }
  return null;
}

export interface CouncilPolicyDecision {
  finalAction: CouncilFinalAction;
  verdict: CouncilVerdict;
  confidence: number | null;
  reason: string;
}

function extractCouncilJson(raw: unknown): unknown {
  let text = String(raw ?? "").trim();
  if (!text) throw new BrainError("invalid", "Council response was empty.");
  text = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  // Also tolerate a fenced block embedded in prose.
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) text = fence[1].trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last >= first) text = text.slice(first, last + 1);
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new BrainError("invalid", `Council returned invalid JSON: ${(error as Error).message}`);
  }
}

function requireEnum<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new BrainError("invalid", `${name} must be one of: ${allowed.join(", ")}.`);
}

function requireConfidence(value: unknown, name: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new BrainError("invalid", `${name} must be a number between 0 and 1.`);
  }
  return Math.round(n * 1000) / 1000;
}

function stringList(value: unknown, maxItems = 20, maxChars = 600): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, maxItems)) {
    if (typeof item === "string" && item.trim()) out.push(item.trim().slice(0, maxChars));
  }
  return out;
}

export function validateReviewerOutput(value: unknown): CouncilReviewerOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BrainError("invalid", "Reviewer output must be a JSON object.");
  }
  const raw = value as Record<string, unknown>;
  const verdict = requireEnum(raw.verdict, COUNCIL_REVIEWER_VERDICTS, "verdict");
  const confidence = requireConfidence(raw.confidence, "confidence");
  const severity = requireEnum(raw.severity ?? "none", COUNCIL_SEVERITIES, "severity");
  const summary = typeof raw.summary === "string" ? raw.summary.trim().slice(0, 2_000) : "";
  if (!summary) throw new BrainError("invalid", "summary is required.");
  const findings: CouncilReviewerFinding[] = [];
  if (Array.isArray(raw.findings)) {
    for (const item of raw.findings.slice(0, 20)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const f = item as Record<string, unknown>;
      const code = typeof f.code === "string" && f.code.trim() ? f.code.trim().slice(0, 80) : "finding";
      const message = typeof f.message === "string" && f.message.trim() ? f.message.trim().slice(0, 600) : "";
      if (!message) continue;
      let fsev: CouncilSeverity = "medium";
      if (typeof f.severity === "string" && (COUNCIL_SEVERITIES as readonly string[]).includes(f.severity)) {
        fsev = f.severity as CouncilSeverity;
      }
      findings.push({ code, severity: fsev, message, evidence: stringList(f.evidence, 10, 200) });
    }
  }
  return {
    verdict,
    confidence,
    severity,
    summary,
    findings,
    required_changes: stringList(raw.required_changes, 20, 400),
    evidence_refs: stringList(raw.evidence_refs, 20, 200),
  };
}

export function validateChairmanOutput(value: unknown): CouncilChairmanOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BrainError("invalid", "Chairman output must be a JSON object.");
  }
  const raw = value as Record<string, unknown>;
  const recommendation = requireEnum(raw.recommendation, COUNCIL_RECOMMENDATIONS, "recommendation");
  const confidence = requireConfidence(raw.confidence, "confidence");
  const risk_level = requireEnum(raw.risk_level ?? "medium", COUNCIL_SEVERITIES, "risk_level");
  const summary = typeof raw.summary === "string" ? raw.summary.trim().slice(0, 3_000) : "";
  if (!summary) throw new BrainError("invalid", "summary is required.");
  const summaryBrief =
    typeof raw.summaryBrief === "string"
      ? raw.summaryBrief.replace(/\s+/g, " ").trim().slice(0, 320)
      : "";
  const dissent = typeof raw.dissent === "string" ? raw.dissent.trim().slice(0, 1_000) : "";
  return {
    recommendation,
    confidence,
    risk_level,
    summary,
    ...(summaryBrief ? { summaryBrief } : {}),
    agreements: stringList(raw.agreements, 12, 400),
    disagreements: stringList(raw.disagreements, 12, 400),
    blind_spots: stringList(raw.blind_spots, 12, 400),
    conditions: stringList(raw.conditions, 12, 400),
    dissent,
    evidence_refs: stringList(raw.evidence_refs, 20, 200),
  };
}

export function parseReviewerOutput(raw: string): CouncilReviewerOutput {
  return validateReviewerOutput(extractCouncilJson(raw));
}

export function parseChairmanOutput(raw: string): CouncilChairmanOutput {
  return validateChairmanOutput(extractCouncilJson(raw));
}

function blockerText(deterministic: CouncilDeterministicResult): string {
  const codes = deterministic.blockers.map((b) => b.code).filter(Boolean).slice(0, 8);
  return codes.length > 0 ? codes.join(", ") : "deterministic blockers";
}

function reviewerStats(
  reviewers: Partial<Record<CouncilReviewerSeat, CouncilSeatResult>>,
): {
  completed: number;
  missing: CouncilReviewerSeat[];
  rejectCount: number;
  acceptCount: number;
  escalateCount: number;
  abstainCount: number;
  highSeverityCount: number;
} {
  const missing: CouncilReviewerSeat[] = [];
  let completed = 0;
  let rejectCount = 0;
  let acceptCount = 0;
  let escalateCount = 0;
  let abstainCount = 0;
  let highSeverityCount = 0;
  const severe = (value: unknown): boolean => value === "high" || value === "critical";
  for (const seat of COUNCIL_REVIEWER_SEATS) {
    const result = reviewers[seat];
    if (!result || result.status !== "completed" || !result.output) {
      missing.push(seat);
      continue;
    }
    completed += 1;
    const out = result.output;
    if (severe(out.severity) || out.findings.some((f) => severe(f.severity))) {
      highSeverityCount += 1;
    }
    const v = out.verdict;
    if (v === "reject") rejectCount += 1;
    else if (v === "accept") acceptCount += 1;
    else if (v === "escalate") escalateCount += 1;
    else abstainCount += 1;
  }
  return { completed, missing, rejectCount, acceptCount, escalateCount, abstainCount, highSeverityCount };
}

function isOntologyCategory(category: CouncilAutoCategory): boolean {
  return category === "ontology_term" || category === "ontology_sql_attribute" || category === "ontology_join";
}

/**
 * Deterministic Council policy (review-v5, autonomous):
 * - shadow: record recommendations, never mutate the target.
 * - auto: all content resolves to approve/reject/revise autonomously. Owner
 *   routing only happens via explicit ownerRouting rules (or auto config
 *   exclusions such as scopes/sensitivity/categories), and transient system
 *   conditions return `deferred` so the runner can queue/retry.
 */
export function evaluateCouncilPolicy(input: CouncilPolicyInput): CouncilPolicyDecision {
  const { snapshot, deterministic, triage, reviewers, chairman } = input;
  const auto = snapshot.auto;
  const mode = snapshot.mode;
  const targetPending = input.targetPending !== false;

  if (!targetPending) {
    return {
      finalAction: "skipped",
      verdict: "escalate",
      confidence: null,
      reason: "target is no longer pending_review",
    };
  }

  const routingRule = matchOwnerRoutingRule(input.ownerRouting, {
    category: input.category,
    scopeSlug: input.scopeSlug,
    sensitivity: input.sensitivity,
    sourceSlug: input.sourceSlug,
  });
  if (routingRule) {
    return {
      finalAction: "escalated",
      verdict: "escalate",
      confidence: null,
      reason: `owner routing rule${routingRule.id ? ` ${routingRule.id}` : ""}: ${routingRule.reason || "matched privacy/owner rule"}`,
    };
  }

  const categoryAllowed = auto.categories.includes(input.category);
  const scopeAllowed = councilScopeAllowed(auto.allowedScopes, input.scopeSlug);
  const sensitivityAllowed = input.sensitivity !== null && input.sensitivity <= auto.maxSensitivity;
  if (!categoryAllowed || !scopeAllowed || !sensitivityAllowed) {
    const reasons = [
      !categoryAllowed ? `category ${input.category} is not enabled` : "",
      !scopeAllowed ? `scope ${input.scopeSlug ?? "(none)"} is not enabled` : "",
      !sensitivityAllowed ? `sensitivity ${input.sensitivity ?? "unknown"} exceeds cap ${auto.maxSensitivity}` : "",
    ].filter(Boolean);
    return {
      finalAction: "escalated",
      verdict: "escalate",
      confidence: null,
      reason: `owner routing (auto config): ${reasons.join("; ")}`,
    };
  }

  if (!deterministic.ok || deterministic.blockers.length > 0) {
    const reason = blockerText(deterministic);
    if (mode === "shadow") {
      return {
        finalAction: "shadow_recorded",
        verdict: "reject",
        confidence: 0,
        reason: `shadow: deterministic blockers (${reason})`,
      };
    }
    if (input.circuitOpen) {
      return {
        finalAction: "deferred",
        verdict: "reject",
        confidence: 0,
        reason: "deterministic blockers; circuit breaker open; deferred",
      };
    }
    return {
      finalAction: "auto_rejected",
      verdict: "reject",
      confidence: 0,
      reason: `deterministic blockers: ${reason}`,
    };
  }

  if (input.circuitOpen) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: "circuit breaker open; deferred for retry",
    };
  }
  if (input.providerFailure) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: "provider failure; deferred for retry",
    };
  }
  if (input.autoActionsLastHour >= auto.maxAutoPerHour) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: `hourly auto action limit reached (${input.autoActionsLastHour}/${auto.maxAutoPerHour}); deferred`,
    };
  }
  const dailyCap = typeof auto.maxDailyCostUsd === "number" ? auto.maxDailyCostUsd : 10;
  if (dailyCap > 0 && typeof input.dailyCostUsd === "number" && input.dailyCostUsd >= dailyCap) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: `daily auto cost cap reached ($${input.dailyCostUsd.toFixed(4)}/$${dailyCap.toFixed(2)}); deferred`,
    };
  }
  if (snapshot.triageEnabled && auto.triageGating && (!triage || triage.error)) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: triage?.error ? `System 1 triage failed: ${triage.error}`.slice(0, 300) : "System 1 triage missing; deferred",
    };
  }

  const stats = reviewerStats(reviewers);
  if (stats.missing.length > 0) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: `missing/failed reviewer seat(s): ${stats.missing.join(", ")}; deferred for retry`,
    };
  }
  if (!chairman || chairman.status !== "completed" || !chairman.output) {
    return {
      finalAction: "deferred",
      verdict: "escalate",
      confidence: null,
      reason: "chairman synthesis missing or failed; deferred for retry",
    };
  }

  const out = chairman.output;
  const revisionEligible = input.revision?.eligible === true;
  const revisionReason = input.revision?.reason ? `; revision blocked: ${input.revision.reason}` : "";
  const revisionLabel = input.revision
    ? `round ${input.revision.round}/${input.revision.maxRounds}`
    : "round 1";

  if (mode === "shadow") {
    if (out.recommendation === "needs_changes" && revisionEligible) {
      return {
        finalAction: "sent_back",
        verdict: out.recommendation,
        confidence: out.confidence,
        reason: `shadow: Chairman recommends needs_changes (${out.confidence}); revision dispatched (${revisionLabel})`,
      };
    }
    return {
      finalAction: "shadow_recorded",
      verdict: out.recommendation,
      confidence: out.confidence,
      reason: `shadow: Chairman recommends ${out.recommendation} (${out.confidence})${out.recommendation === "needs_changes" ? revisionReason : ""}`,
    };
  }

  const reviewerApproval =
    stats.completed === COUNCIL_REVIEWER_SEATS.length &&
    stats.acceptCount >= (auto.minReviewerAccepts ?? 2) &&
    stats.rejectCount <= (auto.maxReviewerRejects ?? 1);
  const noHighSeverity =
    stats.highSeverityCount === 0 && out.risk_level !== "high" && out.risk_level !== "critical";
  const triagePass =
    !snapshot.triageEnabled ||
    !auto.triageGating ||
    (Boolean(triage) &&
      !triage!.error &&
      triage!.riskLevel !== "high" &&
      triage!.riskLevel !== "critical" &&
      (triage!.needsOwner ?? 0) <= auto.needsOwnerMax &&
      (triage!.autoEligible ?? 0) >= auto.autoEligibleMin);

  const conditions = out.conditions ?? [];
  if (
    revisionEligible &&
    (out.recommendation === "needs_changes" ||
      ((out.recommendation === "reject" || out.recommendation === "escalate") && conditions.length > 0))
  ) {
    return {
      finalAction: "sent_back",
      verdict: "needs_changes",
      confidence: out.confidence,
      reason: `autonomous revision dispatched (${revisionLabel}): Chairman ${out.recommendation} ${out.confidence}${conditions.length ? `; ${conditions.length} condition(s)` : ""}`,
    };
  }

  const approveEligible =
    reviewerApproval &&
    noHighSeverity &&
    triagePass &&
    out.recommendation === "approve" &&
    out.confidence >= auto.approveMinConfidence &&
    conditions.length === 0;
  if (approveEligible) {
    return {
      finalAction: "auto_approved",
      verdict: "approve",
      confidence: out.confidence,
      reason: `Chairman approve ${out.confidence}; ${stats.acceptCount}/4 reviewers accept${stats.escalateCount > 0 ? `, ${stats.escalateCount} escalate treated as warning` : ""}${stats.rejectCount > 0 ? `, ${stats.rejectCount} low-severity reject tolerated` : ""}; no high-severity findings`,
    };
  }

  const rejectConsensus =
    out.recommendation === "reject" &&
    out.confidence >= auto.rejectMinConfidence &&
    stats.rejectCount >= 2 &&
    stats.acceptCount <= 1;
  if (rejectConsensus) {
    return {
      finalAction: "auto_rejected",
      verdict: "reject",
      confidence: out.confidence,
      reason: `Chairman reject ${out.confidence}; ${stats.rejectCount}/4 reviewers reject; ${stats.acceptCount}/4 accept`,
    };
  }

  if (out.recommendation === "needs_changes") {
    return {
      finalAction: "auto_rejected",
      verdict: "reject",
      confidence: out.confidence,
      reason: `needs_changes unresolved${revisionReason}; auto-rejected for autonomy (restorable)`,
    };
  }

  return {
    finalAction: "auto_rejected",
    verdict: "reject",
    confidence: out.confidence,
    reason:
      `autonomous default reject: Chairman ${out.recommendation} ${out.confidence}; ` +
      `reviewers accept=${stats.acceptCount} reject=${stats.rejectCount} escalate=${stats.escalateCount}` +
      `${snapshot.triageEnabled && triage ? `; triage risk=${triage.riskLevel ?? "?"} needsOwner=${triage.needsOwner ?? "?"} autoEligible=${triage.autoEligible ?? "?"}` : ""}` +
      `${conditions.length ? `; conditions=${conditions.length}` : ""}`,
  };
}
