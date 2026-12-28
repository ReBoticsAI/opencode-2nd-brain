// System One (Jev-style) typed decision provider layer.
//
// Supports OpenCode Go (Jev 1.16 default) and an optional local
// Jev-compatible compatibility server. Responses are validated typed probabilities (noul / choice / score);
// no free-form generation is involved. This is infrastructure for the future
// Council/autonomy policy; no production workflow consumes decisions yet.

import { loadConfig, type BrainConfig, type DecisionsConfig, type ModelProvider } from "./config.ts";
import type { Queryable } from "./db.ts";
import { BrainError } from "./errors.ts";
import { normalizeJevUsage } from "./model-pricing.ts";
import { recordModelCall, type ModelCallContext } from "./model-calls.ts";
import {
  clearOpenCodeGoTokenCache,
  decisionOverrideConfig,
  resolveOpenCodeGoToken,
  sanitizeProviderError,
} from "./model-providers.ts";

export interface NoulQuestion {
  type: "noul";
  instructions: unknown;
  criteria?: Record<string, unknown>;
}

export interface ChoiceQuestion {
  type: "choice";
  instructions: unknown;
  criteria: Record<string, unknown>;
}

export interface ScoreQuestion {
  type: "score";
  instructions: unknown;
  criteria: unknown[];
}

export type DecisionQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;

export interface DecisionRequest {
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionAnswer {
  type: string;
  noul?: number;
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
  score?: number;
  legend?: Record<string, unknown>;
  box?: Record<string, number>;
  [key: string]: unknown;
}

export interface DecisionResult {
  provider: ModelProvider;
  /** Model that actually answered (if returned by the provider). */
  model: string;
  requestedModel: string;
  answers: Record<string, DecisionAnswer>;
  usage: Record<string, unknown>;
  durationMs: number;
}

export function validateDecisionRequest(input: DecisionRequest): void {
  if (input.state === undefined || input.state === null) {
    throw new BrainError("invalid", "Decision state is required.");
  }
  if (typeof input.state === "string" ? !input.state.trim() : typeof input.state !== "object") {
    throw new BrainError("invalid", "Decision state must be a non-empty string, object or array.");
  }
  if (!input.questions || typeof input.questions !== "object" || Array.isArray(input.questions)) {
    throw new BrainError("invalid", "Decision questions must be an object keyed by question id.");
  }
  const entries = Object.entries(input.questions);
  if (entries.length === 0) throw new BrainError("invalid", "At least one decision question is required.");
  for (const [id, raw] of entries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BrainError("invalid", `Question ${id} must be an object.`);
    }
    const q = raw as unknown as Record<string, unknown>;
    const type = String(q.type ?? "").trim();
    if (type !== "noul" && type !== "choice" && type !== "score") {
      throw new BrainError("invalid", `Question ${id} has unsupported type "${type}"; use noul, choice or score.`);
    }
    if (q.instructions === undefined || q.instructions === null) {
      throw new BrainError("invalid", `Question ${id} requires instructions.`);
    }
    if (type === "choice") {
      if (!q.criteria || typeof q.criteria !== "object" || Array.isArray(q.criteria)) {
        throw new BrainError("invalid", `Choice question ${id} requires a criteria map of option names to descriptions.`);
      }
      if (Object.keys(q.criteria as Record<string, unknown>).length === 0) {
        throw new BrainError("invalid", `Choice question ${id} requires at least one option.`);
      }
    }
    if (type === "score") {
      const criteria = q.criteria;
      if (!Array.isArray(criteria) || criteria.length < 2 || criteria.length > 10) {
        throw new BrainError("invalid", `Score question ${id} requires an ordered criteria array of 2 to 10 levels.`);
      }
    }
    if (q.criteria !== undefined && type === "noul" && (typeof q.criteria !== "object" || q.criteria === null || Array.isArray(q.criteria))) {
      throw new BrainError("invalid", `Noul question ${id} criteria must be an object when supplied.`);
    }
  }
}

interface DecisionEndpoint {
  provider: ModelProvider;
  model: string;
  url: string;
}

function endpointFor(config: BrainConfig, provider?: ModelProvider, model?: string): DecisionEndpoint {
  const merged: DecisionsConfig = decisionOverrideConfig(config.decisions, provider, model);
  return {
    provider: merged.provider,
    model: merged.model,
    url: merged.provider === "opencode-go" ? merged.goUrl : merged.localUrl,
  };
}

