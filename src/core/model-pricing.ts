// Static OpenCode Go price table and token/cost normalization helpers.
// Estimates only; not a billed invoice. Prices captured from the live Go model
// catalog on 2026-12-27 (USD per 1M tokens). Promotional/time-of-day multipliers
// and local self-hosted hardware costs are not included.

export const MODEL_PRICING_AS_OF = "2026-12-27";

export interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  cacheReadPerMillion?: number;
  cacheWritePerMillion?: number;
}

export const MODEL_PRICING: Record<string, ModelPrice> = {
  "deepseek-v4.1-flash": {
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.003,
  },
  "jev-1.16": {
    inputPerMillion: 0.021,
    outputPerMillion: 0,
  },
  "qwen3-embedding-8b": {
    inputPerMillion: 0.01,
    outputPerMillion: 0,
  },
};

export type CostSource = "reported" | "estimated" | "free" | "unknown";
export type TokenSource = "reported" | "estimated" | "missing";

export interface NormalizedUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  tokenSource: TokenSource;
}

/** Normalize a configured model string to the catalog id (drop provider prefix / #variant). */
export function normalizeModelId(model: string): string {
  const raw = String(model ?? "").trim();
  if (!raw) return "";
  const slash = raw.lastIndexOf("/");
  const withoutProvider = slash >= 0 ? raw.slice(slash + 1) : raw;
  const hash = withoutProvider.indexOf("#");
  return (hash >= 0 ? withoutProvider.slice(0, hash) : withoutProvider).trim();
}

function finiteNonNegative(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function hasNumeric(value: unknown): boolean {
  return finiteNonNegative(value) !== null;
}

export function normalizeOpenCodeTokens(tokens: Record<string, unknown> | null | undefined): NormalizedUsage {
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) {
    return {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      tokenSource: "missing",
    };
  }
  const input = finiteNonNegative(tokens.input);
  const output = finiteNonNegative(tokens.output);
  const cacheRead = finiteNonNegative(tokens.cacheRead);
  const cacheWrite = finiteNonNegative(tokens.cacheWrite);
  const reported =
    hasNumeric(tokens.input) ||
    hasNumeric(tokens.output) ||
    hasNumeric(tokens.cacheRead) ||
    hasNumeric(tokens.cacheWrite);
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    tokenSource: reported ? "reported" : "missing",
  };
}

export function normalizeJevUsage(usage: Record<string, unknown> | null | undefined): NormalizedUsage {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      tokenSource: "missing",
    };
  }
  const baseInput = finiteNonNegative(usage.input_tokens ?? usage.prompt_tokens);
  const stateTokens = finiteNonNegative(usage.state_tokens);
  const input = baseInput !== null || stateTokens !== null ? (baseInput ?? 0) + (stateTokens ?? 0) : null;
  const output = finiteNonNegative(usage.output_tokens ?? usage.completion_tokens);
  const reported = input !== null || output !== null;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    tokenSource: reported ? "reported" : "missing",
  };
}

/** Estimate tokens from character count when a provider does not report usage. */
export function estimateTokensFromChars(inputChars: number): number {
  const chars = Number.isFinite(Number(inputChars)) ? Math.max(0, Math.floor(Number(inputChars))) : 0;
  return Math.ceil(chars / 4);
}

export function normalizeEmbeddingUsage(usage: unknown, inputChars: number): NormalizedUsage {
  if (usage && typeof usage === "object" && !Array.isArray(usage)) {
    const u = usage as Record<string, unknown>;
    const input = finiteNonNegative(u.prompt_tokens ?? u.input_tokens ?? u.total_tokens);
    if (input !== null) {
      return {
        inputTokens: input,
        outputTokens: 0,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        tokenSource: "reported",
      };
    }
  }
  return {
    inputTokens: estimateTokensFromChars(inputChars),
    outputTokens: 0,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    tokenSource: "estimated",
  };
}

export interface CostEstimateInput {
  provider: string;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  reportedCost?: number | null;
}

export interface CostEstimate {
  costUsd: number;
  costSource: CostSource;
}

function roundCost(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

export function estimateCallCost(input: CostEstimateInput): CostEstimate {
  const reported = finiteNonNegative(input.reportedCost);
  if (reported !== null && reported > 0) {
    return { costUsd: roundCost(reported), costSource: "reported" };
  }
  if (String(input.provider || "").toLowerCase() === "local") {
    return { costUsd: 0, costSource: "free" };
  }
  const id = normalizeModelId(input.model);
  const price = MODEL_PRICING[id];
  if (!price) return { costUsd: 0, costSource: "unknown" };
  const inTok = finiteNonNegative(input.inputTokens) ?? 0;
  const outTok = finiteNonNegative(input.outputTokens) ?? 0;
  const cacheRead = finiteNonNegative(input.cacheReadTokens) ?? 0;
  const cacheWrite = finiteNonNegative(input.cacheWriteTokens) ?? 0;
  const cost =
    (inTok * price.inputPerMillion +
      outTok * price.outputPerMillion +
      cacheRead * (price.cacheReadPerMillion ?? 0) +
      cacheWrite * (price.cacheWritePerMillion ?? 0)) /
    1_000_000;
  return { costUsd: roundCost(cost), costSource: "estimated" };
}
