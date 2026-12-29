import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { BrainError } from "./errors.ts";

export interface DreamsConfig {
  /** Automatic idle/catch-up dreams. Manual runs always work. */
  enabled: boolean;
  /** Delay after a session goes idle before a dream is scheduled (default 10 min). */
  idleMs: number;
  /** Model + variant used by the headless dreamer agent. */
  model: string;
  /** Maximum dream jobs processed at once (currently forced to 1 by the queue). */
  concurrency: number;
  /** Delete read/dismissed notifications older than this many days. */
  retentionDays: number;
  /** OpenCode agent id for the headless dreamer. */
  agent: string;
  /** Timeout for one headless dreamer run. */
  timeoutMs: number;
  /** Server scheduler sweep interval. */
  pollMs: number;
}

export const DEFAULT_DREAMS_CONFIG: DreamsConfig = {
  enabled: true,
  idleMs: 600_000,
  model: "opencode-go/deepseek-v4.1-flash#low",
  concurrency: 1,
  retentionDays: 90,
  agent: "dreamer",
  timeoutMs: 120_000,
  pollMs: 60_000,
};

export interface TelemetryJudgeConfig {
  enabled: boolean;
  model: string;
  agent: string;
  mode: "all" | "ambiguous";
  timeoutMs: number;
  maxCallsPerDay: number;
  maxSensitivity: number;
  excludeScopes: string[];
}

export interface TelemetryMissedOpportunityConfig {
  semantic: boolean;
  minSimilarity: number;
}

export interface TelemetryConfig {
  enabled: boolean;
  autoSync: boolean;
  syncOnStartup: boolean;
  syncIntervalMs: number;
  idleSyncDelayMs: number;
  minIdleSyncGapMs: number;
  sourceId: string;
  retentionDays: number;
  judge: TelemetryJudgeConfig;
  missedOpportunity: TelemetryMissedOpportunityConfig;
}

export const DEFAULT_TELEMETRY_CONFIG: TelemetryConfig = {
  enabled: true,
  autoSync: true,
  syncOnStartup: true,
  syncIntervalMs: 900_000,
  idleSyncDelayMs: 5_000,
  minIdleSyncGapMs: 60_000,
  sourceId: "",
  retentionDays: 0,
  judge: {
    enabled: true,
    model: "opencode-go/deepseek-v4.1-flash",
    agent: "memory-judge",
    mode: "all",
    timeoutMs: 60_000,
    maxCallsPerDay: 200,
    maxSensitivity: 4,
    excludeScopes: [],
  },
  missedOpportunity: {
    semantic: true,
    minSimilarity: 0.58,
  },
};

export interface BrainConfig {
  databaseUrl: string;
  /** Compatibility aliases derived from the active embeddings provider. */
  embedUrl: string;
  embedModel: string;
  embedDim: number;
  embeddings: EmbeddingsConfig;
  decisions: DecisionsConfig;
  configPath: string;
  dreams: DreamsConfig;
  council: CouncilConfig;
  telemetry: TelemetryConfig;
}

export type ModelProvider = "opencode-go" | "local";
export type EmbeddingsProvider = "opencode-go" | "custom" | "local";

export interface EmbeddingsConfig {
  provider: EmbeddingsProvider;
  /** Effective active model for the selected provider. */
  model: string;
  /** Fixed vector dimension expected by the schema (1024). */
  dim: number;
  localUrl: string;
  localModel: string;
  goUrl: string;
  goModel: string;
  /** Generic OpenAI-compatible /embeddings endpoint. */
  customUrl: string;
  customModel: string;
  /** Env var name consulted for the custom provider's bearer/API key (optional). */
  customApiKeyEnv: string;
  /** Optional literal API key stored in 0600 brain.json when no env var is used. */
  customApiKey: string;
  /** Optional extra HTTP headers for the custom endpoint. */
  customHeaders: Record<string, string>;
}

export interface DecisionsConfig {
  provider: ModelProvider;
  /** Effective active model for the selected provider. */
  model: string;
  localUrl: string;
  localModel: string;
  goUrl: string;
  goModel: string;
}

export const DEFAULT_EMBEDDINGS_CONFIG: EmbeddingsConfig = {
  provider: "opencode-go",
  model: "qwen3-embedding-8b",
  dim: 1024,
  localUrl: "http://127.0.0.1:8082/v1/embeddings",
  localModel: "Qwen3-Embedding-0.6B-Q8_0.gguf",
  goUrl: "https://opencode.ai/inference/go/openai/v1/embeddings",
  goModel: "qwen3-embedding-8b",
  customUrl: "",
  customModel: "",
  customApiKeyEnv: "BRAIN_EMBEDDINGS_API_KEY",
  customApiKey: "",
  customHeaders: {},
};

export const DEFAULT_DECISIONS_CONFIG: DecisionsConfig = {
  provider: "opencode-go",
  model: "jev-1.16",
  localUrl: "http://127.0.0.1:8084/v1/systemone",
  localModel: "jev-style-2b-v4",
  goUrl: "https://opencode.ai/inference/go/systemone/v1/systemone",
  goModel: "jev-1.16",
};

export type CouncilMode = "shadow" | "auto";

export type CouncilSeatKey =
  | "evidenceAuditor"
  | "skepticArchivist"
  | "domainData"
  | "privacyScope"
  | "chairman";

export interface CouncilSeatsConfig {
  evidenceAuditor: string;
  skepticArchivist: string;
  domainData: string;
  privacyScope: string;
  chairman: string;
}

export type CouncilAutoCategory =
  | "memory_item"
  | "handoff_episode"
  | "wiki_page"
  | "ontology_term"
  | "ontology_sql_attribute"
  | "ontology_join";

export interface CouncilAutoConfig {
  categories: CouncilAutoCategory[];
  /** Empty array means all scopes (privacy default off). */
  allowedScopes: string[];
  maxSensitivity: number;
  approveMinConfidence: number;
  rejectMinConfidence: number;
  maxAutoPerHour: number;
  needsOwnerMax: number;
  autoEligibleMin: number;
  maxDailyCostUsd: number;
  minReviewerAccepts: number;
  maxReviewerRejects: number;
  triageGating: boolean;
}

export interface CouncilOwnerRoutingRule {
  id?: string;
  enabled?: boolean;
  scopes?: string[];
  minSensitivity?: number;
  maxSensitivity?: number;
  categories?: CouncilAutoCategory[];
  sourceSlugs?: string[];
  skipCouncilModels?: boolean;
  reason?: string;
}

export interface CouncilOwnerRoutingConfig {
  enabled: boolean;
  rules: CouncilOwnerRoutingRule[];
  notify: boolean;
}

export interface CouncilResilienceConfig {
  retryBaseMs: number;
  retryMaxMs: number;
  persistentAlertAfterAttempts: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
  fallbackModels: string[];
}

export interface CouncilReconsiderationConfig {
  enabled: boolean;
  maxReconsiderations: number;
  cooldownMs: number;
  similarityMin: number;
}

export function councilScopeAllowed(allowedScopes: string[] | undefined | null, scopeSlug: string | null | undefined): boolean {
  const allowed = Array.isArray(allowedScopes) ? allowedScopes.filter(Boolean) : [];
  if (allowed.length === 0) return true;
  return Boolean(scopeSlug && allowed.includes(String(scopeSlug)));
}

export type CouncilCurationCategory = "memory_item" | "handoff_episode" | "wiki_page";

export interface CouncilCurationConfig {
  enabled: boolean;
  minConfidence: number;
  includeShadow: boolean;
  autoActivate: boolean;
  categories: CouncilCurationCategory[];
}

export interface CouncilOwnerPolishConfig {
  enabled: boolean;
  editorialOnly: boolean;
}

export interface CouncilRevisionConfig {
  enabled: boolean;
  maxRounds: number;
  autoSendInShadow: boolean;
  replyTimeoutMs: number;
  maxPerHour: number;
  categories: CouncilAutoCategory[];
  autoFreshRevision: boolean;
}

export interface CouncilConfig {
  enabled: boolean;
  mode: CouncilMode;
  seats: CouncilSeatsConfig;
  triageEnabled: boolean;
  auto: CouncilAutoConfig;
  curation: CouncilCurationConfig;
  revision: CouncilRevisionConfig;
  ownerPolish: CouncilOwnerPolishConfig;
  ownerRouting: CouncilOwnerRoutingConfig;
  resilience: CouncilResilienceConfig;
  reconsideration: CouncilReconsiderationConfig;
  maxConcurrency: number;
  seatTimeoutMs: number;
  runTimeoutMs: number;
  evidenceMaxChars: number;
  sweepMs: number;
}

const COUNCIL_DEEPSEEK_MAX = "opencode-go/deepseek-v4.1-flash#max";

export const DEFAULT_COUNCIL_CONFIG: CouncilConfig = {
  enabled: true,
  mode: "auto",
  seats: {
    evidenceAuditor: COUNCIL_DEEPSEEK_MAX,
    skepticArchivist: COUNCIL_DEEPSEEK_MAX,
    domainData: COUNCIL_DEEPSEEK_MAX,
    privacyScope: COUNCIL_DEEPSEEK_MAX,
    chairman: COUNCIL_DEEPSEEK_MAX,
  },
  triageEnabled: true,
  auto: {
    categories: ["memory_item", "handoff_episode", "wiki_page", "ontology_term", "ontology_sql_attribute", "ontology_join"],
    allowedScopes: [],
    maxSensitivity: 4,
    approveMinConfidence: 0.65,
    rejectMinConfidence: 0.7,
    maxAutoPerHour: 100,
    needsOwnerMax: 0.75,
    autoEligibleMin: 0.35,
    maxDailyCostUsd: 10,
    minReviewerAccepts: 2,
    maxReviewerRejects: 1,
    triageGating: false,
  },
  curation: {
    enabled: true,
    minConfidence: 0.75,
    includeShadow: true,
    autoActivate: true,
    categories: ["memory_item", "handoff_episode", "wiki_page"],
  },
  revision: {
    enabled: true,
    maxRounds: 3,
    autoSendInShadow: true,
    replyTimeoutMs: 900_000,
    maxPerHour: 25,
    categories: [
      "memory_item",
      "handoff_episode",
      "wiki_page",
      "ontology_term",
      "ontology_sql_attribute",
      "ontology_join",
    ],
    autoFreshRevision: true,
  },
  ownerPolish: {
    enabled: true,
    editorialOnly: true,
  },
  ownerRouting: {
    enabled: true,
    rules: [],
    notify: true,
  },
  resilience: {
    retryBaseMs: 60_000,
    retryMaxMs: 1_800_000,
    persistentAlertAfterAttempts: 3,
    circuitFailureThreshold: 3,
    circuitCooldownMs: 900_000,
    fallbackModels: [],
  },
  reconsideration: {
    enabled: true,
    maxReconsiderations: 3,
    cooldownMs: 3_600_000,
    similarityMin: 0.78,
  },
  maxConcurrency: 1,
  seatTimeoutMs: 120_000,
  runTimeoutMs: 420_000,
  evidenceMaxChars: 16_000,
  sweepMs: 30_000,
};

const COUNCIL_SEAT_KEYS: CouncilSeatKey[] = [
  "evidenceAuditor",
  "skepticArchivist",
  "domainData",
  "privacyScope",
  "chairman",
];