async function postDecisionRequest(
  endpoint: DecisionEndpoint,
  body: Record<string, unknown>,
  timeoutMs: number,
  token?: string,
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (endpoint.provider === "opencode-go") headers.authorization = `Bearer ${token ?? ""}`;
  let response: Response;
  try {
    response = await fetch(endpoint.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new BrainError(
      "unavailable",
      `Decision provider ${endpoint.provider} (${endpoint.model}) unreachable: ${sanitizeProviderError(error)}`,
    );
  }
  const text = await response.text().catch(() => "");
  return { status: response.status, text };
}

export interface DecideOptions {
  provider?: ModelProvider;
  model?: string;
  timeoutMs?: number;
  telemetry?: Partial<ModelCallContext>;
  db?: Queryable;
}

export async function decide(
  input: DecisionRequest,
  config: BrainConfig = loadConfig(),
  options: DecideOptions = {},
): Promise<DecisionResult> {
  validateDecisionRequest(input);
  const endpoint = endpointFor(config, options.provider, options.model);
  const timeoutMs = Math.min(Math.max(Math.round(options.timeoutMs ?? 30_000), 1_000), 120_000);
  const body: Record<string, unknown> = {
    model: endpoint.model,
    state: input.state,
    questions: input.questions,
  };
  const started = Date.now();
  const telemetry = options.telemetry ?? {};
  let attempts = 0;
  let payload: Record<string, unknown> | null = null;
  let errorForTelemetry: unknown = null;
  try {
    let token: string | undefined;
    if (endpoint.provider === "opencode-go") token = resolveOpenCodeGoToken().token;
    let response = await postDecisionRequest(endpoint, body, timeoutMs, token);
    attempts += 1;
    if (endpoint.provider === "opencode-go" && response.status === 401) {
      clearOpenCodeGoTokenCache();
      token = resolveOpenCodeGoToken({ forceRefresh: true }).token;
      response = await postDecisionRequest(endpoint, body, timeoutMs, token);
      attempts += 1;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new BrainError(
        "unavailable",
        `Decision provider ${endpoint.provider} (${endpoint.model}) returned HTTP ${response.status}: ${sanitizeProviderError(response.text).slice(0, 300)}`,
      );
    }
    let parsedPayload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(response.text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("response must be an object");
      parsedPayload = parsed as Record<string, unknown>;
    } catch (error) {
      throw new BrainError(
        "unavailable",
        `Decision provider ${endpoint.provider} returned invalid JSON: ${sanitizeProviderError(error)}`,
      );
    }
    const answers = parsedPayload.answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
      throw new BrainError("unavailable", `Decision provider ${endpoint.provider} returned no answers object.`);
    }
    for (const id of Object.keys(input.questions)) {
      const answer = (answers as Record<string, unknown>)[id];
      if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
        throw new BrainError("unavailable", `Decision provider ${endpoint.provider} omitted answer "${id}".`);
      }
      const a = answer as Record<string, unknown>;
      const expected = input.questions[id].type;
      if (String(a.type ?? "") !== expected) {
        throw new BrainError(
          "unavailable",
          `Decision provider ${endpoint.provider} returned answer "${id}" with type "${String(a.type ?? "")}" (expected ${expected}).`,
        );
      }
      if (expected === "noul" && (typeof a.noul !== "number" || !Number.isFinite(a.noul))) {
        throw new BrainError("unavailable", `Decision provider ${endpoint.provider} returned invalid noul answer "${id}".`);
      }
      if (expected === "choice" && (typeof a.choice !== "string" || !a.probabilities || typeof a.probabilities !== "object")) {
        throw new BrainError("unavailable", `Decision provider ${endpoint.provider} returned invalid choice answer "${id}".`);
      }
      if (expected === "score" && typeof a.score !== "number") {
        throw new BrainError("unavailable", `Decision provider ${endpoint.provider} returned invalid score answer "${id}".`);
      }
    }
    payload = parsedPayload;
    return {
      provider: endpoint.provider,
      model: typeof parsedPayload.model === "string" && parsedPayload.model.trim() ? parsedPayload.model : endpoint.model,
      requestedModel: endpoint.model,
      answers: answers as Record<string, DecisionAnswer>,
      usage: parsedPayload.usage && typeof parsedPayload.usage === "object" && !Array.isArray(parsedPayload.usage)
        ? (parsedPayload.usage as Record<string, unknown>)
        : {},
      durationMs: Date.now() - started,
    };
  } catch (error) {
    errorForTelemetry = error;
    throw error;
  } finally {
    const usageRaw =
      payload && payload.usage && typeof payload.usage === "object" && !Array.isArray(payload.usage)
        ? (payload.usage as Record<string, unknown>)
        : null;
    const usage = normalizeJevUsage(usageRaw);
    const responseModel =
      payload && typeof payload.model === "string" && payload.model.trim() ? payload.model : endpoint.model;
    await recordModelCall(options.db, {
      feature: telemetry.feature ?? "decision",
      operation: telemetry.operation ?? "decide",
      actor: telemetry.actor ?? "system",
      agent: telemetry.agent ?? "jev",
      provider: endpoint.provider,
      model: responseModel,
      requestedModel: endpoint.model,
      status: errorForTelemetry ? "error" : "ok",
      latencyMs: Date.now() - started,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      tokenSource: usage.tokenSource,
      inputCount: 1,
      inputChars: JSON.stringify(input).length,
      councilRunId: telemetry.councilRunId ?? null,
      councilSeat: telemetry.councilSeat ?? null,
      sourceKind: telemetry.sourceKind ?? null,
      sourceId: telemetry.sourceId ?? null,
      error: errorForTelemetry,
      metadata: {
        ...(telemetry.metadata ?? {}),
        attempts,
        ...(usageRaw ? { rawUsage: usageRaw } : {}),
      },
    });
  }
}

export interface DecisionTestResult {
  ok: boolean;
  provider: ModelProvider;
  model: string;
  latencyMs: number;
  answers?: Record<string, DecisionAnswer>;
  error?: string;
}

export async function testDecisionProvider(
  config: BrainConfig = loadConfig(),
  options: DecideOptions = {},
): Promise<DecisionTestResult> {
  const endpoint = endpointFor(config, options.provider, options.model);
  const started = Date.now();
  try {
    const result = await decide(
      {
        state: "My payments have failed for three days and I am losing sales.",
        questions: {
          is_urgent: {
            type: "noul",
            instructions: "Does this request require urgent attention?",
          },
        },
      },
      config,
      {
        ...options,
        timeoutMs: options.timeoutMs ?? 20_000,
        telemetry: {
          feature: "decisions_test",
          operation: "decide_test",
          actor: "models_test",
          ...(options.telemetry ?? {}),
        },
      },
    );
    return {
      ok: true,
      provider: result.provider,
      model: result.model,
      latencyMs: result.durationMs,
      answers: result.answers,
    };
  } catch (error) {
    return {
      ok: false,
      provider: endpoint.provider,
      model: endpoint.model,
      latencyMs: Date.now() - started,
      error: sanitizeProviderError(error),
    };
  }
}
