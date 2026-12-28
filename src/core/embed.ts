import type { Pool } from "pg";
import { loadConfig, type BrainConfig, type EmbeddingsConfig } from "./config.ts";
import type { Queryable } from "./db.ts";
import { BrainError, errorMessage } from "./errors.ts";
import { normalizeEmbeddingUsage } from "./model-pricing.ts";
import { recordModelCall, type ModelCallContext } from "./model-calls.ts";
import {
  clearOpenCodeGoTokenCache,
  embeddingFingerprint,
  resolveOpenCodeGoToken,
  sanitizeProviderError,
} from "./model-providers.ts";

export interface EmbedResponse {
  data: Array<{ embedding: number[]; index: number }>;
  model?: string;
  usage?: {
    prompt_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    [key: string]: unknown;
  };
}

export interface EmbedTextOptions {
  db?: Queryable;
  telemetry?: Partial<ModelCallContext>;
}

export const EMBEDDING_CORPORA = ["memory_chunks", "ontology_docs"] as const;
export type EmbeddingCorpus = (typeof EMBEDDING_CORPORA)[number];

export interface EmbeddingState {
  corpus: EmbeddingCorpus;
  provider: string;
  model: string;
  dim: number;
  updatedAt: string;
}

export function embeddingsBaseUrl(embedUrl: string): string {
  return embedUrl.replace(/\/v1\/embeddings\/?$/, "").replace(/\/+$/, "");
}

export function vectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}

function customEmbeddingsKey(emb: EmbeddingsConfig): string {
  const envName = String(emb.customApiKeyEnv || "").trim();
  const fromEnv = envName ? process.env[envName]?.trim() : "";
  return fromEnv || String(emb.customApiKey || "").trim();
}

function embeddingsRequestUrl(emb: EmbeddingsConfig): string {
  if (emb.provider === "opencode-go") return emb.goUrl;
  if (emb.provider === "custom") return emb.customUrl;
  return emb.localUrl;
}

async function postEmbeddingRequest(
  emb: EmbeddingsConfig,
  texts: string[],
  timeoutMs: number,
  token?: string,
): Promise<{ status: number; body: string; vectorCount: number }> {
  const isGo = emb.provider === "opencode-go";
  const isCustom = emb.provider === "custom";
  const url = embeddingsRequestUrl(emb).trim();
  if (!url) {
    throw new BrainError("config", "Custom embeddings endpoint URL is not configured (brain models config --embeddings-custom-url ...).");
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (isGo) headers.authorization = `Bearer ${token ?? ""}`;
  if (isCustom) {
    for (const [key, value] of Object.entries(emb.customHeaders ?? {})) {
      if (key && value && key.toLowerCase() !== "content-type") headers[key] = value;
    }
    const key = customEmbeddingsKey(emb);
    if (key && !Object.keys(headers).some((h) => h.toLowerCase() === "authorization")) {
      headers.authorization = `Bearer ${key}`;
    }
  }
  const body = isGo
    ? { model: emb.model, input: texts, dimensions: emb.dim, encoding_format: "float" }
    : isCustom
      ? { model: emb.model || emb.customModel, input: texts }
      : { model: emb.localModel, input: texts };
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new BrainError(
      "unavailable",
      `Embedding provider ${emb.provider} (${emb.model}) unreachable: ${sanitizeProviderError(error)}`,
    );
  }
  const text = await response.text().catch(() => "");
  return { status: response.status, body: text, vectorCount: texts.length };
}

