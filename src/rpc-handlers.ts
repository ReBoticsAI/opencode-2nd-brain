// Owner-level RPC handlers for the Second Brain server plugin.
//
// Every handler is guarded: expected BrainError failures are returned as
// declared RPC errors with safe messages, while unexpected errors are logged in
// sanitized form and mapped to the generic "failed" error. No raw database
// errors or connection strings are sent to the client.

import type { Pool } from "pg";
import { getPool, withTransaction, type Queryable } from "./core/db.ts";
import { BrainError } from "./core/errors.ts";
import {
  loadConfig,
  updateCouncilConfig,
  updateDreamsConfig,
  updateModelsConfig,
  type CouncilConfigPatch,
  type DreamsConfigPatch,
  type ModelsConfigPatch,
} from "./core/config.ts";
import { schemaVersion } from "./core/migrate.ts";
import { applyUpdate, checkForUpdate, type UpdateApplyOptions, type UpdateCheckOptions } from "./core/update.ts";
import {
  cancelDream,
  enqueueDream,
  getDreamsStatus,
  listDreamRuns,
  runDreamsNow,
  runQueuedDreamById,
  sweepDreams,
  type DreamTrigger,
  type RunDreamsOptions,
} from "./core/dreams.ts";
import {
  dismissNotification,
  getNotificationCounts,
  getNotificationsView,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationCounts,
} from "./core/notifications.ts";
import {
  addOntologyLink,
  describeOntologyObject,
  getOntologyCompileRun,
  getOntologyEntityDetail,
  getOntologyOverview,
  getOntologyTermDetail,
  listOntologyCompileRuns,
  listOntologyEntities,
  listOntologyJoins,
  listOntologyLinks,
  listOntologyQueries,
  listOntologySources,
  listOntologySqlAttributes,
  listOntologyTerms,
  removeOntologyLink,
  reviewOntologyJoin,
  reviewOntologySqlAttribute,
  reviewOntologyTerm,
  saveOntologyJoin,
  saveOntologySqlAttribute,
  saveOntologyTerm,
  searchOntology,
  testOntologySource,
  updateOntologySource,
} from "./core/ontology.ts";
import {
  compileOntologySource,
  introspectOntologySource,
  profileOntologySource,
} from "./core/ontology-catalog.ts";
import { sweepOntologySchedule } from "./core/ontology-schedule.ts";
import { loadOntologyConfig } from "./core/ontology.ts";
import { runOntologyQuery } from "./core/ontology-sql.ts";
import {
  getOwnerPolishRequest,
  listOwnerPolishRequests,
} from "./core/owner-polish.ts";
import { embedTexts } from "./core/embed.ts";
import { testDecisionProvider } from "./core/decisions.ts";
import { getModelsStatus, reembedAllModelEmbeddings } from "./core/models.ts";
import {
  cancelCouncilRun,
  councilConfigInfo,
  curateCouncilRun,
  getCouncilRunDetail,
  getCouncilStatus,
  listCouncilRuns,
  resetCouncilCircuit,
  restoreCouncilRun,
  retryCouncilRun,
  retryDeferredCouncilRuns,
  runCouncilTargetNow,
  sweepCouncilReconsiderations,
} from "./core/council.ts";
import { buildCouncilPolicySnapshot, councilPolicyVersion } from "./core/council-policy.ts";
import { getCouncilCalibration } from "./core/council-feedback.ts";
import { recordCouncilDecisionEvent } from "./core/council-feedback.ts";
import {
  cancelActiveRevisionRequestsForTarget,
  cancelRevisionRequest,
  getRevisionShow,
  listRevisionRequests,
  requestFreshRevisionForTarget,
  requestRevisionForCompletedRun,
  type RevisionTargetKind,
} from "./core/council-revisions.ts";
import { queryModelCalls } from "./core/model-calls.ts";
import { embeddingOverrideConfig, sanitizeProviderError } from "./core/model-providers.ts";
import {
  ALL_GRAPH_EDGE_TYPES,
  MEMORY_EDGE_TYPES,
  ONTOLOGY_EDGE_TYPES,
} from "./core/graph-types.ts";
import {
  exploreOntologyForTargets,
  exploreOntologyFromNode,
  resolveOntologyGraphSeed,
} from "./core/ontology-graph.ts";
import {
  EDGE_TYPES,
  ITEM_KINDS,
  approvePageDraft,
  approvePendingEpisode,
  approvePendingItem,
  editPageDraft,
  getPageDraftById,
  getPendingPageDraftForPage,
  listPendingEpisodes,
  listPendingPageDrafts,
  rejectPageDraft,
  resolveCouncilSummaryDecision,
  getBrainObject,
  getStats,
  graphExplore,
  graphFindPath,
  listPendingReview,
  recordAudit,
  rejectPendingEpisode,
  rejectPendingItem,
  rememberItem,
  retractItem,
  reviseItem,
  savePage,
  saveSource,
  setVerified,
  type Item,
  type ItemKind,
  type Page,
  type PageDraft,
  type Source,
} from "./core/memory.ts";
import {
  findScope,
  listScopes,
  loadAccess,
  OWNER_AGENT_ID,
  requireScope,
  type Access,
} from "./core/policy.ts";
import { getTelemetrySummary, listTelemetrySources, syncTelemetry } from "./core/telemetry.ts";
import { getMemoryImpact, getSessionMemoryHelp, recordInsightFeedback } from "./core/insights.ts";
import { chunkText, normalizeAliases, redactSecrets } from "./core/text.ts";
import { BrainRpc } from "./rpc.ts";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";

const BRAIN_VERSION = "0.2.13";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALL_TOKENS = new Set(["all", "any", "*"]);

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function toIsoRequired(value: unknown): string {
  return toIso(value) ?? new Date(0).toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAllToken(value: string): boolean {
  return ALL_TOKENS.has(value.trim().toLowerCase());
}

/** First non-empty string among the supplied candidates (used for tolerant aliases). */
function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BrainError("invalid", `${name} is required.`);
  }
  return value.trim();
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BrainError("invalid", `${name} must be a string.`);
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** Validates an optional string content field; empty strings are preserved. */
function contentString(value: unknown, name: string): string {
  if (typeof value !== "string") throw new BrainError("invalid", `${name} must be a string.`);
  return value;
}

function optionalContent(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return contentString(value, name);
}

function nullableString(value: unknown, name: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new BrainError("invalid", `${name} must be a string or null.`);
  return value;
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off"].includes(normalized)) return false;
  }
  throw new BrainError("invalid", `${name} must be true or false.`);
}

function intOption(value: unknown, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new BrainError("invalid", `${name} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

function optionalIntOption(
  value: unknown,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return intOption(value, name, min, min, max);
}

function clampIntOption(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new BrainError("invalid", `${name} must be an integer.`);
  return Math.min(Math.max(Math.round(number), min), max);
}

function offsetOption(value: unknown, fallback = 0): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(number) || number < 0) {
    throw new BrainError("invalid", "offset must be a non-negative integer.");
  }
  return number;
}

function textList(...values: unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry === undefined || entry === null) continue;
        if (typeof entry !== "string") {
          throw new BrainError("invalid", "Filter values must be strings.");
        }
        const trimmed = entry.trim();
        if (trimmed) out.push(trimmed);
      }
    } else if (typeof value === "string") {
      for (const part of value.split(",")) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
    } else {
      throw new BrainError("invalid", "Filter values must be strings.");
    }
  }
  return Array.from(new Set(out));
}

/** Filter list that ignores "all" / "any" / "*" sentinel values. */
function filterList(...values: unknown[]): string[] {
  return textList(...values).filter((value) => !isAllToken(value));
}

function stringArrayValue(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new BrainError("invalid", `${name} must be an array of strings.`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new BrainError("invalid", `${name} must be an array of strings.`);
    out.push(entry);
  }
  return out;
}

function optionalObject(value: unknown, name: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) throw new BrainError("invalid", `${name} must be an object.`);
  return value;
}

function validateSensitivity(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 4) {
    throw new BrainError("invalid", "Sensitivity must be an integer between 1 and 4.");
  }
  return value;
}

function validateConfidence(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new BrainError("invalid", "Confidence must be between 0 and 1.");
  }
  return value;
}

function validateImportance(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new BrainError("invalid", "Importance must be an integer between 1 and 5.");
  }
  return value;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function normalizeEdgeTypeList(...values: unknown[]): string[] | undefined {
  return normalizeEdgeTypeListWith(EDGE_TYPES, ...values);
}

function normalizeEdgeTypeListWith(
  allowed: readonly string[],
  ...values: unknown[]
): string[] | undefined {
  const raw = filterList(...values);
  if (raw.length === 0) return undefined;
  const invalid = raw.filter((value) => !allowed.includes(value));
  if (invalid.length > 0) {
    throw new BrainError(
      "invalid",
      `Unknown edge type(s): ${invalid.join(", ")}. Allowed: ${allowed.join(", ")}.`,
    );
  }
  return raw;
}

function parseReviewKind(value: unknown): "item" | "episode" | "page" {
  if (value === "item" || value === "episode" || value === "page") return value;
  if (value === "wiki_page" || value === "page_draft") return "page";
  throw new BrainError("invalid", "kind must be 'item', 'episode', or 'page'.");
}

function parseOptionalReviewKind(value: unknown): "item" | "episode" | "page" {
  if (value === undefined || value === null || value === "") return "item";
  return parseReviewKind(value);
}

// ---------------------------------------------------------------------------
// Error guard (sanitized, declared-error returns)
// ---------------------------------------------------------------------------

type RpcErrorType = "invalid" | "not_found" | "forbidden" | "conflict" | "failed";

function safeLogText(raw: string): string {
  return redactSecrets(raw)
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "postgresql://[REDACTED]")
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key)\b(\s*[:=]\s*)\S+/gi, "$1$2[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function logRpcFailure(code: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[brain] rpc ${code} error: ${safeLogText(message)}`);
}

function errorTypeFor(code: string): RpcErrorType {
  switch (code) {
    case "invalid":
      return "invalid";
    case "not_found":
      return "not_found";
    case "forbidden":
      return "forbidden";
    case "conflict":
      return "conflict";
    default:
      return "failed";
  }
}

function safeMessageFor(type: RpcErrorType, error: BrainError | null): string {
  switch (type) {
    case "not_found":
      return "Not found.";
    case "forbidden":
      return "Not permitted.";
    case "invalid":
      return redactSecrets(error?.message || "Invalid request.");
    case "conflict":
      return redactSecrets(error?.message || "Conflict.");
    default:
      return "Second Brain operation failed.";
  }
}

/**
 * Normalize a handler result to plain JSON values. The RPC runtime validates
 * outputs as JSON, so pg Date instances, undefined properties, NaN/Infinity and
 * BigInt values must not leak through.
 */
function toJsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  return JSON.parse(
    JSON.stringify(value, (_key, entry) => (typeof entry === "bigint" ? Number(entry) : entry)),
  );
}

async function guard<T>(context: any, fn: () => Promise<T>): Promise<unknown> {
  try {
    const result = await fn();
    return toJsonValue(result);
  } catch (error) {
    if (error instanceof BrainError) {
      const type = errorTypeFor(error.code);
      if (type === "failed") logRpcFailure(error.code, error);
      const message = safeMessageFor(type, error);
      return context.error(type, message, { code: type, message });
    }
    logRpcFailure("failed", error);
    const message = safeMessageFor("failed", null);
    return context.error("failed", message, { code: "failed", message });
  }
}

// ---------------------------------------------------------------------------
// Row mappers + SQL fragments
// ---------------------------------------------------------------------------

const ITEM_COLUMNS = `i.id, i.kind, i.scope_id, s.slug AS scope_slug, i.title, i.body, i.summary,
  i.attributes, i.sensitivity, i.status, i.confidence, i.importance,
  i.valid_from, i.valid_to, i.recorded_at, i.updated_at, i.last_verified_at,
  i.created_by, i.superseded_by, i.metadata, i.aliases, i.verified, i.verified_by, i.verification_tags`;
const ITEM_FROM = `FROM items i JOIN scopes s ON s.id = i.scope_id`;

const PAGE_COLUMNS = `p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
  p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases,
  p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by`;
const PAGE_FROM = `FROM pages p JOIN scopes s ON s.id = p.scope_id`;

const SOURCE_COLUMNS = `so.id, so.kind, so.uri, so.title, so.content_hash, so.scope_id,
  s.slug AS scope_slug, so.sensitivity, so.retrieved_at, so.metadata`;
const SOURCE_FROM = `FROM sources so JOIN scopes s ON s.id = so.scope_id`;

const EPISODE_COLUMNS = `e.id, e.session_id, e.agent_id, e.directory, e.title, e.summary,
  e.scope_id, s.slug AS scope_slug, e.sensitivity, e.status, e.started_at, e.ended_at,
  e.metadata, e.created_at, e.verification_tags,
  (SELECT count(*)::int FROM chunks c WHERE c.owner_type = 'episode' AND c.owner_id = e.id) AS chunks`;
const EPISODE_FROM = `FROM episodes e JOIN scopes s ON s.id = e.scope_id`;

const GRANT_COLUMNS = `g.agent_id, g.scope_id, s.slug AS scope_slug, g.can_read, g.can_write,
  g.require_review, g.max_sensitivity, g.updated_at`;
const GRANT_FROM = `FROM grants g JOIN scopes s ON s.id = g.scope_id`;

interface EpisodeView {
  id: string;
  sessionId: string | null;
  agentId: string | null;
  directory: string | null;
  title: string;
  summary: string;
  body: string;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  status: string;
  startedAt: string | null;
  endedAt: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  chunks: number;
  verificationTags: string[];
}

interface ItemRevisionView {
  version: number;
  snapshot: unknown;
  changedBy: string;
  changeReason: string;
  createdAt: string;
  title: string;
  status: string;
  verified: boolean;
}

interface ItemDetail {
  item: Item;
  edges: unknown[];
  revisions: ItemRevisionView[];
  supersedes: Item | null;
  old: Item | null;
  ontologyLinks: unknown[];
  ontologyGraph: unknown;
  polish: unknown | null;
}

interface ReviewCounts {
  items: number;
  episodes: number;
  pages: number;
  total: number;
}

interface GrantView {
  agentId: string;
  scopeId: string;
  scopeSlug: string;
  canRead: boolean;
  canWrite: boolean;
  requireReview: boolean;
  maxSensitivity: number;
  updatedAt: string;
}

function mapItemRow(row: any): Item {
  return {
    id: row.id,
    kind: String(row.kind) as ItemKind,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    title: row.title,
    body: row.body ?? "",
    summary: row.summary ?? "",
    attributes: isPlainObject(row.attributes) ? row.attributes : {},
    sensitivity: Number(row.sensitivity),
    status: row.status,
    confidence: Number(row.confidence),
    importance: Number(row.importance),
    validFrom: toIso(row.valid_from),
    validTo: toIso(row.valid_to),
    recordedAt: toIsoRequired(row.recorded_at),
    updatedAt: toIsoRequired(row.updated_at),
    lastVerifiedAt: toIso(row.last_verified_at),
    createdBy: row.created_by,
    supersededBy: row.superseded_by ?? null,
    metadata: isPlainObject(row.metadata) ? row.metadata : {},
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    verified: Boolean(row.verified),
    verifiedBy: row.verified_by ?? null,
    verificationTags: Array.isArray(row.verification_tags)
      ? row.verification_tags.map(String)
      : row.verified
        ? ["owner_verified"]
        : [],
  };
}

function mapPageRow(row: any): Page {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    body: row.body ?? "",
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    status: row.status,
    version: Number(row.version),
    compiledFrom: row.compiled_from ?? [],
    createdAt: toIsoRequired(row.created_at),
    updatedAt: toIsoRequired(row.updated_at),
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    verified: Boolean(row.verified),
    verifiedBy: row.verified_by ?? null,
    verifiedAt: toIso(row.verified_at),
    verificationTags: Array.isArray(row.verification_tags)
      ? row.verification_tags.map(String)
      : row.verified
        ? ["owner_verified"]
        : [],
    metadata: isPlainObject(row.metadata) ? row.metadata : {},
    createdBy: String(row.created_by ?? "owner"),
  };
}

function mapSourceRow(row: any): Source {
  return {
    id: row.id,
    kind: row.kind,
    uri: row.uri ?? null,
    title: row.title,
    contentHash: row.content_hash ?? null,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    retrievedAt: toIsoRequired(row.retrieved_at),
    metadata: isPlainObject(row.metadata) ? row.metadata : {},
  };
}