const COUNCIL_SEAT_ENV: Record<CouncilSeatKey, string> = {
  evidenceAuditor: "BRAIN_COUNCIL_SEAT_EVIDENCE_AUDITOR",
  skepticArchivist: "BRAIN_COUNCIL_SEAT_SKEPTIC_ARCHIVIST",
  domainData: "BRAIN_COUNCIL_SEAT_DOMAIN_DATA",
  privacyScope: "BRAIN_COUNCIL_SEAT_PRIVACY_SCOPE",
  chairman: "BRAIN_COUNCIL_CHAIRMAN_MODEL",
};

const COUNCIL_AUTO_CATEGORIES: CouncilAutoCategory[] = [
  "memory_item",
  "handoff_episode",
  "wiki_page",
  "ontology_term",
  "ontology_sql_attribute",
  "ontology_join",
];

const COUNCIL_CURATION_CATEGORIES: CouncilCurationCategory[] = ["memory_item", "handoff_episode", "wiki_page"];

interface BrainConfigFile {
  databaseUrl?: string;
  embedUrl?: string;
  embedModel?: string;
  embedDim?: number;
  embeddings?: Partial<EmbeddingsConfig>;
  decisions?: Partial<DecisionsConfig>;
  dreams?: Partial<DreamsConfig>;
  council?: Partial<Omit<CouncilConfig, "seats" | "auto" | "curation" | "revision" | "ownerRouting" | "resilience" | "reconsideration">> & {
    seats?: Partial<CouncilSeatsConfig>;
    auto?: Partial<CouncilAutoConfig>;
    curation?: Partial<CouncilCurationConfig>;
    revision?: Partial<CouncilRevisionConfig>;
    ownerRouting?: Partial<CouncilOwnerRoutingConfig>;
    resilience?: Partial<CouncilResilienceConfig>;
    reconsideration?: Partial<CouncilReconsiderationConfig>;
  };
  [key: string]: unknown;
}

export function defaultConfigPath(): string {
  const opencodeDir = process.env.OPENCODE_CONFIG_DIR || join(homedir(), ".config", "opencode");
  return process.env.BRAIN_CONFIG || join(opencodeDir, "brain.json");
}

function readConfigFile(configPath: string): BrainConfigFile {
  if (!existsSync(configPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("config root must be a JSON object");
    }
    return parsed as BrainConfigFile;
  } catch (error) {
    throw new Error(`Invalid brain config at ${configPath}: ${(error as Error).message}`);
  }
}

function envBoolean(name: string): boolean | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return undefined;
}

function envNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.round(number), min), max);
}

function clampBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function cleanModel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:#[A-Za-z0-9._-]+)?$/.test(trimmed) ? trimmed : fallback;
}

function cleanAgent(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) ? trimmed : fallback;
}

function cleanScopeList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const slug = String(item ?? "").trim().toLowerCase();
    if (slug && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug) && !out.includes(slug)) out.push(slug);
  }
  return out;
}

function cleanSourceId(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(trimmed) ? trimmed : "";
}

export function resolveTelemetryConfig(file: BrainConfigFile = {}): TelemetryConfig {
  const saved = savedObject(file.telemetry);
  const savedJudge = savedObject(saved.judge);
  const savedMissed = savedObject(saved.missedOpportunity);
  const d = DEFAULT_TELEMETRY_CONFIG;
  const modeRaw = String(process.env.BRAIN_INSIGHT_JUDGE_MODE || savedJudge.mode || d.judge.mode).trim().toLowerCase();
  return {
    enabled: envBoolean("BRAIN_TELEMETRY_ENABLED") ?? clampBool(saved.enabled, d.enabled),
    autoSync: envBoolean("BRAIN_TELEMETRY_AUTO_SYNC") ?? clampBool(saved.autoSync, d.autoSync),
    syncOnStartup: envBoolean("BRAIN_TELEMETRY_SYNC_ON_STARTUP") ?? clampBool(saved.syncOnStartup, d.syncOnStartup),
    syncIntervalMs: clampInt(
      envNumber("BRAIN_TELEMETRY_SYNC_INTERVAL_MS") ?? saved.syncIntervalMs,
      d.syncIntervalMs,
      60_000,
      86_400_000,
    ),
    idleSyncDelayMs: clampInt(
      envNumber("BRAIN_TELEMETRY_IDLE_SYNC_DELAY_MS") ?? saved.idleSyncDelayMs,
      d.idleSyncDelayMs,
      0,
      600_000,
    ),
    minIdleSyncGapMs: clampInt(
      envNumber("BRAIN_TELEMETRY_MIN_IDLE_GAP_MS") ?? saved.minIdleSyncGapMs,
      d.minIdleSyncGapMs,
      0,
      86_400_000,
    ),
    sourceId: cleanSourceId(process.env.BRAIN_TELEMETRY_SOURCE_ID) || cleanSourceId(saved.sourceId),
    retentionDays: clampInt(
      envNumber("BRAIN_TELEMETRY_RETENTION_DAYS") ?? saved.retentionDays,
      d.retentionDays,
      0,
      36_500,
    ),
    judge: {
      enabled: envBoolean("BRAIN_INSIGHT_JUDGE_ENABLED") ?? clampBool(savedJudge.enabled, d.judge.enabled),
      model: cleanModel(process.env.BRAIN_INSIGHT_JUDGE_MODEL || savedJudge.model, d.judge.model),
      agent: cleanAgent(process.env.BRAIN_INSIGHT_JUDGE_AGENT || savedJudge.agent, d.judge.agent),
      mode: modeRaw === "ambiguous" ? "ambiguous" : "all",
      timeoutMs: clampInt(
        envNumber("BRAIN_INSIGHT_JUDGE_TIMEOUT_MS") ?? savedJudge.timeoutMs,
        d.judge.timeoutMs,
        5_000,
        300_000,
      ),
      maxCallsPerDay: clampInt(
        envNumber("BRAIN_INSIGHT_JUDGE_MAX_CALLS_PER_DAY") ?? savedJudge.maxCallsPerDay,
        d.judge.maxCallsPerDay,
        0,
        100_000,
      ),
      maxSensitivity: clampInt(
        envNumber("BRAIN_INSIGHT_JUDGE_MAX_SENSITIVITY") ?? savedJudge.maxSensitivity,
        d.judge.maxSensitivity,
        1,
        4,
      ),
      excludeScopes: cleanScopeList(
        process.env.BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES !== undefined
          ? String(process.env.BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES).split(",")
          : savedJudge.excludeScopes,
      ),
    },
    missedOpportunity: {
      semantic:
        envBoolean("BRAIN_INSIGHTS_MISSED_SEMANTIC") ?? clampBool(savedMissed.semantic, d.missedOpportunity.semantic),
      minSimilarity: clampNumber(
        envNumber("BRAIN_INSIGHTS_MISSED_MIN_SIMILARITY") ?? savedMissed.minSimilarity,
        d.missedOpportunity.minSimilarity,
        0.3,
        0.95,
      ),
    },
  };
}

export function resolveDreamsConfig(file: BrainConfigFile = {}): DreamsConfig {
  const saved = file.dreams && typeof file.dreams === "object" ? file.dreams : {};
  const d = DEFAULT_DREAMS_CONFIG;
  return {
    enabled:
      envBoolean("BRAIN_DREAMS_ENABLED") ?? clampBool(saved.enabled, d.enabled),
    idleMs: clampInt(
      envNumber("BRAIN_DREAMS_IDLE_MS") ?? saved.idleMs,
      d.idleMs,
      1_000,
      86_400_000,
    ),
    model: cleanModel(
      process.env.BRAIN_DREAM_MODEL || process.env.BRAIN_DREAMS_MODEL || saved.model,
      d.model,
    ),
    concurrency: clampInt(
      envNumber("BRAIN_DREAMS_CONCURRENCY") ?? saved.concurrency,
      d.concurrency,
      1,
      1,
    ),
    retentionDays: clampInt(
      envNumber("BRAIN_DREAMS_RETENTION_DAYS") ?? saved.retentionDays,
      d.retentionDays,
      1,
      3650,
    ),
    agent: cleanAgent(process.env.BRAIN_DREAM_AGENT || saved.agent, d.agent),
    timeoutMs: clampInt(
      envNumber("BRAIN_DREAM_TIMEOUT_MS") ?? saved.timeoutMs,
      d.timeoutMs,
      10_000,
      600_000,
    ),
    pollMs: clampInt(
      envNumber("BRAIN_DREAMS_POLL_MS") ?? saved.pollMs,
      d.pollMs,
      5_000,
      600_000,
    ),
  };
}

function cleanProvider(value: unknown): ModelProvider | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "opencode-go" || v === "opencode_go" || v === "go") return "opencode-go";
  if (v === "local") return "local";
  return undefined;
}

function cleanEmbeddingsProvider(value: unknown): EmbeddingsProvider | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "opencode-go" || v === "opencode_go" || v === "go") return "opencode-go";
  if (v === "local") return "local";
  if (v === "custom" || v === "openai" || v === "openai-compatible" || v === "openai_compatible" || v === "generic") return "custom";
  return undefined;
}

function cleanHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    const key = String(rawKey ?? "").trim();
    const val = typeof rawVal === "string" ? rawVal.trim() : rawVal === null || rawVal === undefined ? "" : String(rawVal).trim();
    if (!key || !val) continue;
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) continue;
    out[key] = val.slice(0, 500);
  }
  return out;
}

function cleanUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function savedObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function resolveEmbeddingsConfig(file: BrainConfigFile = {}): EmbeddingsConfig {
  const saved = savedObject(file.embeddings);
  const d = DEFAULT_EMBEDDINGS_CONFIG;
  const legacyLocal =
    !file.embeddings &&
    (Boolean(file.embedUrl) ||
      Boolean(file.embedModel) ||
      Boolean(file.embedDim) ||
      Boolean(process.env.BRAIN_EMBED_URL) ||
      Boolean(process.env.BRAIN_EMBED_MODEL));
  const provider =
    cleanEmbeddingsProvider(process.env.BRAIN_EMBEDDINGS_PROVIDER) ??
    cleanEmbeddingsProvider(saved.provider) ??
    (legacyLocal ? "local" : d.provider);
  const localUrl =
    cleanUrl(process.env.BRAIN_EMBEDDINGS_LOCAL_URL) ||
    cleanUrl(process.env.BRAIN_EMBED_URL) ||
    cleanUrl(saved.localUrl) ||
    cleanUrl(file.embedUrl) ||
    d.localUrl;
  const localModel =
    cleanModel(process.env.BRAIN_EMBEDDINGS_LOCAL_MODEL || process.env.BRAIN_EMBED_MODEL || saved.localModel || file.embedModel, "") ||
    d.localModel;
  const goUrl = cleanUrl(process.env.BRAIN_EMBEDDINGS_GO_URL) || cleanUrl(saved.goUrl) || d.goUrl;
  const goModel = cleanModel(process.env.BRAIN_EMBEDDINGS_GO_MODEL || saved.goModel, "") || d.goModel;
  const customUrl =
    cleanUrl(process.env.BRAIN_EMBEDDINGS_CUSTOM_URL) ||
    cleanUrl(process.env.BRAIN_EMBEDDINGS_URL) ||
    cleanUrl(saved.customUrl) ||
    "";
  const customModel =
    cleanModel(process.env.BRAIN_EMBEDDINGS_CUSTOM_MODEL || saved.customModel, "") || "";
  const customApiKeyEnv =
    String(process.env.BRAIN_EMBEDDINGS_API_KEY_ENV ?? saved.customApiKeyEnv ?? d.customApiKeyEnv).trim().slice(0, 120) ||
    d.customApiKeyEnv;
  const customApiKey =
    String(process.env.BRAIN_EMBEDDINGS_API_KEY ?? saved.customApiKey ?? "").trim().slice(0, 500);
  const customHeaders = cleanHeaders(saved.customHeaders);
  const dim = clampInt(envNumber("BRAIN_EMBED_DIM") ?? saved.dim ?? file.embedDim, d.dim, d.dim, d.dim);
  const model = provider === "local" ? localModel : provider === "custom" ? customModel : goModel;
  return {
    provider,
    model,
    dim,
    localUrl,
    localModel,
    goUrl,
    goModel,
    customUrl,
    customModel,
    customApiKeyEnv,
    customApiKey,
    customHeaders,
  };
}

