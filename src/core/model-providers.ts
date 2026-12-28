// Provider configuration helpers for OpenCode Go and local model backends.
// Credentials are resolved at call time from environment or the read-only
// OpenCode local database; tokens are never logged or stored in PostgreSQL.

import { BrainError, errorMessage } from "./errors.ts";
import { openOpenCodeReadOnly } from "./opencode.ts";
import { redactSecrets } from "./text.ts";
import type { DecisionsConfig, EmbeddingsConfig, EmbeddingsProvider, ModelProvider } from "./config.ts";

export interface OpenCodeGoToken {
  token: string;
  source: string;
}

interface CachedToken {
  token: string;
  source: string;
  expiresAt: number;
  cachedAt: number;
}

const TOKEN_CACHE_MS = 60_000;
let cachedToken: CachedToken | null = null;

export function clearOpenCodeGoTokenCache(): void {
  cachedToken = null;
}

function tokenFromEnv(): OpenCodeGoToken | null {
  for (const name of ["BRAIN_OPENCODE_GO_TOKEN", "OPENCODE_API_KEY", "BRAIN_OPENCODE_API_KEY"]) {
    const value = process.env[name]?.trim();
    if (value) return { token: value, source: `env:${name}` };
  }
  return null;
}

/**
 * Resolve an OpenCode Go bearer token.
 * Order: explicit env vars, then the active `opencode` OAuth credential in the
 * read-only OpenCode SQLite database (the same credential the desktop app uses).
 */
export function resolveOpenCodeGoToken(options: { forceRefresh?: boolean; now?: number } = {}): OpenCodeGoToken {
  const envToken = tokenFromEnv();
  if (envToken) return envToken;

  const now = options.now ?? Date.now();
  if (!options.forceRefresh && cachedToken && cachedToken.expiresAt > now && now - cachedToken.cachedAt < TOKEN_CACHE_MS) {
    return { token: cachedToken.token, source: cachedToken.source };
  }

  let opened: ReturnType<typeof openOpenCodeReadOnly>;
  try {
    opened = openOpenCodeReadOnly();
  } catch (error) {
    throw new BrainError(
      "config",
      `OpenCode Go credentials unavailable: ${sanitizeProviderError(error)}. Set OPENCODE_API_KEY or sign in with \`opencode auth login\`.`,
    );
  }
  try {
    const row = opened.db
      .prepare(
        "SELECT value, time_updated FROM credential WHERE integration_id = 'opencode' AND active = 1 ORDER BY time_updated DESC LIMIT 1",
      )
      .get() as { value?: unknown; time_updated?: unknown } | undefined;
    if (!row || typeof row.value !== "string") {
      throw new BrainError(
        "config",
        "OpenCode Go credential not found. Sign in with `opencode auth login` or set OPENCODE_API_KEY.",
      );
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      const value = JSON.parse(row.value) as unknown;
      parsed = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!parsed) {
      throw new BrainError("config", "OpenCode Go credential could not be parsed. Sign in again with `opencode auth login`.");
    }
    const token = parsed.access ?? parsed.apiKey ?? parsed.api_key ?? parsed.token;
    if (typeof token !== "string" || !token.trim()) {
      throw new BrainError("config", "OpenCode Go access token missing. Sign in again with `opencode auth login` or set OPENCODE_API_KEY.");
    }
    const expires = Number(parsed.expires ?? 0);
    if (Number.isFinite(expires) && expires > 0 && expires <= now) {
      throw new BrainError(
        "config",
        "OpenCode Go credential is expired. Run `opencode auth login` or set OPENCODE_API_KEY.",
      );
    }
    const result: OpenCodeGoToken = { token: token.trim(), source: "opencode:credential" };
    cachedToken = {
      token: result.token,
      source: result.source,
      expiresAt: Number.isFinite(expires) && expires > 0 ? expires : now + TOKEN_CACHE_MS,
      cachedAt: now,
    };
    return result;
  } finally {
    try {
      opened.db.close();
    } catch {
      // ignore
    }
  }
}

export function describeOpenCodeGoCredential(): { available: boolean; source: string | null; error?: string } {
  try {
    const resolved = resolveOpenCodeGoToken();
    return { available: true, source: resolved.source };
  } catch (error) {
    return { available: false, source: null, error: sanitizeProviderError(error) };
  }
}

export function sanitizeProviderError(error: unknown): string {
  let message = errorMessage(error);
  message = message.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer ***");
  message = message.replace(/(authorization|token|api[_-]?key|password)\s*[:=]\s*[^\s,;"']+/gi, "$1=***");
  message = message.replace(/([?&](?:key|token|api_key)=)[^&\s]+/gi, "$1***");
  return redactSecrets(message).slice(0, 400);
}

export function providerLabel(provider: ModelProvider | EmbeddingsProvider): string {
  if (provider === "custom") return "Custom (OpenAI-compatible)";
  return provider === "local" ? "Local" : "OpenCode Go";
}

export function embeddingFingerprint(config: Pick<EmbeddingsConfig, "provider" | "model" | "dim">): string {
  return `${config.provider}|${config.model}|${config.dim}`;
}

export function decisionsFingerprint(config: Pick<DecisionsConfig, "provider" | "model">): string {
  return `${config.provider}|${config.model}`;
}

/** Build a temporary embeddings config targeting a specific provider/model for tests. */
export function embeddingOverrideConfig(
  base: EmbeddingsConfig,
  provider?: EmbeddingsProvider,
  model?: string,
): EmbeddingsConfig {
  const nextProvider = provider ?? base.provider;
  const next = { ...base, provider: nextProvider };
  if (model && model.trim()) {
    if (nextProvider === "local") next.localModel = model.trim();
    else if (nextProvider === "custom") next.customModel = model.trim();
    else next.goModel = model.trim();
  }
  next.model = nextProvider === "local" ? next.localModel : nextProvider === "custom" ? next.customModel : next.goModel;
  return next;
}

/** Build a temporary decisions config targeting a specific provider/model for tests. */
export function decisionOverrideConfig(
  base: DecisionsConfig,
  provider?: ModelProvider,
  model?: string,
): DecisionsConfig {
  const nextProvider = provider ?? base.provider;
  const next = { ...base, provider: nextProvider };
  if (model && model.trim()) {
    if (nextProvider === "local") next.localModel = model.trim();
    else next.goModel = model.trim();
  }
  next.model = nextProvider === "local" ? next.localModel : next.goModel;
  return next;
}