function mapEpisodeRow(row: any): EpisodeView {
  const summary = row.summary ?? "";
  return {
    id: row.id,
    sessionId: row.session_id ?? null,
    agentId: row.agent_id ?? null,
    directory: row.directory ?? null,
    title: row.title,
    summary,
    body: summary,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    status: row.status,
    startedAt: toIso(row.started_at),
    endedAt: toIsoRequired(row.ended_at),
    metadata: isPlainObject(row.metadata) ? row.metadata : {},
    createdAt: toIsoRequired(row.created_at),
    chunks: Number(row.chunks ?? 0),
    verificationTags: Array.isArray(row.verification_tags) ? row.verification_tags.map(String) : [],
  };
}

function mapGrantRow(row: any): GrantView & {
  agent: string;
  scope: string;
  read: boolean;
  write: boolean;
} {
  const agentId = row.agent_id;
  const scopeSlug = row.scope_slug;
  const canRead = Boolean(row.can_read);
  const canWrite = Boolean(row.can_write);
  return {
    agentId,
    agent: agentId,
    scopeId: row.scope_id,
    scopeSlug,
    scope: scopeSlug,
    canRead,
    read: canRead,
    canWrite,
    write: canWrite,
    requireReview: Boolean(row.require_review),
    maxSensitivity: Number(row.max_sensitivity),
    updatedAt: toIsoRequired(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

async function listItemRevisions(pool: Pool, itemId: string): Promise<ItemRevisionView[]> {
  const result = await pool.query(
    `SELECT version, snapshot, changed_by, change_reason, created_at
       FROM item_revisions
      WHERE item_id = $1
      ORDER BY version DESC`,
    [itemId],
  );
  return result.rows.map((row: any) => {
    const snapshot = isPlainObject(row.snapshot) ? row.snapshot : {};
    return {
      version: Number(row.version),
      snapshot: row.snapshot ?? {},
      changedBy: row.changed_by,
      changeReason: row.change_reason ?? "",
      createdAt: toIsoRequired(row.created_at),
      title: typeof snapshot.title === "string" ? snapshot.title : "",
      status: typeof snapshot.status === "string" ? snapshot.status : "",
      verified: Boolean(snapshot.verified),
    };
  });
}

async function fetchItemById(pool: Pool, id: string): Promise<Item | null> {
  if (!UUID_RE.test(id)) return null;
  const result = await pool.query(`SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE i.id = $1`, [id]);
  return result.rows[0] ? mapItemRow(result.rows[0]) : null;
}

async function getItemDetail(pool: Pool, owner: Access, key: string): Promise<ItemDetail> {
  const object = await getBrainObject(pool, owner, key);
  if (object.type !== "item") throw new BrainError("not_found", "Not found.");
  const revisions = await listItemRevisions(pool, object.item.id);
  const supersedesId =
    typeof object.item.metadata?.supersedesId === "string"
      ? (object.item.metadata.supersedesId as string)
      : null;
  const supersedes = supersedesId ? await fetchItemById(pool, supersedesId) : null;
  const [polish, ontologyGraph] = await Promise.all([
    listOwnerPolishRequests(pool, {
      targetKind: "item",
      targetId: object.item.id,
      limit: 1,
    }).catch(() => []),
    exploreOntologyForTargets(
      pool,
      owner,
      [{ targetKind: "item", targetId: object.item.id }],
      { maxDepth: 2, maxRows: 80, maxOntologyNodes: 16, maxMemoryNodes: 10 },
    ).catch(() => ({ nodes: [], items: [], pages: [] })),
  ]);
  return {
    item: object.item,
    edges: object.edges,
    revisions,
    supersedes,
    old: supersedes,
    ontologyLinks: object.ontologyLinks ?? [],
    ontologyGraph,
    polish: polish[0] ?? null,
  };
}

/** Latest active/pending episode for the same OpenCode session other than the given episode. */
async function findOldEpisodeFor(pool: Pool, episode: EpisodeView): Promise<EpisodeView | null> {
  if (!episode.sessionId) return null;
  const result = await pool.query(
    `SELECT ${EPISODE_COLUMNS} ${EPISODE_FROM}
      WHERE e.session_id = $1 AND e.id <> $2 AND e.status IN ('active', 'pending_review')
      ORDER BY (e.status = 'active') DESC, e.ended_at DESC, e.created_at DESC
      LIMIT 1`,
    [episode.sessionId, episode.id],
  );
  return result.rows[0] ? mapEpisodeRow(result.rows[0]) : null;
}

async function fetchEpisodeView(pool: Pool, id: string): Promise<EpisodeView | null> {
  if (!UUID_RE.test(id)) return null;
  const result = await pool.query(`SELECT ${EPISODE_COLUMNS} ${EPISODE_FROM} WHERE e.id = $1`, [id]);
  return result.rows[0] ? mapEpisodeRow(result.rows[0]) : null;
}

/**
 * Replace an episode's chunks. Used when a pending handoff draft is revised
 * in place (approvePendingEpisode does not rebuild missing chunks) and as a
 * safeguard after approval.
 */
async function replaceEpisodeChunks(
  db: Queryable,
  episode: { id: string; scopeId: string; sensitivity: number },
  title: string,
  summary: string,
  metadata: Record<string, unknown>,
): Promise<number> {
  await db.query("DELETE FROM chunks WHERE owner_type = 'episode' AND owner_id = $1", [episode.id]);
  const parts = chunkText(summary || title, 1200);
  for (let ordinal = 0; ordinal < parts.length; ordinal++) {
    await db.query(
      `INSERT INTO chunks (owner_type, owner_id, scope_id, sensitivity, ordinal, title, text, metadata)
       VALUES ('episode', $1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        episode.id,
        episode.scopeId,
        episode.sensitivity,
        ordinal,
        title,
        parts[ordinal],
        JSON.stringify(metadata),
      ],
    );
  }
  return parts.length;
}

async function listPendingEpisodeViews(pool: Pool, scope?: string): Promise<EpisodeView[]> {
  const params: unknown[] = [];
  let where = `WHERE e.status = 'pending_review'`;
  if (scope) {
    params.push(scope);
    where += ` AND s.slug = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT ${EPISODE_COLUMNS} ${EPISODE_FROM} ${where} ORDER BY e.ended_at ASC, e.id ASC`,
    params,
  );
  return result.rows.map(mapEpisodeRow);
}

async function getReviewCounts(pool: Pool): Promise<ReviewCounts> {
  const result = await pool.query<{ items: number; episodes: number; pages: number }>(
    `SELECT
       (SELECT count(*)::int FROM items WHERE status = 'pending_review') AS items,
       (SELECT count(*)::int FROM episodes WHERE status = 'pending_review') AS episodes,
       (SELECT count(*)::int FROM page_drafts WHERE status = 'pending_review') AS pages`,
  );
  const items = Number(result.rows[0]?.items ?? 0);
  const episodes = Number(result.rows[0]?.episodes ?? 0);
  const pages = Number(result.rows[0]?.pages ?? 0);
  return { items, episodes, pages, total: items + episodes + pages };
}

async function getReviewMeta(
  pool: Pool,
): Promise<{ counts: ReviewCounts; notifications: NotificationCounts }> {
  const [counts, notifications] = await Promise.all([
    getReviewCounts(pool),
    getNotificationCounts(pool),
  ]);
  return { counts, notifications };
}

async function markReviewNotificationsRead(
  pool: Pool,
  kind: "item" | "episode" | "page",
  id: string,
): Promise<number> {
  const result =
    kind === "item"
      ? await pool.query(
          `UPDATE brain_notifications
              SET read_at = coalesce(read_at, now())
            WHERE read_at IS NULL AND dismissed_at IS NULL
              AND (
                payload->'itemIds' @> jsonb_build_array($1::text)
                OR deep_link->>'itemId' = $1::text
              )`,
          [id],
        )
      : kind === "episode"
        ? await pool.query(
            `UPDATE brain_notifications
                SET read_at = coalesce(read_at, now())
              WHERE read_at IS NULL AND dismissed_at IS NULL
                AND (
                  payload->>'episodeId' = $1::text
                  OR deep_link->>'episodeId' = $1::text
                )`,
            [id],
          )
        : await pool.query(
            `UPDATE brain_notifications
                SET read_at = coalesce(read_at, now())
              WHERE read_at IS NULL AND dismissed_at IS NULL
                AND (
                  payload->>'pageDraftId' = $1::text
                  OR deep_link->>'pageDraftId' = $1::text
                )`,
            [id],
          );
  return result.rowCount ?? 0;
}

async function listItems(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  const q = firstText(input.q, input.query, input.search);
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    const p = `$${params.length}`;
    where.push(
      `(i.title ILIKE ${p} ESCAPE '\\' OR i.body ILIKE ${p} ESCAPE '\\' OR i.summary ILIKE ${p} ESCAPE '\\' OR i.metadata::text ILIKE ${p} ESCAPE '\\' OR array_to_string(i.aliases, ' ') ILIKE ${p} ESCAPE '\\')`,
    );
  }
  const scopes = filterList(input.scope, input.scopes, input.scopeSlug);
  if (scopes.length > 0) {
    params.push(scopes);
    where.push(`s.slug = ANY($${params.length}::text[])`);
  }
  const kinds = filterList(input.kind, input.kinds);
  if (kinds.length > 0) {
    params.push(kinds);
    where.push(`i.kind = ANY($${params.length}::text[])`);
  }
  const status = firstText(input.status);
  if (status && !isAllToken(status)) {
    params.push(status);
    where.push(`i.status = $${params.length}`);
  }
  const verified = optionalBoolean(input.verified, "verified");
  if (verified !== undefined) {
    params.push(verified);
    where.push(`i.verified = $${params.length}`);
  }
  if (input.sensitivity !== undefined && input.sensitivity !== null && input.sensitivity !== "") {
    params.push(validateSensitivity(input.sensitivity));
    where.push(`i.sensitivity = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count ${ITEM_FROM} ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT ${ITEM_COLUMNS} ${ITEM_FROM} ${whereSql}
      ORDER BY (i.status = 'active') DESC, i.updated_at DESC, i.id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  return {
    items: rows.rows.map(mapItemRow),
    total: Number(countResult.rows[0]?.count ?? 0),
    limit,
    offset,
  };
}

async function listPages(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  const q = firstText(input.q, input.query, input.search);
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    const p = `$${params.length}`;
    where.push(
      `(p.title ILIKE ${p} ESCAPE '\\' OR p.body ILIKE ${p} ESCAPE '\\' OR p.slug ILIKE ${p} ESCAPE '\\' OR p.compiled_from::text ILIKE ${p} ESCAPE '\\' OR array_to_string(p.aliases, ' ') ILIKE ${p} ESCAPE '\\')`,
    );
  }
  const scopes = filterList(input.scope, input.scopes, input.scopeSlug);
  if (scopes.length > 0) {
    params.push(scopes);
    where.push(`s.slug = ANY($${params.length}::text[])`);
  }
  const status = firstText(input.status);
  if (status && !isAllToken(status)) {
    params.push(status);
    where.push(`p.status = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count ${PAGE_FROM} ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT ${PAGE_COLUMNS} ${PAGE_FROM} ${whereSql}
      ORDER BY p.updated_at DESC, p.id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  return {
    pages: rows.rows.map(mapPageRow),
    total: Number(countResult.rows[0]?.count ?? 0),
    limit,
    offset,
  };
}

async function listSources(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  const q = firstText(input.q, input.query, input.search);
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    const p = `$${params.length}`;
    where.push(
      `(so.title ILIKE ${p} ESCAPE '\\' OR coalesce(so.uri, '') ILIKE ${p} ESCAPE '\\' OR so.metadata::text ILIKE ${p} ESCAPE '\\')`,
    );
  }
  const scopes = filterList(input.scope, input.scopes, input.scopeSlug);
  if (scopes.length > 0) {
    params.push(scopes);
    where.push(`s.slug = ANY($${params.length}::text[])`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count ${SOURCE_FROM} ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT ${SOURCE_COLUMNS} ${SOURCE_FROM} ${whereSql}
      ORDER BY so.retrieved_at DESC, so.created_at DESC, so.id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  return {
    sources: rows.rows.map(mapSourceRow),
    total: Number(countResult.rows[0]?.count ?? 0),
    limit,
    offset,
  };
}

async function listEpisodes(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  const q = firstText(input.q, input.query, input.search);
  if (q) {
    params.push(`%${escapeLike(q)}%`);
    const p = `$${params.length}`;
    where.push(`(e.title ILIKE ${p} ESCAPE '\\' OR e.summary ILIKE ${p} ESCAPE '\\')`);
  }
  const scopes = filterList(input.scope, input.scopes, input.scopeSlug);
  if (scopes.length > 0) {
    params.push(scopes);
    where.push(`s.slug = ANY($${params.length}::text[])`);
  }
  const status = firstText(input.status);
  if (status && !isAllToken(status)) {
    params.push(status);
    where.push(`e.status = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count ${EPISODE_FROM} ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT ${EPISODE_COLUMNS} ${EPISODE_FROM} ${whereSql}
      ORDER BY e.ended_at DESC, e.created_at DESC, e.id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  return {
    episodes: rows.rows.map(mapEpisodeRow),
    total: Number(countResult.rows[0]?.count ?? 0),
    limit,
    offset,
  };
}

async function listAudit(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  const agent = firstText(input.agentId, input.agent);
  if (agent && !isAllToken(agent)) {
    params.push(agent);
    where.push(`agent_id = $${params.length}`);
  }
  const action = firstText(input.action);
  if (action && !isAllToken(action)) {
    params.push(action);
    where.push(`action = $${params.length}`);
  }
  const allowed = optionalBoolean(input.allowed, "allowed");
  if (allowed !== undefined) {
    params.push(allowed);
    where.push(`allowed = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count FROM audit_log ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT at, agent_id, session_id, action, scope_slug, item_id, query, allowed, detail
       FROM audit_log ${whereSql}
      ORDER BY at DESC, id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  const entries = rows.rows.map((row: any) => ({
    at: toIsoRequired(row.at),
    agentId: row.agent_id ?? null,
    sessionId: row.session_id ?? null,
    action: row.action,
    scopeSlug: row.scope_slug ?? null,
    itemId: row.item_id ?? null,
    query: row.query ?? null,
    allowed: Boolean(row.allowed),
    detail: isPlainObject(row.detail) ? row.detail : {},
  }));
  return { entries, total: Number(countResult.rows[0]?.count ?? 0), limit, offset };
}

async function listGrantsView(pool: Pool) {
  const [agentsResult, scopes, grantsResult] = await Promise.all([
    pool.query(`SELECT id, name, kind, notes FROM agents ORDER BY (kind = 'owner') DESC, id ASC`),
    listScopes(pool),
    pool.query(`SELECT ${GRANT_COLUMNS} ${GRANT_FROM} ORDER BY g.agent_id ASC, s.slug ASC`),
  ]);
  return {
    agents: agentsResult.rows.map((row: any) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      notes: row.notes ?? "",
    })),
    scopes: scopes.map((scope) => ({ ...scope, sensitivity: scope.defaultSensitivity })),
    grants: grantsResult.rows.map(mapGrantRow),
  };
}

async function listTelemetrySessions(pool: Pool, input: Record<string, any>) {
  const limit = intOption(input.limit, "limit", 50, 1, 200);
  const offset = offsetOption(input.offset);
  const params: unknown[] = [];
  const where: string[] = [];

  if (input.days !== undefined && input.days !== null && input.days !== "") {
    params.push(intOption(input.days, "days", 30, 1, 3650));
    where.push(`s.started_at >= now() - ($${params.length}::int * interval '1 day')`);
  }
  const project = optionalString(input.project, "project");
  if (project && !isAllToken(project)) {
    params.push(project);
    where.push(`s.directory = $${params.length}`);
  }
  const agent = optionalString(input.agent, "agent");
  if (agent && !isAllToken(agent)) {
    params.push(agent);
    where.push(`s.agent = $${params.length}`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const countResult = await pool.query(
    `SELECT count(*)::int AS count FROM telemetry_sessions s ${whereSql}`,
    params,
  );
  const listParams = [...params, limit, offset];
  const rows = await pool.query(
    `SELECT s.session_id, s.parent_id, s.is_subagent, s.agent, s.title, s.directory,
            s.project_id, s.version, s.idle_outcome, s.model_id, s.model_provider,
            s.model_variant, s.started_at, s.ended_at, s.last_message_at, s.updated_at,
            s.user_messages, s.assistant_messages, s.tool_calls, s.tool_succeeded,
            s.tool_failed, s.tool_unfinished, s.tokens_input, s.tokens_output,
            s.tokens_reasoning, s.tokens_cache_read, s.tokens_cache_write, s.cost
       FROM telemetry_sessions s ${whereSql}
      ORDER BY s.updated_at DESC, s.session_id ASC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );
  const sessions = rows.rows.map((row: any) => ({
    sessionId: row.session_id,
    parentId: row.parent_id ?? null,
    isSubagent: Boolean(row.is_subagent),
    agent: row.agent ?? "",
    title: row.title ?? "",
    directory: row.directory ?? "",
    projectId: row.project_id ?? "",
    version: row.version ?? null,
    idleOutcome: row.idle_outcome ?? null,
    modelId: row.model_id ?? "",
    modelProvider: row.model_provider ?? "",
    modelVariant: row.model_variant ?? "",
    startedAt: toIsoRequired(row.started_at),
    endedAt: toIso(row.ended_at),
    lastMessageAt: toIso(row.last_message_at),
    updatedAt: toIsoRequired(row.updated_at),
    userMessages: Number(row.user_messages ?? 0),
    assistantMessages: Number(row.assistant_messages ?? 0),
    toolCalls: Number(row.tool_calls ?? 0),
    toolSucceeded: Number(row.tool_succeeded ?? 0),
    toolFailed: Number(row.tool_failed ?? 0),
    toolUnfinished: Number(row.tool_unfinished ?? 0),
    tokensInput: Number(row.tokens_input ?? 0),
    tokensOutput: Number(row.tokens_output ?? 0),
    tokensReasoning: Number(row.tokens_reasoning ?? 0),
    tokensCacheRead: Number(row.tokens_cache_read ?? 0),
    tokensCacheWrite: Number(row.tokens_cache_write ?? 0),
    cost: Number(row.cost ?? 0),
  }));
  return { sessions, total: Number(countResult.rows[0]?.count ?? 0), limit, offset };
}

const DREAM_CONFIG_KEYS = [
  "enabled",
  "idleMs",
  "model",
  "agent",
  "concurrency",
  "retentionDays",
  "timeoutMs",
  "pollMs",
] as const;

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

export interface BrainRpcHandlerDeps {
  checkForUpdate?: (options: UpdateCheckOptions) => ReturnType<typeof checkForUpdate>;
  applyUpdate?: (options: UpdateApplyOptions) => ReturnType<typeof applyUpdate>;
}

export function createBrainRpcHandlers(
  poolProvider: () => Pool = getPool,
  deps: BrainRpcHandlerDeps = {},
): RpcHandlers<typeof BrainRpc> {
  const checkUpdate = deps.checkForUpdate ?? checkForUpdate;
  const applyBrainUpdate = deps.applyUpdate ?? applyUpdate;
  const handlers: RpcHandlers<typeof BrainRpc> = {
    // -- server / overview ---------------------------------------------------
    meta: (_rawInput, context) =>
      guard(context, async () => {
        const pool = poolProvider();
        const [scopes, agentsResult, version] = await Promise.all([
          listScopes(pool),
          pool.query(
            `SELECT id, name, kind, notes FROM agents ORDER BY (kind = 'owner') DESC, id ASC`,
          ),
          schemaVersion(pool),
        ]);
        return {
          name: "Second Brain",
          version: BRAIN_VERSION,
          rpcId: "brain",
          schemaVersion: version,
          serverTime: new Date().toISOString(),
          capabilities: ["server-rpc"],
          scopes: scopes.map((scope) => ({
            id: scope.id,
            slug: scope.slug,
            name: scope.name,
            description: scope.description,
            sensitivity: scope.defaultSensitivity,
            defaultSensitivity: scope.defaultSensitivity,
            exportable: scope.exportable,
          })),
          agents: agentsResult.rows.map((row: any) => ({
            id: row.id,
            name: row.name,
            kind: row.kind,
            notes: row.notes ?? "",
          })),
        };
      }),

    health: async (_rawInput, _context) => {
      const serverTime = new Date().toISOString();
      try {
        const pool = poolProvider();
        await pool.query("SELECT 1");
        return {
          ok: true,
          database: "ok",
          schemaVersion: await schemaVersion(pool),
          serverTime,
        };
      } catch (error) {
        logRpcFailure("health", error);
        return { ok: false, database: "error", schemaVersion: 0, serverTime };
      }
    },

    "update.status": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return await checkUpdate({
          currentVersion: BRAIN_VERSION,
          force: input.force === true,
        });
      }),

    "update.apply": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        if (input.confirm !== true) throw new BrainError("invalid", "Confirm the update before applying it.");
        return await applyBrainUpdate({
          currentVersion: BRAIN_VERSION,
          confirm: true,
        });
      }),

    overview: (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const days = intOption(input.days, "days", 30, 1, 3650);
        const [
          coreStats,
          extraStatsResult,
          scopeCountsResult,
          recentItemsResult,
          recentEpisodesResult,
          recentPagesResult,
          auditView,
          notificationsView,
          dreamsStatus,
          telemetry,
        ] = await Promise.all([
          getStats(pool),
          pool.query(
            `SELECT
               (SELECT count(*)::int FROM sources) AS sources,
               (SELECT count(*)::int FROM episodes WHERE status = 'pending_review') AS pending_episodes`,
          ),
          pool.query(
            `SELECT s.slug, s.name, count(i.id) FILTER (WHERE i.status = 'active')::int AS items
               FROM scopes s
               LEFT JOIN items i ON i.scope_id = s.id
              GROUP BY s.id, s.slug, s.name
              ORDER BY s.slug ASC`,
          ),
          pool.query(
            `SELECT ${ITEM_COLUMNS} ${ITEM_FROM}
              WHERE i.status = 'active' AND i.updated_at >= now() - make_interval(days => $1::int)
              ORDER BY i.updated_at DESC, i.id DESC LIMIT 8`,
            [days],
          ),
          pool.query(
            `SELECT ${EPISODE_COLUMNS} ${EPISODE_FROM}
              WHERE e.status = 'active' AND e.ended_at >= now() - make_interval(days => $1::int)
              ORDER BY e.ended_at DESC, e.id DESC LIMIT 5`,
            [days],
          ),
          pool.query(
            `SELECT ${PAGE_COLUMNS} ${PAGE_FROM}
              WHERE p.status = 'active' AND p.updated_at >= now() - make_interval(days => $1::int)
              ORDER BY p.updated_at DESC, p.id DESC LIMIT 5`,
            [days],
          ),
          listAudit(pool, { limit: 8 }),
          getNotificationsView(pool, { limit: 1 }),
          getDreamsStatus(pool),
          getTelemetrySummary(pool, { days }),
        ]);
        const extra = extraStatsResult.rows[0] ?? {};
        const pendingEpisodes = Number(extra.pending_episodes ?? 0);
        const stats = {
          ...coreStats,
          active: coreStats.activeItems,
          pending_review: coreStats.pendingReview,
          embedded_chunks: coreStats.embeddedChunks,
          verified_items: coreStats.verifiedItems,
          verified_pages: coreStats.verifiedPages,
          sources: Number(extra.sources ?? 0),
          pending_episodes: pendingEpisodes,
          pendingEpisodes,
        };
        const scopeCounts = scopeCountsResult.rows.map((row: any) => ({
          slug: row.slug,
          name: row.name,
          items: Number(row.items ?? 0),
        }));
        return {
          stats,
          scopeCounts,
          recentItems: recentItemsResult.rows.map(mapItemRow),
          recentEpisodes: recentEpisodesResult.rows.map(mapEpisodeRow),
          recentPages: recentPagesResult.rows.map(mapPageRow),
          recentAudit: auditView.entries,
          notifications: {
            unreadCount: notificationsView.unreadCount,
            pendingReviewCount: notificationsView.pendingReviewCount,
            ontologyPendingCount: notificationsView.ontologyPendingCount,
            councilPendingCount: notificationsView.councilPendingCount,
            total: notificationsView.total,
          },
          dreams: {
            enabled: dreamsStatus.enabled,
            queue: dreamsStatus.queue,
            activeRun: dreamsStatus.activeRun,
            lastCompletedAt: dreamsStatus.lastCompletedAt,
            recentRuns: dreamsStatus.recentRuns.slice(0, 3),
          },
          telemetry,
        };
      }),

    // -- items ---------------------------------------------------------------
    "items.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listItems(poolProvider(), input);
      }),

    "items.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const key = firstText(input.id, input.idOrSlug);
        if (!key) throw new BrainError("invalid", "id is required.");
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        return getItemDetail(pool, owner, key);
      }),

    "items.remember": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const kind = requiredText(input.kind, "kind");
        const title = requiredText(input.title, "title");
        const scope = firstText(input.scope, input.scopeSlug);
        if (!scope) throw new BrainError("invalid", "scope is required.");
        const body = optionalContent(input.body, "body");
        const summary = optionalContent(input.summary, "summary");
        const attributes = optionalObject(input.attributes, "attributes");
        const aliases =
          input.aliases === undefined || input.aliases === null
            ? undefined
            : stringArrayValue(input.aliases, "aliases");
        let links: Array<{ toId: string; type?: string; note?: string }> | undefined;
        if (input.links !== undefined && input.links !== null) {
          if (!Array.isArray(input.links)) throw new BrainError("invalid", "links must be an array.");
          links = input.links.map((link: any) => {
            if (!isPlainObject(link) || typeof link.toId !== "string" || !link.toId.trim()) {
              throw new BrainError("invalid", "Each link requires a toId string.");
            }
            return {
              toId: link.toId.trim(),
              ...(typeof link.type === "string" ? { type: link.type } : {}),
              ...(typeof link.note === "string" ? { note: link.note } : {}),
            };
          });
        }
        const validFrom = nullableString(input.validFrom, "validFrom");
        const validTo = nullableString(input.validTo, "validTo");
        return rememberItem(pool, owner, {
          kind: kind as ItemKind,
          title,
          ...(body !== undefined ? { body } : {}),
          ...(summary !== undefined ? { summary } : {}),
          scope,
          ...(input.sensitivity !== undefined ? { sensitivity: input.sensitivity as number } : {}),
          ...(input.confidence !== undefined ? { confidence: input.confidence as number } : {}),
          ...(input.importance !== undefined ? { importance: input.importance as number } : {}),
          ...(attributes !== undefined ? { attributes } : {}),
          ...(aliases !== undefined ? { aliases } : {}),
          ...(links !== undefined ? { links } : {}),
          ...(validFrom !== undefined ? { validFrom } : {}),
          ...(validTo !== undefined ? { validTo } : {}),
        });
      }),

    "items.revise": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const id = requiredText(input.id, "id");
        const attributes = optionalObject(input.attributes, "attributes");
        const aliases =
          input.aliases === undefined || input.aliases === null
            ? undefined
            : stringArrayValue(input.aliases, "aliases");
        const validFrom = nullableString(input.validFrom, "validFrom");
        const validTo = nullableString(input.validTo, "validTo");
        return reviseItem(pool, owner, {
          id,
          ...(input.title !== undefined ? { title: requiredText(input.title, "title") } : {}),
          ...(input.body !== undefined ? { body: contentString(input.body, "body") } : {}),
          ...(input.summary !== undefined ? { summary: contentString(input.summary, "summary") } : {}),
          ...(input.sensitivity !== undefined ? { sensitivity: input.sensitivity as number } : {}),
          ...(input.confidence !== undefined ? { confidence: input.confidence as number } : {}),
          ...(input.importance !== undefined ? { importance: input.importance as number } : {}),
          ...(attributes !== undefined ? { attributes } : {}),
          ...(aliases !== undefined ? { aliases } : {}),
          ...(input.reason !== undefined ? { reason: contentString(input.reason, "reason") } : {}),
          ...(validFrom !== undefined ? { validFrom } : {}),
          ...(validTo !== undefined ? { validTo } : {}),
        });
      }),

    "items.retract": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const id = requiredText(input.id, "id");
        const reason = optionalString(input.reason, "reason") ?? "retracted";
        const item = await retractItem(pool, owner, id, reason);
        return { item };
      }),

    "items.verify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const id = requiredText(input.id, "id");
        if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
        const exists = await pool.query("SELECT 1 FROM items WHERE id = $1", [id]);
        if ((exists.rowCount ?? 0) === 0) throw new BrainError("not_found", "Not found.");
        const result = await setVerified(pool, id, true, "owner");
        return { ...result };
      }),

    "items.unverify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const id = requiredText(input.id, "id");
        if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
        const exists = await pool.query("SELECT 1 FROM items WHERE id = $1", [id]);
        if ((exists.rowCount ?? 0) === 0) throw new BrainError("not_found", "Not found.");
        const result = await setVerified(pool, id, false, "owner");
        return { ...result };
      }),

    // -- pages ---------------------------------------------------------------
    "pages.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listPages(poolProvider(), input);
      }),

    "pages.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const raw = firstText(input.id, input.idOrSlug);
        const slug = firstText(input.slug);
        const key = raw || (slug ? `page:${slug}` : "");
        if (!key) throw new BrainError("invalid", "id, slug, or idOrSlug is required.");
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const object = await getBrainObject(pool, owner, key);
        if (object.type !== "page") throw new BrainError("not_found", "Not found.");
        const page = object.page;
        const backlinksResult = await pool.query(
          `SELECT p.id, p.slug, p.title, p.verified, s.slug AS scope_slug
             FROM pages p JOIN scopes s ON s.id = p.scope_id
            WHERE p.id <> $1 AND (p.compiled_from::text ILIKE $2 OR p.body ILIKE $3)
            ORDER BY p.updated_at DESC, p.id DESC
            LIMIT 20`,
          [page.id, `%${page.id}%`, `%[[${page.slug}]]%`],
        );
        const backlinks = backlinksResult.rows.map((row: any) => ({
          id: row.id,
          slug: row.slug,
          title: row.title,
          scope: row.scope_slug,
          scopeSlug: row.scope_slug,
          verified: Boolean(row.verified),
        }));
        const [pendingDraft, polishRows, ontologyGraph] = await Promise.all([
          getPendingPageDraftForPage(pool, page.id).catch(() => null),
          listOwnerPolishRequests(pool, { targetKind: "page", targetId: page.id, limit: 1 }).catch(() => []),
          exploreOntologyForTargets(
            pool,
            owner,
            [{ targetKind: "page", targetId: page.id }],
            { maxDepth: 2, maxRows: 80, maxOntologyNodes: 16, maxMemoryNodes: 10 },
          ).catch(() => ({ nodes: [], items: [], pages: [] })),
        ]);
        return {
          page,
          backlinks,
          compiledFrom: page.compiledFrom,
          ontologyLinks: object.ontologyLinks ?? [],
          ontologyGraph,
          pendingDraft,
          polish: polishRows[0] ?? null,
        };
      }),

    "pages.save": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const title = requiredText(input.title, "title");
        if (typeof input.body !== "string") throw new BrainError("invalid", "body must be a string.");
        const scope = firstText(input.scope, input.scopeSlug);
        if (!scope) throw new BrainError("invalid", "scope is required.");
        const aliases =
          input.aliases === undefined || input.aliases === null
            ? undefined
            : stringArrayValue(input.aliases, "aliases");
        const slug = optionalString(input.slug, "slug");
        const page = await savePage(pool, owner, {
          ...(slug ? { slug } : {}),
          title,
          body: input.body,
          scope,
          ...(input.sensitivity !== undefined ? { sensitivity: input.sensitivity as number } : {}),
          compiledFrom: input.compiledFrom !== undefined ? input.compiledFrom : [],
          ...(aliases !== undefined ? { aliases } : {}),
        });
        return { page };
      }),

    "pages.verify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const candidate = firstText(input.id, input.idOrSlug, input.slug);
        if (!candidate) throw new BrainError("invalid", "id, slug, or idOrSlug is required.");
        const stripped = candidate.startsWith("page:") ? candidate.slice(5) : candidate;
        const found = UUID_RE.test(stripped)
          ? await pool.query("SELECT id FROM pages WHERE id = $1", [stripped])
          : await pool.query("SELECT id FROM pages WHERE slug = $1", [stripped]);
        if ((found.rowCount ?? 0) === 0) throw new BrainError("not_found", "Not found.");
        const result = await setVerified(pool, found.rows[0].id, true, "owner");
        return { ...result };
      }),

    "pages.unverify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const candidate = firstText(input.id, input.idOrSlug, input.slug);
        if (!candidate) throw new BrainError("invalid", "id, slug, or idOrSlug is required.");
        const stripped = candidate.startsWith("page:") ? candidate.slice(5) : candidate;
        const found = UUID_RE.test(stripped)
          ? await pool.query("SELECT id FROM pages WHERE id = $1", [stripped])
          : await pool.query("SELECT id FROM pages WHERE slug = $1", [stripped]);
        if ((found.rowCount ?? 0) === 0) throw new BrainError("not_found", "Not found.");
        const result = await setVerified(pool, found.rows[0].id, false, "owner");
        return { ...result };
      }),

    // -- sources -------------------------------------------------------------
    "sources.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listSources(poolProvider(), input);
      }),

    "sources.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const object = await getBrainObject(pool, owner, id);
        if (object.type !== "source") throw new BrainError("not_found", "Not found.");
        return { source: object.source, body: object.body };
      }),

    "sources.add": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const title = requiredText(input.title, "title");
        const rawText = input.text !== undefined && input.text !== null ? input.text : input.body;
        if (typeof rawText !== "string" || !rawText.trim()) {
          throw new BrainError("invalid", "Source text is empty.");
        }
        const scope = firstText(input.scope, input.scopeSlug);
        if (!scope) throw new BrainError("invalid", "scope is required.");
        const kind = optionalString(input.kind, "kind");
        if (input.uri !== undefined && input.uri !== null && typeof input.uri !== "string") {
          throw new BrainError("invalid", "uri must be a string or null.");
        }
        const metadata = optionalObject(input.metadata, "metadata");
        return saveSource(pool, owner, {
          title,
          text: rawText,
          scope,
          ...(kind ? { kind } : {}),
          uri: input.uri ?? null,
          ...(input.sensitivity !== undefined ? { sensitivity: input.sensitivity as number } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
        });
      }),

    // -- episodes ------------------------------------------------------------
    "episodes.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listEpisodes(poolProvider(), input);
      }),

    "episodes.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        const episode = await fetchEpisodeView(pool, id);
        if (!episode) throw new BrainError("not_found", "Not found.");
        const polish = await listOwnerPolishRequests(pool, {
          targetKind: "episode",
          targetId: id,
          limit: 1,
        }).catch(() => []);
        return { episode, polish: polish[0] ?? null };
      }),

    // -- review --------------------------------------------------------------
    "review.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const scope = firstText(input.scope, input.scopeSlug) || undefined;
        const kindRaw = firstText(input.kind);
        let kind: "item" | "episode" | "page" | undefined;
        if (kindRaw) kind = parseReviewKind(kindRaw);
        let items: Item[] = [];
        if (!kind || kind === "item") {
          items = await listPendingReview(pool);
          if (scope) items = items.filter((item) => item.scopeSlug === scope);
        }
        let episodes: EpisodeView[] = [];
        if (!kind || kind === "episode") episodes = await listPendingEpisodeViews(pool, scope);
        let pages: PageDraft[] = [];
        if (!kind || kind === "page") {
          pages = await listPendingPageDrafts(pool, 200);
          if (scope) pages = pages.filter((draft) => draft.scopeSlug === scope);
        }
        const counts = {
          items: items.length,
          episodes: episodes.length,
          pages: pages.length,
          total: items.length + episodes.length + pages.length,
        };
        return { items, episodes, pages, counts };
      }),

    "review.show": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const kind = parseReviewKind(input.kind);
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        if (kind === "item") {
          const owner = await loadAccess(pool, OWNER_AGENT_ID);
          const detail = await getItemDetail(pool, owner, id);
          return { kind: "item", ...detail };
        }
        if (kind === "page") {
          const draft = await getPageDraftById(pool, id);
          if (!draft) throw new BrainError("not_found", "Not found.");
          let page: Page | null = null;
          if (draft.pageId) {
            const owner = await loadAccess(pool, OWNER_AGENT_ID);
            try {
              const object = await getBrainObject(pool, owner, draft.pageId);
              if (object.type === "page") page = object.page;
            } catch {
              page = null;
            }
          }
          const runs = await pool.query(
            `SELECT id, status, final_action, verdict, confidence, final_reason, created_at, finished_at
               FROM council_runs WHERE target_kind = 'wiki_page' AND target_id = $1
              ORDER BY created_at DESC LIMIT 5`,
            [id],
          ).catch(() => ({ rows: [] as any[] }));
          return { kind: "page", draft, page, runs: runs.rows };
        }
        const episode = await fetchEpisodeView(pool, id);
        if (!episode) throw new BrainError("not_found", "Not found.");
        const old = await findOldEpisodeFor(pool, episode);
        return { kind: "episode", episode, old };
      }),

    "review.approve": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const kind = parseReviewKind(input.kind);
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        if (kind === "item") {
          const approved = await approvePendingItem(pool, id, "owner");
          await markReviewNotificationsRead(pool, "item", id);
          const owner = await loadAccess(pool, OWNER_AGENT_ID);
          const [object, revisions, meta] = await Promise.all([
            getBrainObject(pool, owner, id),
            listItemRevisions(pool, id),
            getReviewMeta(pool),
          ]);
          const edges = object.type === "item" ? object.edges : [];
          const supersedesId =
            typeof approved.metadata?.supersedesId === "string"
              ? (approved.metadata.supersedesId as string)
              : null;
          const supersedes = supersedesId ? await fetchItemById(pool, supersedesId) : null;
          return {
            kind: "item",
            item: approved,
            edges,
            revisions,
            supersedes,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }
        if (kind === "page") {
          const approved = await approvePageDraft(pool, id, "owner");
          await markReviewNotificationsRead(pool, "page", id).catch(() => 0);
          const meta = await getReviewMeta(pool);
          return {
            kind: "page",
            draft: approved.draft,
            page: approved.page,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }
        await approvePendingEpisode(pool, id, "owner");
        await markReviewNotificationsRead(pool, "episode", id);
        let episode = await fetchEpisodeView(pool, id);
        if (!episode) throw new BrainError("not_found", "Not found.");
        if (episode.chunks === 0) {
          await replaceEpisodeChunks(
            pool,
            { id: episode.id, scopeId: episode.scopeId, sensitivity: episode.sensitivity },
            episode.title,
            episode.summary,
            { pendingReview: false },
          );
          episode = await fetchEpisodeView(pool, id);
          if (!episode) throw new BrainError("not_found", "Not found.");
        }
        const meta = await getReviewMeta(pool);
        return {
          kind: "episode",
          episode,
          counts: meta.counts,
          notifications: meta.notifications,
        };
      }),

    "review.reject": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const kind = parseReviewKind(input.kind);
        const id = requiredText(input.id, "id");
        const reason = optionalString(input.reason, "reason") ?? "rejected";
        const pool = poolProvider();
        if (kind === "item") {
          const rejected = await rejectPendingItem(pool, id, reason, "owner");
          await markReviewNotificationsRead(pool, "item", id);
          const owner = await loadAccess(pool, OWNER_AGENT_ID);
          const [object, revisions, meta] = await Promise.all([
            getBrainObject(pool, owner, id),
            listItemRevisions(pool, id),
            getReviewMeta(pool),
          ]);
          const edges = object.type === "item" ? object.edges : [];
          const supersedesId =
            typeof rejected.metadata?.supersedesId === "string"
              ? (rejected.metadata.supersedesId as string)
              : null;
          const supersedes = supersedesId ? await fetchItemById(pool, supersedesId) : null;
          return {
            kind: "item",
            item: rejected,
            edges,
            revisions,
            supersedes,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }
        if (kind === "page") {
          const rejected = await rejectPageDraft(pool, id, reason, "owner");
          await markReviewNotificationsRead(pool, "page", id).catch(() => 0);
          const meta = await getReviewMeta(pool);
          return {
            kind: "page",
            draft: rejected,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }
        await rejectPendingEpisode(pool, id, reason, "owner");
        await markReviewNotificationsRead(pool, "episode", id);
        const [episode, meta] = await Promise.all([
          fetchEpisodeView(pool, id),
          getReviewMeta(pool),
        ]);
        if (!episode) throw new BrainError("not_found", "Not found.");
        return {
          kind: "episode",
          episode,
          counts: meta.counts,
          notifications: meta.notifications,
        };
      }),

    "review.bulkDecide": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const decision = requiredText(input.decision, "decision");
        if (decision !== "approve" && decision !== "reject") {
          throw new BrainError("invalid", "decision must be approve or reject.");
        }
        const rawEntries = Array.isArray(input.entries) ? input.entries : [];
        if (rawEntries.length === 0) throw new BrainError("invalid", "entries must contain at least one review target.");
        if (rawEntries.length > 100) throw new BrainError("invalid", "entries cannot exceed 100 review targets.");
        const pool = poolProvider();
        const reason = redactSecrets(optionalString(input.reason, "reason") ?? "bulk rejected by owner");
        const results: Array<Record<string, unknown>> = [];
        for (const rawEntry of rawEntries) {
          const entry = isPlainObject(rawEntry) ? rawEntry : {};
          try {
            const kind = parseReviewKind(entry.kind);
            const id = requiredText(entry.id, "id");
            if (decision === "approve") {
              if (kind === "item") await approvePendingItem(pool, id, "owner");
              else if (kind === "page") await approvePageDraft(pool, id, "owner");
              else await approvePendingEpisode(pool, id, "owner");
              await markReviewNotificationsRead(pool, kind, id).catch(() => 0);
            } else {
              if (kind === "item") await rejectPendingItem(pool, id, reason, "owner");
              else if (kind === "page") await rejectPageDraft(pool, id, reason, "owner");
              else await rejectPendingEpisode(pool, id, reason, "owner");
              await markReviewNotificationsRead(pool, kind, id).catch(() => 0);
            }
            results.push({ kind, id, ok: true });
          } catch (error) {
            results.push({
              kind: String(entry.kind ?? ""),
              id: String(entry.id ?? ""),
              ok: false,
              error: error instanceof BrainError ? error.message : "failed",
            });
          }
        }
        const meta = await getReviewMeta(pool);
        return {
          decision,
          results,
          counts: meta.counts,
          notifications: meta.notifications,
        };
      }),

    "review.resolveCouncilSummary": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const decision = requiredText(input.decision, "decision");
        if (decision !== "approve" && decision !== "reject") {
          throw new BrainError("invalid", "decision must be approve or reject.");
        }
        const reason = optionalString(input.reason, "reason");
        const pool = poolProvider();
        const resolved = await resolveCouncilSummaryDecision(pool, id, decision, { reason: reason ?? undefined });
        await markReviewNotificationsRead(pool, "item", id);
        if (resolved.targetKind === "item" && resolved.targetId) {
          await markReviewNotificationsRead(pool, "item", resolved.targetId);
        } else if (resolved.targetKind === "episode" && resolved.targetId) {
          await markReviewNotificationsRead(pool, "episode", resolved.targetId);
        }
        const meta = await getReviewMeta(pool);
        return {
          decision: resolved.decision,
          summary: resolved.summary,
          target: {
            kind: resolved.targetKind,
            id: resolved.targetId,
            status: resolved.targetStatus,
            changed: resolved.targetChanged,
          },
          counts: meta.counts,
          notifications: meta.notifications,
        };
      }),

    "review.revise": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const kind = parseOptionalReviewKind(input.kind);
        const id = requiredText(input.id, "id");
        if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
        const pool = poolProvider();
        const reason = redactSecrets(optionalString(input.reason, "reason") ?? "review revised");

        if (kind === "item") {
          const existing = await fetchItemById(pool, id);
          if (!existing) throw new BrainError("not_found", "Not found.");
          if (existing.status !== "pending_review") {
            throw new BrainError(
              "conflict",
              `Item is not pending review (status: ${existing.status}).`,
            );
          }
          const title =
            input.title !== undefined ? requiredText(input.title, "title") : existing.title;
          const body = input.body !== undefined ? contentString(input.body, "body") : existing.body;
          const summary =
            input.summary !== undefined
              ? contentString(input.summary, "summary")
              : existing.summary;
          const sensitivity =
            input.sensitivity !== undefined
              ? validateSensitivity(input.sensitivity)
              : existing.sensitivity;
          const confidence =
            input.confidence !== undefined
              ? validateConfidence(input.confidence)
              : existing.confidence;
          const importance =
            input.importance !== undefined
              ? validateImportance(input.importance)
              : existing.importance;
          const attributesInput = optionalObject(input.attributes, "attributes");
          const attributes = attributesInput
            ? { ...existing.attributes, ...attributesInput }
            : existing.attributes;
          const aliases =
            input.aliases !== undefined
              ? normalizeAliases(stringArrayValue(input.aliases, "aliases"))
              : existing.aliases;
          const changedFields = [
            "title",
            "body",
            "summary",
            "sensitivity",
            "confidence",
            "importance",
            "attributes",
            "aliases",
          ].filter((key) => input[key] !== undefined);

          await withTransaction(pool, async (client) => {
            const updated = await client.query(
              `UPDATE items
                  SET title = $2, body = $3, summary = $4, sensitivity = $5,
                      confidence = $6, importance = $7, attributes = $8::jsonb,
                      aliases = $9::text[], updated_at = now()
                WHERE id = $1 AND status = 'pending_review'`,
              [
                id,
                redactSecrets(title),
                redactSecrets(body),
                redactSecrets(summary),
                sensitivity,
                confidence,
                importance,
                JSON.stringify(attributes),
                aliases,
              ],
            );
            if ((updated.rowCount ?? 0) === 0) {
              throw new BrainError("conflict", "Item is no longer pending review.");
            }
            // Pending drafts are re-chunked (and embedded) on approval.
            await client.query(
              "DELETE FROM chunks WHERE owner_type = 'item' AND owner_id = $1",
              [id],
            );
            await recordAudit(client, {
              agentId: OWNER_AGENT_ID,
              action: "review_revise",
              scopeSlug: existing.scopeSlug,
              itemId: id,
              allowed: true,
              detail: { kind: "item", reason, fields: changedFields },
            });
          });
          await recordCouncilDecisionEvent(pool, {
            targetKind: "item",
            targetId: id,
            actor: OWNER_AGENT_ID,
            action: "revise",
            metadata: { reason, fields: changedFields },
          });
          await cancelActiveRevisionRequestsForTarget(pool, "item", id, "owner revised item draft");

          const [updatedItem, meta] = await Promise.all([
            fetchItemById(pool, id),
            getReviewMeta(pool),
          ]);
          if (!updatedItem) throw new BrainError("not_found", "Not found.");
          return {
            kind: "item",
            item: updatedItem,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }

        if (kind === "page") {
          const existingDraft = await getPageDraftById(pool, id);
          if (!existingDraft) throw new BrainError("not_found", "Not found.");
          if (existingDraft.status !== "pending_review") {
            throw new BrainError(
              "conflict",
              `Page draft is not pending review (status: ${existingDraft.status}).`,
            );
          }
          const draft = await editPageDraft(
            pool,
            id,
            {
              ...(input.title !== undefined ? { title: requiredText(input.title, "title") } : {}),
              ...(input.body !== undefined ? { body: contentString(input.body, "body") } : {}),
              ...(input.aliases !== undefined
                ? { aliases: normalizeAliases(stringArrayValue(input.aliases, "aliases")) }
                : {}),
            },
            OWNER_AGENT_ID,
          );
          await recordCouncilDecisionEvent(pool, {
            targetKind: "wiki_page",
            targetId: id,
            actor: OWNER_AGENT_ID,
            action: "revise",
            metadata: { reason, fields: ["title", "body", "aliases"].filter((k) => input[k] !== undefined) },
          }).catch(() => undefined);
          const meta = await getReviewMeta(pool);
          return {
            kind: "page",
            draft,
            counts: meta.counts,
            notifications: meta.notifications,
          };
        }

        const existing = await fetchEpisodeView(pool, id);
        if (!existing) throw new BrainError("not_found", "Not found.");
        if (existing.status !== "pending_review") {
          throw new BrainError(
            "conflict",
            `Episode is not pending review (status: ${existing.status}).`,
          );
        }
        const title = input.title !== undefined ? requiredText(input.title, "title") : existing.title;
        const summaryRaw = input.summary !== undefined ? input.summary : input.body;
        let summary = existing.summary;
        if (summaryRaw !== undefined) {
          if (typeof summaryRaw !== "string" || !summaryRaw.trim()) {
            throw new BrainError("invalid", "Summary is required.");
          }
          summary = redactSecrets(summaryRaw.trim());
        }
        const sensitivity =
          input.sensitivity !== undefined
            ? validateSensitivity(input.sensitivity)
            : existing.sensitivity;
        const metadataInput = optionalObject(input.metadata, "metadata");
        const attributesInput = optionalObject(input.attributes, "attributes");
        let metadata = existing.metadata;
        if (metadataInput) metadata = { ...metadata, ...metadataInput };
        if (attributesInput) metadata = { ...metadata, ...attributesInput };
        const changedFields = [
          "title",
          "summary",
          "body",
          "sensitivity",
          "metadata",
          "attributes",
        ].filter((key) => input[key] !== undefined);

        await withTransaction(pool, async (client) => {
          const updated = await client.query(
            `UPDATE episodes
                SET title = $2, summary = $3, sensitivity = $4, metadata = $5::jsonb
              WHERE id = $1 AND status = 'pending_review'`,
            [id, redactSecrets(title), summary, sensitivity, JSON.stringify(metadata)],
          );
          if ((updated.rowCount ?? 0) === 0) {
            throw new BrainError("conflict", "Episode is no longer pending review.");
          }
          // Keep the draft's chunks in sync; approvePendingEpisode embeds existing
          // chunks and does not rebuild missing ones.
          await replaceEpisodeChunks(
            client,
            { id, scopeId: existing.scopeId, sensitivity },
            redactSecrets(title),
            summary,
            { pendingReview: true },
          );
          await recordAudit(client, {
            agentId: OWNER_AGENT_ID,
            action: "review_revise",
            scopeSlug: existing.scopeSlug,
            allowed: true,
            detail: { kind: "episode", episodeId: id, reason, fields: changedFields },
          });
        });
        await recordCouncilDecisionEvent(pool, {
          targetKind: "episode",
          targetId: id,
          actor: OWNER_AGENT_ID,
          action: "revise",
          metadata: { reason, fields: changedFields },
        });
        await cancelActiveRevisionRequestsForTarget(pool, "episode", id, "owner revised episode draft");

        const [updatedEpisode, meta] = await Promise.all([
          fetchEpisodeView(pool, id),
          getReviewMeta(pool),
        ]);
        if (!updatedEpisode) throw new BrainError("not_found", "Not found.");
        return {
          kind: "episode",
          episode: updatedEpisode,
          counts: meta.counts,
          notifications: meta.notifications,
        };
      }),

    // -- owner write polish --------------------------------------------------
    "polish.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const limit = intOption(input.limit, "limit", 50, 1, 200);
        const requests = await listOwnerPolishRequests(poolProvider(), {
          targetKind: optionalString(input.targetKind, "targetKind"),
          targetId: optionalString(input.targetId, "targetId"),
          status: optionalString(input.status, "status"),
          limit,
        });
        return { requests };
      }),

    "polish.show": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const request = await getOwnerPolishRequest(poolProvider(), id);
        if (!request) throw new BrainError("not_found", "Polish request not found.");
        return { request };
      }),

    // -- graph ---------------------------------------------------------------
    "graph.data": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const limit = intOption(input.limit, "limit", 300, 1, 1000);
        const scopes = filterList(input.scope, input.scopes, input.scopeSlug);
        const kinds = filterList(input.kind, input.kinds);
        const includeOntology = input.includeOntology === undefined ? true : Boolean(input.includeOntology);
        const nodeTypes = filterList(input.nodeType, input.nodeTypes).map((v) => v.toLowerCase());
        const nodeTypeAll = nodeTypes.length === 0 || nodeTypes.some((v) => isAllToken(v));
        const includeItemsType = nodeTypeAll || nodeTypes.some((v) => ["item", "items", "memory"].includes(v));
        const includePagesType = nodeTypeAll || nodeTypes.some((v) => ["page", "pages"].includes(v));
        const includeOntologyType =
          includeOntology && (nodeTypeAll || nodeTypes.some((v) => ["ontology", "ontology_link", "ontology_links"].includes(v)));
        const itemKinds = kinds.filter((k) => (ITEM_KINDS as readonly string[]).includes(k));
        const ontologyKinds = kinds.filter((k) => ["term", "sql_attribute", "join"].includes(k));
        const wantItems = includeItemsType && (kinds.length === 0 || itemKinds.length > 0);
        const wantPages = includePagesType && (kinds.length === 0 || kinds.includes("page"));
        const wantOntology = includeOntologyType && (kinds.length === 0 || ontologyKinds.length > 0);
        const edgeTypes = normalizeEdgeTypeListWith(
          includeOntology ? ALL_GRAPH_EDGE_TYPES : EDGE_TYPES,
          input.edgeTypes,
          input.edgeType,
        );
        const statusRaw = firstText(input.status);
        const status = statusRaw ? (isAllToken(statusRaw) ? "all" : statusRaw) : "active";

        type GraphNodeOut = Record<string, any>;
        const nodes: GraphNodeOut[] = [];
        let totalItemCount = 0;

        if (wantItems) {
          const itemParams: unknown[] = [];
          const itemClauses: string[] = [];
          if (status !== "all") {
            itemParams.push(status);
            itemClauses.push(`i.status = $${itemParams.length}`);
          }
          if (scopes.length > 0) {
            itemParams.push(scopes);
            itemClauses.push(`s.slug = ANY($${itemParams.length}::text[])`);
          }
          if (itemKinds.length > 0) {
            itemParams.push(itemKinds);
            itemClauses.push(`i.kind = ANY($${itemParams.length}::text[])`);
          }
          const itemWhere = itemClauses.length > 0 ? `WHERE ${itemClauses.join(" AND ")}` : "";
          const totalNodesResult = await pool.query(
            `SELECT count(*)::int AS count FROM items i JOIN scopes s ON s.id = i.scope_id ${itemWhere}`,
            itemParams,
          );
          totalItemCount = Number(totalNodesResult.rows[0]?.count ?? 0);
          const nodePageParams = [...itemParams, limit];
          const nodesResult = await pool.query(
            `SELECT i.id, i.title, i.kind, s.slug AS scope, i.status, i.verified,
                    i.importance, i.sensitivity
               FROM items i JOIN scopes s ON s.id = i.scope_id
               ${itemWhere}
              ORDER BY i.importance DESC, i.updated_at DESC, i.id ASC
              LIMIT $${nodePageParams.length}`,
            nodePageParams,
          );
          for (const row of nodesResult.rows as any[]) {
            nodes.push({
              id: row.id,
              title: row.title,
              kind: row.kind,
              nodeType: "item",
              scope: row.scope,
              scopeSlug: row.scope,
              status: row.status,
              verified: Boolean(row.verified),
              importance: Number(row.importance),
              sensitivity: Number(row.sensitivity),
            });
          }
        }

        if (wantPages) {
          const pageParams: unknown[] = [];
          const pageClauses = ["p.status = 'active'"];
          if (scopes.length > 0) {
            pageParams.push(scopes);
            pageClauses.push(`s.slug = ANY($${pageParams.length}::text[])`);
          }
          const pageLimit = Math.min(limit, 300);
          pageParams.push(pageLimit);
          const pageResult = await pool.query(
            `SELECT p.id, p.slug, p.title, s.slug AS scope_slug, p.status, p.verified, p.sensitivity
               FROM pages p JOIN scopes s ON s.id = p.scope_id
              WHERE ${pageClauses.join(" AND ")}
              ORDER BY p.updated_at DESC, p.id ASC
              LIMIT $${pageParams.length}`,
            pageParams,
          );
          for (const row of pageResult.rows as any[]) {
            nodes.push({
              id: row.id,
              title: row.title,
              kind: "page",
              nodeType: "page",
              slug: row.slug,
              scope: row.scope_slug,
              scopeSlug: row.scope_slug,
              status: row.status,
              verified: Boolean(row.verified),
              importance: 2,
              sensitivity: Number(row.sensitivity),
            });
          }
        }

        if (wantOntology) {
          const ontoParams: unknown[] = [];
          const ontoClauses = ["n.status = 'active'"];
          if (scopes.length > 0) {
            ontoParams.push(scopes);
            ontoClauses.push(`sc.slug = ANY($${ontoParams.length}::text[])`);
          }
          if (ontologyKinds.length > 0) {
            ontoParams.push(ontologyKinds);
            ontoClauses.push(`n.node_kind = ANY($${ontoParams.length}::text[])`);
          }
          const ontoLimit = Math.min(Math.max(limit, 1), 400);
          ontoParams.push(ontoLimit);
          const ontoResult = await pool.query(
            `SELECT n.node_key, n.node_kind, n.object_id, n.scope_id, n.sensitivity,
                    sc.slug AS scope_slug,
                    COALESCE(ts.slug, asrc.slug, js.slug) AS source_slug,
                    CASE n.node_kind WHEN 'term' THEN t.name WHEN 'sql_attribute' THEN a.name
                      ELSE le.schema_name || '.' || le.table_name || ' -> ' || re.schema_name || '.' || re.table_name END AS name,
                    CASE n.node_kind WHEN 'term' THEN t.slug WHEN 'sql_attribute' THEN a.slug ELSE NULL END AS slug,
                    CASE n.node_kind WHEN 'term' THEN t.definition WHEN 'sql_attribute' THEN a.description
                      ELSE j.description END AS definition,
                    CASE n.node_kind WHEN 'term' THEN t.version WHEN 'sql_attribute' THEN a.version ELSE NULL END AS version,
                    CASE n.node_kind WHEN 'term' THEN t.certified_by WHEN 'sql_attribute' THEN a.certified_by
                      ELSE j.certified_by END AS certified_by,
                    j.left_columns, j.right_columns,
                    CASE n.node_kind WHEN 'sql_attribute' THEN a.term_id ELSE NULL END AS term_id
               FROM ontology_graph_nodes n
               JOIN scopes sc ON sc.id = n.scope_id
               LEFT JOIN ontology_terms t ON n.node_kind = 'term' AND t.id = n.object_id
               LEFT JOIN ontology_sources ts ON ts.id = t.source_id
               LEFT JOIN ontology_sql_attributes a ON n.node_kind = 'sql_attribute' AND a.id = n.object_id
               LEFT JOIN ontology_terms at ON at.id = a.term_id
               LEFT JOIN ontology_sources asrc ON asrc.id = at.source_id
               LEFT JOIN ontology_joins j ON n.node_kind = 'join' AND j.id = n.object_id
               LEFT JOIN ontology_sources js ON js.id = j.source_id
               LEFT JOIN ontology_entities le ON le.id = j.left_entity_id
               LEFT JOIN ontology_entities re ON re.id = j.right_entity_id
              WHERE ${ontoClauses.join(" AND ")}
                AND (
                  (n.node_kind = 'term' AND t.status = 'certified' AND ts.status = 'active')
                  OR (n.node_kind = 'sql_attribute' AND a.status = 'certified' AND at.status = 'certified' AND asrc.status = 'active')
                  OR (n.node_kind = 'join' AND j.status = 'certified' AND js.status = 'active'
                      AND le.status = 'active' AND re.status = 'active')
                )
              ORDER BY n.node_kind, name
              LIMIT $${ontoParams.length}`,
            ontoParams,
          );
          for (const row of ontoResult.rows as any[]) {
            const name = String(row.name ?? "");
            const slug =
              row.slug && String(row.slug).trim()
                ? String(row.slug)
                : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
            nodes.push({
              id: row.node_key,
              title: name,
              name,
              slug,
              kind: row.node_kind,
              nodeType: "ontology",
              ontologyKind: row.node_kind,
              ontologyId: row.object_id,
              nodeKind: row.node_kind,
              termId: row.term_id ?? null,
              definition: String(row.definition ?? "").slice(0, 800),
              sourceSlug: row.source_slug ?? "",
              version: row.version === null || row.version === undefined ? null : Number(row.version),
              certifiedBy: row.certified_by ?? null,
              scope: row.scope_slug,
              scopeSlug: row.scope_slug,
              status: "active",
              verified: false,
              importance: 4,
              sensitivity: Number(row.sensitivity),
            });
          }
        }

        const itemIds = nodes.filter((n) => n.nodeType === "item").map((n) => String(n.id));
        const pageIds = nodes.filter((n) => n.nodeType === "page").map((n) => String(n.id));
        const ontologyKeys = nodes.filter((n) => n.nodeType === "ontology").map((n) => String(n.id));
        const itemIdSet = new Set(itemIds);
        const pageIdSet = new Set(pageIds);
        const ontologyKeySet = new Set(ontologyKeys);

        type GraphEdgeOut = {
          id: string;
          fromId: string;
          toId: string;
          type: string;
          edgeKind: "memory" | "ontology" | "ontology_link";
          note: string;
          weight: number;
          status: string;
        };
        const edges: GraphEdgeOut[] = [];

        // Memory edges among selected items.
        const memoryEdgeTypes = edgeTypes ? edgeTypes.filter((t) => (EDGE_TYPES as readonly string[]).includes(t)) : undefined;
        if (itemIds.length > 0 && (!edgeTypes || (memoryEdgeTypes && memoryEdgeTypes.length > 0))) {
          const edgeParams: unknown[] = [itemIds];
          let typeClause = "";
          if (memoryEdgeTypes && memoryEdgeTypes.length > 0) {
            edgeParams.push(memoryEdgeTypes);
            typeClause = ` AND e.type = ANY($2::text[])`;
          }
          const edgesResult = await pool.query(
            `SELECT e.id, e.from_id, e.to_id, e.type, e.note, e.weight
               FROM edges e
              WHERE e.status = 'active'
                AND e.from_id = ANY($1::uuid[])
                AND e.to_id = ANY($1::uuid[])${typeClause}
              ORDER BY e.weight DESC, e.created_at DESC, e.id ASC`,
            edgeParams,
          );
          for (const row of edgesResult.rows as any[]) {
            edges.push({
              id: row.id,
              fromId: row.from_id,
              toId: row.to_id,
              type: row.type,
              edgeKind: "memory",
              note: row.note ?? "",
              weight: Number(row.weight),
              status: "active",
            });
          }
        }

        // Ontology -> ontology edges.
        if (ontologyKeys.length > 0 && (!edgeTypes || edgeTypes.some((t) => (ONTOLOGY_EDGE_TYPES as readonly string[]).includes(t)))) {
          const rel = await pool.query(
            `SELECT id, from_node, to_node, relation
               FROM ontology_graph_edges
              WHERE from_node = ANY($1::text[]) AND to_node = ANY($1::text[])
              ORDER BY relation, id`,
            [ontologyKeys],
          );
          for (const row of rel.rows as any[]) {
            if (edgeTypes && !edgeTypes.includes(row.relation)) continue;
            if (!ontologyKeySet.has(row.from_node) || !ontologyKeySet.has(row.to_node)) continue;
            edges.push({
              id: row.id,
              fromId: row.from_node,
              toId: row.to_node,
              type: row.relation,
              edgeKind: "ontology",
              note: "",
              weight: 1,
              status: "active",
            });
          }
        }

        // Ontology -> item links.
        if (ontologyKeys.length > 0 && itemIds.length > 0) {
          const links = await pool.query(
            `SELECT id, ontology_node, item_id, relation
               FROM ontology_graph_item_links
              WHERE ontology_node = ANY($1::text[]) AND item_id = ANY($2::uuid[])
              ORDER BY relation, id`,
            [ontologyKeys, itemIds],
          );
          for (const row of links.rows as any[]) {
            if (edgeTypes && !edgeTypes.includes(row.relation)) continue;
            if (!ontologyKeySet.has(row.ontology_node) || !itemIdSet.has(row.item_id)) continue;
            edges.push({
              id: row.id,
              fromId: row.ontology_node,
              toId: row.item_id,
              type: row.relation,
              edgeKind: "ontology_link",
              note: "",
              weight: 1,
              status: "active",
            });
          }
        }

        // Ontology -> page links.
        if (ontologyKeys.length > 0 && pageIds.length > 0) {
          const links = await pool.query(
            `SELECT id, ontology_node, page_id, relation
               FROM ontology_graph_page_links
              WHERE ontology_node = ANY($1::text[]) AND page_id = ANY($2::uuid[])
              ORDER BY relation, id`,
            [ontologyKeys, pageIds],
          );
          for (const row of links.rows as any[]) {
            if (edgeTypes && !edgeTypes.includes(row.relation)) continue;
            if (!ontologyKeySet.has(row.ontology_node) || !pageIdSet.has(row.page_id)) continue;
            edges.push({
              id: row.id,
              fromId: row.ontology_node,
              toId: row.page_id,
              type: row.relation,
              edgeKind: "ontology_link",
              note: "",
              weight: 1,
              status: "active",
            });
          }
        }

        const totalMemoryEdges = edges.filter((e) => e.edgeKind === "memory").length;
        return {
          nodes,
          edges,
          counts: {
            nodes: nodes.length,
            edges: edges.length,
            totalNodes: totalItemCount,
            totalEdges: totalMemoryEdges,
            items: itemIds.length,
            pages: pageIds.length,
            ontologyNodes: ontologyKeys.length,
            ontologyEdges: edges.filter((e) => e.edgeKind === "ontology").length,
            ontologyLinks: edges.filter((e) => e.edgeKind === "ontology_link").length,
          },
        };
      }),

    "graph.explore": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const fromId = firstText(input.id, input.fromId, input.from);
        if (!fromId) throw new BrainError("invalid", "id is required.");
        const depth = clampIntOption(input.depth, "depth", 2, 1, 5);
        const limit = clampIntOption(input.limit, "limit", 12, 1, 25);
        const includeOntology = optionalBoolean(input.includeOntology, "includeOntology") ?? true;
        const edgeTypes = normalizeEdgeTypeList(input.edgeTypes, input.edgeType);
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const result = await graphExplore(pool, owner, {
          fromId,
          depth,
          includeOntology,
          ...(edgeTypes ? { edgeTypes } : {}),
          limit,
        });
        return {
          ...result,
          items: result.related.map((item) => ({
            ...item,
            edgeType: item.edgePath.length > 0 ? item.edgePath[item.edgePath.length - 1] : "",
          })),
        };
      }),

    "graph.path": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const fromId = firstText(input.fromId, input.from);
        const toId = firstText(input.toId, input.to);
        if (!fromId || !toId) throw new BrainError("invalid", "fromId and toId are required.");
        const maxDepth = clampIntOption(input.maxDepth, "maxDepth", 6, 1, 12);
        const includeOntology = optionalBoolean(input.includeOntology, "includeOntology") ?? true;
        const edgeTypes = normalizeEdgeTypeListWith(
          includeOntology ? ALL_GRAPH_EDGE_TYPES : EDGE_TYPES,
          input.edgeTypes,
          input.edgeType,
        );
        const pool = poolProvider();
        const owner = await loadAccess(pool, OWNER_AGENT_ID);
        const result = await graphFindPath(pool, owner, {
          fromId,
          toId,
          maxDepth,
          includeOntology,
          ...(edgeTypes ? { edgeTypes } : {}),
        });
        const steps = result.steps.map((step) => ({
          ...(step.item ? step.item : {}),
          id: step.id,
          title: step.title,
          kind: step.nodeType === "item" ? step.nodeKind : step.nodeType === "page" ? "page" : step.nodeKind,
          nodeType: step.nodeType,
          nodeKind: step.nodeKind,
          scope: step.scopeSlug,
          scopeSlug: step.scopeSlug,
          edgeType: step.edgeLabel,
          edgeLabel: step.edgeLabel,
          ...(step.page ? { page: step.page } : {}),
          ...(step.ontology ? { ontology: step.ontology } : {}),
        }));
        return { ...result, steps, path: steps, rawSteps: result.steps };
      }),

    // -- audit ---------------------------------------------------------------
    "audit.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listAudit(poolProvider(), input);
      }),

    // -- grants --------------------------------------------------------------
    "grants.list": (_rawInput, context) =>
      guard(context, async () => listGrantsView(poolProvider())),

    "grants.grant": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const agentId = firstText(input.agentId, input.agent);
        if (!agentId) throw new BrainError("invalid", "agentId or agent is required.");
        const scopeSlug = firstText(input.scopeSlug, input.scope);
        if (!scopeSlug) throw new BrainError("invalid", "scopeSlug or scope is required.");
        const agentResult = await pool.query(`SELECT id, kind FROM agents WHERE id = $1`, [agentId]);
        const agent = agentResult.rows[0];
        if (!agent) throw new BrainError("not_found", "Agent not found.");
        if (agentId === OWNER_AGENT_ID || agent.kind === "owner") {
          throw new BrainError(
            "invalid",
            "Cannot grant scopes to the owner; the owner already has full access.",
          );
        }
        const scope = await requireScope(pool, scopeSlug);
        if (scope.slug === "owner-only") {
          throw new BrainError("invalid", "Scope owner-only cannot be granted to agents.");
        }
        const canReadInput = optionalBoolean(input.canRead ?? input.read, "canRead");
        const canWriteInput = optionalBoolean(input.canWrite ?? input.write, "canWrite");
        const requireReviewInput = optionalBoolean(
          input.requireReview ?? input.review,
          "requireReview",
        );
        const maxSensitivityRaw = input.maxSensitivity ?? input.max_sensitivity;
        const maxSensitivityInput =
          maxSensitivityRaw === undefined || maxSensitivityRaw === null || maxSensitivityRaw === ""
            ? undefined
            : validateSensitivity(maxSensitivityRaw);
        const existingResult = await pool.query(
          `SELECT can_read, can_write, require_review, max_sensitivity
             FROM grants WHERE agent_id = $1 AND scope_id = $2`,
          [agentId, scope.id],
        );
        const existing = existingResult.rows[0];
        const canRead = canReadInput ?? (existing ? Boolean(existing.can_read) : false);
        const canWrite = canWriteInput ?? (existing ? Boolean(existing.can_write) : false);
        const requireReview =
          requireReviewInput ?? (existing ? Boolean(existing.require_review) : false);
        const maxSensitivity =
          maxSensitivityInput ?? (existing ? Number(existing.max_sensitivity) : 2);
        if (!canRead && !canWrite && !requireReview) {
          throw new BrainError(
            "invalid",
            "At least one of canRead, canWrite, or requireReview must be true.",
          );
        }
        const upserted = await pool.query(
          `INSERT INTO grants (agent_id, scope_id, can_read, can_write, require_review, max_sensitivity, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())
           ON CONFLICT (agent_id, scope_id) DO UPDATE
             SET can_read = EXCLUDED.can_read,
                 can_write = EXCLUDED.can_write,
                 require_review = EXCLUDED.require_review,
                 max_sensitivity = EXCLUDED.max_sensitivity,
                 updated_at = now()
           RETURNING agent_id, scope_id, can_read, can_write, require_review, max_sensitivity, updated_at`,
          [agentId, scope.id, canRead, canWrite, requireReview, maxSensitivity],
        );
        const row = upserted.rows[0];
        const grant = {
          agentId: row.agent_id,
          agent: row.agent_id,
          scopeId: row.scope_id,
          scopeSlug: scope.slug,
          scope: scope.slug,
          canRead: Boolean(row.can_read),
          read: Boolean(row.can_read),
          canWrite: Boolean(row.can_write),
          write: Boolean(row.can_write),
          requireReview: Boolean(row.require_review),
          maxSensitivity: Number(row.max_sensitivity),
          updatedAt: toIsoRequired(row.updated_at),
        };
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "grant",
          scopeSlug: scope.slug,
          allowed: true,
          detail: {
            agentId,
            scopeSlug: scope.slug,
            canRead,
            canWrite,
            requireReview,
            maxSensitivity,
          },
        });
        const view = await listGrantsView(pool);
        return { grant, grants: view.grants };
      }),

    "grants.revoke": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const agentId = firstText(input.agentId, input.agent);
        if (!agentId) throw new BrainError("invalid", "agentId or agent is required.");
        const scopeSlug = firstText(input.scopeSlug, input.scope);
        if (!scopeSlug) throw new BrainError("invalid", "scopeSlug or scope is required.");
        const scope = await findScope(pool, scopeSlug);
        if (!scope) throw new BrainError("invalid", `Unknown scope: ${scopeSlug}`);
        const deleted = await pool.query(
          `DELETE FROM grants g
            USING scopes s
            WHERE g.scope_id = s.id AND g.agent_id = $1 AND s.slug = $2
            RETURNING g.agent_id, g.scope_id`,
          [agentId, scopeSlug],
        );
        if ((deleted.rowCount ?? 0) === 0) throw new BrainError("not_found", "Grant not found.");
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "revoke",
          scopeSlug: scope.slug,
          allowed: true,
          detail: { agentId, scopeSlug: scope.slug },
        });
        return { revoked: true, agentId, scopeSlug: scope.slug };
      }),

    // -- telemetry -----------------------------------------------------------
    "telemetry.summary": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const days = optionalIntOption(input.days, "days", 1, 3650);
        const project = optionalString(input.project, "project");
        const agent = optionalString(input.agent, "agent");
        const sourceId = optionalString(input.sourceId, "sourceId");
        return getTelemetrySummary(pool, {
          ...(days !== undefined ? { days } : {}),
          project: project ?? "",
          agent: agent ?? "",
          sourceId: sourceId ?? "",
        });
      }),

    "telemetry.sessions": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return listTelemetrySessions(poolProvider(), input);
      }),

    "telemetry.sync": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const dbPath =
          optionalString(input.db, "db") ?? optionalString(input.opencodeDbPath, "opencodeDbPath");
        const sourceId = optionalString(input.sourceId, "sourceId");
        const force = input.force === true;
        const summary = await syncTelemetry(pool, {
          ...(dbPath ? { opencodeDbPath: dbPath } : {}),
          ...(sourceId ? { sourceId } : {}),
          trigger: "manual",
          force,
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "telemetry_sync",
          allowed: true,
          detail: {
            sourceId: summary.sourceId,
            trigger: summary.trigger,
            changed: summary.changed,
            sessions: summary.sessions,
            topLevelSessions: summary.topLevelSessions,
            subagentSessions: summary.subagentSessions,
            messages: summary.messages,
            toolCalls: summary.toolCalls,
          },
        });
        return { summary };
      }),

    "telemetry.sources": (_rawInput, context) =>
      guard(context, async () => {
        return { sources: await listTelemetrySources(poolProvider()) };
      }),

    "telemetry.impact": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const days = input.days !== undefined ? intOption(input.days, "days", 30, 1, 3650) : 30;
        return await getMemoryImpact(poolProvider(), {
          days,
          agent: optionalString(input.agent, "agent") ?? "",
          project: optionalString(input.project, "project") ?? "",
          sourceId: optionalString(input.sourceId, "sourceId") ?? "",
        });
      }),

    "telemetry.sessionScore": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const sessionId = requiredText(input.sessionId, "sessionId");
        return await getSessionMemoryHelp(poolProvider(), sessionId);
      }),

    "telemetry.feedback": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const sessionId = requiredText(input.sessionId, "sessionId");
        const verdict = requiredText(input.verdict, "verdict");
        const note = optionalString(input.note, "note");
        const turnId = optionalString(input.turnId, "turnId");
        const pool = poolProvider();
        const feedback = await recordInsightFeedback(pool, {
          sessionId,
          turnId: turnId ?? null,
          verdict,
          ...(note !== undefined ? { note } : {}),
          actor: OWNER_AGENT_ID,
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "insight_feedback",
          allowed: true,
          detail: { sessionId, turnId: turnId ?? null, verdict: String(feedback.verdict ?? verdict) },
        });
        return { feedback };
      }),

    "telemetry.calls": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const groupRaw = optionalString(input.groupBy, "groupBy") ?? "feature";
        if (groupRaw !== "feature" && groupRaw !== "model" && groupRaw !== "provider") {
          throw new BrainError("invalid", "groupBy must be feature, model or provider.");
        }
        const days = input.days !== undefined ? intOption(input.days, "days", 7, 1, 365) : 7;
        const limit = input.limit !== undefined ? intOption(input.limit, "limit", 50, 1, 200) : 50;
        return await queryModelCalls(poolProvider(), {
          days,
          feature: optionalString(input.feature, "feature"),
          provider: optionalString(input.provider, "provider"),
          model: optionalString(input.model, "model"),
          councilRunId: optionalString(input.councilRunId, "councilRunId"),
          groupBy: groupRaw,
          limit,
        });
      }),

    // -- dreams --------------------------------------------------------------
    "dreams.status": (_rawInput, context) =>
      guard(context, async () => getDreamsStatus(poolProvider())),

    "dreams.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const limit = intOption(input.limit, "limit", 50, 1, 200);
        const offset = offsetOption(input.offset);
        const statusRaw = optionalString(input.status, "status");
        const status = statusRaw && !isAllToken(statusRaw) ? statusRaw : undefined;
        return listDreamRuns(poolProvider(), {
          ...(status ? { status } : {}),
          limit,
          offset,
        });
      }),

    "dreams.queue": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const sessionId = requiredText(input.sessionId, "sessionId");
        const triggerRaw =
          input.trigger === undefined || input.trigger === null || input.trigger === ""
            ? "manual"
            : input.trigger;
        const allowDuplicate = optionalBoolean(input.allowDuplicate, "allowDuplicate");
        const dbPath =
          optionalString(input.opencodeDbPath, "opencodeDbPath") ??
          optionalString(input.db, "db");
        const run = await enqueueDream(pool, sessionId, {
          trigger: triggerRaw as DreamTrigger,
          ...(allowDuplicate !== undefined ? { allowDuplicate } : {}),
          ...(dbPath ? { opencodeDbPath: dbPath } : {}),
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "dreams_queue",
          allowed: true,
          detail: { runId: run.id, sessionId, trigger: run.trigger },
        });
        return { run };
      }),

    "dreams.runNow": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const runId = firstText(input.id, input.runId);
        const sessionId = optionalString(input.sessionId, "sessionId");
        const days = optionalIntOption(input.days, "days", 1, 3650);
        const all = optionalBoolean(input.all, "all");
        const archived = optionalBoolean(input.archived, "archived");
        const dryRun = optionalBoolean(input.dryRun, "dryRun");
        const dbPath =
          optionalString(input.opencodeDbPath, "opencodeDbPath") ??
          optionalString(input.db, "db");
        let limit: number | undefined;
        if (input.limit !== undefined && input.limit !== null && input.limit !== "") {
          limit = intOption(input.limit, "limit", 3, 1, 500);
        }

        // Promote one specific queued run immediately (even if scheduled in the future
        // or automatic dreaming is disabled).
        if (runId) {
          const run = await runQueuedDreamById(
            pool,
            runId,
            dbPath ? { opencodeDbPath: dbPath } : {},
          );
          await recordAudit(pool, {
            agentId: OWNER_AGENT_ID,
            action: "dreams_run",
            allowed: true,
            detail: { mode: "run_id", runId, sessionId: run.sessionId, status: run.status },
          });
          return { run };
        }

        // Explicit session (or a manual multi-session sweep) via runDreamsNow.
        if (sessionId) {
          const options: RunDreamsOptions = { trigger: "manual", sessionId };
          if (limit !== undefined) options.limit = limit;
          if (days !== undefined) options.days = days;
          if (all !== undefined) options.all = all;
          if (archived !== undefined) options.archived = archived;
          if (dryRun !== undefined) options.dryRun = dryRun;
          if (dbPath) options.opencodeDbPath = dbPath;
          const summary = await runDreamsNow(pool, options);
          const run = summary.results.find((entry) => entry.sessionId === sessionId) ?? null;
          await recordAudit(pool, {
            agentId: OWNER_AGENT_ID,
            action: "dreams_run",
            allowed: true,
            detail: {
              mode: "session",
              sessionId,
              runId: run?.runId ?? null,
              scanned: summary.scanned,
              candidatesCreated: summary.candidatesCreated,
              handoffProposals: summary.handoffProposals,
              errors: summary.errors,
            },
          });
          return { summary, run, results: summary.results };
        }

        // No id or session: dispatch due queued dreams (default one job), matching
        // the GUI's "dispatch the next due queued dream" behavior.
        if (dryRun === true) {
          const options: RunDreamsOptions = { trigger: "manual", limit: limit ?? 1 };
          if (days !== undefined) options.days = days;
          if (all !== undefined) options.all = all;
          if (archived !== undefined) options.archived = archived;
          options.dryRun = true;
          if (dbPath) options.opencodeDbPath = dbPath;
          const summary = await runDreamsNow(pool, options);
          await recordAudit(pool, {
            agentId: OWNER_AGENT_ID,
            action: "dreams_run",
            allowed: true,
            detail: { mode: "dry_run", targetCount: summary.targetCount, limit: options.limit },
          });
          return { summary, run: null, results: summary.results };
        }
        const sweep = await sweepDreams(pool, {
          maxJobs: limit ?? 1,
          catchUp: false,
          ...(dbPath ? { opencodeDbPath: dbPath } : {}),
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "dreams_run",
          allowed: true,
          detail: {
            mode: "sweep",
            processed: sweep.processed,
            created: sweep.created,
            pruned: sweep.pruned,
          },
        });
        return {
          summary: sweep,
          run: sweep.results[0] ?? null,
          results: sweep.results,
          processed: sweep.processed,
          created: sweep.created,
          pruned: sweep.pruned,
        };
      }),

    "dreams.cancel": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        const run = await cancelDream(pool, id);
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "dreams_cancel",
          allowed: true,
          detail: { runId: id, sessionId: run.sessionId },
        });
        return { run };
      }),

    "dreams.config": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const patch: DreamsConfigPatch = {};
        for (const key of DREAM_CONFIG_KEYS) {
          if (input[key] !== undefined) {
            (patch as Record<string, unknown>)[key] = input[key];
          }
        }
        if (Object.keys(patch).length === 0) {
          const cfg = loadConfig();
          return {
            ...cfg.dreams,
            config: cfg.dreams,
            configPath: cfg.configPath,
            envOverrides: [] as string[],
          };
        }
        const pool = poolProvider();
        const updated = updateDreamsConfig(patch);
        const { configPath, envOverrides, ...effective } = updated;
        const changedKeys = Object.keys(patch).sort();
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "dreams_config",
          allowed: true,
          detail: { changedKeys, enabled: effective.enabled, idleMs: effective.idleMs, model: effective.model },
        });
        return { ...effective, config: effective, configPath, envOverrides };
      }),

    // -- model providers -----------------------------------------------------
    "models.status": (_rawInput, context) =>
      guard(context, async () => {
        return { ...(await getModelsStatus(poolProvider(), loadConfig())) };
      }),

    "models.test": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const role = requiredText(input.role, "role").toLowerCase();
        const providerRaw = optionalString(input.provider, "provider");
        let provider: "opencode-go" | "local" | undefined;
        let embeddingsProvider: "opencode-go" | "custom" | "local" | undefined;
        if (providerRaw) {
          const p = providerRaw.trim().toLowerCase();
          if (p === "local") {
            provider = "local";
            embeddingsProvider = "local";
          } else if (p === "opencode-go") {
            provider = "opencode-go";
            embeddingsProvider = "opencode-go";
          } else if (p === "custom" || p === "openai" || p === "openai-compatible") {
            embeddingsProvider = "custom";
          } else {
            throw new BrainError("invalid", 'provider must be "opencode-go", "custom" or "local".');
          }
        }
        const model = optionalString(input.model, "model");
        const customUrl = optionalString(input.customUrl, "customUrl");
        const customModel = optionalString(input.customModel, "customModel");
        const customApiKeyEnv = optionalString(input.customApiKeyEnv, "customApiKeyEnv");
        const customApiKey = optionalString(input.customApiKey, "customApiKey");
        const config = loadConfig();
        if (role === "embeddings") {
          let emb = embeddingOverrideConfig(config.embeddings, embeddingsProvider, model);
          if (emb.provider === "custom") {
            emb = {
              ...emb,
              ...(customUrl !== undefined ? { customUrl: customUrl.trim() } : {}),
              ...(customModel !== undefined ? { customModel: customModel.trim() } : {}),
              ...(customApiKeyEnv !== undefined ? { customApiKeyEnv: customApiKeyEnv.trim() } : {}),
              ...(customApiKey !== undefined ? { customApiKey: customApiKey.trim() } : {}),
              model: (customModel ?? model ?? emb.customModel ?? "").trim(),
            };
          }
          const testConfig = { ...config, embeddings: emb };
          const started = Date.now();
          try {
            const vectors = await embedTexts(["health check"], testConfig, 10_000, {
              db: poolProvider(),
              telemetry: { feature: "models_test", operation: "embedding_test", actor: OWNER_AGENT_ID },
            });
            return {
              ok: true,
              role,
              provider: emb.provider,
              model: emb.model,
              dim: vectors[0]?.length ?? 0,
              latencyMs: Date.now() - started,
            };
          } catch (error) {
            return {
              ok: false,
              role,
              provider: emb.provider,
              model: emb.model,
              latencyMs: Date.now() - started,
              error: sanitizeProviderError(error),
            };
          }
        }
        if (role === "decisions") {
          const result = await testDecisionProvider(config, {
            provider,
            model,
            db: poolProvider(),
            telemetry: { feature: "models_test", operation: "decision_test", actor: OWNER_AGENT_ID },
          });
          return { ...result, role };
        }
        throw new BrainError("invalid", 'role must be "embeddings" or "decisions".');
      }),

    "models.config": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const keys: Array<keyof ModelsConfigPatch> = [
          "embeddingsProvider",
          "embeddingsModel",
          "embeddingsLocalUrl",
          "embeddingsLocalModel",
          "embeddingsGoUrl",
          "embeddingsGoModel",
          "embeddingsCustomUrl",
          "embeddingsCustomModel",
          "embeddingsCustomApiKeyEnv",
          "embeddingsCustomApiKey",
          "embeddingsCustomHeaders",
          "decisionsProvider",
          "decisionsModel",
          "decisionsLocalUrl",
          "decisionsLocalModel",
          "decisionsGoUrl",
          "decisionsGoModel",
        ];
        const patch: ModelsConfigPatch = {};
        for (const key of keys) {
          if (input[key] !== undefined) {
            (patch as Record<string, unknown>)[key] = input[key];
          }
        }
        const pool = poolProvider();
        if (Object.keys(patch).length === 0) {
          return {
            ...(await getModelsStatus(pool, loadConfig())),
            envOverrides: [] as string[],
            embeddingsChanged: false,
            decisionsChanged: false,
            reembedRequired: false,
          };
        }
        const updated = updateModelsConfig(patch);
        const status = await getModelsStatus(pool, loadConfig());
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "models_config",
          allowed: true,
          detail: {
            changedKeys: Object.keys(patch).sort(),
            embeddingsProvider: updated.embeddings.provider,
            embeddingsModel: updated.embeddings.model,
            decisionsProvider: updated.decisions.provider,
            decisionsModel: updated.decisions.model,
            embeddingsChanged: updated.embeddingsChanged,
            decisionsChanged: updated.decisionsChanged,
          },
        });
        return {
          ...status,
          envOverrides: updated.envOverrides,
          embeddingsChanged: updated.embeddingsChanged,
          decisionsChanged: updated.decisionsChanged,
          reembedRequired: updated.embeddingsChanged,
        };
      }),

    "models.reembedEmbeddings": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        if (input.confirm !== true) throw new BrainError("invalid", "confirm must be true to re-embed all vectors.");
        const pool = poolProvider();
        const result = await reembedAllModelEmbeddings(pool, loadConfig());
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "models_reembed",
          allowed: result.ok,
          detail: {
            ok: result.ok,
            chunksEmbedded: result.chunks.embedded,
            chunksRemaining: result.chunks.remaining,
            ontologyEmbedded: result.ontology.embedded,
            ontologyRemaining: result.ontology.remaining,
            durationMs: result.durationMs,
            error: result.error ?? null,
          },
        });
        return { ...result, embeddings: (await getModelsStatus(pool, loadConfig())).embeddings };
      }),

    // -- council (Autonomy Review Council) -----------------------------------
    "council.status": (_rawInput, context) =>
      guard(context, async () => {
        return { ...(await getCouncilStatus(poolProvider(), loadConfig())) };
      }),

    "council.runs.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const limit = input.limit !== undefined ? intOption(input.limit, "limit", 50, 1, 200) : 50;
        const offset = input.offset !== undefined ? intOption(input.offset, "offset", 0, 0, 100000) : 0;
        return await listCouncilRuns(poolProvider(), {
          status: optionalString(input.status, "status"),
          finalAction: optionalString(input.finalAction, "finalAction"),
          sourceKind: optionalString(input.sourceKind, "sourceKind"),
          limit,
          offset,
        });
      }),

    "council.run.show": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        return await getCouncilRunDetail(poolProvider(), id);
      }),

    "council.run.start": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const rawTargetKind = requiredText(input.targetKind, "targetKind");
        const targetKind =
          rawTargetKind === "wiki_page" || rawTargetKind === "page" ? "wiki_page" : rawTargetKind;
        if (targetKind !== "item" && targetKind !== "episode" && targetKind !== "wiki_page") {
          throw new BrainError("invalid", 'targetKind must be "item", "episode", or "wiki_page".');
        }
        const targetId = requiredText(input.targetId, "targetId");
        const modeRaw = optionalString(input.mode, "mode");
        if (modeRaw && modeRaw !== "shadow" && modeRaw !== "auto") {
          throw new BrainError("invalid", 'mode must be "shadow" or "auto".');
        }
        const pool = poolProvider();
        const brainConfig = loadConfig();
        const detail = await runCouncilTargetNow(pool, {
          brainConfig,
          targetKind,
          targetId,
          sourceKind:
            targetKind === "item" ? "manual_item" : targetKind === "episode" ? "manual_episode" : "wiki_page",
          mode: (modeRaw as "shadow" | "auto" | undefined) ?? undefined,
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_manual_run",
          allowed: detail.run.status !== "failed",
          detail: {
            runId: detail.run.id,
            targetKind,
            targetId,
            mode: detail.run.mode,
            status: detail.run.status,
            finalAction: detail.run.finalAction,
          },
        });
        return detail;
      }),

    "council.retry": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        const run = await retryCouncilRun(pool, id);
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_retry",
          allowed: true,
          detail: { runId: id },
        });
        return { run };
      }),

    "council.cancel": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const pool = poolProvider();
        const run = await cancelCouncilRun(pool, id);
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_cancel",
          allowed: true,
          detail: { runId: id },
        });
        return { run };
      }),

    "council.restore": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const runId = requiredText(input.runId, "runId");
        return await restoreCouncilRun(poolProvider(), runId, "owner");
      }),

    "council.resetCircuit": (_rawInput, context) =>
      guard(context, async () => {
        const pool = poolProvider();
        resetCouncilCircuit(pool);
        try {
          await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'");
        } catch {
          // pre-migration table may be absent
        }
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_reset_circuit",
          allowed: true,
          detail: {},
        });
        return { ok: true, circuitOpen: false };
      }),

    "council.retryDeferred": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const all = input.all === true;
        const result = await retryDeferredCouncilRuns(poolProvider(), { all });
        await recordAudit(poolProvider(), {
          agentId: OWNER_AGENT_ID,
          action: "council_retry_deferred",
          allowed: true,
          detail: { all, ...result },
        });
        return result;
      }),

    "council.exceptions": (_rawInput, context) =>
      guard(context, async () => {
        const pool = poolProvider();
        const [items, episodes, pages, view] = await Promise.all([
          listPendingReview(pool),
          listPendingEpisodes(pool),
          listPendingPageDrafts(pool, 100),
          getNotificationsView(pool, { limit: 50, unreadOnly: false }),
        ]);
        const notifications = (view.items ?? []).filter(
          (n: any) => !n.read && (n.kind === "review_pending" || n.kind === "system"),
        );
        return {
          pendingReview: { items: items.length, episodes: episodes.length, pageDrafts: pages.length },
          notifications,
        };
      }),

    "council.reconsider": (_rawInput, context) =>
      guard(context, async () => {
        return await sweepCouncilReconsiderations(poolProvider(), loadConfig());
      }),

    "council.calibration": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const days = input.days !== undefined ? intOption(input.days, "days", 30, 1, 3650) : 30;
        return await getCouncilCalibration(poolProvider(), days);
      }),

    "council.curate": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const runId = requiredText(input.runId, "runId");
        const pool = poolProvider();
        const result = await curateCouncilRun(pool, runId, { force: true });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_curate",
          allowed: Boolean(result.item),
          detail: {
            runId,
            created: result.created,
            itemId: result.item?.id ?? null,
            skippedReason: result.skippedReason ?? null,
          },
        });
        return result;
      }),

    "council.revisions.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const limit = input.limit !== undefined ? intOption(input.limit, "limit", 50, 1, 200) : 50;
        const requests = await listRevisionRequests(pool, {
          status: optionalString(input.status, "status"),
          targetKind: optionalString(input.targetKind, "targetKind"),
          targetId: optionalString(input.targetId, "targetId"),
          councilRunId: optionalString(input.councilRunId, "councilRunId"),
          limit,
        });
        const revisions = requests.map((r) => {
          const diff = (r.diff ?? {}) as Record<string, unknown>;
          const proposal = (r.proposal ?? {}) as Record<string, unknown>;
          const base = (r.baseSnapshot ?? {}) as Record<string, unknown>;
          return {
            id: r.id,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            councilRunId: r.councilRunId,
            nextRunId: r.nextRunId,
            targetKind: r.targetKind,
            targetId: r.targetId,
            targetTitle: typeof r.metadata.targetTitle === "string" ? r.metadata.targetTitle : (base.title ?? null),
            sourceSessionId: r.sourceSessionId,
            sourceDirectory: r.sourceDirectory,
            sourceAgent: r.sourceAgent,
            round: r.round,
            status: r.status,
            attempts: r.attempts,
            deferReason: r.deferReason,
            nextAttemptAt: r.nextAttemptAt,
            error: r.error,
            startedAt: r.startedAt,
            repliedAt: r.repliedAt,
            appliedAt: r.appliedAt,
            generateTokens: r.generateTokens,
            generateCostUsd: r.generateCostUsd,
            generateModel: r.generateModel,
            changeSummary: typeof proposal.changeSummary === "string" ? proposal.changeSummary : null,
            unresolved: Array.isArray(proposal.unresolved) ? proposal.unresolved : [],
            changedFields: Array.isArray(diff.changedFields) ? diff.changedFields : [],
            diffSummary: typeof diff.summary === "string" ? diff.summary : null,
          };
        });
        return { revisions, total: revisions.length };
      }),

    "council.revision.show": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        return await getRevisionShow(poolProvider(), id);
      }),

    "council.revision.cancel": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const request = await cancelRevisionRequest(poolProvider(), id, "cancelled by owner");
        return { request };
      }),

    "council.revision.request": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const runId = requiredText(input.runId, "runId");
        const pool = poolProvider();
        const request = await requestRevisionForCompletedRun(pool, runId);
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_revision_request",
          allowed: true,
          detail: {
            requestId: request.id,
            runId,
            targetKind: request.targetKind,
            targetId: request.targetId,
            round: request.round,
            mode: "btw",
          },
        });
        return { request };
      }),

    "council.revision.fresh": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const kind = requiredText(input.targetKind, "targetKind") as RevisionTargetKind;
        const allowedKinds: RevisionTargetKind[] = ["item", "episode", "ontology_term", "ontology_sql_attribute", "ontology_join", "wiki_page"];
        if (!allowedKinds.includes(kind)) {
          throw new BrainError("invalid", `targetKind must be one of: ${allowedKinds.join(", ")}.`);
        }
        const targetId = requiredText(input.targetId, "targetId");
        const pool = poolProvider();
        const request = await requestFreshRevisionForTarget(pool, {
          targetKind: kind,
          targetId,
          runId: optionalString(input.runId, "runId"),
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_revision_request",
          allowed: true,
          detail: {
            requestId: request.id,
            runId: request.councilRunId,
            targetKind: request.targetKind,
            targetId: request.targetId,
            round: request.round,
            mode: "fresh",
          },
        });
        return { request };
      }),

    "council.config": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const patch: CouncilConfigPatch = {};
        if (input.enabled !== undefined) {
          if (typeof input.enabled !== "boolean") throw new BrainError("invalid", "enabled must be true or false.");
          patch.enabled = input.enabled;
        }
        if (input.mode !== undefined) {
          if (input.mode !== "shadow" && input.mode !== "auto") {
            throw new BrainError("invalid", 'mode must be "shadow" or "auto".');
          }
          patch.mode = input.mode;
        }
        if (input.seats !== undefined) {
          if (!isPlainObject(input.seats)) throw new BrainError("invalid", "seats must be an object.");
          patch.seats = input.seats as any;
        }
        if (input.triageEnabled !== undefined) {
          if (typeof input.triageEnabled !== "boolean") {
            throw new BrainError("invalid", "triageEnabled must be true or false.");
          }
          patch.triageEnabled = input.triageEnabled;
        }
        if (input.auto !== undefined) {
          if (!isPlainObject(input.auto)) throw new BrainError("invalid", "auto must be an object.");
          patch.auto = input.auto as any;
        }
        if (input.curation !== undefined) {
          if (!isPlainObject(input.curation)) throw new BrainError("invalid", "curation must be an object.");
          patch.curation = input.curation as any;
        }
        if (input.revision !== undefined) {
          if (!isPlainObject(input.revision)) throw new BrainError("invalid", "revision must be an object.");
          patch.revision = input.revision as any;
        }
        if (input.ownerPolish !== undefined) {
          if (!isPlainObject(input.ownerPolish)) throw new BrainError("invalid", "ownerPolish must be an object.");
          patch.ownerPolish = input.ownerPolish as any;
        }
        if (input.ownerRouting !== undefined) {
          if (!isPlainObject(input.ownerRouting)) throw new BrainError("invalid", "ownerRouting must be an object.");
          patch.ownerRouting = input.ownerRouting as any;
        }
        if (input.resilience !== undefined) {
          if (!isPlainObject(input.resilience)) throw new BrainError("invalid", "resilience must be an object.");
          patch.resilience = input.resilience as any;
        }
        if (input.reconsideration !== undefined) {
          if (!isPlainObject(input.reconsideration)) throw new BrainError("invalid", "reconsideration must be an object.");
          patch.reconsideration = input.reconsideration as any;
        }
        for (const key of [
          "maxConcurrency",
          "seatTimeoutMs",
          "runTimeoutMs",
          "evidenceMaxChars",
          "sweepMs",
        ] as const) {
          if (input[key] !== undefined) {
            const n = Number(input[key]);
            if (!Number.isFinite(n)) throw new BrainError("invalid", `${key} must be a number.`);
            (patch as Record<string, unknown>)[key] = n;
          }
        }
        const pool = poolProvider();
        if (Object.keys(patch).length === 0) {
          const info = councilConfigInfo(loadConfig());
          return {
            ...info,
            envOverrides: [] as string[],
            configChanged: false,
          };
        }
        const updated = updateCouncilConfig(patch);
        const snapshot = buildCouncilPolicySnapshot(updated.council);
        const policyVersion = councilPolicyVersion(snapshot);
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "council_config",
          allowed: true,
          detail: {
            changedKeys: Object.keys(patch).sort(),
            enabled: updated.council.enabled,
            mode: updated.council.mode,
            configChanged: updated.configChanged,
            policyVersion,
          },
        });
        return {
          council: updated.council,
          configPath: updated.configPath,
          envOverrides: updated.envOverrides,
          configChanged: updated.configChanged,
          policyVersion,
          policySnapshot: snapshot,
        };
      }),

    // -- notifications -------------------------------------------------------
    "notifications.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const limit = intOption(input.limit, "limit", 50, 1, 200);
        const unreadOnlyInput = optionalBoolean(input.unreadOnly, "unreadOnly");
        const includeReadInput = optionalBoolean(input.includeRead, "includeRead");
        const unreadOnly = Boolean(unreadOnlyInput) || includeReadInput === false;
        const view = await getNotificationsView(poolProvider(), { limit, unreadOnly });
        return { ...view, hasUnread: view.unreadCount > 0 };
      }),

    "notifications.markRead": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const all = optionalBoolean(input.all, "all");
        const id = optionalString(input.id, "id");
        if (all === true || !id) {
          const result = await markAllNotificationsRead(pool);
          return { ...result };
        }
        const result = await markNotificationRead(pool, id);
        return { ...result };
      }),

    "notifications.markAllRead": (_rawInput, context) =>
      guard(context, async () => {
        const result = await markAllNotificationsRead(poolProvider());
        return { ...result };
      }),

    "notifications.dismiss": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const id = requiredText(input.id, "id");
        const result = await dismissNotification(poolProvider(), id);
        return { ...result };
      }),

    // -- ontology ------------------------------------------------------------
    "ontology.overview": (_rawInput, context) =>
      guard(context, async () => {
        return { ...(await getOntologyOverview(poolProvider())) };
      }),

    "ontology.sources.list": (_rawInput, context) =>
      guard(context, async () => {
        return { sources: await listOntologySources(poolProvider()) };
      }),

    "ontology.source.test": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return await testOntologySource(poolProvider(), requiredText(input.slug, "slug"));
      }),

    "ontology.source.update": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const slug = requiredText(input.slug, "slug");
        const patch: Record<string, unknown> = {};
        for (const key of ["name", "description", "scope", "status"] as const) {
          if (input[key] !== undefined) patch[key === "scope" ? "scopeSlug" : key] = optionalString(input[key], key);
        }
        if (input.allowedSchemas !== undefined) {
          patch.allowedSchemas = Array.isArray(input.allowedSchemas)
            ? stringArrayValue(input.allowedSchemas, "allowedSchemas")
            : String(input.allowedSchemas);
        }
        if (input.sensitivity !== undefined) patch.sensitivity = validateSensitivity(input.sensitivity);
        return { source: await updateOntologySource(poolProvider(), slug, patch, OWNER_AGENT_ID) };
      }),

    "ontology.introspect": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return await introspectOntologySource(poolProvider(), requiredText(input.slug, "slug"), OWNER_AGENT_ID);
      }),

    "ontology.profile": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const tables = input.tables === undefined ? undefined : stringArrayValue(input.tables, "tables");
        return await profileOntologySource(poolProvider(), requiredText(input.slug, "slug"), {
          tables,
          sampleValues: optionalBoolean(input.sampleValues, "sampleValues"),
          maxTables: input.maxTables === undefined ? undefined : intOption(input.maxTables, "maxTables", 50, 1, 200),
          actor: OWNER_AGENT_ID,
        });
      }),

    "ontology.compile.start": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const result = await compileOntologySource(poolProvider(), requiredText(input.slug, "slug"), {
          entityIds: input.entityIds === undefined ? undefined : stringArrayValue(input.entityIds, "entityIds"),
          force: optionalBoolean(input.force, "force"),
          dryRun: optionalBoolean(input.dryRun, "dryRun"),
          trigger: "manual",
          actor: OWNER_AGENT_ID,
        });
        return { ...result };
      }),

    "ontology.compile.status": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const runId = optionalString(input.runId, "runId");
        return { run: await getOntologyCompileRun(poolProvider(), runId) };
      }),

    "ontology.schedule.status": (_rawInput, context) =>
      guard(context, async () => {
        const pool = poolProvider();
        const cfg = loadOntologyConfig();
        const sources = await listOntologySources(pool);
        const runs = await pool.query(
          `SELECT id, source_id, trigger, status, model, agent, entities_total, candidates_created,
                  started_at, finished_at, error, metadata, created_at
             FROM ontology_compile_runs
            WHERE trigger = 'scheduled'
            ORDER BY created_at DESC LIMIT 15`,
        ).catch(() => ({ rows: [] as any[] }));
        return {
          config: {
            scheduledEnabled: cfg.scheduledEnabled,
            scheduleIntervalHours: cfg.scheduleIntervalHours,
            scheduleOnSchemaChange: cfg.scheduleOnSchemaChange,
            compileModel: cfg.compileModel,
            compileAgent: cfg.compileAgent,
          },
          sources,
          recentScheduledRuns: runs.rows,
        };
      }),

    "ontology.schedule.run": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const result = await sweepOntologySchedule(pool, {
          force: optionalBoolean(input.force, "force") === true,
          forceCompile: optionalBoolean(input.forceCompile, "forceCompile") === true,
        });
        await recordAudit(pool, {
          agentId: OWNER_AGENT_ID,
          action: "ontology_schedule_manual_run",
          allowed: true,
          detail: {
            checked: result.checked,
            compiled: result.compiled,
            skipped: result.skipped,
            errors: result.errors,
          },
        });
        return { ...result };
      }),

    "ontology.entities.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const result = await listOntologyEntities(poolProvider(), {
          source: optionalString(input.source, "source"),
          query: optionalString(input.query, "query"),
          status: optionalString(input.status, "status"),
          limit: input.limit === undefined ? undefined : intOption(input.limit, "limit", 200, 1, 500),
          offset: offsetOption(input.offset),
        });
        return { ...result };
      }),

    "ontology.entity.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const access = await loadAccess(pool, OWNER_AGENT_ID);
        return { entity: await getOntologyEntityDetail(pool, access, requiredText(input.id, "id"), { includeDrafts: true }) };
      }),

    "ontology.terms.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const result = await listOntologyTerms(poolProvider(), {
          source: optionalString(input.source, "source"),
          status: optionalString(input.status, "status"),
          kind: optionalString(input.kind, "kind"),
          query: optionalString(input.query, "query"),
          limit: input.limit === undefined ? undefined : intOption(input.limit, "limit", 100, 1, 300),
          offset: offsetOption(input.offset),
        });
        return { ...result };
      }),

    "ontology.term.get": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const access = await loadAccess(pool, OWNER_AGENT_ID);
        return { term: await getOntologyTermDetail(pool, access, requiredText(input.id, "id"), { includeDrafts: true }) };
      }),

    "ontology.graph": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const access = await loadAccess(pool, OWNER_AGENT_ID);
        const seed = await resolveOntologyGraphSeed(pool, access, {
          id: optionalString(input.id, "id"),
          term: optionalString(input.term, "term"),
          source: optionalString(input.source, "source"),
        });
        if (!seed) throw new BrainError("not_found", "Certified ontology object not found.");
        const depth = clampIntOption(input.depth, "depth", 2, 1, 4);
        const limit = clampIntOption(input.limit, "limit", 24, 1, 80);
        const result = await exploreOntologyFromNode(pool, access, seed, {
          maxDepth: depth,
          maxRows: limit * 4,
          maxOntologyNodes: limit,
          maxMemoryNodes: Math.min(limit, 24),
        });
        return { depth, ...result };
      }),

    "ontology.term.save": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const columns = Array.isArray(input.columns) ? input.columns : undefined;
        const term = await saveOntologyTerm(
          poolProvider(),
          {
            id: optionalString(input.id, "id"),
            sourceId: optionalString(input.sourceId, "sourceId"),
            source: optionalString(input.source, "source"),
            slug: optionalString(input.slug, "slug"),
            name: requiredText(input.name, "name"),
            aliases: input.aliases === undefined ? undefined : stringArrayValue(input.aliases, "aliases"),
            kind: optionalString(input.kind, "kind"),
            definition: optionalString(input.definition, "definition"),
            scopeSlug: optionalString(input.scope, "scope"),
            sensitivity: input.sensitivity === undefined ? undefined : validateSensitivity(input.sensitivity),
            columns,
            generationStatus: optionalString(input.generationStatus, "generationStatus"),
          },
          OWNER_AGENT_ID,
        );
        return { term };
      }),

    "ontology.term.certify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { term: await reviewOntologyTerm(poolProvider(), requiredText(input.id, "id"), "certify", OWNER_AGENT_ID) };
      }),

    "ontology.term.reject": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return {
          term: await reviewOntologyTerm(
            poolProvider(),
            requiredText(input.id, "id"),
            "reject",
            OWNER_AGENT_ID,
            optionalString(input.reason, "reason") ?? "",
          ),
        };
      }),

    "ontology.term.deprecate": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return {
          term: await reviewOntologyTerm(
            poolProvider(),
            requiredText(input.id, "id"),
            "deprecate",
            OWNER_AGENT_ID,
            optionalString(input.reason, "reason") ?? "",
          ),
        };
      }),

    "ontology.sqlAttributes.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const attributes = await listOntologySqlAttributes(poolProvider(), {
          termId: optionalString(input.termId, "termId"),
          status: optionalString(input.status, "status"),
        });
        return { attributes };
      }),

    "ontology.sqlAttribute.save": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const attribute = await saveOntologySqlAttribute(
          poolProvider(),
          {
            id: optionalString(input.id, "id"),
            termId: requiredText(input.termId, "termId"),
            name: requiredText(input.name, "name"),
            slug: optionalString(input.slug, "slug"),
            description: optionalString(input.description, "description"),
            sqlExpression: requiredText(input.sqlExpression, "sqlExpression"),
            returnType: optionalString(input.returnType, "returnType"),
            dependsOnTerms: input.dependsOnTerms === undefined ? undefined : stringArrayValue(input.dependsOnTerms, "dependsOnTerms"),
            dependsOnJoins: input.dependsOnJoins === undefined ? undefined : stringArrayValue(input.dependsOnJoins, "dependsOnJoins"),
          },
          OWNER_AGENT_ID,
        );
        return { attribute };
      }),

    "ontology.sqlAttribute.certify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { attribute: await reviewOntologySqlAttribute(poolProvider(), requiredText(input.id, "id"), "certify", OWNER_AGENT_ID) };
      }),

    "ontology.sqlAttribute.reject": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { attribute: await reviewOntologySqlAttribute(poolProvider(), requiredText(input.id, "id"), "reject", OWNER_AGENT_ID) };
      }),

    "ontology.sqlAttribute.deprecate": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { attribute: await reviewOntologySqlAttribute(poolProvider(), requiredText(input.id, "id"), "deprecate", OWNER_AGENT_ID) };
      }),

    "ontology.joins.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const result = await listOntologyJoins(poolProvider(), {
          source: optionalString(input.source, "source"),
          status: optionalString(input.status, "status"),
          limit: input.limit === undefined ? undefined : intOption(input.limit, "limit", 150, 1, 500),
          offset: offsetOption(input.offset),
        });
        return { ...result };
      }),

    "ontology.join.save": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const join = await saveOntologyJoin(
          poolProvider(),
          {
            id: optionalString(input.id, "id"),
            sourceId: optionalString(input.sourceId, "sourceId"),
            source: optionalString(input.source, "source"),
            leftEntityId: requiredText(input.leftEntityId, "leftEntityId"),
            leftColumns: stringArrayValue(input.leftColumns, "leftColumns"),
            rightEntityId: requiredText(input.rightEntityId, "rightEntityId"),
            rightColumns: stringArrayValue(input.rightColumns, "rightColumns"),
            joinType: optionalString(input.joinType, "joinType"),
            description: optionalString(input.description, "description"),
            isDefault: optionalBoolean(input.isDefault, "isDefault"),
          },
          OWNER_AGENT_ID,
        );
        return { join };
      }),

    "ontology.join.certify": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { join: await reviewOntologyJoin(poolProvider(), requiredText(input.id, "id"), "certify", OWNER_AGENT_ID) };
      }),

    "ontology.join.reject": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { join: await reviewOntologyJoin(poolProvider(), requiredText(input.id, "id"), "reject", OWNER_AGENT_ID) };
      }),

    "ontology.join.deprecate": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return { join: await reviewOntologyJoin(poolProvider(), requiredText(input.id, "id"), "deprecate", OWNER_AGENT_ID) };
      }),

    "ontology.bulkReview": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const action = requiredText(input.action, "action");
        if (action !== "certify" && action !== "reject") {
          throw new BrainError("invalid", "action must be certify or reject.");
        }
        const pool = poolProvider();
        const reason = redactSecrets(optionalString(input.reason, "reason") ?? "bulk review by owner");
        const termIds = Array.isArray(input.termIds) ? input.termIds.map(String).filter(Boolean) : [];
        const joinIds = Array.isArray(input.joinIds) ? input.joinIds.map(String).filter(Boolean) : [];
        const attributeIds = Array.isArray(input.attributeIds) ? input.attributeIds.map(String).filter(Boolean) : [];
        if (termIds.length + joinIds.length + attributeIds.length === 0) {
          throw new BrainError("invalid", "No ontology drafts selected.");
        }
        if (termIds.length + joinIds.length + attributeIds.length > 200) {
          throw new BrainError("invalid", "Too many ontology drafts selected (max 200).");
        }
        const reviewed = { terms: 0, joins: 0, attributes: 0, failed: 0 };
        const errors: Array<{ kind: string; id: string; error: string }> = [];
        for (const id of termIds) {
          try {
            await reviewOntologyTerm(pool, id, action, OWNER_AGENT_ID, action === "reject" ? reason : "");
            reviewed.terms += 1;
          } catch (error) {
            reviewed.failed += 1;
            errors.push({ kind: "ontology_term", id, error: error instanceof BrainError ? error.message : "failed" });
          }
        }
        for (const id of joinIds) {
          try {
            await reviewOntologyJoin(pool, id, action, OWNER_AGENT_ID);
            reviewed.joins += 1;
          } catch (error) {
            reviewed.failed += 1;
            errors.push({ kind: "ontology_join", id, error: error instanceof BrainError ? error.message : "failed" });
          }
        }
        for (const id of attributeIds) {
          try {
            await reviewOntologySqlAttribute(pool, id, action, OWNER_AGENT_ID);
            reviewed.attributes += 1;
          } catch (error) {
            reviewed.failed += 1;
            errors.push({ kind: "ontology_sql_attribute", id, error: error instanceof BrainError ? error.message : "failed" });
          }
        }
        return { action, reviewed, errors };
      }),

    "ontology.links.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return {
          links: await listOntologyLinks(poolProvider(), {
            ontologyKind: requiredText(input.ontologyKind, "ontologyKind"),
            ontologyId: requiredText(input.ontologyId, "ontologyId"),
          }),
        };
      }),

    "ontology.link.add": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const link = await addOntologyLink(
          poolProvider(),
          {
            ontologyKind: requiredText(input.ontologyKind, "ontologyKind"),
            ontologyId: requiredText(input.ontologyId, "ontologyId"),
            targetKind: requiredText(input.targetKind, "targetKind"),
            targetId: requiredText(input.targetId, "targetId"),
            relation: optionalString(input.relation, "relation"),
            note: optionalString(input.note, "note"),
          },
          OWNER_AGENT_ID,
        );
        return { link };
      }),

    "ontology.link.remove": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        return await removeOntologyLink(poolProvider(), requiredText(input.id, "id"), OWNER_AGENT_ID);
      }),

    "ontology.search": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const access = await loadAccess(pool, OWNER_AGENT_ID);
        const includeDrafts = input.includeDrafts === undefined ? true : Boolean(optionalBoolean(input.includeDrafts, "includeDrafts"));
        const result = await searchOntology(pool, access, {
          query: optionalString(input.query, "query") ?? "",
          source: optionalString(input.source, "source"),
          kinds: input.kinds === undefined ? undefined : stringArrayValue(input.kinds, "kinds"),
          limit: input.limit === undefined ? undefined : intOption(input.limit, "limit", 8, 1, 20),
          includeDrafts,
        });
        return { ...result };
      }),

    "ontology.query": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const pool = poolProvider();
        const access = await loadAccess(pool, OWNER_AGENT_ID);
        const terms = input.terms === undefined ? [] : stringArrayValue(input.terms, "terms");
        if (terms.length === 0) throw new BrainError("invalid", "terms is required: pass certified grounding term ids or slugs.");
        const result = await runOntologyQuery(pool, access, {
          source: requiredText(input.source, "source"),
          sql: requiredText(input.sql, "sql"),
          terms,
          maxRows: input.maxRows === undefined ? undefined : intOption(input.maxRows, "maxRows", 100, 1, 200),
          question: optionalString(input.question, "question"),
          agentId: OWNER_AGENT_ID,
          sessionId: "rpc-ontology-test",
        });
        return { ...result };
      }),

    "ontology.history.list": (rawInput, context) =>
      guard(context, async () => {
        const input = (rawInput ?? {}) as Record<string, any>;
        const result = await listOntologyQueries(poolProvider(), {
          source: optionalString(input.source, "source"),
          status: optionalString(input.status, "status"),
          limit: input.limit === undefined ? undefined : intOption(input.limit, "limit", 50, 1, 200),
          offset: offsetOption(input.offset),
        });
        return { ...result };
      }),
  };

  return handlers;
}