export function resolveDecisionsConfig(file: BrainConfigFile = {}): DecisionsConfig {
  const saved = savedObject(file.decisions);
  const d = DEFAULT_DECISIONS_CONFIG;
  const provider = cleanProvider(process.env.BRAIN_DECISIONS_PROVIDER) ?? cleanProvider(saved.provider) ?? d.provider;
  const localUrl = cleanUrl(process.env.BRAIN_DECISIONS_LOCAL_URL) || cleanUrl(saved.localUrl) || d.localUrl;
  const localModel = cleanModel(process.env.BRAIN_DECISIONS_LOCAL_MODEL || saved.localModel, "") || d.localModel;
  const goUrl = cleanUrl(process.env.BRAIN_DECISIONS_GO_URL) || cleanUrl(saved.goUrl) || d.goUrl;
  const goModel = cleanModel(process.env.BRAIN_DECISIONS_GO_MODEL || saved.goModel, "") || d.goModel;
  return {
    provider,
    model: provider === "local" ? localModel : goModel,
    localUrl,
    localModel,
    goUrl,
    goModel,
  };
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(number, min), max);
}

function cleanCouncilMode(value: unknown): CouncilMode | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (v === "shadow" || v === "auto") return v;
  return undefined;
}

function cleanCouncilCategories(value: unknown): CouncilAutoCategory[] | undefined {
  let raw: unknown[];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === "string") {
    if (!value.trim()) return [];
    raw = value.split(",");
  } else return undefined;
  const out: CouncilAutoCategory[] = [];
  for (const item of raw) {
    const v = String(item ?? "").trim().toLowerCase();
    if ((COUNCIL_AUTO_CATEGORIES as string[]).includes(v) && !out.includes(v as CouncilAutoCategory)) {
      out.push(v as CouncilAutoCategory);
    }
  }
  return out;
}

function cleanCurationCategories(value: unknown): CouncilCurationCategory[] | undefined {
  let raw: unknown[];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === "string") {
    if (!value.trim()) return [];
    raw = value.split(",");
  } else return undefined;
  const out: CouncilCurationCategory[] = [];
  for (const item of raw) {
    const v = String(item ?? "").trim().toLowerCase();
    if ((COUNCIL_CURATION_CATEGORIES as string[]).includes(v) && !out.includes(v as CouncilCurationCategory)) {
      out.push(v as CouncilCurationCategory);
    }
  }
  return out;
}

function cleanScopeSlugs(value: unknown): string[] | undefined {
  let raw: unknown[];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === "string") {
    if (!value.trim()) return [];
    raw = value.split(",");
  } else return undefined;
  const out: string[] = [];
  for (const item of raw) {
    const v = String(item ?? "").trim().toLowerCase();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function cleanModelList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const model = cleanModel(item, "");
    if (model && !out.includes(model)) out.push(model);
  }
  return out;
}

export function cleanOwnerRoutingRules(value: unknown): CouncilOwnerRoutingRule[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new BrainError("invalid", "ownerRouting.rules must be an array.");
  const out: CouncilOwnerRoutingRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new BrainError("invalid", "Each ownerRouting rule must be an object.");
    }
    const raw = item as Record<string, unknown>;
    const rule: CouncilOwnerRoutingRule = {};
    if (raw.id !== undefined) rule.id = String(raw.id).trim().slice(0, 80);
    if (raw.enabled !== undefined) rule.enabled = raw.enabled !== false;
    if (raw.reason !== undefined) rule.reason = String(raw.reason).trim().slice(0, 240);
    if (raw.skipCouncilModels !== undefined) rule.skipCouncilModels = raw.skipCouncilModels === true;
    if (raw.scopes !== undefined) {
      const scopes = cleanScopeSlugs(raw.scopes);
      if (scopes === undefined) throw new BrainError("invalid", "ownerRouting rule scopes must be an array or comma string.");
      rule.scopes = scopes;
    }
    if (raw.sourceSlugs !== undefined) {
      const slugs = cleanScopeSlugs(raw.sourceSlugs);
      if (slugs === undefined) throw new BrainError("invalid", "ownerRouting rule sourceSlugs must be an array or comma string.");
      rule.sourceSlugs = slugs;
    }
    if (raw.categories !== undefined) {
      const cats = cleanCouncilCategories(raw.categories);
      if (cats === undefined) throw new BrainError("invalid", "ownerRouting rule categories must be an array or comma string.");
      const requested = Array.isArray(raw.categories)
        ? raw.categories.map((x) => String(x).trim().toLowerCase())
        : String(raw.categories).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (requested.some((x) => !cats.includes(x as CouncilAutoCategory))) {
        throw new BrainError("invalid", "ownerRouting rule contains an unknown category.");
      }
      rule.categories = cats;
    }
    for (const field of ["minSensitivity", "maxSensitivity"] as const) {
      if (raw[field] !== undefined) {
        const n = Number(raw[field]);
        if (!Number.isInteger(n) || n < 1 || n > 4) {
          throw new BrainError("invalid", `ownerRouting rule ${field} must be an integer 1-4.`);
        }
        rule[field] = n;
      }
    }
    if (rule.minSensitivity !== undefined && rule.maxSensitivity !== undefined && rule.minSensitivity > rule.maxSensitivity) {
      throw new BrainError("invalid", "ownerRouting rule minSensitivity cannot exceed maxSensitivity.");
    }
    out.push(rule);
  }
  return out;
}

function cleanOwnerRoutingConfig(value: unknown, defaults: CouncilOwnerRoutingConfig): CouncilOwnerRoutingConfig {
  const saved = savedObject(value);
  let rules = defaults.rules.map((rule) => ({ ...rule }));
  if (saved.rules !== undefined) {
    rules = cleanOwnerRoutingRules(saved.rules) ?? [];
  }
  return {
    enabled: clampBool(saved.enabled, defaults.enabled),
    rules,
    notify: clampBool(saved.notify, defaults.notify),
  };
}