export async function embedTexts(
  texts: string[],
  config: BrainConfig = loadConfig(),
  timeoutMs = 30_000,
  options: EmbedTextOptions = {},
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const emb = config.embeddings;
  const isGo = emb.provider === "opencode-go";
  if (emb.provider === "custom" && (!emb.customUrl.trim() || !(emb.customModel || emb.model || "").trim())) {
    throw new BrainError("config", "Custom embeddings provider is not configured (URL and model are required).");
  }
  const started = Date.now();
  const inputChars = texts.reduce((sum, text) => sum + String(text ?? "").length, 0);
  const telemetry = options.telemetry ?? {};
  let payload: EmbedResponse | null = null;
  let attempts = 0;
  let errorForTelemetry: unknown = null;
  try {
    let token: string | undefined;
    if (isGo) token = resolveOpenCodeGoToken().token;
    let result = await postEmbeddingRequest(emb, texts, timeoutMs, token);
    attempts += 1;
    if (isGo && result.status === 401) {
      // The OpenCode OAuth token may have been refreshed by the app; retry once.
      clearOpenCodeGoTokenCache();
      token = resolveOpenCodeGoToken({ forceRefresh: true }).token;
      result = await postEmbeddingRequest(emb, texts, timeoutMs, token);
      attempts += 1;
    }
    if (result.status < 200 || result.status >= 300) {
      throw new BrainError(
        "unavailable",
        `Embedding provider ${emb.provider} (${emb.model}) returned HTTP ${result.status}: ${sanitizeProviderError(result.body).slice(0, 300)}`,
      );
    }
    let parsed: EmbedResponse;
    try {
      parsed = JSON.parse(result.body) as EmbedResponse;
    } catch (error) {
      throw new BrainError(
        "unavailable",
        `Embedding provider ${emb.provider} returned invalid JSON: ${sanitizeProviderError(error)}`,
      );
    }
    if (!parsed || !Array.isArray(parsed.data)) {
      throw new BrainError("unavailable", `Embedding provider ${emb.provider} returned an unexpected payload.`);
    }
    const sorted = [...parsed.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = sorted.map((entry) => entry.embedding);
    if (vectors.length !== texts.length) {
      throw new BrainError(
        "unavailable",
        `Embedding count mismatch from ${emb.provider}: expected ${texts.length}, got ${vectors.length}.`,
      );
    }
    for (const vector of vectors) {
      if (!Array.isArray(vector) || vector.length !== emb.dim) {
        throw new BrainError(
          "unavailable",
          `Embedding dimension mismatch from ${emb.provider}: expected ${emb.dim}, got ${Array.isArray(vector) ? vector.length : "none"}.`,
        );
      }
    }
    payload = parsed;
    return vectors;
  } catch (error) {
    errorForTelemetry = error;
    throw error;
  } finally {
    const usage = normalizeEmbeddingUsage(payload?.usage, inputChars);
    await recordModelCall(options.db, {
      feature: telemetry.feature ?? "embedding",
      operation: telemetry.operation ?? "embed",
      actor: telemetry.actor ?? "system",
      agent: telemetry.agent ?? "embed",
      provider: emb.provider,
      model: emb.model,
      requestedModel: emb.model,
      status: errorForTelemetry ? "error" : "ok",
      latencyMs: Date.now() - started,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      tokenSource: usage.tokenSource,
      inputCount: texts.length,
      inputChars,
      councilRunId: telemetry.councilRunId ?? null,
      councilSeat: telemetry.councilSeat ?? null,
      sourceKind: telemetry.sourceKind ?? null,
      sourceId: telemetry.sourceId ?? null,
      error: errorForTelemetry,
      metadata: {
        ...(telemetry.metadata ?? {}),
        attempts,
        dim: emb.dim,
      },
    });
  }
}

export async function embedQuery(
  query: string,
  config: BrainConfig = loadConfig(),
  timeoutMs = 5_000,
  options: EmbedTextOptions = {},
): Promise<number[] | null> {
  try {
    const vectors = await embedTexts([query], config, timeoutMs, {
      ...options,
      telemetry: {
        feature: "embedding_query",
        operation: "embed_query",
        ...(options.telemetry ?? {}),
      },
    });
    return vectors[0] ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Embedding provenance state
// ---------------------------------------------------------------------------

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

export function activeEmbeddingFingerprint(config: BrainConfig): string {
  return embeddingFingerprint(config.embeddings);
}

export async function getEmbeddingState(db: Queryable, corpus: EmbeddingCorpus): Promise<EmbeddingState | null> {
  const result = await db.query<any>("SELECT corpus, provider, model, dim, updated_at FROM embedding_state WHERE corpus = $1", [corpus]);
  const row = result.rows[0];
  if (!row) return null;
  return {
    corpus: row.corpus,
    provider: row.provider,
    model: row.model,
    dim: Number(row.dim),
    updatedAt: toIso(row.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function listEmbeddingStates(db: Queryable): Promise<Record<EmbeddingCorpus, EmbeddingState | null>> {
  const result = await db.query<any>("SELECT corpus, provider, model, dim, updated_at FROM embedding_state");
  const out: Record<EmbeddingCorpus, EmbeddingState | null> = { memory_chunks: null, ontology_docs: null };
  for (const row of result.rows) {
    const corpus = String(row.corpus);
    if (corpus === "memory_chunks" || corpus === "ontology_docs") {
      out[corpus] = {
        corpus,
        provider: row.provider,
        model: row.model,
        dim: Number(row.dim),
        updatedAt: toIso(row.updated_at) ?? new Date(0).toISOString(),
      };
    }
  }
  return out;
}

export async function setEmbeddingState(
  db: Queryable,
  corpus: EmbeddingCorpus,
  config: BrainConfig,
): Promise<void> {
  const emb = config.embeddings;
  await db.query(
    `INSERT INTO embedding_state (corpus, provider, model, dim, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (corpus) DO UPDATE SET
       provider = EXCLUDED.provider, model = EXCLUDED.model, dim = EXCLUDED.dim, updated_at = now()`,
    [corpus, emb.provider, emb.model, emb.dim],
  );
}

/** Record active state only when absent or already matching; never overwrite a mismatched provider. */
export async function maybeUpdateEmbeddingState(
  db: Queryable,
  corpus: EmbeddingCorpus,
  config: BrainConfig,
): Promise<void> {
  const emb = config.embeddings;
  await db.query(
    `INSERT INTO embedding_state (corpus, provider, model, dim, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (corpus) DO UPDATE SET updated_at = now()
     WHERE embedding_state.provider = EXCLUDED.provider
       AND embedding_state.model = EXCLUDED.model
       AND embedding_state.dim = EXCLUDED.dim`,
    [corpus, emb.provider, emb.model, emb.dim],
  );
}

export async function embeddingStateMatches(
  db: Queryable,
  corpus: EmbeddingCorpus,
  config: BrainConfig = loadConfig(),
): Promise<boolean> {
  try {
    const row = await getEmbeddingState(db, corpus);
    if (!row) return false;
    const emb = config.embeddings;
    return row.provider === emb.provider && row.model === emb.model && Number(row.dim) === emb.dim;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Chunk embedding
// ---------------------------------------------------------------------------

interface ChunkEmbedRow {
  id: string;
  text: string;
  title: string;
}

export async function embedChunkIds(
  pool: Pool,
  ids: string[],
  config: BrainConfig = loadConfig(),
  batchSize = 16,
): Promise<number> {
  if (ids.length === 0) return 0;
  let embedded = 0;
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const rows = await pool.query<ChunkEmbedRow>(
      "SELECT id, title, text FROM chunks WHERE id = ANY($1::uuid[]) ORDER BY created_at, ordinal",
      [batch],
    );
    if (rows.rows.length === 0) continue;
    const inputs = rows.rows.map((row) => row.text || row.title);
    const vectors = await embedTexts(inputs, config, 30_000, {
      db: pool,
      telemetry: {
        feature: "embedding_chunks",
        operation: "embed_chunks",
        metadata: { chunks: inputs.length },
      },
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (let index = 0; index < rows.rows.length; index++) {
        await client.query("UPDATE chunks SET embedding = $1::vector WHERE id = $2", [
          vectorLiteral(vectors[index]),
          rows.rows[index].id,
        ]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    await maybeUpdateEmbeddingState(pool, "memory_chunks", config).catch(() => undefined);
    embedded += rows.rows.length;
  }
  return embedded;
}

export async function tryEmbedChunkIds(
  pool: Pool,
  ids: string[],
  config: BrainConfig = loadConfig(),
): Promise<boolean> {
  if (ids.length === 0) return true;
  try {
    await embedChunkIds(pool, ids, config);
    return true;
  } catch {
    return false;
  }
}

export interface EmbedPendingOptions {
  limit?: number;
  batchSize?: number;
  reembedAll?: boolean;
  config?: BrainConfig;
}

export interface EmbedPendingResult {
  embedded: number;
  remaining: number;
  batches: number;
  provider: string;
  model: string;
  dim: number;
}

export async function embedPending(
  pool: Pool,
  options: EmbedPendingOptions = {},
): Promise<EmbedPendingResult> {
  const config = options.config ?? loadConfig();
  const batchSize = options.batchSize ?? 16;
  const limit = options.limit ?? 10_000;
  if (options.reembedAll) {
    await pool.query("UPDATE chunks SET embedding = NULL");
  }

  let embedded = 0;
  let batches = 0;
  while (embedded < limit) {
    const remaining = Math.min(batchSize, limit - embedded);
    const pending = await pool.query<{ id: string }>(
      "SELECT id FROM chunks WHERE embedding IS NULL ORDER BY created_at, ordinal LIMIT $1",
      [remaining],
    );
    if (pending.rows.length === 0) break;
    await embedChunkIds(
      pool,
      pending.rows.map((row) => row.id),
      config,
      batchSize,
    );
    embedded += pending.rows.length;
    batches += 1;
    if (pending.rows.length < remaining) break;
  }

  const remainingResult = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM chunks WHERE embedding IS NULL",
  );
  const remaining = Number(remainingResult.rows[0]?.count ?? 0);
  if (options.reembedAll && remaining === 0) {
    await setEmbeddingState(pool, "memory_chunks", config);
  }
  const emb = config.embeddings;
  return { embedded, remaining, batches, provider: emb.provider, model: emb.model, dim: emb.dim };
}

// ---------------------------------------------------------------------------
// Status / health
// ---------------------------------------------------------------------------

export interface EmbeddingStatus {
  provider: string;
  model: string;
  dim: number;
  localUrl: string;
  localModel: string;
  goUrl: string;
  goModel: string;
  customUrl: string;
  customModel: string;
  apiKeyConfigured: boolean;
  fingerprint: string;
  state: Record<EmbeddingCorpus, EmbeddingState | null>;
  matches: Record<EmbeddingCorpus, boolean>;
  pending: { memoryChunks: number; ontologyDocs: number };
  stale: boolean;
}

export async function getEmbeddingStatus(
  db: Queryable,
  config: BrainConfig = loadConfig(),
): Promise<EmbeddingStatus> {
  const emb = config.embeddings;
  const states = await listEmbeddingStates(db);
  const pending = await db.query<{ chunks: string; docs: string }>(
    `SELECT
       (SELECT count(*)::text FROM chunks WHERE embedding IS NULL) AS chunks,
       (SELECT count(*)::text FROM ontology_search_docs WHERE embedding IS NULL) AS docs`,
  );
  const matches = {
    memory_chunks: Boolean(
      states.memory_chunks &&
        states.memory_chunks.provider === emb.provider &&
        states.memory_chunks.model === emb.model &&
        Number(states.memory_chunks.dim) === emb.dim,
    ),
    ontology_docs: Boolean(
      states.ontology_docs &&
        states.ontology_docs.provider === emb.provider &&
        states.ontology_docs.model === emb.model &&
        Number(states.ontology_docs.dim) === emb.dim,
    ),
  };
  return {
    provider: emb.provider,
    model: emb.model,
    dim: emb.dim,
    localUrl: emb.localUrl,
    localModel: emb.localModel,
    goUrl: emb.goUrl,
    goModel: emb.goModel,
    customUrl: emb.customUrl,
    customModel: emb.customModel,
    apiKeyConfigured: Boolean(customEmbeddingsKey(emb)),
    fingerprint: activeEmbeddingFingerprint(config),
    state: states,
    matches,
    pending: {
      memoryChunks: Number(pending.rows[0]?.chunks ?? 0),
      ontologyDocs: Number(pending.rows[0]?.docs ?? 0),
    },
    stale: !matches.memory_chunks || !matches.ontology_docs,
  };
}

export async function checkEmbeddingHealth(
  config: BrainConfig = loadConfig(),
): Promise<{ ok: boolean; detail: string; dim?: number }> {
  try {
    const vectors = await embedTexts(["health check"], config, 10_000, {
    telemetry: { feature: "embedding_health", operation: "health_check", actor: "system" },
  });
    return {
      ok: true,
      detail: `ok (${vectors[0].length} dims, ${config.embeddings.provider}/${config.embeddings.model})`,
      dim: vectors[0].length,
    };
  } catch (error) {
    return { ok: false, detail: `${config.embeddings.provider}/${config.embeddings.model}: ${sanitizeProviderError(error)}` };
  }
}
