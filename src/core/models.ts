// Unified model-provider status and embedding re-index orchestration.

import type { Pool } from "pg";
import { loadConfig, type BrainConfig } from "./config.ts";
import { embedPending, embedTexts, getEmbeddingStatus, setEmbeddingState } from "./embed.ts";
import { reembedOntologySearchDocs } from "./ontology.ts";
import { describeOpenCodeGoCredential, sanitizeProviderError } from "./model-providers.ts";

export interface ModelsStatus {
  configPath: string;
  embeddings: Awaited<ReturnType<typeof getEmbeddingStatus>>;
  decisions: {
    provider: string;
    model: string;
    localModel: string;
    goModel: string;
    localUrl: string;
    goUrl: string;
    credential: { available: boolean; source: string | null; error?: string };
  };
  dreams: {
    provider: "opencode-go";
    model: string;
    agent: string;
    enabled: boolean;
  };
}

export async function getModelsStatus(pool: Pool, config: BrainConfig = loadConfig()): Promise<ModelsStatus> {
  const embeddings = await getEmbeddingStatus(pool, config);
  const decisions = config.decisions;
  return {
    configPath: config.configPath,
    embeddings,
    decisions: {
      provider: decisions.provider,
      model: decisions.model,
      localModel: decisions.localModel,
      goModel: decisions.goModel,
      localUrl: decisions.localUrl,
      goUrl: decisions.goUrl,
      credential: describeOpenCodeGoCredential(),
    },
    dreams: {
      provider: "opencode-go",
      model: config.dreams.model,
      agent: config.dreams.agent,
      enabled: config.dreams.enabled,
    },
  };
}

export interface ReembedResult {
  ok: boolean;
  chunks: { embedded: number; remaining: number; batches: number; provider: string; model: string; dim: number };
  ontology: { sources: number; docs: number; embedded: number; remaining: number; embeddingError?: string };
  durationMs: number;
  error?: string;
}

/**
 * Full re-embed of all memory chunks and ontology search docs with the active
 * provider, then update embedding_state. Old vectors are cleared first; if a
 * provider fails partway, state is not advanced and search uses lexical fallback.
 */
export async function reembedAllModelEmbeddings(
  pool: Pool,
  config: BrainConfig = loadConfig(),
): Promise<ReembedResult> {
  const started = Date.now();
  // Fail fast when the active provider is unreachable or misconfigured (for example a
  // Go workspace model that is disabled) before clearing existing vectors.
  await embedTexts(["re-embed preflight"], config, 15_000, {
    db: pool,
    telemetry: { feature: "embedding_health", operation: "reembed_preflight" },
  });
  const chunks = await embedPending(pool, {
    reembedAll: true,
    limit: 10_000_000,
    batchSize: 16,
    config,
  });
  const ontology = await reembedOntologySearchDocs(pool, config);
  const issues: string[] = [];
  if (chunks.remaining > 0) issues.push(`${chunks.remaining} chunk(s) still unembedded`);
  if (ontology.embeddingError) issues.push(ontology.embeddingError);
  if (ontology.remaining > 0) issues.push(`${ontology.remaining} ontology doc(s) still unembedded`);
  if (chunks.remaining === 0) {
    await setEmbeddingState(pool, "memory_chunks", config).catch(() => undefined);
  }
  return {
    ok: issues.length === 0,
    chunks: {
      embedded: chunks.embedded,
      remaining: chunks.remaining,
      batches: chunks.batches,
      provider: chunks.provider,
      model: chunks.model,
      dim: chunks.dim,
    },
    ontology,
    durationMs: Date.now() - started,
    ...(issues.length ? { error: sanitizeProviderError(issues.join("; ")) } : {}),
  };
}