export function resolveCouncilConfig(file: BrainConfigFile = {}): CouncilConfig {
  const saved = savedObject(file.council);
  const savedSeats = savedObject(saved.seats);
  const savedAuto = savedObject(saved.auto);
  const savedCuration = savedObject(saved.curation);
  const savedRevision = savedObject(saved.revision);
  const savedOwnerPolish = savedObject(saved.ownerPolish);
  const savedOwnerRouting = savedObject(saved.ownerRouting);
  const savedResilience = savedObject(saved.resilience);
  const savedReconsideration = savedObject(saved.reconsideration);
  const d = DEFAULT_COUNCIL_CONFIG;
  const seats = {} as CouncilSeatsConfig;
  const globalModel = cleanModel(process.env.BRAIN_COUNCIL_MODEL, "");
  for (const key of COUNCIL_SEAT_KEYS) {
    const envCandidates =
      key === "chairman"
        ? [process.env.BRAIN_COUNCIL_CHAIRMAN_MODEL, process.env.BRAIN_COUNCIL_SEAT_CHAIRMAN]
        : [process.env[COUNCIL_SEAT_ENV[key]]];
    const envModel =
      envCandidates.map((raw) => cleanModel(raw, "")).find(Boolean) ||
      (globalModel || "");
    seats[key] =
      envModel ||
      cleanModel(savedSeats[key], "") ||
      d.seats[key];
  }
  const envCategories = process.env.BRAIN_COUNCIL_AUTO_CATEGORIES !== undefined
    ? cleanCouncilCategories(process.env.BRAIN_COUNCIL_AUTO_CATEGORIES)
    : undefined;
  const categories = envCategories ?? cleanCouncilCategories(savedAuto.categories) ?? [...d.auto.categories];
  const envCurationCategories = process.env.BRAIN_COUNCIL_CURATION_CATEGORIES !== undefined
    ? cleanCurationCategories(process.env.BRAIN_COUNCIL_CURATION_CATEGORIES)
    : undefined;
  const curationCategories =
    envCurationCategories ?? cleanCurationCategories(savedCuration.categories) ?? [...d.curation.categories];
  const envRevisionCategories = process.env.BRAIN_COUNCIL_REVISION_CATEGORIES !== undefined
    ? cleanCouncilCategories(process.env.BRAIN_COUNCIL_REVISION_CATEGORIES)
    : undefined;
  const revisionCategories =
    envRevisionCategories ?? cleanCouncilCategories(savedRevision.categories) ?? [...d.revision.categories];
  const envAutoScopes = process.env.BRAIN_COUNCIL_AUTO_SCOPES !== undefined
    ? cleanScopeSlugs(process.env.BRAIN_COUNCIL_AUTO_SCOPES)
    : undefined;
  const autoScopes =
    envAutoScopes ?? cleanScopeSlugs(savedAuto.allowedScopes) ?? [...d.auto.allowedScopes];
  return {
    enabled: envBoolean("BRAIN_COUNCIL_ENABLED") ?? clampBool(saved.enabled, d.enabled),
    mode:
      cleanCouncilMode(process.env.BRAIN_COUNCIL_MODE) ??
      cleanCouncilMode(saved.mode) ??
      d.mode,
    seats,
    triageEnabled: envBoolean("BRAIN_COUNCIL_TRIAGE_ENABLED") ?? clampBool(saved.triageEnabled, d.triageEnabled),
    auto: {
      categories,
      allowedScopes: autoScopes,
      maxSensitivity: clampInt(
        envNumber("BRAIN_COUNCIL_MAX_SENSITIVITY") ?? savedAuto.maxSensitivity,
        d.auto.maxSensitivity,
        1,
        4,
      ),
      approveMinConfidence: clampNumber(
        envNumber("BRAIN_COUNCIL_APPROVE_MIN_CONFIDENCE") ?? savedAuto.approveMinConfidence,
        d.auto.approveMinConfidence,
        0,
        1,
      ),
      rejectMinConfidence: clampNumber(
        envNumber("BRAIN_COUNCIL_REJECT_MIN_CONFIDENCE") ?? savedAuto.rejectMinConfidence,
        d.auto.rejectMinConfidence,
        0,
        1,
      ),
      maxAutoPerHour: clampInt(
        envNumber("BRAIN_COUNCIL_MAX_AUTO_PER_HOUR") ?? savedAuto.maxAutoPerHour,
        d.auto.maxAutoPerHour,
        0,
        1000,
      ),
      needsOwnerMax: clampNumber(
        envNumber("BRAIN_COUNCIL_NEEDS_OWNER_MAX") ?? savedAuto.needsOwnerMax,
        d.auto.needsOwnerMax,
        0,
        1,
      ),
      autoEligibleMin: clampNumber(
        envNumber("BRAIN_COUNCIL_AUTO_ELIGIBLE_MIN") ?? savedAuto.autoEligibleMin,
        d.auto.autoEligibleMin,
        0,
        1,
      ),
      maxDailyCostUsd: clampNumber(
        envNumber("BRAIN_COUNCIL_MAX_DAILY_COST_USD") ?? savedAuto.maxDailyCostUsd,
        d.auto.maxDailyCostUsd,
        0,
        10_000,
      ),
      minReviewerAccepts: clampInt(
        envNumber("BRAIN_COUNCIL_MIN_REVIEWER_ACCEPTS") ?? savedAuto.minReviewerAccepts,
        d.auto.minReviewerAccepts,
        1,
        4,
      ),
      maxReviewerRejects: clampInt(
        envNumber("BRAIN_COUNCIL_MAX_REVIEWER_REJECTS") ?? savedAuto.maxReviewerRejects,
        d.auto.maxReviewerRejects,
        0,
        4,
      ),
      triageGating:
        envBoolean("BRAIN_COUNCIL_TRIAGE_GATING") ?? clampBool(savedAuto.triageGating, d.auto.triageGating),
    },
    curation: {
      enabled:
        envBoolean("BRAIN_COUNCIL_CURATION_ENABLED") ??
        clampBool(savedCuration.enabled, d.curation.enabled),
      minConfidence: clampNumber(
        envNumber("BRAIN_COUNCIL_CURATION_MIN_CONFIDENCE") ?? savedCuration.minConfidence,
        d.curation.minConfidence,
        0,
        1,
      ),
      includeShadow:
        envBoolean("BRAIN_COUNCIL_CURATION_INCLUDE_SHADOW") ??
        clampBool(savedCuration.includeShadow, d.curation.includeShadow),
      autoActivate:
        envBoolean("BRAIN_COUNCIL_CURATION_AUTO_ACTIVATE") ??
        clampBool(savedCuration.autoActivate, d.curation.autoActivate),
      categories: curationCategories,
    },
    revision: {
      enabled:
        envBoolean("BRAIN_COUNCIL_REVISION_ENABLED") ??
        clampBool(savedRevision.enabled, d.revision.enabled),
      maxRounds: clampInt(
        envNumber("BRAIN_COUNCIL_REVISION_MAX_ROUNDS") ?? savedRevision.maxRounds,
        d.revision.maxRounds,
        1,
        10,
      ),
      autoSendInShadow:
        envBoolean("BRAIN_COUNCIL_REVISION_AUTO_SEND_IN_SHADOW") ??
        clampBool(savedRevision.autoSendInShadow, d.revision.autoSendInShadow),
      replyTimeoutMs: clampInt(
        envNumber("BRAIN_COUNCIL_REVISION_TIMEOUT_MS") ?? savedRevision.replyTimeoutMs,
        d.revision.replyTimeoutMs,
        60_000,
        86_400_000,
      ),
      maxPerHour: clampInt(
        envNumber("BRAIN_COUNCIL_REVISION_MAX_PER_HOUR") ?? savedRevision.maxPerHour,
        d.revision.maxPerHour,
        1,
        100,
      ),
      categories: revisionCategories,
      autoFreshRevision:
        envBoolean("BRAIN_COUNCIL_AUTO_FRESH_REVISION") ??
        clampBool(savedRevision.autoFreshRevision, d.revision.autoFreshRevision),
    },
    ownerPolish: {
      enabled:
        envBoolean("BRAIN_COUNCIL_OWNER_POLISH_ENABLED") ??
        clampBool(savedOwnerPolish.enabled, d.ownerPolish.enabled),
      // Locked: owner polish is always editorial-only.
      editorialOnly: true,
    },
    ownerRouting: cleanOwnerRoutingConfig(
      {
        enabled: savedOwnerRouting.enabled,
        rules: savedOwnerRouting.rules,
        notify: savedOwnerRouting.notify,
      },
      d.ownerRouting,
    ),
    resilience: {
      retryBaseMs: clampInt(
        envNumber("BRAIN_COUNCIL_RETRY_BASE_MS") ?? savedResilience.retryBaseMs,
        d.resilience.retryBaseMs,
        1_000,
        3_600_000,
      ),
      retryMaxMs: clampInt(
        envNumber("BRAIN_COUNCIL_RETRY_MAX_MS") ?? savedResilience.retryMaxMs,
        d.resilience.retryMaxMs,
        1_000,
        86_400_000,
      ),
      persistentAlertAfterAttempts: clampInt(
        envNumber("BRAIN_COUNCIL_PERSISTENT_ALERT_AFTER_ATTEMPTS") ?? savedResilience.persistentAlertAfterAttempts,
        d.resilience.persistentAlertAfterAttempts,
        1,
        100,
      ),
      circuitFailureThreshold: clampInt(
        envNumber("BRAIN_COUNCIL_CIRCUIT_FAILURE_THRESHOLD") ?? savedResilience.circuitFailureThreshold,
        d.resilience.circuitFailureThreshold,
        1,
        100,
      ),
      circuitCooldownMs: clampInt(
        envNumber("BRAIN_COUNCIL_CIRCUIT_COOLDOWN_MS") ?? savedResilience.circuitCooldownMs,
        d.resilience.circuitCooldownMs,
        5_000,
        86_400_000,
      ),
      fallbackModels:
        cleanModelList(process.env.BRAIN_COUNCIL_FALLBACK_MODELS ?? savedResilience.fallbackModels) ??
        [...d.resilience.fallbackModels],
    },
    reconsideration: {
      enabled:
        envBoolean("BRAIN_COUNCIL_RECONSIDERATION_ENABLED") ??
        clampBool(savedReconsideration.enabled, d.reconsideration.enabled),
      maxReconsiderations: clampInt(
        envNumber("BRAIN_COUNCIL_RECONSIDERATION_MAX") ?? savedReconsideration.maxReconsiderations,
        d.reconsideration.maxReconsiderations,
        0,
        20,
      ),
      cooldownMs: clampInt(
        envNumber("BRAIN_COUNCIL_RECONSIDERATION_COOLDOWN_MS") ?? savedReconsideration.cooldownMs,
        d.reconsideration.cooldownMs,
        0,
        30 * 86_400_000,
      ),
      similarityMin: clampNumber(
        envNumber("BRAIN_COUNCIL_RECONSIDERATION_SIMILARITY_MIN") ?? savedReconsideration.similarityMin,
        d.reconsideration.similarityMin,
        0,
        1,
      ),
    },
    maxConcurrency: clampInt(
      envNumber("BRAIN_COUNCIL_MAX_CONCURRENCY") ?? saved.maxConcurrency,
      d.maxConcurrency,
      1,
      2,
    ),
    seatTimeoutMs: clampInt(
      envNumber("BRAIN_COUNCIL_SEAT_TIMEOUT_MS") ?? saved.seatTimeoutMs,
      d.seatTimeoutMs,
      30_000,
      600_000,
    ),
    runTimeoutMs: clampInt(
      envNumber("BRAIN_COUNCIL_RUN_TIMEOUT_MS") ?? saved.runTimeoutMs,
      d.runTimeoutMs,
      60_000,
      1_800_000,
    ),
    evidenceMaxChars: clampInt(
      envNumber("BRAIN_COUNCIL_EVIDENCE_MAX_CHARS") ?? saved.evidenceMaxChars,
      d.evidenceMaxChars,
      2_000,
      80_000,
    ),
    sweepMs: clampInt(
      envNumber("BRAIN_COUNCIL_SWEEP_MS") ?? saved.sweepMs,
      d.sweepMs,
      5_000,
      600_000,
    ),
  };
}

export function loadConfig(): BrainConfig {
  const configPath = defaultConfigPath();
  const file = readConfigFile(configPath);

  const databaseUrl = process.env.BRAIN_DATABASE_URL || file.databaseUrl || process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      `No database URL configured. Set BRAIN_DATABASE_URL or create ${configPath} with {"databaseUrl": "..."}.`,
    );
  }
  const embeddings = resolveEmbeddingsConfig(file);
  const decisions = resolveDecisionsConfig(file);
  const council = resolveCouncilConfig(file);

  return {
    databaseUrl,
    embedUrl:
      embeddings.provider === "local"
        ? embeddings.localUrl
        : embeddings.provider === "custom"
          ? embeddings.customUrl
          : embeddings.goUrl,
    embedModel: embeddings.model,
    embedDim: embeddings.dim,
    embeddings,
    decisions,
    configPath,
    dreams: resolveDreamsConfig(file),
    council,
    telemetry: resolveTelemetryConfig(file),
  };
}

export interface DreamsConfigPatch {
  enabled?: boolean;
  idleMs?: number;
  model?: string;
  concurrency?: number;
  retentionDays?: number;
  agent?: string;
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * Validate and persist dreams settings into brain.json (preserving other keys).
 * Environment variables still override file values in the effective config.
 */
export function updateDreamsConfig(
  patch: DreamsConfigPatch,
  configPath = defaultConfigPath(),
): DreamsConfig & { configPath: string; envOverrides: string[] } {
  const configFile = readConfigFile(configPath);
  const saved: Record<string, unknown> =
    configFile.dreams && typeof configFile.dreams === "object" && !Array.isArray(configFile.dreams)
      ? { ...(configFile.dreams as Record<string, unknown>) }
      : {};
  // Candidate extraction is uncapped; drop the retired setting when saving config.
  delete saved.maxCandidates;
  const envOverrides: string[] = [];

  const validateNumber = (
    key: "idleMs" | "concurrency" | "retentionDays" | "timeoutMs" | "pollMs",
    min: number,
    max: number,
    envName: string,
  ): void => {
    const value = patch[key];
    if (value === undefined) return;
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new BrainError("invalid", `${key} must be an integer.`);
    }
    if (value < min || value > max) {
      throw new BrainError("invalid", `${key} must be between ${min} and ${max}.`);
    }
    saved[key] = value;
    if (envNumber(envName) !== undefined) envOverrides.push(envName);
  };

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") {
      throw new BrainError("invalid", "enabled must be true or false.");
    }
    saved.enabled = patch.enabled;
    if (envBoolean("BRAIN_DREAMS_ENABLED") !== undefined) envOverrides.push("BRAIN_DREAMS_ENABLED");
  }
  if (patch.model !== undefined) {
    if (typeof patch.model !== "string" || !cleanModel(patch.model, "")) {
      throw new BrainError(
        "invalid",
        "model must be a provider/model id, optionally with #variant (for example opencode-go/deepseek-v4.1-flash#low).",
      );
    }
    saved.model = patch.model.trim();
    if (process.env.BRAIN_DREAM_MODEL || process.env.BRAIN_DREAMS_MODEL) {
      envOverrides.push("BRAIN_DREAM_MODEL");
    }
  }
  if (patch.agent !== undefined) {
    if (typeof patch.agent !== "string" || !cleanAgent(patch.agent, "")) {
      throw new BrainError("invalid", "agent must be a simple agent id (letters, digits, . _ -).");
    }
    saved.agent = patch.agent.trim();
    if (process.env.BRAIN_DREAM_AGENT) envOverrides.push("BRAIN_DREAM_AGENT");
  }
  validateNumber("idleMs", 1_000, 86_400_000, "BRAIN_DREAMS_IDLE_MS");
  validateNumber("concurrency", 1, 1, "BRAIN_DREAMS_CONCURRENCY");
  validateNumber("retentionDays", 1, 3650, "BRAIN_DREAMS_RETENTION_DAYS");
  validateNumber("timeoutMs", 10_000, 600_000, "BRAIN_DREAM_TIMEOUT_MS");
  validateNumber("pollMs", 5_000, 600_000, "BRAIN_DREAMS_POLL_MS");

  const nextFile: BrainConfigFile = { ...configFile, dreams: saved as Partial<DreamsConfig> };
  mkdirSync(dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, configPath);
  } catch {
    writeFileSync(configPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
  const effective = resolveDreamsConfig(nextFile);
  return { ...effective, configPath, envOverrides };
}

export interface ModelsConfigPatch {
  embeddingsProvider?: EmbeddingsProvider;
  embeddingsModel?: string;
  embeddingsLocalUrl?: string;
  embeddingsLocalModel?: string;
  embeddingsGoUrl?: string;
  embeddingsGoModel?: string;
  embeddingsCustomUrl?: string;
  embeddingsCustomModel?: string;
  embeddingsCustomApiKeyEnv?: string;
  embeddingsCustomApiKey?: string;
  embeddingsCustomHeaders?: Record<string, string>;
  decisionsProvider?: ModelProvider;
  decisionsModel?: string;
  decisionsLocalUrl?: string;
  decisionsLocalModel?: string;
  decisionsGoUrl?: string;
  decisionsGoModel?: string;
}

function requireProvider(value: unknown, name: string): ModelProvider {
  const provider = cleanProvider(value);
  if (!provider) throw new BrainError("invalid", `${name} must be "opencode-go" or "local".`);
  return provider;
}

function requireEmbeddingsProvider(value: unknown, name: string): EmbeddingsProvider {
  const provider = cleanEmbeddingsProvider(value);
  if (!provider) throw new BrainError("invalid", `${name} must be "opencode-go", "custom" or "local".`);
  return provider;
}

function requireConfigModel(value: unknown, name: string): string {
  if (typeof value !== "string" || !cleanModel(value, "")) {
    throw new BrainError("invalid", `${name} must be a non-empty model id.`);
  }
  return value.trim();
}

function requireConfigUrl(value: unknown, name: string): string {
  if (typeof value !== "string" || !cleanUrl(value)) {
    throw new BrainError("invalid", `${name} must be an http(s) URL.`);
  }
  return value.trim();
}

/**
 * Persist embeddings/decisions provider settings to brain.json (preserving other keys).
 * Provider-specific model fields (localModel/goModel) are kept separately so switching
 * back and forth retains each provider's configured model.
 */
export function updateModelsConfig(
  patch: ModelsConfigPatch,
  configPath = defaultConfigPath(),
): {
  embeddings: EmbeddingsConfig;
  decisions: DecisionsConfig;
  configPath: string;
  envOverrides: string[];
  embeddingsChanged: boolean;
  decisionsChanged: boolean;
} {
  const configFile = readConfigFile(configPath);
  const currentEmb = resolveEmbeddingsConfig(configFile);
  const currentDec = resolveDecisionsConfig(configFile);
  const envOverrides: string[] = [];

  const emb = { ...currentEmb };
  if (patch.embeddingsProvider !== undefined) {
    emb.provider = requireEmbeddingsProvider(patch.embeddingsProvider, "embeddingsProvider");
    if (process.env.BRAIN_EMBEDDINGS_PROVIDER) envOverrides.push("BRAIN_EMBEDDINGS_PROVIDER");
  }
  if (patch.embeddingsModel !== undefined) {
    const model = requireConfigModel(patch.embeddingsModel, "embeddingsModel");
    if (emb.provider === "local") {
      emb.localModel = model;
      if (process.env.BRAIN_EMBEDDINGS_LOCAL_MODEL || process.env.BRAIN_EMBED_MODEL) {
        envOverrides.push(process.env.BRAIN_EMBEDDINGS_LOCAL_MODEL ? "BRAIN_EMBEDDINGS_LOCAL_MODEL" : "BRAIN_EMBED_MODEL");
      }
    } else if (emb.provider === "custom") {
      emb.customModel = model;
      if (process.env.BRAIN_EMBEDDINGS_CUSTOM_MODEL) envOverrides.push("BRAIN_EMBEDDINGS_CUSTOM_MODEL");
    } else {
      emb.goModel = model;
      if (process.env.BRAIN_EMBEDDINGS_GO_MODEL) envOverrides.push("BRAIN_EMBEDDINGS_GO_MODEL");
    }
  }
  if (patch.embeddingsLocalModel !== undefined) {
    emb.localModel = requireConfigModel(patch.embeddingsLocalModel, "embeddingsLocalModel");
    if (process.env.BRAIN_EMBEDDINGS_LOCAL_MODEL) envOverrides.push("BRAIN_EMBEDDINGS_LOCAL_MODEL");
  }
  if (patch.embeddingsGoModel !== undefined) {
    emb.goModel = requireConfigModel(patch.embeddingsGoModel, "embeddingsGoModel");
    if (process.env.BRAIN_EMBEDDINGS_GO_MODEL) envOverrides.push("BRAIN_EMBEDDINGS_GO_MODEL");
  }
  if (patch.embeddingsLocalUrl !== undefined) {
    emb.localUrl = requireConfigUrl(patch.embeddingsLocalUrl, "embeddingsLocalUrl");
    if (process.env.BRAIN_EMBEDDINGS_LOCAL_URL) envOverrides.push("BRAIN_EMBEDDINGS_LOCAL_URL");
  }
  if (patch.embeddingsGoUrl !== undefined) {
    emb.goUrl = requireConfigUrl(patch.embeddingsGoUrl, "embeddingsGoUrl");
    if (process.env.BRAIN_EMBEDDINGS_GO_URL) envOverrides.push("BRAIN_EMBEDDINGS_GO_URL");
  }
  if (patch.embeddingsCustomUrl !== undefined) {
    emb.customUrl = requireConfigUrl(patch.embeddingsCustomUrl, "embeddingsCustomUrl");
    if (process.env.BRAIN_EMBEDDINGS_CUSTOM_URL) envOverrides.push("BRAIN_EMBEDDINGS_CUSTOM_URL");
  }
  if (patch.embeddingsCustomModel !== undefined) {
    emb.customModel = requireConfigModel(patch.embeddingsCustomModel, "embeddingsCustomModel");
    if (process.env.BRAIN_EMBEDDINGS_CUSTOM_MODEL) envOverrides.push("BRAIN_EMBEDDINGS_CUSTOM_MODEL");
  }
  if (patch.embeddingsCustomApiKeyEnv !== undefined) {
    const envName = String(patch.embeddingsCustomApiKeyEnv ?? "").trim();
    if (!envName || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) {
      throw new BrainError("invalid", "embeddingsCustomApiKeyEnv must be a valid environment variable name.");
    }
    emb.customApiKeyEnv = envName;
  }
  if (patch.embeddingsCustomApiKey !== undefined) {
    emb.customApiKey = String(patch.embeddingsCustomApiKey ?? "").trim().slice(0, 500);
  }
  if (patch.embeddingsCustomHeaders !== undefined) {
    if (!patch.embeddingsCustomHeaders || typeof patch.embeddingsCustomHeaders !== "object" || Array.isArray(patch.embeddingsCustomHeaders)) {
      throw new BrainError("invalid", "embeddingsCustomHeaders must be an object.");
    }
    emb.customHeaders = cleanHeaders(patch.embeddingsCustomHeaders);
  }
  emb.dim = 1024;
  emb.model = emb.provider === "local" ? emb.localModel : emb.provider === "custom" ? emb.customModel : emb.goModel;

  const dec = { ...currentDec };
  if (patch.decisionsProvider !== undefined) {
    dec.provider = requireProvider(patch.decisionsProvider, "decisionsProvider");
    if (process.env.BRAIN_DECISIONS_PROVIDER) envOverrides.push("BRAIN_DECISIONS_PROVIDER");
  }
  if (patch.decisionsModel !== undefined) {
    const model = requireConfigModel(patch.decisionsModel, "decisionsModel");
    if (dec.provider === "local") {
      dec.localModel = model;
      if (process.env.BRAIN_DECISIONS_LOCAL_MODEL) envOverrides.push("BRAIN_DECISIONS_LOCAL_MODEL");
    } else {
      dec.goModel = model;
      if (process.env.BRAIN_DECISIONS_GO_MODEL) envOverrides.push("BRAIN_DECISIONS_GO_MODEL");
    }
  }
  if (patch.decisionsLocalModel !== undefined) {
    dec.localModel = requireConfigModel(patch.decisionsLocalModel, "decisionsLocalModel");
    if (process.env.BRAIN_DECISIONS_LOCAL_MODEL) envOverrides.push("BRAIN_DECISIONS_LOCAL_MODEL");
  }
  if (patch.decisionsGoModel !== undefined) {
    dec.goModel = requireConfigModel(patch.decisionsGoModel, "decisionsGoModel");
    if (process.env.BRAIN_DECISIONS_GO_MODEL) envOverrides.push("BRAIN_DECISIONS_GO_MODEL");
  }
  if (patch.decisionsLocalUrl !== undefined) {
    dec.localUrl = requireConfigUrl(patch.decisionsLocalUrl, "decisionsLocalUrl");
    if (process.env.BRAIN_DECISIONS_LOCAL_URL) envOverrides.push("BRAIN_DECISIONS_LOCAL_URL");
  }
  if (patch.decisionsGoUrl !== undefined) {
    dec.goUrl = requireConfigUrl(patch.decisionsGoUrl, "decisionsGoUrl");
    if (process.env.BRAIN_DECISIONS_GO_URL) envOverrides.push("BRAIN_DECISIONS_GO_URL");
  }
  dec.model = dec.provider === "local" ? dec.localModel : dec.goModel;

  const nextFile: BrainConfigFile = {
    ...configFile,
    embeddings: {
      provider: emb.provider,
      dim: emb.dim,
      localUrl: emb.localUrl,
      localModel: emb.localModel,
      goUrl: emb.goUrl,
      goModel: emb.goModel,
      customUrl: emb.customUrl,
      customModel: emb.customModel,
      customApiKeyEnv: emb.customApiKeyEnv,
      ...(emb.customApiKey ? { customApiKey: emb.customApiKey } : {}),
      ...(emb.customHeaders && Object.keys(emb.customHeaders).length > 0 ? { customHeaders: emb.customHeaders } : {}),
    },
    decisions: {
      provider: dec.provider,
      localUrl: dec.localUrl,
      localModel: dec.localModel,
      goUrl: dec.goUrl,
      goModel: dec.goModel,
    },
  };
  mkdirSync(dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, configPath);
  } catch {
    writeFileSync(configPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
  const effectiveEmb = resolveEmbeddingsConfig(nextFile);
  const effectiveDec = resolveDecisionsConfig(nextFile);
  const embFingerprint = (c: EmbeddingsConfig) => `${c.provider}|${c.model}|${c.dim}`;
  const decFingerprint = (c: DecisionsConfig) => `${c.provider}|${c.model}`;
  return {
    embeddings: effectiveEmb,
    decisions: effectiveDec,
    configPath,
    envOverrides,
    embeddingsChanged: embFingerprint(effectiveEmb) !== embFingerprint(currentEmb),
    decisionsChanged: decFingerprint(effectiveDec) !== decFingerprint(currentDec),
  };
}

export interface CouncilConfigPatch {
  enabled?: boolean;
  mode?: CouncilMode;
  seats?: Partial<CouncilSeatsConfig>;
  triageEnabled?: boolean;
  auto?: Partial<CouncilAutoConfig>;
  curation?: Partial<CouncilCurationConfig>;
  revision?: Partial<CouncilRevisionConfig>;
  ownerPolish?: Partial<CouncilOwnerPolishConfig>;
  ownerRouting?: Partial<CouncilOwnerRoutingConfig>;
  resilience?: Partial<CouncilResilienceConfig>;
  reconsideration?: Partial<CouncilReconsiderationConfig>;
  maxConcurrency?: number;
  seatTimeoutMs?: number;
  runTimeoutMs?: number;
  evidenceMaxChars?: number;
  sweepMs?: number;
}

function requireCouncilNumber(value: unknown, name: string, min: number, max: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new BrainError("invalid", `${name} must be a number.`);
  }
  if (integer && !Number.isInteger(value)) {
    throw new BrainError("invalid", `${name} must be an integer.`);
  }
  if (value < min || value > max) {
    throw new BrainError("invalid", `${name} must be between ${min} and ${max}.`);
  }
  return value;
}

/**
 * Persist Council settings to brain.json (preserving other keys).
 * Environment variables still override file values in the effective config.
 */
export function updateCouncilConfig(
  patch: CouncilConfigPatch,
  configPath = defaultConfigPath(),
): {
  council: CouncilConfig;
  configPath: string;
  envOverrides: string[];
  configChanged: boolean;
} {
  const configFile = readConfigFile(configPath);
  const current = resolveCouncilConfig(configFile);
  const envOverrides: string[] = [];
  const next: CouncilConfig = {
    ...current,
    seats: { ...current.seats },
    auto: { ...current.auto, categories: [...current.auto.categories], allowedScopes: [...current.auto.allowedScopes] },
    curation: { ...current.curation, categories: [...current.curation.categories] },
    revision: { ...current.revision, categories: [...current.revision.categories] },
    ownerPolish: { ...current.ownerPolish },
    ownerRouting: { ...current.ownerRouting, rules: current.ownerRouting.rules.map((rule) => ({ ...rule })) },
    resilience: { ...current.resilience, fallbackModels: [...current.resilience.fallbackModels] },
    reconsideration: { ...current.reconsideration },
  };

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") throw new BrainError("invalid", "enabled must be true or false.");
    next.enabled = patch.enabled;
    if (envBoolean("BRAIN_COUNCIL_ENABLED") !== undefined) envOverrides.push("BRAIN_COUNCIL_ENABLED");
  }
  if (patch.mode !== undefined) {
    const mode = cleanCouncilMode(patch.mode);
    if (!mode) throw new BrainError("invalid", 'mode must be "shadow" or "auto".');
    next.mode = mode;
    if (process.env.BRAIN_COUNCIL_MODE) envOverrides.push("BRAIN_COUNCIL_MODE");
  }
  if (patch.seats !== undefined) {
    if (!patch.seats || typeof patch.seats !== "object" || Array.isArray(patch.seats)) {
      throw new BrainError("invalid", "seats must be an object keyed by seat name.");
    }
    for (const key of Object.keys(patch.seats)) {
      if (!COUNCIL_SEAT_KEYS.includes(key as CouncilSeatKey)) {
        throw new BrainError("invalid", `Unknown council seat: ${key}.`);
      }
    }
    for (const key of COUNCIL_SEAT_KEYS) {
      const value = patch.seats[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !cleanModel(value, "")) {
        throw new BrainError("invalid", `seats.${key} must be a model id (provider/model[#variant]).`);
      }
      next.seats[key] = value.trim();
      if (key === "chairman") {
        if (process.env.BRAIN_COUNCIL_CHAIRMAN_MODEL || process.env.BRAIN_COUNCIL_SEAT_CHAIRMAN) {
          envOverrides.push("BRAIN_COUNCIL_CHAIRMAN_MODEL");
        }
      } else if (process.env[COUNCIL_SEAT_ENV[key]] || process.env.BRAIN_COUNCIL_MODEL) {
        envOverrides.push(process.env[COUNCIL_SEAT_ENV[key]] ? COUNCIL_SEAT_ENV[key] : "BRAIN_COUNCIL_MODEL");
      }
    }
  }
  if (patch.triageEnabled !== undefined) {
    if (typeof patch.triageEnabled !== "boolean") throw new BrainError("invalid", "triageEnabled must be true or false.");
    next.triageEnabled = patch.triageEnabled;
    if (envBoolean("BRAIN_COUNCIL_TRIAGE_ENABLED") !== undefined) envOverrides.push("BRAIN_COUNCIL_TRIAGE_ENABLED");
  }
  if (patch.auto !== undefined) {
    if (!patch.auto || typeof patch.auto !== "object" || Array.isArray(patch.auto)) {
      throw new BrainError("invalid", "auto must be an object.");
    }
    const a = patch.auto;
    if (a.categories !== undefined) {
      if (!Array.isArray(a.categories)) throw new BrainError("invalid", "auto.categories must be an array.");
      const cleaned = cleanCouncilCategories(a.categories);
      if (!cleaned || (a.categories.length > 0 && cleaned.length !== new Set(a.categories.map((x) => String(x).trim().toLowerCase())).size)) {
        throw new BrainError("invalid", `auto.categories may only contain: ${COUNCIL_AUTO_CATEGORIES.join(", ")}.`);
      }
      next.auto.categories = cleaned;
      if (process.env.BRAIN_COUNCIL_AUTO_CATEGORIES !== undefined) envOverrides.push("BRAIN_COUNCIL_AUTO_CATEGORIES");
    }
    if (a.allowedScopes !== undefined) {
      if (!Array.isArray(a.allowedScopes)) throw new BrainError("invalid", "auto.allowedScopes must be an array.");
      const cleaned = cleanScopeSlugs(a.allowedScopes) ?? [];
      next.auto.allowedScopes = cleaned;
      if (process.env.BRAIN_COUNCIL_AUTO_SCOPES !== undefined) envOverrides.push("BRAIN_COUNCIL_AUTO_SCOPES");
    }
    if (a.maxSensitivity !== undefined) {
      next.auto.maxSensitivity = requireCouncilNumber(a.maxSensitivity, "auto.maxSensitivity", 1, 4, true);
      if (process.env.BRAIN_COUNCIL_MAX_SENSITIVITY !== undefined) envOverrides.push("BRAIN_COUNCIL_MAX_SENSITIVITY");
    }
    if (a.maxDailyCostUsd !== undefined) {
      next.auto.maxDailyCostUsd = requireCouncilNumber(a.maxDailyCostUsd, "auto.maxDailyCostUsd", 0, 10_000);
      if (process.env.BRAIN_COUNCIL_MAX_DAILY_COST_USD !== undefined) envOverrides.push("BRAIN_COUNCIL_MAX_DAILY_COST_USD");
    }
    if (a.approveMinConfidence !== undefined) {
      next.auto.approveMinConfidence = requireCouncilNumber(a.approveMinConfidence, "auto.approveMinConfidence", 0, 1);
      if (process.env.BRAIN_COUNCIL_APPROVE_MIN_CONFIDENCE !== undefined) envOverrides.push("BRAIN_COUNCIL_APPROVE_MIN_CONFIDENCE");
    }
    if (a.rejectMinConfidence !== undefined) {
      next.auto.rejectMinConfidence = requireCouncilNumber(a.rejectMinConfidence, "auto.rejectMinConfidence", 0, 1);
      if (process.env.BRAIN_COUNCIL_REJECT_MIN_CONFIDENCE !== undefined) envOverrides.push("BRAIN_COUNCIL_REJECT_MIN_CONFIDENCE");
    }
    if (a.maxAutoPerHour !== undefined) {
      next.auto.maxAutoPerHour = requireCouncilNumber(a.maxAutoPerHour, "auto.maxAutoPerHour", 0, 1000, true);
      if (process.env.BRAIN_COUNCIL_MAX_AUTO_PER_HOUR !== undefined) envOverrides.push("BRAIN_COUNCIL_MAX_AUTO_PER_HOUR");
    }
    if (a.needsOwnerMax !== undefined) {
      next.auto.needsOwnerMax = requireCouncilNumber(a.needsOwnerMax, "auto.needsOwnerMax", 0, 1);
      if (process.env.BRAIN_COUNCIL_NEEDS_OWNER_MAX !== undefined) envOverrides.push("BRAIN_COUNCIL_NEEDS_OWNER_MAX");
    }
    if (a.autoEligibleMin !== undefined) {
      next.auto.autoEligibleMin = requireCouncilNumber(a.autoEligibleMin, "auto.autoEligibleMin", 0, 1);
      if (process.env.BRAIN_COUNCIL_AUTO_ELIGIBLE_MIN !== undefined) envOverrides.push("BRAIN_COUNCIL_AUTO_ELIGIBLE_MIN");
    }
    if (a.minReviewerAccepts !== undefined) {
      next.auto.minReviewerAccepts = requireCouncilNumber(a.minReviewerAccepts, "auto.minReviewerAccepts", 1, 4, true);
    }
    if (a.maxReviewerRejects !== undefined) {
      next.auto.maxReviewerRejects = requireCouncilNumber(a.maxReviewerRejects, "auto.maxReviewerRejects", 0, 4, true);
    }
    if (a.triageGating !== undefined) {
      if (typeof a.triageGating !== "boolean") throw new BrainError("invalid", "auto.triageGating must be true or false.");
      next.auto.triageGating = a.triageGating;
    }
  }
  if (patch.curation !== undefined) {
    if (!patch.curation || typeof patch.curation !== "object" || Array.isArray(patch.curation)) {
      throw new BrainError("invalid", "curation must be an object.");
    }
    const c = patch.curation;
    if (c.enabled !== undefined) {
      if (typeof c.enabled !== "boolean") throw new BrainError("invalid", "curation.enabled must be true or false.");
      next.curation.enabled = c.enabled;
      if (envBoolean("BRAIN_COUNCIL_CURATION_ENABLED") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_CURATION_ENABLED");
      }
    }
    if (c.minConfidence !== undefined) {
      next.curation.minConfidence = requireCouncilNumber(c.minConfidence, "curation.minConfidence", 0, 1);
      if (process.env.BRAIN_COUNCIL_CURATION_MIN_CONFIDENCE !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_CURATION_MIN_CONFIDENCE");
      }
    }
    if (c.includeShadow !== undefined) {
      if (typeof c.includeShadow !== "boolean") {
        throw new BrainError("invalid", "curation.includeShadow must be true or false.");
      }
      next.curation.includeShadow = c.includeShadow;
      if (envBoolean("BRAIN_COUNCIL_CURATION_INCLUDE_SHADOW") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_CURATION_INCLUDE_SHADOW");
      }
    }
    if (c.autoActivate !== undefined) {
      if (typeof c.autoActivate !== "boolean") {
        throw new BrainError("invalid", "curation.autoActivate must be true or false.");
      }
      next.curation.autoActivate = c.autoActivate;
      if (envBoolean("BRAIN_COUNCIL_CURATION_AUTO_ACTIVATE") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_CURATION_AUTO_ACTIVATE");
      }
    }
    if (c.categories !== undefined) {
      if (!Array.isArray(c.categories)) throw new BrainError("invalid", "curation.categories must be an array.");
      const cleaned = cleanCurationCategories(c.categories);
      const requestedUnique = new Set(c.categories.map((x) => String(x).trim().toLowerCase()));
      if (!cleaned || cleaned.length !== requestedUnique.size) {
        throw new BrainError(
          "invalid",
          `curation.categories may only contain: ${COUNCIL_CURATION_CATEGORIES.join(", ")}.`,
        );
      }
      next.curation.categories = cleaned;
      if (process.env.BRAIN_COUNCIL_CURATION_CATEGORIES !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_CURATION_CATEGORIES");
      }
    }
  }
  if (patch.revision !== undefined) {
    if (!patch.revision || typeof patch.revision !== "object" || Array.isArray(patch.revision)) {
      throw new BrainError("invalid", "revision must be an object.");
    }
    const r = patch.revision;
    if (r.enabled !== undefined) {
      if (typeof r.enabled !== "boolean") throw new BrainError("invalid", "revision.enabled must be true or false.");
      next.revision.enabled = r.enabled;
      if (envBoolean("BRAIN_COUNCIL_REVISION_ENABLED") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_ENABLED");
      }
    }
    if (r.maxRounds !== undefined) {
      next.revision.maxRounds = requireCouncilNumber(r.maxRounds, "revision.maxRounds", 1, 10, true);
      if (process.env.BRAIN_COUNCIL_REVISION_MAX_ROUNDS !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_MAX_ROUNDS");
      }
    }
    if (r.autoSendInShadow !== undefined) {
      if (typeof r.autoSendInShadow !== "boolean") {
        throw new BrainError("invalid", "revision.autoSendInShadow must be true or false.");
      }
      next.revision.autoSendInShadow = r.autoSendInShadow;
      if (envBoolean("BRAIN_COUNCIL_REVISION_AUTO_SEND_IN_SHADOW") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_AUTO_SEND_IN_SHADOW");
      }
    }
    if (r.replyTimeoutMs !== undefined) {
      next.revision.replyTimeoutMs = requireCouncilNumber(
        r.replyTimeoutMs,
        "revision.replyTimeoutMs",
        60_000,
        86_400_000,
        true,
      );
      if (process.env.BRAIN_COUNCIL_REVISION_TIMEOUT_MS !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_TIMEOUT_MS");
      }
    }
    if (r.maxPerHour !== undefined) {
      next.revision.maxPerHour = requireCouncilNumber(r.maxPerHour, "revision.maxPerHour", 1, 100, true);
      if (process.env.BRAIN_COUNCIL_REVISION_MAX_PER_HOUR !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_MAX_PER_HOUR");
      }
    }
    if (r.categories !== undefined) {
      if (!Array.isArray(r.categories)) throw new BrainError("invalid", "revision.categories must be an array.");
      const cleaned = cleanCouncilCategories(r.categories);
      const requestedUnique = new Set(r.categories.map((x) => String(x).trim().toLowerCase()));
      if (!cleaned || cleaned.length !== requestedUnique.size) {
        throw new BrainError(
          "invalid",
          `revision.categories may only contain: ${COUNCIL_AUTO_CATEGORIES.join(", ")}.`,
        );
      }
      next.revision.categories = cleaned;
      if (process.env.BRAIN_COUNCIL_REVISION_CATEGORIES !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_REVISION_CATEGORIES");
      }
    }
    if (r.autoFreshRevision !== undefined) {
      if (typeof r.autoFreshRevision !== "boolean") throw new BrainError("invalid", "revision.autoFreshRevision must be true or false.");
      next.revision.autoFreshRevision = r.autoFreshRevision;
    }
  }
  if (patch.ownerPolish !== undefined) {
    if (!patch.ownerPolish || typeof patch.ownerPolish !== "object" || Array.isArray(patch.ownerPolish)) {
      throw new BrainError("invalid", "ownerPolish must be an object.");
    }
    const op = patch.ownerPolish;
    if (op.enabled !== undefined) {
      if (typeof op.enabled !== "boolean") throw new BrainError("invalid", "ownerPolish.enabled must be true or false.");
      next.ownerPolish.enabled = op.enabled;
      if (envBoolean("BRAIN_COUNCIL_OWNER_POLISH_ENABLED") !== undefined) {
        envOverrides.push("BRAIN_COUNCIL_OWNER_POLISH_ENABLED");
      }
    }
    if (op.editorialOnly !== undefined) {
      if (op.editorialOnly !== true) {
        throw new BrainError("invalid", "ownerPolish.editorialOnly is locked to true.");
      }
      next.ownerPolish.editorialOnly = true;
    }
  }
  if (patch.ownerRouting !== undefined) {
    if (!patch.ownerRouting || typeof patch.ownerRouting !== "object" || Array.isArray(patch.ownerRouting)) {
      throw new BrainError("invalid", "ownerRouting must be an object.");
    }
    const or = patch.ownerRouting;
    if (or.enabled !== undefined) {
      if (typeof or.enabled !== "boolean") throw new BrainError("invalid", "ownerRouting.enabled must be true or false.");
      next.ownerRouting.enabled = or.enabled;
    }
    if (or.notify !== undefined) {
      if (typeof or.notify !== "boolean") throw new BrainError("invalid", "ownerRouting.notify must be true or false.");
      next.ownerRouting.notify = or.notify;
    }
    if (or.rules !== undefined) {
      const rules = cleanOwnerRoutingRules(or.rules);
      if (!rules) throw new BrainError("invalid", "ownerRouting.rules must be an array.");
      next.ownerRouting.rules = rules;
    }
  }
  if (patch.resilience !== undefined) {
    if (!patch.resilience || typeof patch.resilience !== "object" || Array.isArray(patch.resilience)) {
      throw new BrainError("invalid", "resilience must be an object.");
    }
    const rs = patch.resilience;
    if (rs.retryBaseMs !== undefined) next.resilience.retryBaseMs = requireCouncilNumber(rs.retryBaseMs, "resilience.retryBaseMs", 1_000, 3_600_000, true);
    if (rs.retryMaxMs !== undefined) next.resilience.retryMaxMs = requireCouncilNumber(rs.retryMaxMs, "resilience.retryMaxMs", 1_000, 86_400_000, true);
    if (next.resilience.retryMaxMs < next.resilience.retryBaseMs) {
      throw new BrainError("invalid", "resilience.retryMaxMs must be >= resilience.retryBaseMs.");
    }
    if (rs.persistentAlertAfterAttempts !== undefined) {
      next.resilience.persistentAlertAfterAttempts = requireCouncilNumber(rs.persistentAlertAfterAttempts, "resilience.persistentAlertAfterAttempts", 1, 100, true);
    }
    if (rs.circuitFailureThreshold !== undefined) {
      next.resilience.circuitFailureThreshold = requireCouncilNumber(rs.circuitFailureThreshold, "resilience.circuitFailureThreshold", 1, 100, true);
    }
    if (rs.circuitCooldownMs !== undefined) {
      next.resilience.circuitCooldownMs = requireCouncilNumber(rs.circuitCooldownMs, "resilience.circuitCooldownMs", 5_000, 86_400_000, true);
    }
    if (rs.fallbackModels !== undefined) {
      if (!Array.isArray(rs.fallbackModels)) throw new BrainError("invalid", "resilience.fallbackModels must be an array.");
      const cleaned = cleanModelList(rs.fallbackModels);
      if (!cleaned && rs.fallbackModels.length > 0) throw new BrainError("invalid", "resilience.fallbackModels contains an invalid model id.");
      next.resilience.fallbackModels = cleaned ?? [];
    }
  }
  if (patch.reconsideration !== undefined) {
    if (!patch.reconsideration || typeof patch.reconsideration !== "object" || Array.isArray(patch.reconsideration)) {
      throw new BrainError("invalid", "reconsideration must be an object.");
    }
    const rc = patch.reconsideration;
    if (rc.enabled !== undefined) {
      if (typeof rc.enabled !== "boolean") throw new BrainError("invalid", "reconsideration.enabled must be true or false.");
      next.reconsideration.enabled = rc.enabled;
    }
    if (rc.maxReconsiderations !== undefined) {
      next.reconsideration.maxReconsiderations = requireCouncilNumber(rc.maxReconsiderations, "reconsideration.maxReconsiderations", 0, 20, true);
    }
    if (rc.cooldownMs !== undefined) {
      next.reconsideration.cooldownMs = requireCouncilNumber(rc.cooldownMs, "reconsideration.cooldownMs", 0, 30 * 86_400_000, true);
    }
    if (rc.similarityMin !== undefined) {
      next.reconsideration.similarityMin = requireCouncilNumber(rc.similarityMin, "reconsideration.similarityMin", 0, 1);
    }
  }
  if (patch.maxConcurrency !== undefined) {
    next.maxConcurrency = requireCouncilNumber(patch.maxConcurrency, "maxConcurrency", 1, 2, true);
    if (process.env.BRAIN_COUNCIL_MAX_CONCURRENCY !== undefined) envOverrides.push("BRAIN_COUNCIL_MAX_CONCURRENCY");
  }
  if (patch.seatTimeoutMs !== undefined) {
    next.seatTimeoutMs = requireCouncilNumber(patch.seatTimeoutMs, "seatTimeoutMs", 30_000, 600_000, true);
    if (process.env.BRAIN_COUNCIL_SEAT_TIMEOUT_MS !== undefined) envOverrides.push("BRAIN_COUNCIL_SEAT_TIMEOUT_MS");
  }
  if (patch.runTimeoutMs !== undefined) {
    next.runTimeoutMs = requireCouncilNumber(patch.runTimeoutMs, "runTimeoutMs", 60_000, 1_800_000, true);
    if (process.env.BRAIN_COUNCIL_RUN_TIMEOUT_MS !== undefined) envOverrides.push("BRAIN_COUNCIL_RUN_TIMEOUT_MS");
  }
  if (patch.evidenceMaxChars !== undefined) {
    next.evidenceMaxChars = requireCouncilNumber(patch.evidenceMaxChars, "evidenceMaxChars", 2_000, 80_000, true);
    if (process.env.BRAIN_COUNCIL_EVIDENCE_MAX_CHARS !== undefined) envOverrides.push("BRAIN_COUNCIL_EVIDENCE_MAX_CHARS");
  }
  if (patch.sweepMs !== undefined) {
    next.sweepMs = requireCouncilNumber(patch.sweepMs, "sweepMs", 5_000, 600_000, true);
    if (process.env.BRAIN_COUNCIL_SWEEP_MS !== undefined) envOverrides.push("BRAIN_COUNCIL_SWEEP_MS");
  }

  const nextFile: BrainConfigFile = {
    ...configFile,
    council: {
      enabled: next.enabled,
      mode: next.mode,
      seats: { ...next.seats },
      triageEnabled: next.triageEnabled,
      auto: { ...next.auto, categories: [...next.auto.categories], allowedScopes: [...next.auto.allowedScopes] },
      curation: { ...next.curation, categories: [...next.curation.categories] },
      revision: { ...next.revision, categories: [...next.revision.categories] },
      ownerPolish: { ...next.ownerPolish },
      ownerRouting: {
        ...next.ownerRouting,
        rules: next.ownerRouting.rules.map((rule) => ({
          ...rule,
          ...(rule.scopes ? { scopes: [...rule.scopes] } : {}),
          ...(rule.categories ? { categories: [...rule.categories] } : {}),
          ...(rule.sourceSlugs ? { sourceSlugs: [...rule.sourceSlugs] } : {}),
        })),
      },
      resilience: { ...next.resilience, fallbackModels: [...next.resilience.fallbackModels] },
      reconsideration: { ...next.reconsideration },
      maxConcurrency: next.maxConcurrency,
      seatTimeoutMs: next.seatTimeoutMs,
      runTimeoutMs: next.runTimeoutMs,
      evidenceMaxChars: next.evidenceMaxChars,
      sweepMs: next.sweepMs,
    },
  };
  mkdirSync(dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, configPath);
  } catch {
    writeFileSync(configPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
  const effective = resolveCouncilConfig(nextFile);
  return {
    council: effective,
    configPath,
    envOverrides: [...new Set(envOverrides)],
    configChanged: JSON.stringify(effective) !== JSON.stringify(current),
  };
}

export interface TelemetryConfigPatch {
  enabled?: boolean;
  autoSync?: boolean;
  syncOnStartup?: boolean;
  syncIntervalMs?: number;
  idleSyncDelayMs?: number;
  minIdleSyncGapMs?: number;
  sourceId?: string;
  retentionDays?: number;
  judge?: Partial<TelemetryJudgeConfig>;
  missedOpportunity?: Partial<TelemetryMissedOpportunityConfig>;
}

export function updateTelemetryConfig(
  patch: TelemetryConfigPatch,
  configPath = defaultConfigPath(),
): TelemetryConfig & { configPath: string; envOverrides: string[] } {
  const configFile = readConfigFile(configPath);
  const current = resolveTelemetryConfig(configFile);
  const saved = savedObject(configFile.telemetry);
  const savedJudge = savedObject(saved.judge);
  const savedMissed = savedObject(saved.missedOpportunity);
  const envOverrides: string[] = [];
  const next: TelemetryConfig = {
    ...current,
    judge: { ...current.judge, excludeScopes: [...current.judge.excludeScopes] },
    missedOpportunity: { ...current.missedOpportunity },
  };

  const requireBool = (value: unknown, name: string): boolean => {
    if (typeof value !== "boolean") throw new BrainError("invalid", `${name} must be true or false.`);
    return value;
  };
  const requireNum = (value: unknown, name: string, min: number, max: number): number => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new BrainError("invalid", `${name} must be a number between ${min} and ${max}.`);
    }
    return Math.floor(n);
  };

  if (patch.enabled !== undefined) {
    next.enabled = requireBool(patch.enabled, "telemetry.enabled");
    if (process.env.BRAIN_TELEMETRY_ENABLED !== undefined) envOverrides.push("BRAIN_TELEMETRY_ENABLED");
  }
  if (patch.autoSync !== undefined) {
    next.autoSync = requireBool(patch.autoSync, "telemetry.autoSync");
    if (process.env.BRAIN_TELEMETRY_AUTO_SYNC !== undefined) envOverrides.push("BRAIN_TELEMETRY_AUTO_SYNC");
  }
  if (patch.syncOnStartup !== undefined) {
    next.syncOnStartup = requireBool(patch.syncOnStartup, "telemetry.syncOnStartup");
    if (process.env.BRAIN_TELEMETRY_SYNC_ON_STARTUP !== undefined) envOverrides.push("BRAIN_TELEMETRY_SYNC_ON_STARTUP");
  }
  if (patch.syncIntervalMs !== undefined) {
    next.syncIntervalMs = requireNum(patch.syncIntervalMs, "telemetry.syncIntervalMs", 60_000, 86_400_000);
    if (process.env.BRAIN_TELEMETRY_SYNC_INTERVAL_MS !== undefined) envOverrides.push("BRAIN_TELEMETRY_SYNC_INTERVAL_MS");
  }
  if (patch.idleSyncDelayMs !== undefined) {
    next.idleSyncDelayMs = requireNum(patch.idleSyncDelayMs, "telemetry.idleSyncDelayMs", 0, 600_000);
    if (process.env.BRAIN_TELEMETRY_IDLE_SYNC_DELAY_MS !== undefined) envOverrides.push("BRAIN_TELEMETRY_IDLE_SYNC_DELAY_MS");
  }
  if (patch.minIdleSyncGapMs !== undefined) {
    next.minIdleSyncGapMs = requireNum(patch.minIdleSyncGapMs, "telemetry.minIdleSyncGapMs", 0, 86_400_000);
    if (process.env.BRAIN_TELEMETRY_MIN_IDLE_GAP_MS !== undefined) envOverrides.push("BRAIN_TELEMETRY_MIN_IDLE_GAP_MS");
  }
  if (patch.sourceId !== undefined) {
    const value = String(patch.sourceId ?? "").trim();
    if (value && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)) {
      throw new BrainError("invalid", "telemetry.sourceId may only contain letters, digits, dot, underscore and hyphen (max 100).");
    }
    next.sourceId = value;
    if (process.env.BRAIN_TELEMETRY_SOURCE_ID !== undefined) envOverrides.push("BRAIN_TELEMETRY_SOURCE_ID");
  }
  if (patch.retentionDays !== undefined) {
    next.retentionDays = requireNum(patch.retentionDays, "telemetry.retentionDays", 0, 36_500);
    if (process.env.BRAIN_TELEMETRY_RETENTION_DAYS !== undefined) envOverrides.push("BRAIN_TELEMETRY_RETENTION_DAYS");
  }
  if (patch.judge !== undefined) {
    if (!patch.judge || typeof patch.judge !== "object" || Array.isArray(patch.judge)) {
      throw new BrainError("invalid", "telemetry.judge must be an object.");
    }
    const j = patch.judge;
    if (j.enabled !== undefined) {
      next.judge.enabled = requireBool(j.enabled, "telemetry.judge.enabled");
      if (process.env.BRAIN_INSIGHT_JUDGE_ENABLED !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_ENABLED");
    }
    if (j.model !== undefined) {
      const model = String(j.model ?? "").trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:#[A-Za-z0-9._-]+)?$/.test(model)) {
        throw new BrainError("invalid", "telemetry.judge.model must be a provider/model id (optionally #variant).");
      }
      next.judge.model = model;
      if (process.env.BRAIN_INSIGHT_JUDGE_MODEL !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_MODEL");
    }
    if (j.agent !== undefined) {
      const agent = String(j.agent ?? "").trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(agent)) {
        throw new BrainError("invalid", "telemetry.judge.agent must be a valid agent id.");
      }
      next.judge.agent = agent;
      if (process.env.BRAIN_INSIGHT_JUDGE_AGENT !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_AGENT");
    }
    if (j.mode !== undefined) {
      if (j.mode !== "all" && j.mode !== "ambiguous") {
        throw new BrainError("invalid", 'telemetry.judge.mode must be "all" or "ambiguous".');
      }
      next.judge.mode = j.mode;
      if (process.env.BRAIN_INSIGHT_JUDGE_MODE !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_MODE");
    }
    if (j.timeoutMs !== undefined) {
      next.judge.timeoutMs = requireNum(j.timeoutMs, "telemetry.judge.timeoutMs", 5_000, 300_000);
      if (process.env.BRAIN_INSIGHT_JUDGE_TIMEOUT_MS !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_TIMEOUT_MS");
    }
    if (j.maxCallsPerDay !== undefined) {
      next.judge.maxCallsPerDay = requireNum(j.maxCallsPerDay, "telemetry.judge.maxCallsPerDay", 0, 100_000);
      if (process.env.BRAIN_INSIGHT_JUDGE_MAX_CALLS_PER_DAY !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_MAX_CALLS_PER_DAY");
    }
    if (j.maxSensitivity !== undefined) {
      next.judge.maxSensitivity = requireNum(j.maxSensitivity, "telemetry.judge.maxSensitivity", 1, 4);
      if (process.env.BRAIN_INSIGHT_JUDGE_MAX_SENSITIVITY !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_MAX_SENSITIVITY");
    }
    if (j.excludeScopes !== undefined) {
      if (!Array.isArray(j.excludeScopes)) {
        throw new BrainError("invalid", "telemetry.judge.excludeScopes must be an array of scope slugs.");
      }
      next.judge.excludeScopes = cleanScopeList(j.excludeScopes);
      if (process.env.BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES !== undefined) envOverrides.push("BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES");
    }
  }

  if (patch.missedOpportunity !== undefined) {
    if (!patch.missedOpportunity || typeof patch.missedOpportunity !== "object" || Array.isArray(patch.missedOpportunity)) {
      throw new BrainError("invalid", "telemetry.missedOpportunity must be an object.");
    }
    const m = patch.missedOpportunity;
    if (m.semantic !== undefined) {
      next.missedOpportunity.semantic = requireBool(m.semantic, "telemetry.missedOpportunity.semantic");
      if (process.env.BRAIN_INSIGHTS_MISSED_SEMANTIC !== undefined) envOverrides.push("BRAIN_INSIGHTS_MISSED_SEMANTIC");
    }
    if (m.minSimilarity !== undefined) {
      const min = Number(m.minSimilarity);
      if (!Number.isFinite(min) || min < 0.3 || min > 0.95) {
        throw new BrainError("invalid", "telemetry.missedOpportunity.minSimilarity must be a number between 0.3 and 0.95.");
      }
      next.missedOpportunity.minSimilarity = min;
      if (process.env.BRAIN_INSIGHTS_MISSED_MIN_SIMILARITY !== undefined) envOverrides.push("BRAIN_INSIGHTS_MISSED_MIN_SIMILARITY");
    }
  }

  const nextMissed = {
    ...savedMissed,
    semantic: next.missedOpportunity.semantic,
    minSimilarity: next.missedOpportunity.minSimilarity,
  };
  const nextJudge = {
    ...savedJudge,
    enabled: next.judge.enabled,
    model: next.judge.model,
    agent: next.judge.agent,
    mode: next.judge.mode,
    timeoutMs: next.judge.timeoutMs,
    maxCallsPerDay: next.judge.maxCallsPerDay,
    maxSensitivity: next.judge.maxSensitivity,
    excludeScopes: [...next.judge.excludeScopes],
  };
  const nextFile: BrainConfigFile = {
    ...configFile,
    telemetry: {
      ...saved,
      enabled: next.enabled,
      autoSync: next.autoSync,
      syncOnStartup: next.syncOnStartup,
      syncIntervalMs: next.syncIntervalMs,
      idleSyncDelayMs: next.idleSyncDelayMs,
      minIdleSyncGapMs: next.minIdleSyncGapMs,
      sourceId: next.sourceId,
      retentionDays: next.retentionDays,
      judge: nextJudge,
      missedOpportunity: nextMissed,
    },
  };
  mkdirSync(dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, configPath);
  } catch {
    writeFileSync(configPath, `${JSON.stringify(nextFile, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      unlinkSync(tempPath);
    } catch {
      // ignore
    }
  }
  const effective = resolveTelemetryConfig(nextFile);
  return { ...effective, configPath, envOverrides: [...new Set(envOverrides)] };
}

