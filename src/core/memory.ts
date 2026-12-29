import type { Pool, PoolClient } from "pg";
import { existsSync } from "node:fs";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { Queryable } from "./db.ts";
import { withTransaction } from "./db.ts";
import { councilScopeAllowed, loadConfig, type BrainConfig, type CouncilAutoCategory } from "./config.ts";
import { BrainError } from "./errors.ts";
import {
  assertCanRead,
  assertCanWrite,
  canReadItem,
  loadAccess,
  readFilterArrays,
  requireScope,
  reviewRequired,
  type Access,
} from "./policy.ts";
import { chunkText, excerpt, normalizeAliases, redactSecrets, sha256, summarizeText } from "./text.ts";
import { embedQuery, embeddingStateMatches, tryEmbedChunkIds, vectorLiteral } from "./embed.ts";
import { shortestGraphPath, traverseMemoryGraph } from "./graph.ts";
import {
  ALL_GRAPH_EDGE_TYPES,
  MEMORY_EDGE_TYPES,
  type TypedGraphStart,
} from "./graph-types.ts";
import {
  exploreOntologyForTargets,
  exploreOntologyFromNode,
  hydrateOntologyNodesByKeys,
  hydratePagesByIds,
  graphNodeRefKey,
  parseGraphNodeRef,
  resolveReadablePathNode,
  type GraphMemorySummary,
  type OntologyGraphExpansion,
  type OntologyGraphNode,
} from "./ontology-graph.ts";
import {
  decisionMetadataForOwner,
  latestCompletedCouncilRun,
  recordCouncilDecisionEvent,
  type CouncilRunSnapshot,
} from "./council-feedback.ts";
import { cancelActiveRevisionRequestsForTarget } from "./council-revisions.ts";
import { matchOwnerRoutingRule } from "./council-policy.ts";
import { notifyOwnerRoutedCandidate } from "./council-alerts.ts";
import { createNotification } from "./notifications.ts";
import {
  listCertifiedOntologyLinksForTargets,
  type CertifiedOntologyLink,
} from "./ontology-links.ts";

export const ITEM_KINDS = [
  "fact",
  "preference",
  "person",
  "project",
  "decision",
  "lesson",
  "research",
  "observation",
  "event",
  "task",
  "mental_model",
  "note",
] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];

export const EDGE_TYPES = MEMORY_EDGE_TYPES;

export type EdgeType = (typeof EDGE_TYPES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RRF_K = 60;

export interface Item {
  id: string;
  kind: ItemKind;
  scopeId: string;
  scopeSlug: string;
  title: string;
  body: string;
  summary: string;
  attributes: Record<string, unknown>;
  sensitivity: number;
  status: string;
  confidence: number;
  importance: number;
  validFrom: string | null;
  validTo: string | null;
  recordedAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
  createdBy: string;
  supersededBy: string | null;
  metadata: Record<string, unknown>;
  aliases: string[];
  verified: boolean;
  verifiedBy: string | null;
  verificationTags: string[];
}

export interface EdgeView {
  id: string;
  fromId: string;
  toId: string;
  fromTitle: string;
  toTitle: string;
  fromKind: string;
  toKind: string;
  type: string;
  note: string;
  weight: number;
  status: string;
}

export interface Page {
  id: string;
  slug: string;
  title: string;
  body: string;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  status: string;
  version: number;
  compiledFrom: unknown;
  createdAt: string;
  updatedAt: string;
  aliases: string[];
  verified: boolean;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationTags: string[];
  metadata: Record<string, unknown>;
  createdBy: string;
  pendingDraft?: boolean;
  councilRunId?: string | null;
  ownerPolishQueued?: boolean;
  ownerPolishRequestId?: string | null;
}

export interface Source {
  id: string;
  kind: string;
  uri: string | null;
  title: string;
  contentHash: string | null;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  retrievedAt: string;
  metadata: Record<string, unknown>;
}

interface SourceRow {
  id: string;
  kind: string;
  uri: string | null;
  title: string;
  content_hash: string | null;
  scope_id: string;
  scope_slug: string;
  sensitivity: number;
  retrieved_at: unknown;
  metadata: Record<string, unknown>;
}

function mapSource(row: SourceRow): Source {
  return {
    id: row.id,
    kind: row.kind,
    uri: row.uri,
    title: row.title,
    contentHash: row.content_hash,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    retrievedAt: toIsoRequired(row.retrieved_at),
    metadata: row.metadata ?? {},
  };
}

export interface Episode {
  id: string;
  sessionId: string | null;
  agentId: string | null;
  directory: string | null;
  title: string;
  summary: string;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  endedAt: string;
  verificationTags?: string[];
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toIsoRequired(value: unknown): string {
  return toIso(value) ?? new Date(0).toISOString();
}

interface ItemRow {
  id: string;
  kind: ItemKind;
  scope_id: string;
  scope_slug: string;
  title: string;
  body: string;
  summary: string;
  attributes: Record<string, unknown>;
  sensitivity: number;
  status: string;
  confidence: string | number;
  importance: number;
  valid_from: unknown;
  valid_to: unknown;
  recorded_at: unknown;
  updated_at: unknown;
  last_verified_at: unknown;
  created_by: string;
  superseded_by: string | null;
  metadata: Record<string, unknown>;
  aliases: string[] | null;
  verified: boolean | null;
  verified_by: string | null;
  verification_tags?: string[] | null;
}

function mapItem(row: ItemRow): Item {
  return {
    id: row.id,
    kind: row.kind,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    title: row.title,
    body: row.body,
    summary: row.summary,
    attributes: row.attributes ?? {},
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
    supersededBy: row.superseded_by,
    metadata: row.metadata ?? {},
    aliases: row.aliases ?? [],
    verified: Boolean(row.verified),
    verifiedBy: row.verified_by ?? null,
    verificationTags: Array.isArray(row.verification_tags)
      ? row.verification_tags
      : row.verified
        ? ["owner_verified"]
        : [],
  };
}

const ITEM_SELECT = `
  SELECT i.id, i.kind, i.scope_id, s.slug AS scope_slug, i.title, i.body, i.summary,
         i.attributes, i.sensitivity, i.status, i.confidence, i.importance,
         i.valid_from, i.valid_to, i.recorded_at, i.updated_at, i.last_verified_at,
         i.created_by, i.superseded_by, i.metadata, i.aliases, i.verified, i.verified_by, i.verification_tags
    FROM items i
    JOIN scopes s ON s.id = i.scope_id
`;

interface PageRow {
  id: string;
  slug: string;
  title: string;
  body: string;
  scope_id: string;
  scope_slug: string;
  sensitivity: number;
  status: string;
  version: number;
  compiled_from: unknown;
  created_at: unknown;
  updated_at: unknown;
  aliases?: string[] | null;
  verified?: boolean | null;
  verified_by?: string | null;
  verified_at?: unknown;
  verification_tags?: string[] | null;
  metadata?: Record<string, unknown> | null;
  created_by?: string | null;
}

function mapPage(row: PageRow): Page {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    body: row.body,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    status: row.status,
    version: row.version,
    compiledFrom: row.compiled_from,
    createdAt: toIsoRequired(row.created_at),
    updatedAt: toIsoRequired(row.updated_at),
    aliases: row.aliases ?? [],
    verified: Boolean(row.verified),
    verifiedBy: row.verified_by ?? null,
    verifiedAt: toIso(row.verified_at),
    verificationTags: Array.isArray(row.verification_tags)
      ? row.verification_tags
      : row.verified
        ? ["owner_verified"]
        : [],
    metadata: row.metadata ?? {},
    createdBy: row.created_by ?? "owner",
  };
}

export interface AuditEntry {
  agentId?: string | null;
  sessionId?: string | null;
  action: string;
  scopeSlug?: string | null;
  itemId?: string | null;
  query?: string | null;
  allowed?: boolean;
  detail?: Record<string, unknown>;
}

export async function recordAudit(db: Queryable, entry: AuditEntry): Promise<void> {
  try {
    await db.query(
      `INSERT INTO audit_log (agent_id, session_id, action, scope_slug, item_id, query, allowed, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        entry.agentId || null,
        entry.sessionId || null,
        entry.action,
        entry.scopeSlug || null,
        entry.itemId || null,
        entry.query ? entry.query.slice(0, 500) : null,
        entry.allowed ?? true,
        JSON.stringify(entry.detail ?? {}),
      ],
    );
  } catch (error) {
    console.error("[brain] audit write failed:", (error as Error).message);
  }
}

async function nextRevisionVersion(db: Queryable, itemId: string): Promise<number> {
  const result = await db.query<{ max: number | null }>(
    "SELECT max(version) AS max FROM item_revisions WHERE item_id = $1",
    [itemId],
  );
  return (result.rows[0]?.max ?? 0) + 1;
}

export async function snapshotItemRevision(
  db: Queryable,
  itemId: string,
  changedBy: string,
  reason: string,
): Promise<void> {
  const itemResult = await db.query(`${ITEM_SELECT} WHERE i.id = $1`, [itemId]);
  const row = itemResult.rows[0];
  if (!row) return;
  const version = await nextRevisionVersion(db, itemId);
  await db.query(
    `INSERT INTO item_revisions (item_id, version, snapshot, changed_by, change_reason)
     VALUES ($1, $2, $3::jsonb, $4, $5)`,
    [itemId, version, JSON.stringify(mapItem(row as ItemRow)), changedBy, reason],
  );
}

interface ChunkOwner {
  ownerType: "item" | "page" | "source" | "episode";
  ownerId: string;
  scopeId: string;
  sensitivity: number;
  title: string;
  text: string;
  aliases?: string[];
  metadata?: Record<string, unknown>;
}

export async function replaceChunks(db: Queryable, owner: ChunkOwner): Promise<string[]> {
  await db.query("DELETE FROM chunks WHERE owner_type = $1 AND owner_id = $2", [
    owner.ownerType,
    owner.ownerId,
  ]);
  const parts = chunkText(owner.text || owner.title, 1200);
  if (parts.length === 0) return [];
  const aliases = normalizeAliases(owner.aliases ?? []);
  if (aliases.length > 0) {
    parts[0] = `Aliases: ${aliases.join(", ")}\n\n${parts[0]}`;
  }
  const ids: string[] = [];
  for (let ordinal = 0; ordinal < parts.length; ordinal++) {
    const result = await db.query<{ id: string }>(
      `INSERT INTO chunks (owner_type, owner_id, scope_id, sensitivity, ordinal, title, text, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING id`,
      [
        owner.ownerType,
        owner.ownerId,
        owner.scopeId,
        owner.sensitivity,
        ordinal,
        owner.title,
        parts[ordinal],
        JSON.stringify(owner.metadata ?? {}),
      ],
    );
    ids.push(result.rows[0].id);
  }
  return ids;
}

export interface RememberInput {
  kind: ItemKind;
  title: string;
  body?: string;
  summary?: string;
  scope: string;
  sensitivity?: number;
  confidence?: number;
  importance?: number;
  validFrom?: string | null;
  validTo?: string | null;
  attributes?: Record<string, unknown>;
  aliases?: string[];
  links?: Array<{ toId: string; type?: string; note?: string }>;
  /** Internal/system writers can queue submissions for owner review even with owner access. */
  forceReview?: boolean;
  /** Provenance metadata stored on the item; never pass secrets. */
  metadata?: Record<string, unknown>;
  /** Override created_by for system writers (for example "session-miner"). */
  createdBy?: string;
  /** Explicit trust tags (internal/system writers only; Council auto-activation). */
  verificationTags?: string[];
}

export interface RememberResult {
  item: Item;
  reviewRequired: boolean;
  embedded: boolean;
  chunks: number;
  autoCouncil?: boolean;
  councilRunId?: string | null;
  ownerPolishQueued?: boolean;
  ownerPolishRequestId?: string | null;
}

interface OwnerRoutingMatch {
  ruleId?: string;
  reason: string;
}

function ownerRoutingMatchForWrite(
  cfg: ReturnType<typeof loadConfig>,
  scopeSlug: string,
  sensitivity: number,
  category: CouncilAutoCategory,
): OwnerRoutingMatch | null {
  const rule = matchOwnerRoutingRule(cfg.council.ownerRouting, {
    scopeSlug,
    sensitivity,
    category,
  });
  if (rule) {
    return {
      ...(rule.id ? { ruleId: rule.id } : {}),
      reason: rule.reason || "privacy/owner routing rule",
    };
  }
  if (!cfg.council.auto.categories.includes(category)) {
    return { reason: `category ${category} is not enabled for autonomous review` };
  }
  if (!councilScopeAllowed(cfg.council.auto.allowedScopes, scopeSlug)) {
    return { reason: `scope ${scopeSlug} is excluded by auto policy` };
  }
  if (sensitivity > cfg.council.auto.maxSensitivity) {
    return { reason: `sensitivity ${sensitivity} exceeds auto cap ${cfg.council.auto.maxSensitivity}` };
  }
  return null;
}

function ownerPolishEligibleWrite(
  cfg: ReturnType<typeof loadConfig>,
  access: Access,
  scopeSlug: string,
  sensitivity: number,
  metadata: Record<string, unknown>,
  createdBy: string,
  category: CouncilAutoCategory = "memory_item",
): boolean {
  if (!access.isOwner) return false;
  if (!cfg.council.ownerPolish?.enabled || !cfg.council.ownerPolish.editorialOnly) return false;
  if (ownerRoutingMatchForWrite(cfg, scopeSlug, sensitivity, category)) return false;
  if (metadata.source === "council" || metadata.provenance === "council_synthesis" || createdBy === "council") return false;
  return true;
}

async function enqueueOwnerPolishTarget(
  pool: Pool,
  targetKind: "item" | "episode" | "page",
  targetId: string,
  options: { sourceSessionId?: string | null; sourceAgent?: string | null } = {},
): Promise<string | null> {
  try {
    const mod = await import("./owner-polish.ts");
    const res = await mod.enqueueOwnerPolish(pool, {
      targetKind,
      targetId,
      sourceSessionId: options.sourceSessionId ?? null,
      sourceAgent: options.sourceAgent ?? null,
    });
    return res.requestId ?? null;
  } catch {
    return null;
  }
}

function autoCouncilConfig(): ReturnType<typeof loadConfig> | null {
  try {
    const cfg = loadConfig();
    return cfg.council.enabled && cfg.council.mode === "auto" ? cfg : null;
  } catch {
    return null;
  }
}

function isAutoEligibleWrite(
  cfg: ReturnType<typeof loadConfig>,
  access: Access,
  scopeSlug: string,
  sensitivity: number,
  category: CouncilAutoCategory,
): boolean {
  if (access.isOwner) return false;
  return !ownerRoutingMatchForWrite(cfg, scopeSlug, sensitivity, category);
}

function normalizeVerificationTags(value: unknown): string[] {
  const allowed = ["owner_verified", "council_verified"];
  const raw = Array.isArray(value) ? value : [];
  const out: string[] = [];
  for (const entry of raw) {
    const tag = String(entry ?? "").trim();
    if (allowed.includes(tag) && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export async function enqueueAutoCouncilRun(
  pool: Pool,
  targetKind: "item" | "episode" | "wiki_page" | "ontology_term" | "ontology_sql_attribute" | "ontology_join",
  targetId: string,
  sourceKind: "agent_write" | "owner_write" | "owner_polish" | "wiki_page" | "dream_item" | "dream_handoff" | "manual_item" | "manual_episode" | "ontology_term" | "ontology_sql_attribute" | "ontology_join",
): Promise<string | null> {
  try {
    const cfg = loadConfig();
    if (!(cfg.council.enabled && cfg.council.mode === "auto")) return null;
    const mod = await import("./council.ts");
    const candidate = await mod.loadCouncilCandidate(pool, targetKind as any, targetId, sourceKind as any);
    const res = await mod.enqueueCouncilRun(pool, candidate, { config: cfg });
    return res.run?.id ?? null;
  } catch {
    return null;
  }
}

function validateSensitivity(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 4) {
    throw new BrainError("invalid", "Sensitivity must be an integer between 1 and 4.");
  }
  return value;
}

function validateConfidence(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new BrainError("invalid", "Confidence must be between 0 and 1.");
  }
  return value;
}

function validateImportance(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw new BrainError("invalid", "Importance must be an integer between 1 and 5.");
  }
  return value;
}

export async function rememberItem(
  pool: Pool,
  access: Access,
  input: RememberInput,
  sessionId?: string,
): Promise<RememberResult> {
  if (!ITEM_KINDS.includes(input.kind)) {
    throw new BrainError("invalid", `Unknown item kind: ${String(input.kind)}`);
  }
  const title = redactSecrets(String(input.title ?? "").trim());
  if (!title) throw new BrainError("invalid", "Title is required.");
  const rawBody = redactSecrets(String(input.body ?? ""));
  const scope = await requireScope(pool, input.scope);
  const sensitivity = validateSensitivity(input.sensitivity ?? scope.defaultSensitivity);
  const confidence = validateConfidence(input.confidence ?? 0.8);
  const importance = validateImportance(input.importance ?? 3);
  assertCanWrite(access, scope.id, sensitivity);
  const gateCfg = autoCouncilConfig();
  const fullAuto = Boolean(gateCfg);
  const routeMatch = gateCfg && !access.isOwner ? ownerRoutingMatchForWrite(gateCfg, scope.slug, sensitivity, "memory_item") : null;
  const autoGate = Boolean(gateCfg && isAutoEligibleWrite(gateCfg, access, scope.slug, sensitivity, "memory_item"));
  const mustReview =
    input.forceReview === true ||
    autoGate ||
    (fullAuto && !access.isOwner) ||
    reviewRequired(access, scope.id, sensitivity);
  const status = mustReview ? "pending_review" : "active";
  const summary = redactSecrets(
    (input.summary && input.summary.trim()) || summarizeText(rawBody || title),
  );
  const createdBy = input.createdBy?.trim() || access.agentId || "owner";
  const aliases = normalizeAliases(input.aliases ?? []);
  const verificationTags = normalizeVerificationTags(input.verificationTags);
  const metadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
  if (fullAuto && !access.isOwner) {
    metadata.source = metadata.source ?? "agent_write";
    metadata.origin = metadata.origin ?? "agent_write";
    metadata.writeGate = autoGate ? "council" : "owner_review";
    metadata.pendingReview = true;
    if (routeMatch) {
      metadata.ownerRoutingReason = routeMatch.reason;
      if (routeMatch.ruleId) metadata.ownerRoutingRuleId = routeMatch.ruleId;
    }
    metadata.sessionAgent = metadata.sessionAgent ?? access.agentId;
    if (sessionId && !metadata.opencodeSessionId) metadata.opencodeSessionId = sessionId;
  } else if (fullAuto && access.isOwner) {
    if (sessionId && !metadata.opencodeSessionId) metadata.opencodeSessionId = sessionId;
    metadata.sessionAgent = metadata.sessionAgent ?? access.agentId;
    if (!mustReview) metadata.origin = metadata.origin ?? "owner_write";
  }

  const result = await withTransaction(pool, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO items (kind, scope_id, title, body, summary, attributes, sensitivity, status,
                          confidence, importance, valid_from, valid_to, created_by, metadata, aliases, verification_tags)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::text[], $16::text[])
       RETURNING id`,
      [
        input.kind,
        scope.id,
        title,
        rawBody,
        summary,
        JSON.stringify(input.attributes ?? {}),
        sensitivity,
        status,
        confidence,
        importance,
        input.validFrom ?? null,
        input.validTo ?? null,
        createdBy,
        JSON.stringify(metadata),
        aliases,
        verificationTags,
      ],
    );
    const itemId = inserted.rows[0].id;
    await snapshotItemRevision(client, itemId, createdBy, "created");
    const chunkIds = await replaceChunks(client, {
      ownerType: "item",
      ownerId: itemId,
      scopeId: scope.id,
      sensitivity,
      title,
      text: rawBody || title,
      aliases,
      metadata: { kind: input.kind },
    });
    if (input.links) {
      for (const link of input.links) {
        if (!UUID_RE.test(link.toId)) continue;
        const target = await getItemRow(client, link.toId);
        if (!target) continue;
        if (!canReadItem(access, target.row.scope_id, Number(target.row.sensitivity))) continue;
        const type = link.type || "relates_to";
        await client.query(
          `INSERT INTO edges (from_id, to_id, type, note, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (from_id, to_id, type) DO UPDATE
             SET status = 'active', note = EXCLUDED.note
           `,
          [itemId, link.toId, type, redactSecrets(link.note ?? ""), createdBy],
        );
      }
    }
    await recordAudit(client, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "remember",
      scopeSlug: scope.slug,
      itemId,
      allowed: true,
      detail: { kind: input.kind, pendingReview: mustReview, sensitivity, createdBy },
    });
    return { itemId, chunkIds };
  });

  let embedded = false;
  if (result.chunkIds.length > 0) {
    try {
      const config = loadConfig();
      embedded = await tryEmbedChunkIds(pool, result.chunkIds, config);
    } catch {
      embedded = false;
    }
  }
  const saved = await getItemById(pool, result.itemId);
  if (!saved) throw new BrainError("db", "Item disappeared after creation.");
  const councilRunId = autoGate
    ? await enqueueAutoCouncilRun(pool, "item", result.itemId, "agent_write")
    : null;
  if (fullAuto && !access.isOwner && routeMatch && !autoGate && gateCfg?.council.ownerRouting?.notify !== false) {
    await notifyOwnerRoutedCandidate(pool, {
      targetKind: "item",
      targetId: result.itemId,
      title,
      scopeSlug: scope.slug,
      reason: routeMatch.reason,
      ruleId: routeMatch.ruleId ?? null,
      sessionId: sessionId ?? null,
    });
  }
  const polishCandidate = Boolean(
    gateCfg &&
      status === "active" &&
      input.forceReview !== true &&
      ownerPolishEligibleWrite(gateCfg, access, scope.slug, sensitivity, metadata, createdBy, "memory_item"),
  );
  const ownerPolishRequestId = polishCandidate
    ? await enqueueOwnerPolishTarget(pool, "item", result.itemId, {
        sourceSessionId: sessionId ?? (typeof metadata.opencodeSessionId === "string" ? metadata.opencodeSessionId : null),
        sourceAgent: access.agentId,
      })
    : null;
  return {
    item: saved,
    reviewRequired: mustReview,
    embedded,
    chunks: result.chunkIds.length,
    ...(autoGate ? { autoCouncil: true, councilRunId } : {}),
    ...(polishCandidate ? { ownerPolishQueued: Boolean(ownerPolishRequestId), ownerPolishRequestId } : {}),
  };
}

async function getItemRow(
  db: Queryable,
  id: string,
): Promise<{ row: ItemRow; item: Item } | null> {
  const result = await db.query<ItemRow>(`${ITEM_SELECT} WHERE i.id = $1`, [id]);
  const row = result.rows[0];
  if (!row) return null;
  return { row, item: mapItem(row) };
}

async function getItemById(db: Queryable, id: string): Promise<Item | null> {
  const found = await getItemRow(db, id);
  return found?.item ?? null;
}

export interface ReviseInput {
  id: string;
  title?: string;
  body?: string;
  summary?: string;
  sensitivity?: number;
  confidence?: number;
  importance?: number;
  attributes?: Record<string, unknown>;
  validFrom?: string | null;
  validTo?: string | null;
  aliases?: string[];
  reason?: string;
}

export async function reviseItem(
  pool: Pool,
  access: Access,
  input: ReviseInput,
  sessionId?: string,
): Promise<RememberResult & { supersededId: string }> {
  if (!UUID_RE.test(input.id)) throw new BrainError("not_found", "Not found.");
  const existing = await getItemRow(pool, input.id);
  if (!existing) throw new BrainError("not_found", "Not found.");
  assertCanRead(access, existing.row.scope_id, Number(existing.row.sensitivity));
  const scope = await requireScope(pool, existing.item.scopeSlug);
  const sensitivity = validateSensitivity(input.sensitivity ?? existing.item.sensitivity);
  assertCanWrite(access, scope.id, sensitivity);
  const gateCfg = autoCouncilConfig();
  const fullAuto = Boolean(gateCfg);
  const routeMatch = gateCfg && !access.isOwner ? ownerRoutingMatchForWrite(gateCfg, scope.slug, sensitivity, "memory_item") : null;
  const autoGate = Boolean(gateCfg && isAutoEligibleWrite(gateCfg, access, scope.slug, sensitivity, "memory_item"));
  const mustReview = autoGate || (fullAuto && !access.isOwner) || reviewRequired(access, scope.id, sensitivity);
  const confidence =
    input.confidence === undefined ? existing.item.confidence : validateConfidence(input.confidence);
  const importance =
    input.importance === undefined ? existing.item.importance : validateImportance(input.importance);
  const createdBy = access.agentId || "owner";
  const title = redactSecrets((input.title ?? existing.item.title).trim());
  if (!title) throw new BrainError("invalid", "Title is required.");
  const body = input.body === undefined ? existing.item.body : redactSecrets(input.body);
  const summary = redactSecrets(
    input.summary !== undefined
      ? input.summary
      : input.body !== undefined
        ? summarizeText(body || title)
        : existing.item.summary,
  );
  const attributes = { ...existing.item.attributes, ...(input.attributes ?? {}) };
  const aliases =
    input.aliases !== undefined ? normalizeAliases(input.aliases) : existing.item.aliases;
  const reason = redactSecrets(input.reason ?? "revised");
  const metadata: Record<string, unknown> = { ...existing.item.metadata, supersedesId: existing.item.id };
  if (fullAuto && !access.isOwner) {
    metadata.source = "agent_write";
    metadata.origin = "agent_write";
    metadata.writeGate = autoGate ? "council" : "owner_review";
    metadata.pendingReview = true;
    if (routeMatch) {
      metadata.ownerRoutingReason = routeMatch.reason;
      if (routeMatch.ruleId) metadata.ownerRoutingRuleId = routeMatch.ruleId;
    }
    metadata.sessionAgent = access.agentId;
    if (sessionId) metadata.opencodeSessionId = sessionId;
  } else if (fullAuto && access.isOwner) {
    if (sessionId) metadata.opencodeSessionId = sessionId;
    metadata.sessionAgent = access.agentId;
    if (!mustReview) metadata.origin = metadata.origin ?? "owner_write";
  }

  const result = await withTransaction(pool, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO items (kind, scope_id, title, body, summary, attributes, sensitivity, status,
                          confidence, importance, valid_from, valid_to, created_by, metadata, aliases)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::text[])
       RETURNING id`,
      [
        existing.item.kind,
        scope.id,
        title,
        body,
        summary,
        JSON.stringify(attributes),
        sensitivity,
        mustReview ? "pending_review" : "active",
        confidence,
        importance,
        input.validFrom !== undefined ? input.validFrom : existing.item.validFrom,
        input.validTo !== undefined ? input.validTo : null,
        createdBy,
        JSON.stringify(metadata),
        aliases,
      ],
    );
    const newId = inserted.rows[0].id;
    await snapshotItemRevision(client, newId, createdBy, reason);
    await client.query(
      `INSERT INTO edges (from_id, to_id, type, note, created_by)
       VALUES ($1, $2, 'supersedes', $3, $4)
       ON CONFLICT (from_id, to_id, type) DO UPDATE SET status = 'active', note = EXCLUDED.note`,

      [newId, existing.item.id, reason, createdBy],
    );

    if (!mustReview) {
      await client.query(
        `UPDATE items
            SET status = 'superseded', superseded_by = $2, valid_to = coalesce(valid_to, now()), updated_at = now()
          WHERE id = $1`,
        [existing.item.id, newId],
      );
      await client.query("DELETE FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [
        existing.item.id,
      ]);
      await snapshotItemRevision(client, existing.item.id, createdBy, `superseded by ${newId}: ${reason}`);
    }

    const chunkIds = await replaceChunks(client, {
      ownerType: "item",
      ownerId: newId,
      scopeId: scope.id,
      sensitivity,
      title,
      text: body || title,
      aliases,
      metadata: { kind: existing.item.kind },
    });
    await recordAudit(client, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "revise",
      scopeSlug: scope.slug,
      itemId: newId,
      allowed: true,
      detail: { supersedesId: existing.item.id, pendingReview: mustReview },
    });
    return { newId, chunkIds };
  });

  let embedded = false;
  if (result.chunkIds.length > 0) {
    try {
      embedded = await tryEmbedChunkIds(pool, result.chunkIds, loadConfig());
    } catch {
      embedded = false;
    }
  }
  const saved = await getItemById(pool, result.newId);
  if (!saved) throw new BrainError("db", "Item disappeared after revision.");
  const councilRunId = autoGate
    ? await enqueueAutoCouncilRun(pool, "item", result.newId, "agent_write")
    : null;
  if (fullAuto && !access.isOwner && routeMatch && !autoGate && gateCfg?.council.ownerRouting?.notify !== false) {
    await notifyOwnerRoutedCandidate(pool, {
      targetKind: "item",
      targetId: result.newId,
      title,
      scopeSlug: scope.slug,
      reason: routeMatch.reason,
      ruleId: routeMatch.ruleId ?? null,
      sessionId: sessionId ?? null,
    });
  }
  const polishCandidate = Boolean(
    gateCfg &&
      saved.status === "active" &&
      ownerPolishEligibleWrite(gateCfg, access, scope.slug, sensitivity, metadata, createdBy, "memory_item"),
  );
  const ownerPolishRequestId = polishCandidate
    ? await enqueueOwnerPolishTarget(pool, "item", result.newId, {
        sourceSessionId: sessionId ?? (typeof metadata.opencodeSessionId === "string" ? metadata.opencodeSessionId : null),
        sourceAgent: access.agentId,
      })
    : null;
  return {
    item: saved,
    reviewRequired: mustReview,
    embedded,
    chunks: result.chunkIds.length,
    supersededId: existing.item.id,
    ...(autoGate ? { autoCouncil: true, councilRunId } : {}),
    ...(polishCandidate ? { ownerPolishQueued: Boolean(ownerPolishRequestId), ownerPolishRequestId } : {}),
  };
}

export async function retractItem(
  pool: Pool,
  access: Access,
  id: string,
  reason = "retracted",
  sessionId?: string,
): Promise<Item> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await getItemRow(pool, id);
  if (!existing) throw new BrainError("not_found", "Not found.");
  assertCanRead(access, existing.row.scope_id, Number(existing.row.sensitivity));
  assertCanWrite(access, existing.row.scope_id, Number(existing.row.sensitivity));
  const changedBy = access.agentId || "owner";
  // Full-auto write governance: agent retraction requests never silently remove
  // active owner/agent memory. The item stays active and the request is surfaced
  // for owner confirmation (owner retractions remain direct).
  if (!access.isOwner && autoCouncilConfig()) {
    const requestedAt = new Date().toISOString();
    const cleanReason = redactSecrets(reason).slice(0, 400);
    const saved = await withTransaction(pool, async (client) => {
      await client.query(
        `UPDATE items
            SET metadata = metadata || $2::jsonb, updated_at = now()
          WHERE id = $1`,
        [
          id,
          JSON.stringify({
            retractionRequest: {
              requestedBy: changedBy,
              requestedAt,
              reason: cleanReason,
              sessionId: sessionId ?? null,
            },
          }),
        ],
      );
      await recordAudit(client, {
        agentId: access.agentId,
        sessionId: sessionId ?? null,
        action: "retract_requested",
        scopeSlug: existing.item.scopeSlug,
        itemId: id,
        allowed: true,
        detail: { reason: cleanReason, requiresOwnerConfirmation: true },
      });
      return getItemById(client, id);
    });
    if (!saved) throw new BrainError("not_found", "Not found.");
    try {
      await createNotification(pool, {
        kind: "review_pending",
        title: "Retraction requested",
        body: `${access.agentId || "agent"} requested retraction of "${existing.item.title}": ${cleanReason}`,
        sessionId: sessionId ?? null,
        scopeSlug: existing.item.scopeSlug,
        dedupeKey: `retraction-request:${id}`,
        priority: 3,
        payload: { itemId: id, requestedBy: changedBy, reason: cleanReason },
      });
    } catch {
      // notification best effort
    }
    return saved;
  }

  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE items
          SET status = 'retracted', valid_to = coalesce(valid_to, now()), updated_at = now(),
              metadata = metadata || $2::jsonb
        WHERE id = $1`,
      [id, JSON.stringify({ retractedReason: redactSecrets(reason) })],
    );
    await client.query("DELETE FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [id]);
    await snapshotItemRevision(client, id, changedBy, redactSecrets(reason));
    await recordAudit(client, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "retract",
      scopeSlug: existing.item.scopeSlug,
      itemId: id,
      allowed: true,
      detail: { reason: redactSecrets(reason) },
    });
  });

  const saved = await getItemById(pool, id);
  if (!saved) throw new BrainError("not_found", "Not found.");
  return saved;
}

export async function linkItems(
  pool: Pool,
  access: Access,
  input: { fromId: string; toId: string; type?: string; note?: string },
  sessionId?: string,
): Promise<EdgeView> {
  if (!UUID_RE.test(input.fromId) || !UUID_RE.test(input.toId)) {
    throw new BrainError("not_found", "Not found.");
  }
  if (input.fromId === input.toId) throw new BrainError("invalid", "Cannot link an item to itself.");
  const from = await getItemRow(pool, input.fromId);
  const to = await getItemRow(pool, input.toId);
  if (!from || !to) throw new BrainError("not_found", "Not found.");
  assertCanRead(access, from.row.scope_id, Number(from.row.sensitivity));
  assertCanRead(access, to.row.scope_id, Number(to.row.sensitivity));
  assertCanWrite(access, from.row.scope_id, Number(from.row.sensitivity));
  const type = (input.type || "relates_to").trim();
  if (!type) throw new BrainError("invalid", "Edge type is required.");
  const createdBy = access.agentId || "owner";
  const note = redactSecrets(input.note ?? "");
  const result = await pool.query<{ id: string }>(
    `INSERT INTO edges (from_id, to_id, type, note, created_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (from_id, to_id, type) DO UPDATE
       SET status = 'active', note = EXCLUDED.note
     RETURNING id`,
    [input.fromId, input.toId, type, note, createdBy],
  );
  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "link",
    scopeSlug: from.item.scopeSlug,
    itemId: input.fromId,
    allowed: true,
    detail: { toId: input.toId, type },
  });
  return {
    id: result.rows[0].id,
    fromId: input.fromId,
    toId: input.toId,
    fromTitle: from.item.title,
    toTitle: to.item.title,
    fromKind: from.item.kind,
    toKind: to.item.kind,
    type,
    note,
    weight: 1,
    status: "active",
  };
}

async function neighborsForItem(db: Queryable, access: Access, itemId: string): Promise<EdgeView[]> {
  const result = await db.query<{
    id: string;
    from_id: string;
    to_id: string;
    type: string;
    note: string;
    weight: string | number;
    status: string;
    from_title: string;
    to_title: string;
    from_kind: string;
    to_kind: string;
    from_scope: string;
    to_scope: string;
    from_sensitivity: number;
    to_sensitivity: number;
  }>(
    `SELECT e.id, e.from_id, e.to_id, e.type, e.note, e.weight, e.status,
            fi.title AS from_title, ti.title AS to_title, fi.kind AS from_kind, ti.kind AS to_kind,
            fi.scope_id AS from_scope, ti.scope_id AS to_scope,
            fi.sensitivity AS from_sensitivity, ti.sensitivity AS to_sensitivity
       FROM edges e
       JOIN items fi ON fi.id = e.from_id AND fi.status = 'active'
       JOIN items ti ON ti.id = e.to_id AND ti.status = 'active'
      WHERE (e.from_id = $1 OR e.to_id = $1) AND e.status = 'active'
      ORDER BY e.weight DESC, e.created_at DESC
      LIMIT 40`,
    [itemId],
  );
  return result.rows
    .filter(
      (row) =>
        canReadItem(access, row.from_scope, Number(row.from_sensitivity)) &&
        canReadItem(access, row.to_scope, Number(row.to_sensitivity)),
    )
    .map((row) => ({
      id: row.id,
      fromId: row.from_id,
      toId: row.to_id,
      fromTitle: row.from_title,
      toTitle: row.to_title,
      fromKind: row.from_kind,
      toKind: row.to_kind,
      type: row.type,
      note: row.note,
      weight: Number(row.weight),
      status: row.status,
    }));
}

export type GetResult =
  | { type: "item"; item: Item; edges: EdgeView[]; ontologyLinks: CertifiedOntologyLink[] }
  | { type: "page"; page: Page; ontologyLinks: CertifiedOntologyLink[] }
  | { type: "source"; source: Source; body: string };

export async function getBrainObject(
  db: Queryable,
  access: Access,
  idOrSlug: string,
  sessionId?: string,
): Promise<GetResult> {
  const raw = String(idOrSlug ?? "").trim();
  if (!raw) throw new BrainError("not_found", "Not found.");
  let slug = raw;
  let forcedPage = false;
  if (raw.startsWith("page:")) {
    slug = raw.slice("page:".length);
    forcedPage = true;
  } else if (raw.startsWith("item:")) {
    slug = raw.slice("item:".length);
  }

  if (!forcedPage && UUID_RE.test(slug)) {
    const item = await getItemRow(db, slug);
    if (item) {
      if (!canReadItem(access, item.row.scope_id, Number(item.row.sensitivity))) {
        await recordAudit(db, {
          agentId: access.agentId,
          sessionId: sessionId ?? null,
          action: "get",
          itemId: slug,
          allowed: false,
        });
        throw new BrainError("not_found", "Not found.");
      }
      const edges = await neighborsForItem(db, access, slug);
      const ontologyLinks = await listCertifiedOntologyLinksForTargets(db, access, [
        { targetKind: "item", targetId: slug },
      ]);
      await recordAudit(db, {
        agentId: access.agentId,
        sessionId: sessionId ?? null,
        action: "get",
        scopeSlug: item.item.scopeSlug,
        itemId: slug,
        allowed: true,
      });
      return { type: "item", item: item.item, edges, ontologyLinks };
    }
    const pageById = await db.query<PageRow>(
      `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
              p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by
         FROM pages p JOIN scopes s ON s.id = p.scope_id
        WHERE p.id = $1`,
      [slug],
    );
    if (pageById.rows[0]) {
      const page = mapPage(pageById.rows[0]);
      assertCanRead(access, page.scopeId, page.sensitivity);
      const ontologyLinks = await listCertifiedOntologyLinksForTargets(db, access, [
        { targetKind: "page", targetId: page.id },
      ]);
      await recordAudit(db, {
        agentId: access.agentId,
        sessionId: sessionId ?? null,
        action: "get",
        scopeSlug: page.scopeSlug,
        allowed: true,
        detail: { page: page.slug },
      });
      return { type: "page", page, ontologyLinks };
    }
    const sourceResult = await db.query<SourceRow>(
      `SELECT so.id, so.kind, so.uri, so.title, so.content_hash, so.scope_id, s.slug AS scope_slug,
              so.sensitivity, so.retrieved_at, so.metadata
         FROM sources so JOIN scopes s ON s.id = so.scope_id
        WHERE so.id = $1`,
      [slug],
    );
    if (sourceResult.rows[0]) {
      const source = mapSource(sourceResult.rows[0]);
      if (!canReadItem(access, source.scopeId, source.sensitivity)) {
        await recordAudit(db, {
          agentId: access.agentId,
          sessionId: sessionId ?? null,
          action: "get",
          itemId: source.id,
          allowed: false,
        });
        throw new BrainError("not_found", "Not found.");
      }
      const chunkRows = await db.query<{ text: string }>(
        "SELECT text FROM chunks WHERE owner_type = 'source' AND owner_id = $1 ORDER BY ordinal",
        [source.id],
      );
      const body = chunkRows.rows.map((row) => row.text).join("\n\n");
      await recordAudit(db, {
        agentId: access.agentId,
        sessionId: sessionId ?? null,
        action: "get",
        scopeSlug: source.scopeSlug,
        itemId: source.id,
        allowed: true,
        detail: { source: source.title },
      });
      return { type: "source", source, body };
    }
  }

  // Slug lookup (pages first, then item title exact)
  const pageResult = await db.query<PageRow>(
    `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
            p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by
       FROM pages p JOIN scopes s ON s.id = p.scope_id
      WHERE p.slug = $1`,
    [slug],
  );
  if (pageResult.rows[0]) {
    const page = mapPage(pageResult.rows[0]);
    assertCanRead(access, page.scopeId, page.sensitivity);
    const ontologyLinks = await listCertifiedOntologyLinksForTargets(db, access, [
      { targetKind: "page", targetId: page.id },
    ]);
    await recordAudit(db, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "get",
      scopeSlug: page.scopeSlug,
      allowed: true,
      detail: { page: page.slug },
    });
    return { type: "page", page, ontologyLinks };
  }

  await recordAudit(db, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "get",
    query: raw.slice(0, 200),
    allowed: false,
  });
  throw new BrainError("not_found", "Not found.");
}

export async function listPendingReview(db: Queryable): Promise<Item[]> {
  const result = await db.query<ItemRow>(
    `${ITEM_SELECT} WHERE i.status = 'pending_review' ORDER BY i.recorded_at ASC`,
  );
  return result.rows.map(mapItem);
}

export async function listPendingEpisodes(db: Queryable): Promise<Episode[]> {
  const result = await db.query<{
    id: string;
    session_id: string | null;
    agent_id: string | null;
    directory: string | null;
    title: string;
    summary: string;
    scope_id: string;
    scope_slug: string;
    sensitivity: number;
    ended_at: unknown;
  }>(
    `SELECT e.id, e.session_id, e.agent_id, e.directory, e.title, e.summary, e.scope_id,
            s.slug AS scope_slug, e.sensitivity, e.ended_at
       FROM episodes e JOIN scopes s ON s.id = e.scope_id
      WHERE e.status = 'pending_review' ORDER BY e.ended_at ASC`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    agentId: row.agent_id,
    directory: row.directory,
    title: row.title,
    summary: row.summary,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    endedAt: toIsoRequired(row.ended_at),
  }));
}

function councilRunFromExtraMetadata(
  extraMetadata: Record<string, unknown> | null | undefined,
  finalAction: string,
): CouncilRunSnapshot | null {
  const runId = typeof extraMetadata?.councilRunId === "string" ? extraMetadata.councilRunId : null;
  if (!runId || !UUID_RE.test(runId)) return null;
  return {
    id: runId,
    verdict: typeof extraMetadata?.councilVerdict === "string" ? extraMetadata.councilVerdict : null,
    confidence: typeof extraMetadata?.councilConfidence === "number" ? extraMetadata.councilConfidence : null,
    finalAction,
  };
}

export async function approvePendingEpisode(
  pool: Pool,
  id: string,
  changedBy = "owner",
  extraMetadata: Record<string, unknown> = {},
): Promise<void> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await pool.query<{ id: string; status: string; scope_slug: string }>(
    `SELECT e.id, e.status, s.slug AS scope_slug FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
    [id],
  );
  const row = existing.rows[0];
  if (!row) throw new BrainError("not_found", "Not found.");
  if (row.status !== "pending_review") {
    throw new BrainError("conflict", `Episode is not pending review (status: ${row.status}).`);
  }
  const councilActor = changedBy === "council";
  const ownerActor = !councilActor;
  let decisionRun: CouncilRunSnapshot | null = null;
  let mergedExtra: Record<string, unknown> = { ...(extraMetadata ?? {}) };
  if (councilActor) {
    decisionRun = councilRunFromExtraMetadata(mergedExtra, "auto_approved") ?? (await latestCompletedCouncilRun(pool, "episode", id));
  } else {
    decisionRun = await latestCompletedCouncilRun(pool, "episode", id);
    const decision = decisionMetadataForOwner(decisionRun, "approve");
    if (decision) mergedExtra = { ...mergedExtra, councilDecision: decision };
  }
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE episodes
          SET status = 'active', metadata = metadata || $2::jsonb,
              verification_tags = CASE
                WHEN $3 AND NOT ('council_verified' = ANY(verification_tags))
                  THEN array_append(verification_tags, 'council_verified')
                WHEN $4 AND NOT ('owner_verified' = ANY(verification_tags))
                  THEN array_append(verification_tags, 'owner_verified')
                ELSE verification_tags
              END
        WHERE id = $1`,
      [id, JSON.stringify(mergedExtra), councilActor, ownerActor],
    );
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_approve",
      scopeSlug: row.scope_slug,
      allowed: true,
      detail: {
        episodeId: id,
        ...(Object.keys(mergedExtra).length ? { approvalMetadata: mergedExtra } : {}),
      },
    });
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "episode",
    targetId: id,
    actor: changedBy,
    action: councilActor ? "auto_approve" : "approve",
    run: decisionRun,
    explicitRun: true,
  });
  await cancelActiveRevisionRequestsForTarget(pool, "episode", id, "owner approved episode");
  try {
    const pending = await pool.query<{ id: string }>(
      "SELECT id FROM chunks WHERE owner_type = 'episode' AND owner_id = $1 AND embedding IS NULL",
      [id],
    );
    if (pending.rows.length > 0) await tryEmbedChunkIds(pool, pending.rows.map((r) => r.id), loadConfig());
  } catch {
    // ignore
  }
}

export async function rejectPendingEpisode(
  pool: Pool,
  id: string,
  reason = "rejected",
  changedBy = "owner",
  extraMetadata: Record<string, unknown> = {},
): Promise<void> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await pool.query<{ id: string; status: string; scope_slug: string }>(
    `SELECT e.id, e.status, s.slug AS scope_slug FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
    [id],
  );
  const row = existing.rows[0];
  if (!row) throw new BrainError("not_found", "Not found.");
  if (row.status !== "pending_review") {
    throw new BrainError("conflict", `Episode is not pending review (status: ${row.status}).`);
  }
  const councilActor = changedBy === "council";
  let decisionRun: CouncilRunSnapshot | null = null;
  let mergedExtra: Record<string, unknown> = { ...(extraMetadata ?? {}) };
  if (councilActor) {
    decisionRun = councilRunFromExtraMetadata(mergedExtra, "auto_rejected") ?? (await latestCompletedCouncilRun(pool, "episode", id));
  } else {
    decisionRun = await latestCompletedCouncilRun(pool, "episode", id);
    const decision = decisionMetadataForOwner(decisionRun, "reject");
    if (decision) mergedExtra = { ...mergedExtra, councilDecision: decision };
  }
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE episodes
          SET status = 'retracted', metadata = metadata || $2::jsonb
        WHERE id = $1`,
      [
        id,
        JSON.stringify({
          ...mergedExtra,
          reviewRejected: true,
          reviewReason: redactSecrets(reason),
        }),
      ],
    );
    await client.query("DELETE FROM chunks WHERE owner_type = 'episode' AND owner_id = $1", [id]);
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_reject",
      scopeSlug: row.scope_slug,
      allowed: true,
      detail: {
        episodeId: id,
        reason: redactSecrets(reason),
        ...(Object.keys(mergedExtra).length ? { rejectMetadata: mergedExtra } : {}),
      },
    });
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "episode",
    targetId: id,
    actor: changedBy,
    action: councilActor ? "auto_reject" : "reject",
    run: decisionRun,
    explicitRun: true,
  });
  await cancelActiveRevisionRequestsForTarget(pool, "episode", id, "owner rejected episode");
}

export async function approvePendingItem(
  pool: Pool,
  id: string,
  changedBy = "owner",
  extraMetadata: Record<string, unknown> = {},
): Promise<Item> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await getItemRow(pool, id);
  if (!existing) throw new BrainError("not_found", "Not found.");
  if (existing.item.status !== "pending_review") {
    throw new BrainError("conflict", `Item is not pending review (status: ${existing.item.status}).`);
  }
  const supersedesId =
    typeof existing.item.metadata?.supersedesId === "string"
      ? (existing.item.metadata.supersedesId as string)
      : null;

  const councilActor = changedBy === "council";
  const ownerActor = !councilActor;
  let decisionRun: CouncilRunSnapshot | null = null;
  let mergedExtra: Record<string, unknown> = { ...(extraMetadata ?? {}) };
  if (councilActor) {
    decisionRun = councilRunFromExtraMetadata(mergedExtra, "auto_approved") ?? (await latestCompletedCouncilRun(pool, "item", id));
  } else {
    decisionRun = await latestCompletedCouncilRun(pool, "item", id);
    const decision = decisionMetadataForOwner(decisionRun, "approve");
    if (decision) mergedExtra = { ...mergedExtra, councilDecision: decision };
  }
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE items
          SET status = 'active', updated_at = now(), metadata = metadata || $2::jsonb,
              verification_tags = CASE
                WHEN $3 AND NOT ('council_verified' = ANY(verification_tags))
                  THEN array_append(verification_tags, 'council_verified')
                WHEN $4 AND NOT ('owner_verified' = ANY(verification_tags))
                  THEN array_append(verification_tags, 'owner_verified')
                ELSE verification_tags
              END
        WHERE id = $1`,
      [id, JSON.stringify(mergedExtra), councilActor, ownerActor],
    );
    if (supersedesId) {
      await client.query(
        `UPDATE items
            SET status = 'superseded', superseded_by = $2, valid_to = coalesce(valid_to, now()), updated_at = now()
          WHERE id = $1 AND status = 'active'`,
        [supersedesId, id],
      );
      await client.query("DELETE FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [
        supersedesId,
      ]);
      await snapshotItemRevision(client, supersedesId, changedBy, `superseded by ${id} (approved)`);
    }
    const chunkCount = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM chunks WHERE owner_type = 'item' AND owner_id = $1",
      [id],
    );
    if (Number(chunkCount.rows[0]?.count ?? 0) === 0) {
      await replaceChunks(client, {
        ownerType: "item",
        ownerId: id,
        scopeId: existing.item.scopeId,
        sensitivity: existing.item.sensitivity,
        title: existing.item.title,
        text: existing.item.body || existing.item.title,
        metadata: { kind: existing.item.kind },
      });
    }
    await snapshotItemRevision(client, id, changedBy, "approved");
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_approve",
      scopeSlug: existing.item.scopeSlug,
      itemId: id,
      allowed: true,
      detail: {
        supersedesId,
        ...(Object.keys(mergedExtra).length ? { approvalMetadata: mergedExtra } : {}),
      },
    });
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "item",
    targetId: id,
    actor: changedBy,
    action: councilActor ? "auto_approve" : "approve",
    run: decisionRun,
    explicitRun: true,
  });
  await cancelActiveRevisionRequestsForTarget(pool, "item", id, "owner approved item");

  const saved = await getItemById(pool, id);
  if (!saved) throw new BrainError("not_found", "Not found.");
  // Best-effort embed any unembedded chunks after approval.
  try {
    const pending = await pool.query<{ id: string }>(
      "SELECT id FROM chunks WHERE owner_type = 'item' AND owner_id = $1 AND embedding IS NULL",
      [id],
    );
    if (pending.rows.length > 0) await tryEmbedChunkIds(pool, pending.rows.map((r) => r.id), loadConfig());
  } catch {
    // ignore
  }
  return saved;
}

export async function rejectPendingItem(
  pool: Pool,
  id: string,
  reason = "rejected",
  changedBy = "owner",
  extraMetadata: Record<string, unknown> = {},
): Promise<Item> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await getItemRow(pool, id);
  if (!existing) throw new BrainError("not_found", "Not found.");
  if (existing.item.status !== "pending_review") {
    throw new BrainError("conflict", `Item is not pending review (status: ${existing.item.status}).`);
  }
  const councilActor = changedBy === "council";
  let decisionRun: CouncilRunSnapshot | null = null;
  let mergedExtra: Record<string, unknown> = { ...(extraMetadata ?? {}) };
  if (councilActor) {
    decisionRun = councilRunFromExtraMetadata(mergedExtra, "auto_rejected") ?? (await latestCompletedCouncilRun(pool, "item", id));
  } else {
    decisionRun = await latestCompletedCouncilRun(pool, "item", id);
    const decision = decisionMetadataForOwner(decisionRun, "reject");
    if (decision) mergedExtra = { ...mergedExtra, councilDecision: decision };
  }
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE items
          SET status = 'retracted', valid_to = coalesce(valid_to, now()), updated_at = now(),
              metadata = metadata || $2::jsonb
        WHERE id = $1`,
      [
        id,
        JSON.stringify({
          ...mergedExtra,
          reviewRejected: true,
          reviewReason: redactSecrets(reason),
        }),
      ],
    );
    await client.query("DELETE FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [id]);
    await snapshotItemRevision(client, id, changedBy, `rejected: ${redactSecrets(reason)}`);
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_reject",
      scopeSlug: existing.item.scopeSlug,
      itemId: id,
      allowed: true,
      detail: {
        reason: redactSecrets(reason),
        ...(Object.keys(mergedExtra).length ? { rejectMetadata: mergedExtra } : {}),
      },
    });
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "item",
    targetId: id,
    actor: changedBy,
    action: councilActor ? "auto_reject" : "reject",
    run: decisionRun,
    explicitRun: true,
  });
  await cancelActiveRevisionRequestsForTarget(pool, "item", id, "owner rejected item");
  const saved = await getItemById(pool, id);
  if (!saved) throw new BrainError("not_found", "Not found.");
  return saved;
}

export interface CouncilSummaryResolution {
  decision: "approve" | "reject";
  summary: Item;
  targetKind: string | null;
  targetId: string | null;
  targetStatus: string | null;
  targetChanged: boolean;
}

/**
 * Resolve a pending Council review summary together with its reviewed draft.
 * Approving saves the summary and approves the draft (item/episode); rejecting
 * discards the summary and rejects the draft. Owner decisions stay audited via
 * the normal approve/reject paths for both records.
 */
export async function resolveCouncilSummaryDecision(
  pool: Pool,
  summaryId: string,
  decision: "approve" | "reject",
  options: { reason?: string; actor?: string } = {},
): Promise<CouncilSummaryResolution> {
  if (decision !== "approve" && decision !== "reject") {
    throw new BrainError("invalid", "decision must be approve or reject.");
  }
  if (!UUID_RE.test(summaryId)) throw new BrainError("not_found", "Not found.");
  const actor = options.actor || "owner";
  const reason = redactSecrets(String(options.reason ?? "").trim()).slice(0, 500);
  const summaryRes = await pool.query<{ id: string; status: string; metadata: Record<string, unknown> | null }>(
    "SELECT id, status, metadata FROM items WHERE id = $1",
    [summaryId],
  );
  const summaryRow = summaryRes.rows[0];
  if (!summaryRow) throw new BrainError("not_found", "Not found.");
  const meta = summaryRow.metadata && typeof summaryRow.metadata === "object" ? summaryRow.metadata : {};
  if (meta.source !== "council") throw new BrainError("invalid", "Item is not a Council review summary.");
  if (summaryRow.status !== "pending_review") {
    throw new BrainError("conflict", `Council summary is not pending review (status: ${summaryRow.status}).`);
  }
  const targetKind = typeof meta.councilTargetKind === "string" ? meta.councilTargetKind : null;
  const targetId =
    typeof meta.councilTargetId === "string" && UUID_RE.test(meta.councilTargetId) ? meta.councilTargetId : null;
  let targetChanged = false;
  let targetStatus: string | null = null;

  if ((targetKind === "item" || targetKind === "episode") && targetId) {
    const table = targetKind === "item" ? "items" : "episodes";
    const targetRes = await pool.query<{ status: string }>(`SELECT status FROM ${table} WHERE id = $1`, [targetId]);
    const target = targetRes.rows[0];
    if (!target) {
      throw new BrainError("conflict", "The draft referenced by this Council summary no longer exists.");
    }
    targetStatus = target.status;
    const alreadyMatches =
      (decision === "approve" && target.status === "active") ||
      (decision === "reject" && target.status === "retracted");
    if (!alreadyMatches) {
      if (target.status !== "pending_review") {
        throw new BrainError(
          "conflict",
          `Underlying ${targetKind} draft is ${target.status}; cannot ${decision} it from this summary. Use Show draft to inspect it.`,
        );
      }
      if (targetKind === "item") {
        const updated =
          decision === "approve"
            ? await approvePendingItem(pool, targetId, actor)
            : await rejectPendingItem(pool, targetId, reason || "council summary rejected", actor);
        targetStatus = updated.status;
      } else {
        if (decision === "approve") {
          await approvePendingEpisode(pool, targetId, actor);
        } else {
          await rejectPendingEpisode(pool, targetId, reason || "council summary rejected", actor);
        }
        const refreshed = await pool.query<{ status: string }>("SELECT status FROM episodes WHERE id = $1", [targetId]);
        targetStatus = refreshed.rows[0]?.status ?? null;
      }
      targetChanged = true;
    }
  }

  const summary =
    decision === "approve"
      ? await approvePendingItem(pool, summaryId, actor)
      : await rejectPendingItem(pool, summaryId, reason || "council summary discarded", actor);
  return { decision, summary, targetKind, targetId, targetStatus, targetChanged };
}

/**
 * Restore an owner/council rejected pending item back to pending_review.
 * Recreates chunks when the rejection removed them; approval is still required.
 */
export async function restoreRejectedItem(
  pool: Pool,
  id: string,
  changedBy = "owner",
): Promise<Item> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await getItemRow(pool, id);
  if (!existing) throw new BrainError("not_found", "Not found.");
  if (existing.item.status !== "retracted" || existing.item.metadata?.reviewRejected !== true) {
    throw new BrainError("conflict", "Item is not a rejected review candidate.");
  }
  const restoredAt = new Date().toISOString();
  const extra = {
    reviewRestored: true,
    reviewRejected: false,
    councilRejected: false,
    restoredAt,
    restoredBy: changedBy,
    ...(existing.item.metadata?.councilRejected ? { councilRestored: true } : {}),
  };
  const restoreRun = await latestCompletedCouncilRun(pool, "item", id);
  const chunkIds = await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE items
          SET status = 'pending_review', valid_to = NULL, updated_at = now(),
              metadata = metadata || $2::jsonb
        WHERE id = $1`,
      [id, JSON.stringify(extra)],
    );
    const count = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM chunks WHERE owner_type = 'item' AND owner_id = $1",
      [id],
    );
    let ids: string[] = [];
    if (Number(count.rows[0]?.count ?? 0) === 0) {
      ids = await replaceChunks(client, {
        ownerType: "item",
        ownerId: id,
        scopeId: existing.item.scopeId,
        sensitivity: existing.item.sensitivity,
        title: existing.item.title,
        text: existing.item.body || existing.item.title,
        aliases: existing.item.aliases,
        metadata: { kind: existing.item.kind },
      });
    }
    await snapshotItemRevision(client, id, changedBy, "restored from rejection");
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_restore",
      scopeSlug: existing.item.scopeSlug,
      itemId: id,
      allowed: true,
      detail: { restoredAt, councilRestored: Boolean(existing.item.metadata?.councilRejected) },
    });
    return ids;
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "item",
    targetId: id,
    actor: changedBy,
    action: "restore",
    run: restoreRun,
    explicitRun: true,
  });
  if (chunkIds.length > 0) {
    try {
      await tryEmbedChunkIds(pool, chunkIds, loadConfig());
    } catch {
      // best effort
    }
  }
  const saved = await getItemById(pool, id);
  if (!saved) throw new BrainError("not_found", "Not found.");
  return saved;
}

/**
 * Restore a rejected pending episode back to pending_review and recreate its
 * chunks when the rejection removed them. Approval is still required.
 */
export async function restoreRejectedEpisode(
  pool: Pool,
  id: string,
  changedBy = "owner",
): Promise<Episode> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Not found.");
  const existing = await pool.query<{
    id: string;
    session_id: string | null;
    agent_id: string | null;
    directory: string | null;
    title: string;
    summary: string;
    scope_id: string;
    scope_slug: string;
    sensitivity: number;
    status: string;
    metadata: Record<string, unknown>;
    ended_at: unknown;
  }>(
    `SELECT e.id, e.session_id, e.agent_id, e.directory, e.title, e.summary, e.scope_id,
            s.slug AS scope_slug, e.sensitivity, e.status, e.metadata, e.ended_at
       FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
    [id],
  );
  const row = existing.rows[0];
  if (!row) throw new BrainError("not_found", "Not found.");
  if (row.status !== "retracted" || row.metadata?.reviewRejected !== true) {
    throw new BrainError("conflict", "Episode is not a rejected review candidate.");
  }
  const restoredAt = new Date().toISOString();
  const extra = {
    reviewRestored: true,
    reviewRejected: false,
    councilRejected: false,
    restoredAt,
    restoredBy: changedBy,
    ...(row.metadata?.councilRejected ? { councilRestored: true } : {}),
  };
  const restoreRun = await latestCompletedCouncilRun(pool, "episode", id);
  const chunkIds = await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE episodes
          SET status = 'pending_review', metadata = metadata || $2::jsonb
        WHERE id = $1`,
      [id, JSON.stringify(extra)],
    );
    const count = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM chunks WHERE owner_type = 'episode' AND owner_id = $1",
      [id],
    );
    let ids: string[] = [];
    if (Number(count.rows[0]?.count ?? 0) === 0) {
      ids = await replaceChunks(client, {
        ownerType: "episode",
        ownerId: id,
        scopeId: row.scope_id,
        sensitivity: Number(row.sensitivity),
        title: row.title,
        text: row.summary || row.title,
        metadata: { pendingReview: true },
      });
    }
    await recordAudit(client, {
      agentId: changedBy,
      action: "review_restore",
      scopeSlug: row.scope_slug,
      allowed: true,
      detail: { episodeId: id, restoredAt, councilRestored: Boolean(row.metadata?.councilRejected) },
    });
    return ids;
  });
  await recordCouncilDecisionEvent(pool, {
    targetKind: "episode",
    targetId: id,
    actor: changedBy,
    action: "restore",
    run: restoreRun,
    explicitRun: true,
  });
  if (chunkIds.length > 0) {
    try {
      await tryEmbedChunkIds(pool, chunkIds, loadConfig());
    } catch {
      // best effort
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    agentId: row.agent_id,
    directory: row.directory,
    title: row.title,
    summary: row.summary,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    endedAt: toIsoRequired(row.ended_at),
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchOptions {
  query: string;
  scopes?: string[];
  kinds?: string[];
  ownerTypes?: Array<"item" | "page" | "source" | "episode">;
  limit?: number;
  telemetry?: Partial<import("./model-calls.ts").ModelCallContext>;
}

export interface SearchHit {
  chunkId: string;
  ownerType: string;
  ownerId: string;
  title: string;
  kind: string | null;
  scope: string;
  sensitivity: number;
  snippet: string;
  score: number;
  matchedBy: string[];
  status: string | null;
  recordedAt: string | null;
  updatedAt: string | null;
  confidence: number | null;
  importance: number | null;
  verified: boolean;
  verificationTags: string[];
}

interface SearchRow {
  chunk_id: string;
  owner_type: string;
  owner_id: string;
  scope_id: string;
  scope_slug: string;
  sensitivity: number;
  title: string;
  text: string;
  ordinal: number;
  kind: string | null;
  status: string | null;
  recorded_at: unknown;
  updated_at: unknown;
  confidence: string | number | null;
  importance: number | null;
  summary: string | null;
  verified: boolean;
  verification_tags?: string[] | null;
}

const SEARCH_COLUMNS = `
  sc.id AS chunk_id, sc.owner_type, sc.owner_id, sc.scope_id, s.slug AS scope_slug,
  sc.sensitivity, sc.title, sc.text, sc.ordinal,
  i.kind, i.status, i.recorded_at, i.updated_at, i.confidence, i.importance, i.summary,
  COALESCE(i.verified, p.verified, false) AS verified,
  CASE WHEN sc.owner_type = 'item' THEN i.verification_tags ELSE p.verification_tags END AS verification_tags
`;

const SEARCH_FROM = `
  FROM searchable_chunks sc
  JOIN scopes s ON s.id = sc.scope_id
  LEFT JOIN items i ON sc.owner_type = 'item' AND i.id = sc.owner_id
  LEFT JOIN pages p ON sc.owner_type = 'page' AND p.id = sc.owner_id
`;

const POLICY_FILTER = `
  EXISTS (
    SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
     WHERE allowed.scope_id = sc.scope_id AND sc.sensitivity <= allowed.max_sens
  )
`;

const CONTEXT_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "about", "into", "that", "this", "these", "those",
  "what", "when", "where", "which", "while", "who", "whom", "whose", "why", "how",
  "are", "was", "were", "been", "being", "has", "have", "had", "not", "but", "its",
  "our", "your", "their", "there", "here", "then", "than", "them", "they", "you",
  "can", "could", "should", "would", "will", "may", "might", "must", "use", "using",
  "used", "via", "per", "also", "just", "only", "more", "most", "some", "any", "all",
  "each", "both", "other", "such", "very", "too", "now", "new", "old", "one", "two",
]);

function contextTopicTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  const terms: string[] = [];
  for (const word of words) {
    if (CONTEXT_STOPWORDS.has(word)) continue;
    if (!terms.includes(word)) terms.push(word);
    if (terms.length >= 12) break;
  }
  return terms;
}

function scopeFilterArrays(access: Access, scopes?: string[]): { scopeIds: string[]; maxSensitivities: number[] } {
  const arrays = readFilterArrays(access);
  if (!scopes || scopes.length === 0) return arrays;
  const wanted = new Set(scopes);
  const scopeIds: string[] = [];
  const maxSensitivities: number[] = [];
  for (let i = 0; i < arrays.scopeIds.length; i++) {
    const grant = access.grants.find((g) => g.scope.id === arrays.scopeIds[i]);
    if (grant && wanted.has(grant.scope.slug)) {
      scopeIds.push(arrays.scopeIds[i]);
      maxSensitivities.push(arrays.maxSensitivities[i]);
    }
  }
  return { scopeIds, maxSensitivities };
}

function ownerFilterSql(
  ownerTypes: string[] | undefined,
  kinds: string[] | undefined,
  params: unknown[],
): string {
  const clauses: string[] = [];
  if (ownerTypes && ownerTypes.length > 0) {
    params.push(ownerTypes);
    clauses.push(`sc.owner_type = ANY($${params.length}::text[])`);
  }
  if (kinds && kinds.length > 0) {
    params.push(kinds);
    clauses.push(`sc.owner_type = 'item' AND i.kind = ANY($${params.length}::text[])`);
  }
  return clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "";
}

function snippetFor(text: string, query: string, maxChars = 320): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/i)
    .filter((term) => term.length >= 3);
  let index = -1;
  const lower = flat.toLowerCase();
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) return `${flat.slice(0, maxChars - 1).trimEnd()}…`;
  const start = Math.max(0, index - Math.floor(maxChars / 4));
  const end = Math.min(flat.length, start + maxChars);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

export async function searchBrain(
  pool: Pool,
  access: Access,
  options: SearchOptions,
  sessionId?: string,
): Promise<SearchHit[]> {
  const query = String(options.query ?? "").trim();
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 25);
  if (!query) return [];
  const { scopeIds, maxSensitivities } = scopeFilterArrays(access, options.scopes);
  if (scopeIds.length === 0) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "search",
      query,
      allowed: true,
      detail: { hits: 0, reason: "no readable scopes" },
    });
    return [];
  }

  const baseParams: unknown[] = [scopeIds, maxSensitivities];
  const filters: string[] = [];
  // Placeholder numbers for filters are appended per query; build with fresh params copies.
  const buildFilter = (params: unknown[]): string => {
    const local: string[] = [];
    if (options.ownerTypes && options.ownerTypes.length > 0) {
      params.push(options.ownerTypes);
      local.push(`sc.owner_type = ANY($${params.length}::text[])`);
    }
    if (options.kinds && options.kinds.length > 0) {
      params.push(options.kinds);
      local.push(`sc.owner_type = 'item' AND i.kind = ANY($${params.length}::text[])`);
    }
    return local.length > 0 ? ` AND ${local.join(" AND ")}` : "";
  };

  // 1. Lexical (FTS)
  const lexicalParams = [...baseParams, query];
  const lexicalFilter = buildFilter(lexicalParams);
  const lexical = await pool.query<SearchRow & { rank: number }>(
    `SELECT ${SEARCH_COLUMNS}, ts_rank_cd(sc.tsv, websearch_to_tsquery('english', $3)) AS rank
     ${SEARCH_FROM}
      WHERE sc.tsv @@ websearch_to_tsquery('english', $3)
        AND ${POLICY_FILTER}${lexicalFilter}
      ORDER BY rank DESC, sc.created_at DESC
      LIMIT 40`,
    lexicalParams,
  );

  // 2. Trigram / ILIKE fallback
  const trgmParams = [...baseParams, query];
  const trgmFilter = buildFilter(trgmParams);
  const trgm = await pool.query<SearchRow & { rank: number }>(
    `SELECT ${SEARCH_COLUMNS},
            GREATEST(
              similarity(sc.title, $3),
              word_similarity($3, sc.text),
              CASE WHEN sc.text ILIKE '%' || $3 || '%' OR sc.title ILIKE '%' || $3 || '%' THEN 0.45 ELSE 0 END
            ) AS rank
     ${SEARCH_FROM}
      WHERE (sc.title ILIKE '%' || $3 || '%' OR sc.text ILIKE '%' || $3 || '%'
             OR similarity(sc.title, $3) > 0.25 OR word_similarity($3, sc.text) > 0.55)
        AND ${POLICY_FILTER}${trgmFilter}
      ORDER BY rank DESC, sc.created_at DESC
      LIMIT 25`,
    trgmParams,
  );

  // 3. Vector (best effort; only when stored vectors match the active embedding model)
  let vectorRows: Array<SearchRow & { rank: number }> = [];
  let queryVector: number[] | null = null;
  try {
    const embeddingConfig = loadConfig();
    if (await embeddingStateMatches(pool, "memory_chunks", embeddingConfig)) {
      queryVector = await embedQuery(query, embeddingConfig, 5_000, {
        db: pool,
        telemetry: {
          feature: "search",
          operation: "embed_query",
          actor: access.agentId,
          ...(options.telemetry ?? {}),
        },
      });
    }
  } catch {
    queryVector = null;
  }
  if (queryVector) {
    const vectorParams = [...baseParams, vectorLiteral(queryVector)];
    const vectorFilter = buildFilter(vectorParams);
    try {
      const vector = await pool.query<SearchRow & { rank: number }>(
        `SELECT ${SEARCH_COLUMNS}, 1 - (sc.embedding <=> $3::vector) AS rank
         ${SEARCH_FROM}
          WHERE sc.embedding IS NOT NULL
            AND ${POLICY_FILTER}${vectorFilter}
          ORDER BY sc.embedding <=> $3::vector
          LIMIT 40`,
        vectorParams,
      );
      const scored = vector.rows
        .map((row) => ({ row, score: Number(row.rank) }))
        .filter((entry) => Number.isFinite(entry.score));
      const topScore = scored[0]?.score ?? 0;
      const cutoff = Math.max(0.58, topScore - 0.05);
      vectorRows = scored
        .filter((entry) => entry.score >= cutoff)
        .slice(0, 8)
        .map((entry) => entry.row);
    } catch {
      vectorRows = [];
    }
  }

  // 4. Graph expansion from top item hits (lexical + vector)
  const seedIds = Array.from(
    new Set(
      [...lexical.rows, ...vectorRows]
        .filter((row) => row.owner_type === "item")
        .slice(0, 8)
        .map((row) => row.owner_id),
    ),
  );
  let graphRows: SearchRow[] = [];
  if (seedIds.length > 0) {
    const graphParams: unknown[] = [...baseParams, seedIds];
    const graphFilter = buildFilter(graphParams);
    const graphResult = await pool.query<SearchRow & { edge_weight: string | number }>(
      `SELECT ${SEARCH_COLUMNS}
       ${SEARCH_FROM}
       JOIN edges e ON (
         (e.from_id = sc.owner_id AND e.to_id = ANY($3::uuid[]))
         OR (e.to_id = sc.owner_id AND e.from_id = ANY($3::uuid[]))
       )
       WHERE sc.owner_type = 'item' AND sc.ordinal = 0 AND e.status = 'active'
         AND NOT (sc.owner_id = ANY($3::uuid[]))
         AND ${POLICY_FILTER}${graphFilter}
       ORDER BY e.weight DESC, i.importance DESC, sc.created_at DESC
       LIMIT 15`,
      graphParams,
    );
    graphRows = graphResult.rows;
  }

  interface Accumulator {
    row: SearchRow;
    rrf: number;
    matchedBy: Set<string>;
  }
  const acc = new Map<string, Accumulator>();
  const addList = (
    label: string,
    weight: number,
    rows: Array<SearchRow & { rank?: number; edge_weight?: string | number }>,
  ) => {
    rows.forEach((row, index) => {
      const rank = index + 1;
      const key = row.chunk_id;
      let entry = acc.get(key);
      if (!entry) {
        entry = { row, rrf: 0, matchedBy: new Set<string>() };
        acc.set(key, entry);
      }
      entry.rrf += weight / (RRF_K + rank);
      entry.matchedBy.add(label);
    });
  };

  addList("fts", 1.0, lexical.rows);
  addList("trgm", 0.55, trgm.rows);
  addList("vector", 0.9, vectorRows);
  addList("graph", 0.7, graphRows);

  const hits: SearchHit[] = [];
  for (const entry of acc.values()) {
    const row = entry.row;
    const now = Date.now();
    const updated = row.updated_at ? new Date(String(row.updated_at)).getTime() : 0;
    const importance = row.importance ?? 3;
    const confidence = row.confidence === null || row.confidence === undefined ? 0.8 : Number(row.confidence);
    const recencyBoost = updated > 0 && now - updated < 14 * 86_400_000 ? 0.0005 : 0;
    const boost = (importance - 3) * 0.0004 + (confidence - 0.8) * 0.0005 + recencyBoost;
    hits.push({
      chunkId: row.chunk_id,
      ownerType: row.owner_type,
      ownerId: row.owner_id,
      title: row.title,
      kind: row.kind,
      scope: row.scope_slug,
      sensitivity: Number(row.sensitivity),
      snippet: snippetFor(row.text || row.summary || row.title, query),
      score: Number((entry.rrf + boost).toFixed(6)),
      matchedBy: Array.from(entry.matchedBy),
      status: row.status,
      recordedAt: toIso(row.recorded_at),
      updatedAt: toIso(row.updated_at),
      confidence: row.confidence === null || row.confidence === undefined ? null : confidence,
      importance: row.importance === null || row.importance === undefined ? null : importance,
      verified: Boolean(row.verified),
      verificationTags: Array.isArray(row.verification_tags)
        ? row.verification_tags.map(String)
        : row.verified
          ? ["owner_verified"]
          : [],
    });
  }

  // Deduplicate by owner, keeping best-scoring chunk.
  hits.sort((a, b) => b.score - a.score || (b.importance ?? 0) - (a.importance ?? 0));
  const seenOwners = new Set<string>();
  const deduped: SearchHit[] = [];
  for (const hit of hits) {
    const ownerKey = `${hit.ownerType}:${hit.ownerId}`;
    if (seenOwners.has(ownerKey)) continue;
    seenOwners.add(ownerKey);
    deduped.push(hit);
    if (deduped.length >= limit) break;
  }

  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "search",
    query,
    allowed: true,
    detail: {
      hits: deduped.length,
      matchedBy: deduped.reduce<Record<string, number>>((memo, hit) => {
        for (const source of hit.matchedBy) memo[source] = (memo[source] ?? 0) + 1;
        return memo;
      }, {}),
    },
  });
  return deduped;
}

// ---------------------------------------------------------------------------
// Context bundle
// ---------------------------------------------------------------------------

export type ContextOntologyLink = CertifiedOntologyLink & { targetTitle: string };

export interface ContextBundle {
  topic: string;
  matches: Item[];
  related: Item[];
  decisions: Item[];
  lessons: Item[];
  observations: Item[];
  tasks: Item[];
  pages: Page[];
  conflicts: EdgeView[];
  ontologyLinks: ContextOntologyLink[];
  ontologyGraph: OntologyGraphExpansion;
}

export async function contextBundle(
  pool: Pool,
  access: Access,
  topic: string,
  options: { limit?: number; depth?: number } = {},
  sessionId?: string,
): Promise<ContextBundle> {
  const query = String(topic ?? "").trim();
  const limit = Math.min(Math.max(options.limit ?? 6, 1), 15);
  const depth = Math.min(Math.max(options.depth ?? 1, 1), 2);
  if (!query) throw new BrainError("invalid", "Topic is required.");
  const { scopeIds, maxSensitivities } = scopeFilterArrays(access);
  if (scopeIds.length === 0) {
    return {
      topic: query,
      matches: [],
      related: [],
      decisions: [],
      lessons: [],
      observations: [],
      tasks: [],
      pages: [],
      conflicts: [],
      ontologyLinks: [],
      ontologyGraph: { nodes: [], items: [], pages: [] },
    };
  }
  const baseParams = [scopeIds, maxSensitivities, query];
  const matchResult = await pool.query<ItemRow & { rank: number }>(
    `${ITEM_SELECT}
      WHERE i.status = 'active'
        AND EXISTS (
          SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
           WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
        )
        AND (
          i.title ILIKE '%' || $3 || '%'
          OR i.body ILIKE '%' || $3 || '%'
          OR to_tsvector('english', i.title || ' ' || i.summary || ' ' || i.body)
             @@ websearch_to_tsquery('english', $3)
        )
      ORDER BY GREATEST(
        similarity(i.title, $3),
        CASE WHEN i.title ILIKE '%' || $3 || '%' THEN 1 ELSE 0 END,
        CASE WHEN i.body ILIKE '%' || $3 || '%' THEN 0.6 ELSE 0 END
      ) DESC, i.importance DESC, i.updated_at DESC
      LIMIT $4`,
    [...baseParams, limit],
  );
  let matches = matchResult.rows.map(mapItem);

  // Long natural-language topics often contain many words that no single chunk
  // has verbatim. If the strict phrase/FTS match is empty, fall back to OR-ing
  // meaningful keywords and rank candidates in memory instead of reporting zero.
  if (matches.length === 0) {
    const terms = contextTopicTerms(query);
    if (terms.length > 0) {
      const candidateLimit = Math.min(Math.max(limit * 4, 20), 80);
      const broadParams: unknown[] = [scopeIds, maxSensitivities];
      const termClauses = terms.map((term) => {
        broadParams.push(`%${term}%`);
        const p = broadParams.length;
        return `(i.title ILIKE $${p} OR i.summary ILIKE $${p} OR i.body ILIKE $${p}
                 OR EXISTS (SELECT 1 FROM unnest(i.aliases) AS alias WHERE alias ILIKE $${p}))`;
      });
      broadParams.push(candidateLimit);
      const broad = await pool.query<ItemRow>(
        `${ITEM_SELECT}
          WHERE i.status = 'active'
            AND EXISTS (
              SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
               WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
            )
            AND (${termClauses.join(" OR ")})
          ORDER BY i.importance DESC, i.updated_at DESC
          LIMIT $${broadParams.length}`,
        broadParams,
      );
      const rawLower = query.toLowerCase();
      matches = broad.rows
        .map(mapItem)
        .map((item) => {
          const title = item.title.toLowerCase();
          const body = `${item.summary}\n${item.body}`.toLowerCase();
          const aliases = item.aliases.join(" ").toLowerCase();
          let score = 0;
          if (title.includes(rawLower)) score += 12;
          else if (body.includes(rawLower) || aliases.includes(rawLower)) score += 5;
          for (const term of terms) {
            if (title.includes(term)) score += 3;
            else if (aliases.includes(term)) score += 2;
            else if (body.includes(term)) score += 1;
          }
          score += item.importance * 0.1;
          return { item, score };
        })
        .sort(
          (a, b) =>
            b.score - a.score ||
            b.item.importance - a.item.importance ||
            new Date(b.item.updatedAt).getTime() - new Date(a.item.updatedAt).getTime(),
        )
        .slice(0, limit)
        .map((entry) => entry.item);
    }
  }

  // Graph expansion up to depth hops via pgGraph (RLS-enforced active topology).
  const relatedItems: Item[] = [];
  const matchIds = matches.map((item) => item.id);
  if (matchIds.length > 0) {
    const hops = await (async () => {
      try {
        return await traverseMemoryGraph(pool, access, matchIds, {
          maxDepth: depth,
          maxRows: 120,
        });
      } catch {
        // Graph projection/traversal failures must not break context recall;
        // fall back to the lexical/semantic matches already found.
        return [];
      }
    })();
    const matchIdSet = new Set(matchIds);
    const hopById = new Map<string, number>();
    for (const hop of hops) {
      if (matchIdSet.has(hop.nodeId)) continue;
      const prev = hopById.get(hop.nodeId);
      if (prev === undefined || hop.depth < prev) hopById.set(hop.nodeId, hop.depth);
    }
    const relatedIds = Array.from(hopById.keys());
    if (relatedIds.length > 0) {
      const relatedRows = await pool.query<ItemRow>(
        `${ITEM_SELECT}
          WHERE i.id = ANY($1::uuid[]) AND i.status = 'active'
            AND EXISTS (
              SELECT 1 FROM unnest($2::uuid[], $3::smallint[]) AS allowed(scope_id, max_sens)
               WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
            )
          ORDER BY i.importance DESC, i.updated_at DESC
          LIMIT 25`,
        [relatedIds, scopeIds, maxSensitivities],
      );
      relatedItems.push(...relatedRows.rows.map(mapItem));
    }
  }

  const searchKind = async (kind: ItemKind, max = 5): Promise<Item[]> => {
    const result = await pool.query<ItemRow>(
      `${ITEM_SELECT}
        WHERE i.kind = $3 AND i.status = 'active'
          AND EXISTS (
            SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
             WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
          )
          AND (
            i.title ILIKE '%' || $4 || '%' OR i.body ILIKE '%' || $4 || '%'
            OR to_tsvector('english', i.title || ' ' || i.summary || ' ' || i.body)
               @@ websearch_to_tsquery('english', $4)
          )
        ORDER BY i.importance DESC, i.updated_at DESC
        LIMIT $5`,
      [scopeIds, maxSensitivities, kind, query, max],
    );
    return result.rows.map(mapItem);
  };

  const decisions = await searchKind("decision", 5);
  const lessons = await searchKind("lesson", 6);
  const observations = await searchKind("observation", 6);
  const tasks = await searchKind("task", 5);

  const pageResult = await pool.query<PageRow>(
    `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
            p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by
       FROM pages p JOIN scopes s ON s.id = p.scope_id
      WHERE p.status = 'active'
        AND EXISTS (
          SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
           WHERE allowed.scope_id = p.scope_id AND p.sensitivity <= allowed.max_sens
        )
        AND (p.title ILIKE '%' || $3 || '%' OR p.body ILIKE '%' || $3 || '%')
      ORDER BY p.updated_at DESC LIMIT 3`,
    baseParams,
  );
  const pages = pageResult.rows.map(mapPage);

  // Conflicts among matched/related items
  const allIds = [...matches, ...relatedItems].map((item) => item.id);
  let conflicts: EdgeView[] = [];
  if (allIds.length > 0) {
    const conflictRows = await pool.query<{
      id: string;
      from_id: string;
      to_id: string;
      type: string;
      note: string;
      weight: string | number;
      status: string;
      from_title: string;
      to_title: string;
      from_kind: string;
      to_kind: string;
    }>(
      `SELECT e.id, e.from_id, e.to_id, e.type, e.note, e.weight, e.status,
              fi.title AS from_title, ti.title AS to_title, fi.kind AS from_kind, ti.kind AS to_kind
         FROM edges e
         JOIN items fi ON fi.id = e.from_id AND fi.status = 'active'
         JOIN items ti ON ti.id = e.to_id AND ti.status = 'active'
        WHERE e.status = 'active' AND e.type = 'contradicts'
          AND (e.from_id = ANY($1::uuid[]) OR e.to_id = ANY($1::uuid[]))
        LIMIT 10`,
      [allIds],
    );
    conflicts = conflictRows.rows.map((row) => ({
      id: row.id,
      fromId: row.from_id,
      toId: row.to_id,
      fromTitle: row.from_title,
      toTitle: row.to_title,
      fromKind: row.from_kind,
      toKind: row.to_kind,
      type: row.type,
      note: row.note,
      weight: Number(row.weight),
      status: row.status,
    }));
  }

  // pgGraph Stage A: surface certified ontology definitions linked to the
  // surfaced memories/pages, bounded and scoped by the caller's access.
  const titledTargets: Array<{ targetKind: "item" | "page"; targetId: string; title: string }> = [
    ...matches,
    ...relatedItems.slice(0, 20),
    ...decisions,
    ...lessons,
    ...observations,
    ...tasks,
  ]
    .slice(0, 30)
    .map((item) => ({ targetKind: "item" as const, targetId: item.id, title: item.title }));
  for (const page of pages) {
    titledTargets.push({ targetKind: "page", targetId: page.id, title: page.title });
  }
  const titleByKey = new Map(titledTargets.map((t) => [`${t.targetKind}:${t.targetId}`, t.title]));
  const rawOntologyLinks = await listCertifiedOntologyLinksForTargets(pool, access, titledTargets, {
    limitPerTarget: 4,
    maxTotal: 20,
  });
  const ontologyLinks: ContextOntologyLink[] = rawOntologyLinks.map((link) => ({
    ...link,
    targetTitle: titleByKey.get(`${link.targetKind}:${link.targetId}`) ?? "",
  }));
  // pgGraph Stage B: bounded expansion through the combined graph from matched
  // readable items/pages through certified ontology to related ontology + memory.
  let ontologyGraph: OntologyGraphExpansion = { nodes: [], items: [], pages: [] };
  if (titledTargets.length > 0) {
    ontologyGraph = await exploreOntologyForTargets(
      pool,
      access,
      titledTargets.map((target) => ({ targetKind: target.targetKind, targetId: target.targetId })),
      { maxDepth: 2, maxRows: 80, maxOntologyNodes: 12, maxMemoryNodes: 8 },
    );
  }

  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "context",
    query,
    allowed: true,
    detail: {
      matches: matches.length,
      related: relatedItems.length,
      decisions: decisions.length,
      lessons: lessons.length,
      pages: pages.length,
      ontologyLinks: ontologyLinks.length,
      ontologyGraphNodes: ontologyGraph.nodes.length,
      ontologyGraphItems: ontologyGraph.items.length,
      ontologyGraphPages: ontologyGraph.pages.length,
    },
  });

  return {
    topic: query,
    matches,
    related: relatedItems.slice(0, 20),
    decisions,
    lessons,
    observations,
    tasks,
    pages,
    conflicts,
    ontologyLinks,
    ontologyGraph,
  };
}

// ---------------------------------------------------------------------------
// pgGraph-backed memory graph exploration
// ---------------------------------------------------------------------------

export interface GraphRelatedItem extends Item {
  depth: number;
  edgePath: string[];
}

export interface GraphExploreResult {
  from: GraphPathEndpoint;
  depth: number;
  edgeTypes: string[];
  includeOntology: boolean;
  related: GraphRelatedItem[];
  ontology: OntologyGraphExpansion;
}

export interface GraphPathEndpoint {
  nodeType: "item" | "page" | "ontology";
  nodeKind: string;
  id: string;
  title: string;
  scopeSlug: string;
  item?: Item;
  page?: GraphMemorySummary;
  ontology?: OntologyGraphNode;
}

export interface GraphPathStepView extends GraphPathEndpoint {
  edgeLabel: string | null;
}

export interface GraphPathResult {
  from: GraphPathEndpoint;
  to: GraphPathEndpoint;
  found: boolean;
  maxDepth: number;
  edgeTypes: string[];
  includeOntology: boolean;
  steps: GraphPathStepView[];
}

function normalizeGraphEdgeTypes(
  edgeTypes?: string[] | null,
  allowedTypes: readonly string[] = MEMORY_EDGE_TYPES,
): string[] | undefined {
  if (!edgeTypes || edgeTypes.length === 0) return undefined;
  const cleaned = Array.from(
    new Set(
      edgeTypes
        .map((value) => String(value ?? "").trim())
        .filter(Boolean),
    ),
  );
  if (cleaned.length === 0) return undefined;
  const invalid = cleaned.filter((value) => !allowedTypes.includes(value));
  if (invalid.length > 0) {
    throw new BrainError(
      "invalid",
      `Unknown edge type(s): ${invalid.join(", ")}. Allowed: ${allowedTypes.join(", ")}.`,
    );
  }
  return cleaned;
}

async function readableActiveItemsByIds(
  pool: Pool,
  access: Access,
  ids: string[],
): Promise<Map<string, Item>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return new Map();
  const { scopeIds, maxSensitivities } = scopeFilterArrays(access);
  if (scopeIds.length === 0) return new Map();
  const result = await pool.query<ItemRow>(
    `${ITEM_SELECT}
      WHERE i.id = ANY($1::uuid[]) AND i.status = 'active'
        AND EXISTS (
          SELECT 1 FROM unnest($2::uuid[], $3::smallint[]) AS allowed(scope_id, max_sens)
           WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
        )`,
    [unique, scopeIds, maxSensitivities],
  );
  return new Map(result.rows.map((row) => [row.id, mapItem(row)]));
}

async function readableActiveItem(pool: Pool, access: Access, idOrSlug: string): Promise<Item | null> {
  const raw = String(idOrSlug ?? "").trim();
  if (!raw || !UUID_RE.test(raw)) return null;
  const found = await getItemRow(pool, raw);
  if (!found || found.item.status !== "active") return null;
  if (!canReadItem(access, found.row.scope_id, Number(found.row.sensitivity))) return null;
  return found.item;
}

export async function graphExplore(
  pool: Pool,
  access: Access,
  input: {
    fromId: string;
    depth?: number;
    edgeTypes?: string[];
    limit?: number;
    includeOntology?: boolean;
  },
  sessionId?: string,
): Promise<GraphExploreResult> {
  const resolved = await resolveGraphPathEndpoint(pool, access, input.fromId);
  if (!resolved) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "graph",
      itemId: UUID_RE.test(String(input.fromId ?? "").trim()) ? String(input.fromId).trim() : null,
      allowed: false,
    });
    throw new BrainError("not_found", "Not found.");
  }
  const from = resolved.endpoint;
  const start = resolved.start;
  const depth = Math.min(Math.max(input.depth ?? 2, 1), 5);
  const limit = Math.min(Math.max(input.limit ?? 12, 1), 25);
  const includeOntology = input.includeOntology !== false;
  const edgeTypes = normalizeGraphEdgeTypes(input.edgeTypes);
  let related: GraphRelatedItem[] = [];
  if (start.table === "items") {
    const hops = await traverseMemoryGraph(pool, access, [start.id], {
      maxDepth: depth,
      edgeTypes,
      maxRows: Math.min(300, Math.max(60, limit * 4)),
      includeStart: false,
    });
    const hopById = new Map<string, { depth: number; edgeLabels: string[] }>();
    for (const hop of hops) {
      if (hop.nodeId === start.id) continue;
      const prev = hopById.get(hop.nodeId);
      if (!prev || hop.depth < prev.depth) {
        hopById.set(hop.nodeId, { depth: hop.depth, edgeLabels: hop.edgeLabels });
      }
    }
    const items = await readableActiveItemsByIds(pool, access, Array.from(hopById.keys()));
    related = Array.from(items.values())
      .map((item) => {
        const hop = hopById.get(item.id);
        return {
          ...item,
          depth: hop?.depth ?? depth,
          edgePath: hop?.edgeLabels ?? [],
        };
      })
      .sort(
        (a, b) =>
          a.depth - b.depth ||
          b.importance - a.importance ||
          a.title.localeCompare(b.title),
      )
      .slice(0, limit);
  }
  let ontology: OntologyGraphExpansion = { nodes: [], items: [], pages: [] };
  if (includeOntology) {
    if (start.table === "ontology_graph_nodes") {
      const expanded = await exploreOntologyFromNode(pool, access, start.id, {
        maxDepth: Math.min(depth, 4),
        maxRows: 80,
        maxOntologyNodes: 20,
        maxMemoryNodes: 12,
      });
      ontology = { nodes: expanded.nodes, items: expanded.items, pages: expanded.pages };
    } else if (start.table === "pages") {
      ontology = await exploreOntologyForTargets(
        pool,
        access,
        [{ targetKind: "page", targetId: start.id }],
        {
          maxDepth: Math.min(depth, 3),
          maxRows: 80,
          maxOntologyNodes: 20,
          maxMemoryNodes: 12,
        },
      );
    } else {
      ontology = await exploreOntologyForTargets(
        pool,
        access,
        [{ targetKind: "item", targetId: start.id }],
        {
          maxDepth: Math.min(depth, 3),
          maxRows: 80,
          maxOntologyNodes: 20,
          maxMemoryNodes: 12,
        },
      );
    }
  }
  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "graph",
    scopeSlug: from.scopeSlug,
    itemId: start.table === "items" ? start.id : null,
    allowed: true,
    detail: {
      mode: "neighbors",
      nodeType: from.nodeType,
      nodeId: from.id,
      depth,
      edgeTypes: edgeTypes ?? [],
      related: related.length,
      includeOntology,
      ontologyNodes: ontology.nodes.length,
      ontologyItems: ontology.items.length,
      ontologyPages: ontology.pages.length,
    },
  });
  return { from, depth, edgeTypes: edgeTypes ?? [], includeOntology, related, ontology };
}

async function resolveGraphPathEndpoint(
  pool: Pool,
  access: Access,
  rawRef: string,
): Promise<{ endpoint: GraphPathEndpoint; start: TypedGraphStart } | null> {
  const start = parseGraphNodeRef(rawRef);
  if (!start) return null;
  if (start.table === "items") {
    const item = await readableActiveItem(pool, access, start.id);
    if (!item) return null;
    return {
      start,
      endpoint: {
        nodeType: "item",
        nodeKind: item.kind,
        id: item.id,
        title: item.title,
        scopeSlug: item.scopeSlug,
        item,
      },
    };
  }
  if (start.table === "pages") {
    const pages = await hydratePagesByIds(pool, access, [start.id]);
    const page = pages.get(start.id);
    if (!page) return null;
    return {
      start,
      endpoint: {
        nodeType: "page",
        nodeKind: "page",
        id: page.id,
        title: page.title,
        scopeSlug: page.scopeSlug,
        page,
      },
    };
  }
  const ontology = await hydrateOntologyNodesByKeys(pool, access, [start.id]);
  const node = ontology.get(start.id);
  if (!node) return null;
  return {
    start,
    endpoint: {
      nodeType: "ontology",
      nodeKind: node.nodeKind,
      id: node.nodeKey,
      title: node.name,
      scopeSlug: node.scopeSlug,
      ontology: node,
    },
  };
}

export async function graphFindPath(
  pool: Pool,
  access: Access,
  input: {
    fromId: string;
    toId: string;
    maxDepth?: number;
    edgeTypes?: string[];
    includeOntology?: boolean;
  },
  sessionId?: string,
): Promise<GraphPathResult> {
  const includeOntology = input.includeOntology !== false;
  const resolvedFrom = await resolveGraphPathEndpoint(pool, access, input.fromId);
  const resolvedTo = await resolveGraphPathEndpoint(pool, access, input.toId);
  if (!resolvedFrom || !resolvedTo) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "graph_path",
      itemId: resolvedFrom?.endpoint.id ?? (UUID_RE.test(String(input.fromId ?? "").trim()) ? String(input.fromId).trim() : null),
      allowed: false,
    });
    throw new BrainError("not_found", "Not found.");
  }
  const from = resolvedFrom.endpoint;
  const to = resolvedTo.endpoint;
  const fromStart = resolvedFrom.start;
  const toStart = resolvedTo.start;
  const maxDepth = Math.min(Math.max(input.maxDepth ?? 6, 1), 12);
  const edgeTypes = normalizeGraphEdgeTypes(
    input.edgeTypes,
    includeOntology ? ALL_GRAPH_EDGE_TYPES : MEMORY_EDGE_TYPES,
  );
  if (fromStart.table === toStart.table && fromStart.id === toStart.id) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "graph_path",
      ...(from.nodeType === "item" ? { scopeSlug: from.scopeSlug, itemId: from.id } : { detail: { nodeType: from.nodeType, nodeId: from.id } }),
      allowed: true,
      detail: { mode: "path", found: true, steps: 0, edgeTypes: edgeTypes ?? [], includeOntology },
    });
    return {
      from,
      to,
      found: true,
      maxDepth,
      edgeTypes: edgeTypes ?? [],
      includeOntology,
      steps: [{ ...from, edgeLabel: null }],
    };
  }
  const rows = await shortestGraphPath(pool, access, fromStart, toStart, {
    maxDepth,
    edgeTypes,
    includeOntology,
  });
  if (rows.length === 0) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "graph_path",
      ...(from.nodeType === "item" ? { scopeSlug: from.scopeSlug, itemId: from.id } : {}),
      allowed: true,
      detail: { mode: "path", found: false, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology },
    });
    return { from, to, found: false, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology, steps: [] };
  }
  const itemIds = rows.filter((row) => row.nodeTable === "items").map((row) => row.nodeId);
  const pageIds = rows.filter((row) => row.nodeTable === "pages").map((row) => row.nodeId);
  const ontologyKeys = rows.filter((row) => row.nodeTable === "ontology_graph_nodes").map((row) => row.nodeId);
  const [items, pages, ontology] = await Promise.all([
    readableActiveItemsByIds(pool, access, itemIds),
    hydratePagesByIds(pool, access, pageIds),
    hydrateOntologyNodesByKeys(pool, access, ontologyKeys),
  ]);
  const steps: GraphPathStepView[] = [];
  let complete = true;
  for (const row of rows) {
    if (row.nodeTable === "items") {
      const item = items.get(row.nodeId);
      if (!item) {
        complete = false;
        break;
      }
      steps.push({
        nodeType: "item",
        nodeKind: item.kind,
        id: item.id,
        title: item.title,
        scopeSlug: item.scopeSlug,
        item,
        edgeLabel: row.edgeLabel,
      });
    } else if (row.nodeTable === "pages") {
      const page = pages.get(row.nodeId);
      if (!page) {
        complete = false;
        break;
      }
      steps.push({
        nodeType: "page",
        nodeKind: "page",
        id: page.id,
        title: page.title,
        scopeSlug: page.scopeSlug,
        page,
        edgeLabel: row.edgeLabel,
      });
    } else {
      const node = ontology.get(row.nodeId);
      if (!node) {
        complete = false;
        break;
      }
      steps.push({
        nodeType: "ontology",
        nodeKind: node.nodeKind,
        id: node.nodeKey,
        title: node.name,
        scopeSlug: node.scopeSlug,
        ontology: node,
        edgeLabel: row.edgeLabel,
      });
    }
  }
  const first = rows[0];
  const last = rows[rows.length - 1];
  const valid =
    complete &&
    steps.length === rows.length &&
    first?.nodeTable === fromStart.table &&
    first?.nodeId === fromStart.id &&
    last?.nodeTable === toStart.table &&
    last?.nodeId === toStart.id;
  if (!valid) {
    await recordAudit(pool, {
      agentId: access.agentId,
      sessionId: sessionId ?? null,
      action: "graph_path",
      ...(from.nodeType === "item" ? { scopeSlug: from.scopeSlug, itemId: from.id } : {}),
      allowed: true,
      detail: { mode: "path", found: false, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology, reason: "hydration mismatch" },
    });
    return { from, to, found: false, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology, steps: [] };
  }
  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "graph_path",
    ...(from.nodeType === "item" ? { scopeSlug: from.scopeSlug, itemId: from.id } : {}),
    allowed: true,
    detail: { mode: "path", found: true, steps: steps.length - 1, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology },
  });
  return { from, to, found: true, maxDepth, edgeTypes: edgeTypes ?? [], includeOntology, steps };
}

// ---------------------------------------------------------------------------
// Episodes (session handoffs)
// ---------------------------------------------------------------------------

export interface EpisodeInput {
  title?: string;
  summary: string;
  scope: string;
  sessionId?: string | null;
  directory?: string | null;
  sensitivity?: number;
  startedAt?: string | null;
  endedAt?: string | null;
  metadata?: Record<string, unknown>;
  /** Internal writers (for example dream handoff proposals) can force owner review. */
  forceReview?: boolean;
  /** Override created_by/agent_id for system writers (for example "dreamer"). */
  createdBy?: string;
}

export async function saveEpisode(
  pool: Pool,
  access: Access,
  input: EpisodeInput,
  sessionId?: string,
): Promise<
  Episode & {
    embedded: boolean;
    autoCouncil?: boolean;
    councilRunId?: string | null;
    ownerPolishQueued?: boolean;
    ownerPolishRequestId?: string | null;
  }
> {
  const summary = redactSecrets(String(input.summary ?? "").trim());
  if (!summary) throw new BrainError("invalid", "Summary is required.");
  const scope = await requireScope(pool, input.scope);
  const sensitivity = validateSensitivity(input.sensitivity ?? scope.defaultSensitivity);
  assertCanWrite(access, scope.id, sensitivity);
  const gateCfg = autoCouncilConfig();
  const fullAuto = Boolean(gateCfg);
  const routeMatch = gateCfg && !access.isOwner ? ownerRoutingMatchForWrite(gateCfg, scope.slug, sensitivity, "handoff_episode") : null;
  const autoGate = Boolean(gateCfg && isAutoEligibleWrite(gateCfg, access, scope.slug, sensitivity, "handoff_episode"));
  const mustReview =
    input.forceReview === true ||
    autoGate ||
    (fullAuto && !access.isOwner) ||
    reviewRequired(access, scope.id, sensitivity);
  const title = redactSecrets((input.title || summary.slice(0, 80)).trim());
  const createdBy = input.createdBy?.trim() || access.agentId || "owner";
  const effectiveSessionId = input.sessionId ?? sessionId ?? null;
  let episodeMeta: Record<string, unknown> = { ...(input.metadata ?? {}), pendingReview: mustReview };
  if (fullAuto && !access.isOwner) {
    episodeMeta = {
      ...episodeMeta,
      source: episodeMeta.source ?? "agent_write",
      origin: episodeMeta.origin ?? "agent_write",
      writeGate: autoGate ? "council" : "owner_review",
      ...(routeMatch
        ? {
            ownerRoutingReason: routeMatch.reason,
            ...(routeMatch.ruleId ? { ownerRoutingRuleId: routeMatch.ruleId } : {}),
          }
        : {}),
      sessionAgent: access.agentId,
      ...(effectiveSessionId ? { opencodeSessionId: effectiveSessionId } : {}),
    };
  } else if (fullAuto && access.isOwner) {
    episodeMeta = {
      ...episodeMeta,
      sessionAgent: episodeMeta.sessionAgent ?? access.agentId,
      ...(effectiveSessionId && !episodeMeta.opencodeSessionId ? { opencodeSessionId: effectiveSessionId } : {}),
      ...(!mustReview && !episodeMeta.origin ? { origin: "owner_write" } : {}),
    };
  }

  const result = await withTransaction(pool, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO episodes (session_id, agent_id, directory, title, summary, scope_id, sensitivity,
                             status, started_at, ended_at, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()), $11::jsonb)
       RETURNING id`,
      [
        input.sessionId ?? sessionId ?? null,
        createdBy,
        input.directory ?? null,
        title,
        summary,
        scope.id,
        sensitivity,
        mustReview ? "pending_review" : "active",
        input.startedAt ?? null,
        input.endedAt ?? null,
        JSON.stringify(episodeMeta),
      ],
    );
    const episodeId = inserted.rows[0].id;
    const chunkIds = await replaceChunks(client, {
      ownerType: "episode",
      ownerId: episodeId,
      scopeId: scope.id,
      sensitivity,
      title,
      text: summary,
      metadata: { pendingReview: mustReview },
    });
    await recordAudit(client, {
      agentId: createdBy,
      sessionId: sessionId ?? null,
      action: "handoff",
      scopeSlug: scope.slug,
      allowed: !mustReview,
      detail: { episodeId, pendingReview: mustReview, reviewRequiredFor: access.agentId },
    });
    return { episodeId, chunkIds };
  });

  let embedded = false;
  if (result.chunkIds.length > 0) {
    try {
      embedded = await tryEmbedChunkIds(pool, result.chunkIds, loadConfig());
    } catch {
      embedded = false;
    }
  }
  const saved = await pool.query<{
    id: string;
    session_id: string | null;
    agent_id: string | null;
    directory: string | null;
    title: string;
    summary: string;
    scope_id: string;
    scope_slug: string;
    sensitivity: number;
    ended_at: unknown;
  }>(
    `SELECT e.id, e.session_id, e.agent_id, e.directory, e.title, e.summary, e.scope_id,
            s.slug AS scope_slug, e.sensitivity, e.ended_at
       FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
    [result.episodeId],
  );
  const row = saved.rows[0];
  const councilRunId = autoGate
    ? await enqueueAutoCouncilRun(pool, "episode", result.episodeId, "agent_write")
    : null;
  if (fullAuto && !access.isOwner && routeMatch && !autoGate && gateCfg?.council.ownerRouting?.notify !== false) {
    await notifyOwnerRoutedCandidate(pool, {
      targetKind: "episode",
      targetId: result.episodeId,
      title,
      scopeSlug: scope.slug,
      reason: routeMatch.reason,
      ruleId: routeMatch.ruleId ?? null,
      sessionId: sessionId ?? null,
    });
  }
  const polishCandidate = Boolean(
    gateCfg &&
      !mustReview &&
      input.forceReview !== true &&
      ownerPolishEligibleWrite(gateCfg, access, scope.slug, sensitivity, episodeMeta, createdBy, "handoff_episode"),
  );
  const ownerPolishRequestId = polishCandidate
    ? await enqueueOwnerPolishTarget(pool, "episode", result.episodeId, {
        sourceSessionId: effectiveSessionId,
        sourceAgent: access.agentId,
      })
    : null;
  return {
    id: row.id,
    sessionId: row.session_id,
    agentId: row.agent_id,
    directory: row.directory,
    title: row.title,
    summary: row.summary,
    scopeId: row.scope_id,
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    endedAt: toIsoRequired(row.ended_at),
    embedded,
    ...(autoGate ? { autoCouncil: true, councilRunId } : {}),
    ...(polishCandidate ? { ownerPolishQueued: Boolean(ownerPolishRequestId), ownerPolishRequestId } : {}),
  };
}

// ---------------------------------------------------------------------------
// Pages (compiled wiki)
// ---------------------------------------------------------------------------

export interface SavePageInput {
  slug?: string;
  title: string;
  body: string;
  scope: string;
  sensitivity?: number;
  compiledFrom?: unknown;
  aliases?: string[];
  metadata?: Record<string, unknown>;
}

export interface PageDraft {
  id: string;
  pageId: string | null;
  slug: string;
  title: string;
  body: string;
  scopeId: string;
  scopeSlug: string;
  sensitivity: number;
  compiledFrom: unknown;
  aliases: string[];
  baseVersion: number;
  metadata: Record<string, unknown>;
  createdBy: string;
  origin: string;
  status: string;
  councilRunId: string | null;
  error: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapPageDraft(row: any): PageDraft {
  return {
    id: String(row.id),
    pageId: row.page_id ?? null,
    slug: String(row.slug ?? ""),
    title: String(row.title ?? ""),
    body: String(row.body ?? ""),
    scopeId: String(row.scope_id),
    scopeSlug: String(row.scope_slug ?? ""),
    sensitivity: Number(row.sensitivity),
    compiledFrom: row.compiled_from ?? [],
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    baseVersion: Number(row.base_version ?? 0),
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    createdBy: String(row.created_by ?? "owner"),
    origin: String(row.origin ?? "manual"),
    status: String(row.status ?? "pending_review"),
    councilRunId: row.council_run_id ?? null,
    error: row.error ?? null,
    approvedAt: toIso(row.approved_at),
    rejectedAt: toIso(row.rejected_at),
    createdAt: toIsoRequired(row.created_at),
    updatedAt: toIsoRequired(row.updated_at),
  };
}

const PAGE_DRAFT_SELECT = `SELECT d.*, s.slug AS scope_slug
  FROM page_drafts d JOIN scopes s ON s.id = d.scope_id`;

export async function getPageDraftById(pool: Queryable, id: string): Promise<PageDraft | null> {
  if (!UUID_RE.test(id)) return null;
  const res = await pool.query<any>(`${PAGE_DRAFT_SELECT} WHERE d.id = $1`, [id]);
  return res.rows[0] ? mapPageDraft(res.rows[0]) : null;
}

export async function listPendingPageDrafts(pool: Queryable, limit = 100): Promise<PageDraft[]> {
  const capped = Math.min(Math.max(Math.round(Number(limit) || 100), 1), 300);
  const res = await pool.query<any>(
    `${PAGE_DRAFT_SELECT} WHERE d.status = 'pending_review' ORDER BY d.created_at ASC LIMIT $1`,
    [capped],
  );
  return res.rows.map(mapPageDraft);
}

export async function getPendingPageDraftForPage(
  pool: Queryable,
  pageId: string,
): Promise<PageDraft | null> {
  if (!UUID_RE.test(pageId)) return null;
  const res = await pool.query<any>(
    `${PAGE_DRAFT_SELECT} WHERE d.page_id = $1 AND d.status = 'pending_review' ORDER BY d.created_at DESC LIMIT 1`,
    [pageId],
  );
  return res.rows[0] ? mapPageDraft(res.rows[0]) : null;
}

export async function editPageDraft(
  pool: Pool,
  draftId: string,
  input: { title?: string; body?: string; aliases?: string[] },
  changedBy = "owner",
): Promise<PageDraft> {
  if (!UUID_RE.test(draftId)) throw new BrainError("not_found", "Page draft not found.");
  const existing = await getPageDraftById(pool, draftId);
  if (!existing) throw new BrainError("not_found", "Page draft not found.");
  if (existing.status !== "pending_review") {
    throw new BrainError("conflict", `Page draft is not pending review (status: ${existing.status}).`);
  }
  const title = input.title !== undefined ? redactSecrets(input.title).trim() : existing.title;
  if (!title) throw new BrainError("invalid", "Title is required.");
  const body = input.body !== undefined ? redactSecrets(input.body) : existing.body;
  const aliases =
    input.aliases !== undefined ? normalizeAliases(input.aliases) : existing.aliases;
  const changedFields = [
    ...(input.title !== undefined ? ["title"] : []),
    ...(input.body !== undefined ? ["body"] : []),
    ...(input.aliases !== undefined ? ["aliases"] : []),
  ];
  await pool.query(
    `UPDATE page_drafts
        SET title = $2, body = $3, aliases = $4::text[],
            metadata = metadata || $5::jsonb, updated_at = now()
      WHERE id = $1 AND status = 'pending_review'`,
    [
      draftId,
      title,
      body,
      aliases,
      JSON.stringify({
        lastEditedBy: changedBy,
        lastEditedAt: new Date().toISOString(),
      }),
    ],
  );
  await recordAudit(pool, {
    agentId: changedBy,
    action: "page_draft_edit",
    scopeSlug: existing.scopeSlug,
    allowed: true,
    detail: { pageDraftId: draftId, slug: existing.slug, fields: changedFields },
  });
  await cancelActiveRevisionRequestsForTarget(pool, "wiki_page", draftId, "owner edited page draft");
  return (await getPageDraftById(pool, draftId))!;
}

function pageFromDraft(draft: PageDraft, councilRunId?: string | null): Page {
  return {
    id: draft.id,
    slug: draft.slug,
    title: draft.title,
    body: draft.body,
    scopeId: draft.scopeId,
    scopeSlug: draft.scopeSlug,
    sensitivity: draft.sensitivity,
    status: "pending_review",
    version: draft.baseVersion + 1,
    compiledFrom: draft.compiledFrom,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    aliases: draft.aliases,
    verified: false,
    verifiedBy: null,
    verifiedAt: null,
    verificationTags: [],
    metadata: draft.metadata,
    createdBy: draft.createdBy,
    pendingDraft: true,
    councilRunId: councilRunId ?? draft.councilRunId ?? null,
  };
}

async function savePendingPageDraft(
  pool: Pool,
  access: Access,
  input: {
    slug: string;
    title: string;
    body: string;
    sensitivity: number;
    compiledFrom: unknown;
    aliases: string[];
    metadata: Record<string, unknown>;
    origin: string;
    createdBy: string;
    enqueueCouncil: boolean;
    scope: { id: string; slug: string };
  },
): Promise<{ draft: PageDraft; councilRunId: string | null }> {
  const existingPage = await pool.query<{ id: string; version: number; aliases: string[] | null }>(
    "SELECT id, version, aliases FROM pages WHERE slug = $1",
    [input.slug],
  );
  const pageId = existingPage.rows[0]?.id ?? null;
  const baseVersion = existingPage.rows[0]?.version ?? 0;
  const aliases = input.aliases.length ? input.aliases : (existingPage.rows[0]?.aliases ?? []);
  const existingDraft = pageId
    ? await pool.query<{ id: string }>(
        "SELECT id FROM page_drafts WHERE page_id = $1 AND status = 'pending_review' ORDER BY created_at DESC LIMIT 1",
        [pageId],
      )
    : await pool.query<{ id: string }>(
        "SELECT id FROM page_drafts WHERE slug = $1 AND page_id IS NULL AND status = 'pending_review' ORDER BY created_at DESC LIMIT 1",
        [input.slug],
      );
  const metadata = {
    ...input.metadata,
    source: input.metadata.source ?? "agent_write",
    origin: input.origin,
    originAgent: access.agentId,
    writeGate: input.enqueueCouncil ? "council" : "owner_review",
    pendingReview: true,
    ...(existingPage.rows[0]?.version !== undefined ? { baseVersion: existingPage.rows[0].version } : {}),
  };
  let draftId: string;
  if (existingDraft.rows[0]) {
    draftId = existingDraft.rows[0].id;
    await pool.query(
      `UPDATE page_drafts
          SET slug = $2, title = $3, body = $4, scope_id = $5, sensitivity = $6,
              compiled_from = $7::jsonb, aliases = $8::text[], base_version = $9,
              metadata = metadata || $10::jsonb, origin = $11, updated_at = now()
        WHERE id = $1 AND status = 'pending_review'`,
      [
        draftId,
        input.slug,
        input.title,
        input.body,
        input.scope.id,
        input.sensitivity,
        JSON.stringify(input.compiledFrom ?? []),
        aliases,
        baseVersion,
        JSON.stringify(metadata),
        input.origin,
      ],
    );
  } else {
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO page_drafts
         (page_id, slug, title, body, scope_id, sensitivity, compiled_from, aliases,
          base_version, metadata, created_by, origin, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::text[], $9, $10::jsonb, $11, $12, 'pending_review')
       RETURNING id`,
      [
        pageId,
        input.slug,
        input.title,
        input.body,
        input.scope.id,
        input.sensitivity,
        JSON.stringify(input.compiledFrom ?? []),
        aliases,
        baseVersion,
        JSON.stringify(metadata),
        input.createdBy,
        input.origin,
      ],
    );
    draftId = inserted.rows[0].id;
  }
  const councilRunId = input.enqueueCouncil
    ? await enqueueAutoCouncilRun(pool, "wiki_page", draftId, "agent_write")
    : null;
  const draft = (await getPageDraftById(pool, draftId))!;
  return { draft, councilRunId };
}

export async function approvePageDraft(
  pool: Pool,
  draftId: string,
  changedBy = "owner",
  extraMetadata: Record<string, unknown> = {},
): Promise<{ draft: PageDraft; page: Page }> {
  if (!UUID_RE.test(draftId)) throw new BrainError("not_found", "Page draft not found.");
  const councilActor = changedBy === "council";
  const ownerActor = !councilActor;
  let pageId = "";
  let scopeSlug = "";
  let pendingChunkIds: string[] = [];
  await withTransaction(pool, async (client) => {
    const dRes = await client.query<any>("SELECT * FROM page_drafts WHERE id = $1 FOR UPDATE", [draftId]);
    const draftRow = dRes.rows[0];
    if (!draftRow) throw new BrainError("not_found", "Page draft not found.");
    if (draftRow.status !== "pending_review") {
      throw new BrainError("conflict", `Page draft is not pending review (status: ${draftRow.status}).`);
    }
    const scopeRes = await client.query<{ slug: string }>("SELECT slug FROM scopes WHERE id = $1", [draftRow.scope_id]);
    scopeSlug = scopeRes.rows[0]?.slug ?? "";
    const draft = mapPageDraft({ ...draftRow, scope_slug: scopeSlug });
    const metadata = {
      ...draft.metadata,
      lastApprovedBy: changedBy,
      lastApprovedAt: new Date().toISOString(),
      ...extraMetadata,
    };
    const verificationTags = councilActor ? ["council_verified"] : ownerActor ? ["owner_verified"] : [];
    if (draft.pageId) {
      const pageCur = await client.query<any>("SELECT * FROM pages WHERE id = $1 FOR UPDATE", [draft.pageId]);
      if (!pageCur.rows[0]) throw new BrainError("conflict", "Live page no longer exists.");
      if (Number(pageCur.rows[0].version) !== draft.baseVersion) {
        throw new BrainError("conflict", "Live page changed while this draft was pending.");
      }
      pageId = draft.pageId;
      await client.query(
        `UPDATE pages
            SET title = $2, body = $3, scope_id = $4, sensitivity = $5,
                version = version + 1, compiled_from = $6::jsonb, aliases = $7::text[],
                metadata = COALESCE(metadata, '{}'::jsonb) || $8::jsonb,
                verified = false, verified_by = null, verified_at = null,
                verification_tags = $9::text[], updated_at = now()
          WHERE id = $1`,
        [
          pageId,
          draft.title,
          draft.body,
          draft.scopeId,
          draft.sensitivity,
          JSON.stringify(draft.compiledFrom ?? []),
          draft.aliases,
          JSON.stringify(metadata),
          verificationTags,
        ],
      );
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO pages
           (slug, title, body, scope_id, sensitivity, compiled_from, aliases, metadata, created_by, verification_tags)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8::jsonb, $9, $10::text[])
         RETURNING id`,
        [
          draft.slug,
          draft.title,
          draft.body,
          draft.scopeId,
          draft.sensitivity,
          JSON.stringify(draft.compiledFrom ?? []),
          draft.aliases,
          JSON.stringify(metadata),
          draft.createdBy || changedBy,
          verificationTags,
        ],
      );
      pageId = inserted.rows[0].id;
    }
    const chunkIds = await replaceChunks(client, {
      ownerType: "page",
      ownerId: pageId,
      scopeId: draft.scopeId,
      sensitivity: draft.sensitivity,
      title: draft.title,
      text: draft.body,
      aliases: draft.aliases,
      metadata: { slug: draft.slug, pageDraftId: draft.id },
    });
    pendingChunkIds = chunkIds;
    await client.query(
      `UPDATE page_drafts
          SET status = 'approved', page_id = $2, approved_at = now(), error = null, updated_at = now()
        WHERE id = $1`,
      [draft.id, pageId],
    );
    await recordAudit(client, {
      agentId: changedBy,
      action: councilActor ? "council_auto_approve" : "page_draft_approve",
      scopeSlug,
      allowed: true,
      detail: {
        pageDraftId: draft.id,
        pageId,
        slug: draft.slug,
        version: draft.baseVersion + 1,
        verificationTags,
      },
    });
  });
  if (pendingChunkIds.length > 0) {
    try {
      await tryEmbedChunkIds(pool, pendingChunkIds, loadConfig());
    } catch {
      // best effort
    }
  }
  const draft = (await getPageDraftById(pool, draftId))!;
  const pageRes = await pool.query<PageRow>(
    `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
            p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by
       FROM pages p JOIN scopes s ON s.id = p.scope_id WHERE p.id = $1`,
    [pageId],
  );
  return { draft, page: mapPage(pageRes.rows[0]) };
}

export async function rejectPageDraft(
  pool: Pool,
  draftId: string,
  reason = "rejected",
  changedBy = "owner",
): Promise<PageDraft> {
  if (!UUID_RE.test(draftId)) throw new BrainError("not_found", "Page draft not found.");
  const cleanReason = redactSecrets(String(reason || "rejected")).slice(0, 500);
  const res = await pool.query<any>(
    `UPDATE page_drafts
        SET status = 'rejected', rejected_at = now(), error = $2, updated_at = now()
      WHERE id = $1 AND status = 'pending_review'
      RETURNING id, page_id`,
    [draftId, cleanReason],
  );
  if (!res.rows[0]) {
    const existing = await getPageDraftById(pool, draftId);
    if (!existing) throw new BrainError("not_found", "Page draft not found.");
    throw new BrainError("conflict", `Page draft is not pending review (status: ${existing.status}).`);
  }
  const draft = (await getPageDraftById(pool, draftId))!;
  await recordAudit(pool, {
    agentId: changedBy,
    action: changedBy === "council" ? "council_auto_reject" : "page_draft_reject",
    scopeSlug: draft.scopeSlug,
    allowed: true,
    detail: { pageDraftId: draft.id, pageId: draft.pageId, slug: draft.slug, reason: cleanReason.slice(0, 300) },
  });
  return draft;
}

export async function savePage(
  pool: Pool,
  access: Access,
  input: SavePageInput,
  sessionId?: string,
): Promise<Page> {
  const scope = await requireScope(pool, input.scope);
  const sensitivity = validateSensitivity(input.sensitivity ?? scope.defaultSensitivity);
  assertCanWrite(access, scope.id, sensitivity);
  const title = redactSecrets(input.title.trim());
  const body = redactSecrets(input.body);
  if (!title) throw new BrainError("invalid", "Title is required.");
  const slug = (input.slug || title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (!slug) throw new BrainError("invalid", "Slug is required.");
  const gateCfg = autoCouncilConfig();
  const fullAuto = Boolean(gateCfg);
  const routeMatch = gateCfg && !access.isOwner ? ownerRoutingMatchForWrite(gateCfg, scope.slug, sensitivity, "wiki_page") : null;
  const autoGate = Boolean(gateCfg && isAutoEligibleWrite(gateCfg, access, scope.slug, sensitivity, "wiki_page"));
  // Under full-auto, every non-owner write becomes a pending page draft.
  // Privacy/owner-routing rules park matching drafts for owner notification;
  // otherwise Council is auto-enqueued (privacy default off).
  if (fullAuto && !access.isOwner) {
    const metadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
    if (sessionId && !metadata.opencodeSessionId) metadata.opencodeSessionId = sessionId;
    metadata.sessionAgent = metadata.sessionAgent ?? access.agentId;
    if (routeMatch) {
      metadata.ownerRoutingReason = routeMatch.reason;
      if (routeMatch.ruleId) metadata.ownerRoutingRuleId = routeMatch.ruleId;
    }
    const { draft, councilRunId } = await savePendingPageDraft(pool, access, {
      slug,
      title,
      body,
      scope,
      sensitivity,
      compiledFrom: input.compiledFrom ?? [],
      aliases: normalizeAliases(input.aliases ?? []),
      metadata,
      origin: "agent_write",
      createdBy: access.agentId || "agent",
      enqueueCouncil: autoGate,
    });
    if (routeMatch && !autoGate && gateCfg?.council.ownerRouting?.notify !== false) {
      await notifyOwnerRoutedCandidate(pool, {
        targetKind: "wiki_page",
        targetId: draft.id,
        title,
        scopeSlug: scope.slug,
        reason: routeMatch.reason,
        ruleId: routeMatch.ruleId ?? null,
        sessionId: sessionId ?? null,
      });
    }
    return pageFromDraft(draft, councilRunId);
  }
  const directMetadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
  if (fullAuto && access.isOwner) {
    if (sessionId && !directMetadata.opencodeSessionId) directMetadata.opencodeSessionId = sessionId;
    directMetadata.sessionAgent = directMetadata.sessionAgent ?? access.agentId;
    if (!directMetadata.origin) directMetadata.origin = "owner_write";
  }
  const result = await withTransaction(pool, async (client) => {
    const existing = await client.query<{ id: string; version: number; aliases: string[] | null; metadata: Record<string, unknown> | null }>(
      "SELECT id, version, aliases, metadata FROM pages WHERE slug = $1",
      [slug],
    );
    const aliases =
      input.aliases !== undefined ? normalizeAliases(input.aliases) : (existing.rows[0]?.aliases ?? []);
    const metadata = {
      ...(existing.rows[0]?.metadata ?? {}),
      ...directMetadata,
      lastSavedBy: access.agentId || "owner",
      lastSavedAt: new Date().toISOString(),
    };
    let pageId: string;
    if (existing.rows[0]) {
      pageId = existing.rows[0].id;
      // Edits invalidate prior certification until the owner re-verifies.
      await client.query(
        `UPDATE pages SET title = $2, body = $3, scope_id = $4, sensitivity = $5,
                          version = version + 1, compiled_from = $6::jsonb,
                          aliases = $7::text[], metadata = COALESCE(metadata, '{}'::jsonb) || $8::jsonb,
                          verified = false, verified_by = null, verified_at = null,
                          verification_tags = '{}'::text[], updated_at = now()
          WHERE id = $1`,
        [
          pageId,
          title,
          body,
          scope.id,
          sensitivity,
          JSON.stringify(input.compiledFrom ?? []),
          aliases,
          JSON.stringify(metadata),
        ],
      );
    } else {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO pages (slug, title, body, scope_id, sensitivity, compiled_from, aliases, metadata, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8::jsonb, $9) RETURNING id`,
        [slug, title, body, scope.id, sensitivity, JSON.stringify(input.compiledFrom ?? []), aliases, JSON.stringify(metadata), access.agentId || "owner"],
      );
      pageId = inserted.rows[0].id;
    }
    await replaceChunks(client, {
      ownerType: "page",
      ownerId: pageId,
      scopeId: scope.id,
      sensitivity,
      title,
      text: body,
      aliases,
      metadata: { slug },
    });
    await recordAudit(client, {
      agentId: access.agentId,
      action: "save_page",
      scopeSlug: scope.slug,
      allowed: true,
      detail: { slug },
    });
    return pageId;
  });
  const saved = await pool.query<PageRow>(
    `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
            p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by
       FROM pages p JOIN scopes s ON s.id = p.scope_id WHERE p.id = $1`,
    [result],
  );
  const page = mapPage(saved.rows[0]);
  if (
    gateCfg &&
    access.isOwner &&
    ownerPolishEligibleWrite(gateCfg, access, scope.slug, sensitivity, directMetadata, access.agentId || "owner", "wiki_page")
  ) {
    const polishRequestId = await enqueueOwnerPolishTarget(pool, "page", page.id, {
      sourceSessionId: sessionId ?? (typeof directMetadata.opencodeSessionId === "string" ? directMetadata.opencodeSessionId : null),
      sourceAgent: access.agentId,
    });
    page.ownerPolishQueued = Boolean(polishRequestId);
    page.ownerPolishRequestId = polishRequestId;
  }
  return page;
}

// ---------------------------------------------------------------------------
// Sources (raw inputs for the wiki / provenance)
// ---------------------------------------------------------------------------

export interface SaveSourceInput {
  title: string;
  text: string;
  scope: string;
  kind?: string;
  uri?: string | null;
  sensitivity?: number;
  metadata?: Record<string, unknown>;
}

export async function saveSource(
  pool: Pool,
  access: Access,
  input: SaveSourceInput,
): Promise<{ source: Source; embedded: boolean; chunks: number }> {
  const title = redactSecrets(String(input.title ?? "").trim());
  const text = redactSecrets(String(input.text ?? "").trim());
  if (!title) throw new BrainError("invalid", "Source title is required.");
  if (!text) throw new BrainError("invalid", "Source text is empty.");
  const scope = await requireScope(pool, input.scope);
  const sensitivity = validateSensitivity(input.sensitivity ?? scope.defaultSensitivity);
  assertCanWrite(access, scope.id, sensitivity);
  if (reviewRequired(access, scope.id, sensitivity)) {
    throw new BrainError("forbidden", "Source ingestion in this scope requires owner action.");
  }
  const kind = (input.kind || "note").trim();
  const uri = input.uri ?? null;
  const hash = sha256(text);
  const createdBy = access.agentId || "owner";

  const result = await withTransaction(pool, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO sources (kind, uri, title, content_hash, scope_id, sensitivity, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) RETURNING id`,
      [kind, uri, title, hash, scope.id, sensitivity, JSON.stringify(input.metadata ?? {})],
    );
    const sourceId = inserted.rows[0].id;
    const chunkIds = await replaceChunks(client, {
      ownerType: "source",
      ownerId: sourceId,
      scopeId: scope.id,
      sensitivity,
      title,
      text,
      metadata: { kind, uri },
    });
    await recordAudit(client, {
      agentId: access.agentId,
      action: "source_add",
      scopeSlug: scope.slug,
      itemId: sourceId,
      allowed: true,
      detail: { kind, title, chunks: chunkIds.length, createdBy },
    });
    return { sourceId, chunkIds };
  });

  let embedded = false;
  if (result.chunkIds.length > 0) {
    try {
      embedded = await tryEmbedChunkIds(pool, result.chunkIds, loadConfig());
    } catch {
      embedded = false;
    }
  }
  const saved = await pool.query<SourceRow>(
    `SELECT so.id, so.kind, so.uri, so.title, so.content_hash, so.scope_id, s.slug AS scope_slug,
            so.sensitivity, so.retrieved_at, so.metadata
       FROM sources so JOIN scopes s ON s.id = so.scope_id WHERE so.id = $1`,
    [result.sourceId],
  );
  return { source: mapSource(saved.rows[0]), embedded, chunks: result.chunkIds.length };
}

// ---------------------------------------------------------------------------
// Recent items / episodes / pages (for consolidation + review workflows)
// ---------------------------------------------------------------------------

export interface RecentOptions {
  scopes?: string[];
  kinds?: string[];
  ownerTypes?: Array<"item" | "episode" | "page">;
  days?: number;
  limit?: number;
}

export interface RecentEntry {
  ownerType: "item" | "episode" | "page";
  ownerId: string;
  title: string;
  kind: string;
  scope: string;
  sensitivity: number;
  summary: string;
  updatedAt: string;
  verified: boolean;
}

export async function recentBrain(
  pool: Pool,
  access: Access,
  options: RecentOptions = {},
  sessionId?: string,
): Promise<RecentEntry[]> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const { scopeIds, maxSensitivities } = scopeFilterArrays(access, options.scopes);
  if (scopeIds.length === 0) return [];
  const ownerTypes = new Set(options.ownerTypes ?? ["item", "episode", "page"]);
  const days = options.days && options.days > 0 ? Math.min(options.days, 3650) : 30;
  const baseParams = [scopeIds, maxSensitivities, days];
  const policy = `EXISTS (
    SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
     WHERE allowed.scope_id = OWNER_ALIAS.scope_id AND OWNER_ALIAS.sensitivity <= allowed.max_sens
  )`;
  const entries: RecentEntry[] = [];

  if (ownerTypes.has("item")) {
    const params: unknown[] = [...baseParams];
    let kindFilter = "";
    if (options.kinds && options.kinds.length > 0) {
      params.push(options.kinds);
      kindFilter = ` AND i.kind = ANY($${params.length}::text[])`;
    }
    params.push(limit);
    const limitParam = params.length;
    const result = await pool.query<{
      id: string;
      title: string;
      kind: string;
      scope_slug: string;
      sensitivity: number;
      summary: string;
      updated_at: unknown;
      verified: boolean;
    }>(
      `SELECT i.id, i.title, i.kind, s.slug AS scope_slug, i.sensitivity, i.summary, i.updated_at, i.verified
         FROM items i JOIN scopes s ON s.id = i.scope_id
        WHERE i.status = 'active'
          AND i.updated_at >= now() - make_interval(days => $3::int)
          AND ${policy.replaceAll("OWNER_ALIAS", "i")}${kindFilter}
        ORDER BY i.updated_at DESC LIMIT $${limitParam}`,
      params,
    );
    for (const row of result.rows) {
      entries.push({
        ownerType: "item",
        ownerId: row.id,
        title: row.title,
        kind: row.kind,
        scope: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        summary: excerpt(row.summary, 240),
        updatedAt: toIsoRequired(row.updated_at),
        verified: Boolean(row.verified),
      });
    }
  }

  if (ownerTypes.has("episode")) {
    const result = await pool.query<{
      id: string;
      title: string;
      scope_slug: string;
      sensitivity: number;
      summary: string;
      ended_at: unknown;
    }>(
      `SELECT e.id, e.title, s.slug AS scope_slug, e.sensitivity, e.summary, e.ended_at
         FROM episodes e JOIN scopes s ON s.id = e.scope_id
        WHERE e.status = 'active'
          AND e.ended_at >= now() - make_interval(days => $3::int)
          AND ${policy.replaceAll("OWNER_ALIAS", "e")}
        ORDER BY e.ended_at DESC LIMIT $4`,
      [...baseParams, limit],
    );
    for (const row of result.rows) {
      entries.push({
        ownerType: "episode",
        ownerId: row.id,
        title: row.title,
        kind: "handoff",
        scope: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        summary: excerpt(row.summary, 240),
        updatedAt: toIsoRequired(row.ended_at),
        verified: false,
      });
    }
  }

  if (ownerTypes.has("page")) {
    const result = await pool.query<{
      id: string;
      title: string;
      scope_slug: string;
      sensitivity: number;
      body: string;
      updated_at: unknown;
      verified: boolean;
    }>(
      `SELECT p.id, p.title, s.slug AS scope_slug, p.sensitivity, p.body, p.updated_at, p.verified
         FROM pages p JOIN scopes s ON s.id = p.scope_id
        WHERE p.status = 'active'
          AND p.updated_at >= now() - make_interval(days => $3::int)
          AND ${policy.replaceAll("OWNER_ALIAS", "p")}
        ORDER BY p.updated_at DESC LIMIT $4`,
      [...baseParams, limit],
    );
    for (const row of result.rows) {
      entries.push({
        ownerType: "page",
        ownerId: row.id,
        title: row.title,
        kind: "page",
        scope: row.scope_slug,
        sensitivity: Number(row.sensitivity),
        summary: excerpt(row.body, 240),
        updatedAt: toIsoRequired(row.updated_at),
        verified: Boolean(row.verified),
      });
    }
  }

  entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const sliced = entries.slice(0, limit);
  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "recent",
    allowed: true,
    detail: { count: sliced.length, days, ownerTypes: Array.from(ownerTypes) },
  });
  return sliced;
}

// ---------------------------------------------------------------------------
// Markdown vault export (only exportable scopes, sensitivity <= 2)
// ---------------------------------------------------------------------------

export interface ExportOptions {
  outDir: string;
  scopes?: string[];
}

export interface ExportResult {
  outDir: string;
  pages: number;
  scopes: string[];
  files: string[];
  skippedRestricted: number;
}

export async function exportVault(pool: Pool, options: ExportOptions): Promise<ExportResult> {
  const outDir = options.outDir;
  const wikiDir = join(outDir, "wiki");
  const allPages = await pool.query<PageRow & { exportable: boolean }>(
    `SELECT p.id, p.slug, p.title, p.body, p.scope_id, s.slug AS scope_slug, p.sensitivity,
            p.status, p.version, p.compiled_from, p.created_at, p.updated_at, p.aliases, p.verified, p.verified_by, p.verified_at, p.verification_tags, p.metadata, p.created_by, s.exportable
       FROM pages p JOIN scopes s ON s.id = p.scope_id
      WHERE p.status = 'active'
      ORDER BY s.slug, p.slug`,
  );
  const wanted = options.scopes && options.scopes.length > 0 ? new Set(options.scopes) : null;
  const exportablePages: Page[] = [];
  let skippedRestricted = 0;
  for (const row of allPages.rows) {
    if (wanted && !wanted.has(row.scope_slug)) continue;
    if (!row.exportable || Number(row.sensitivity) > 2) {
      skippedRestricted += 1;
      continue;
    }
    exportablePages.push(mapPage(row));
  }

  await mkdir(wikiDir, { recursive: true });
  const files: string[] = [];
  const scopesExported = new Set<string>();
  const byScope = new Map<string, Page[]>();
  for (const page of exportablePages) {
    scopesExported.add(page.scopeSlug);
    const list = byScope.get(page.scopeSlug) ?? [];
    list.push(page);
    byScope.set(page.scopeSlug, list);
    const dir = join(wikiDir, page.scopeSlug);
    await mkdir(dir, { recursive: true });
    const frontmatter = [
      "---",
      `title: ${JSON.stringify(page.title)}`,
      `slug: ${JSON.stringify(page.slug)}`,
      `scope: ${JSON.stringify(page.scopeSlug)}`,
      `sensitivity: ${page.sensitivity}`,
      `version: ${page.version}`,
      `verified: ${page.verified ? "true" : "false"}`,
      ...(page.verifiedBy ? [`verified_by: ${JSON.stringify(page.verifiedBy)}`] : []),
      ...(page.verifiedAt ? [`verified_at: ${JSON.stringify(page.verifiedAt)}`] : []),
      `aliases: ${JSON.stringify(page.aliases)}`,
      `updated: ${JSON.stringify(page.updatedAt)}`,
      `generated: ${JSON.stringify(new Date().toISOString())}`,
      "---",
      "",
      `# ${page.title}`,
      "",
      page.body,
      "",
    ].join("\n");
    const target = join(dir, `${page.slug}.md`);
    await writeFile(target, frontmatter, "utf8");
    files.push(`wiki/${page.scopeSlug}/${page.slug}.md`);
  }

  const now = new Date().toISOString();
  const indexLines: string[] = [
    "# Second Brain Wiki",
    "",
    `Generated: ${now}`,
    "",
    "Compiled pages from exportable scopes only (`work`, `research` by default). Restricted scopes are never exported.",
    "",
  ];
  if (byScope.size === 0) {
    indexLines.push("_No compiled pages yet. Run `/compile` in OpenCode to create some._", "");
  }
  for (const [scope, pages] of byScope) {
    indexLines.push(`## ${scope}`, "");
    for (const page of pages) {
      indexLines.push(`- [${page.title}](${scope}/${page.slug}.md) — updated ${page.updatedAt.slice(0, 10)} (v${page.version})${page.verified ? " ✓ verified" : ""}`);
    }
    indexLines.push("");
  }
  await writeFile(join(wikiDir, "index.md"), indexLines.join("\n"), "utf8");
  files.push("wiki/index.md");

  const logPath = join(wikiDir, "log.md");
  const logHeader = "# Wiki Log\n\nAppend-only record of ingests, exports and lint passes.\n\n";
  const logEntry = `## [${now.slice(0, 10)}] export | scopes=${Array.from(scopesExported).join(",") || "none"} | pages=${exportablePages.length} | skippedRestricted=${skippedRestricted}\n`;
  if (existsSync(logPath)) {
    await appendFile(logPath, logEntry, "utf8");
  } else {
    await writeFile(logPath, logHeader + logEntry, "utf8");
  }
  files.push("wiki/log.md");

  await recordAudit(pool, {
    agentId: "owner",
    action: "export",
    allowed: true,
    detail: {
      outDir,
      pages: exportablePages.length,
      scopes: Array.from(scopesExported),
      skippedRestricted,
    },
  });

  return {
    outDir,
    pages: exportablePages.length,
    scopes: Array.from(scopesExported),
    files,
    skippedRestricted,
  };
}

// ---------------------------------------------------------------------------
// Briefing (session context injection)
// ---------------------------------------------------------------------------

const BRIEFING_MAX_CHARS = 2800;

function briefLine(item: Item, maxLen = 160): string {
  const summary = excerpt(item.summary || item.body || item.title, maxLen);
  const label = item.verified ? `${item.kind}, verified` : item.kind;
  return `- [${label}] ${item.title} — ${summary} (${item.id.slice(0, 8)})`;
}

export async function buildBriefing(
  pool: Pool,
  access: Access,
): Promise<string | null> {
  const readable = access.grants.filter((grant) => grant.canRead);
  if (readable.length === 0) return null;
  const { scopeIds, maxSensitivities } = readFilterArrays(access);
  if (scopeIds.length === 0) return null;

  const policy = `EXISTS (
    SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
     WHERE allowed.scope_id = i.scope_id AND i.sensitivity <= allowed.max_sens
  )`;

  const fetchKind = async (kind: ItemKind, limit: number): Promise<Item[]> => {
    const result = await pool.query<ItemRow>(
      `${ITEM_SELECT} WHERE i.kind = $3 AND i.status = 'active' AND ${policy}
        ORDER BY i.verified DESC, i.importance DESC, i.updated_at DESC LIMIT $4`,
      [scopeIds, maxSensitivities, kind, limit],
    );
    return result.rows.map(mapItem);
  };

  const [models, projects, lessons] = await Promise.all([
    fetchKind("mental_model", 4),
    fetchKind("project", 5),
    fetchKind("lesson", 6),
  ]);

  const episodeResult = await pool.query<{
    title: string;
    summary: string;
    scope_slug: string;
    ended_at: unknown;
  }>(
    `SELECT e.title, e.summary, s.slug AS scope_slug, e.ended_at
       FROM episodes e JOIN scopes s ON s.id = e.scope_id
      WHERE e.status = 'active'
        AND EXISTS (
        SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
         WHERE allowed.scope_id = e.scope_id AND e.sensitivity <= allowed.max_sens
      )
      ORDER BY e.ended_at DESC LIMIT 1`,
    [scopeIds, maxSensitivities],
  );
  const lastHandoff = episodeResult.rows[0];

  const scopeSummary = readable
    .map((grant) => `${grant.scope.slug}${grant.canWrite ? " (rw)" : " (r)"}${grant.requireReview ? " [review]" : ""}`)
    .join(", ");

  const lines: string[] = [];
  lines.push(`<second-brain agent="${access.agentId}" scopes="${scopeSummary}">`);
  lines.push(
    "Scoped memory is required for granted agents, not optional. In Code Mode call tools.brain.context, search, get, graph, recent, answerable, remember, revise, retract, link, handoff or page (run search({namespace:\"brain\"}) if unsure of a method). At the start of non-trivial work call tools.brain.context on the project/topic (or tools.brain.search for a specific fact). If context returns no matches, try simpler keywords with tools.brain.search or tools.brain.recent before assuming memory is empty; for a new project seed one concise project item in work and a handoff once you understand it. Use tools.brain.graph for multi-hop links or shortest paths between items. Cite ids; prefer items marked 'verified' when sources conflict. Before answering a factual question about remembered concepts, call tools.brain.answerable; if answerable is false, say memory lacks coverage instead of guessing. For governed business definitions, certified calculations or live relational data, use tools.brain.ontology_sources / ontology_search / ontology_describe / ontology_query (load the ontology skill); if no certified term matches, say so instead of guessing, and report SQL plus term versions with data answers. Project AGENTS.md wiring: /init (Second Brain-aware) or /second-brain-init.",
  );
  lines.push(
    "Boundary: Second Brain stores what we learned, decided, tried and why, plus pointers to where the details live. It is not a copy of app data or code. Store decisions and rationale, lessons and pitfalls, experiment outcomes including negative results, stable project facts, preferences, open threads and pointers to files/tables/dashboards/reports. Governed business definitions live in the Ontology layer, not as memory items: link to an ontology term id/version instead of duplicating its definition. Do not store raw rows, code or config dumps, logs, full reports/docs, tracker/status/URL lists that already live in files or databases, or secrets. Save durable knowledge with tools.brain.remember in writable scopes (work or research), correct with tools.brain.revise rather than duplicating, and finish substantial work with tools.brain.handoff. Never use repo-local memory files such as .opencode/memory/MEMORY.md for durable notes when Second Brain is available; treat them as retired legacy.",
  );
  if (models.length > 0) {
    lines.push("Pinned mental models:");
    lines.push(...models.map((item) => briefLine(item, 180)));
  }
  if (projects.length > 0) {
    lines.push("Active projects:");
    lines.push(...projects.map((item) => briefLine(item, 140)));
  }
  if (lessons.length > 0) {
    lines.push("Key lessons:");
    lines.push(...lessons.map((item) => briefLine(item, 140)));
  }
  if (lastHandoff) {
    lines.push(`Last handoff (${toIso(lastHandoff.ended_at) ?? "?"}): ${lastHandoff.title} — ${excerpt(lastHandoff.summary, 220)}`);
  }
  lines.push("</second-brain>");

  let text = lines.join("\n");
  if (text.length > BRIEFING_MAX_CHARS) {
    text = `${text.slice(0, BRIEFING_MAX_CHARS - 30).trimEnd()}\n… (truncated) </second-brain>`;
  }
  return text;
}

// ---------------------------------------------------------------------------
// Certification (owner verification) + answerability checks
// ---------------------------------------------------------------------------

export interface VerificationResult {
  type: "item" | "page";
  id: string;
  title: string;
  verified: boolean;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationTags: string[];
}

const VERIFY_OWNER_TAG_SQL = `verification_tags = CASE
  WHEN $2 AND NOT ('owner_verified' = ANY(verification_tags))
    THEN array_append(verification_tags, 'owner_verified')
  WHEN NOT $2
    THEN array_remove(verification_tags, 'owner_verified')
  ELSE verification_tags
END`;

export async function setVerified(
  pool: Pool,
  idOrSlug: string,
  verified: boolean,
  verifiedBy = "owner",
): Promise<VerificationResult> {
  const raw = String(idOrSlug ?? "").trim();
  if (!raw) throw new BrainError("not_found", "Not found.");
  const lookup = raw.startsWith("page:") ? raw.slice("page:".length) : raw;
  const by = verified ? verifiedBy.trim() || "owner" : null;

  if (UUID_RE.test(lookup)) {
    const item = await pool.query<{
      id: string;
      title: string;
      verified: boolean;
      verified_by: string | null;
      last_verified_at: unknown;
      verification_tags: string[] | null;
    }>(
      `UPDATE items
          SET verified = $2,
              verified_by = $3,
              last_verified_at = CASE WHEN $2 THEN now() ELSE NULL END,
              ${VERIFY_OWNER_TAG_SQL},
              updated_at = now()
        WHERE id = $1
        RETURNING id, title, verified, verified_by, last_verified_at, verification_tags`,
      [lookup, verified, by],
    );
    if (item.rows[0]) {
      const row = item.rows[0];
      await recordAudit(pool, {
        agentId: verifiedBy,
        action: verified ? "verify" : "unverify",
        itemId: row.id,
        allowed: true,
        detail: { type: "item", verified },
      });
      return {
        type: "item",
        id: row.id,
        title: row.title,
        verified: Boolean(row.verified),
        verifiedBy: row.verified_by,
        verifiedAt: toIso(row.last_verified_at),
        verificationTags: row.verification_tags ?? [],
      };
    }
    const pageById = await pool.query<{
      id: string;
      title: string;
      verified: boolean;
      verified_by: string | null;
      verified_at: unknown;
      verification_tags: string[] | null;
    }>(
      `UPDATE pages
          SET verified = $2,
              verified_by = $3,
              verified_at = CASE WHEN $2 THEN now() ELSE NULL END,
              ${VERIFY_OWNER_TAG_SQL},
              updated_at = now()
        WHERE id = $1
        RETURNING id, title, verified, verified_by, verified_at, verification_tags`,
      [lookup, verified, by],
    );
    if (pageById.rows[0]) {
      const row = pageById.rows[0];
      await recordAudit(pool, {
        agentId: verifiedBy,
        action: verified ? "verify" : "unverify",
        itemId: row.id,
        allowed: true,
        detail: { type: "page", verified },
      });
      return {
        type: "page",
        id: row.id,
        title: row.title,
        verified: Boolean(row.verified),
        verifiedBy: row.verified_by,
        verifiedAt: toIso(row.verified_at),
        verificationTags: row.verification_tags ?? [],
      };
    }
    throw new BrainError("not_found", "Not found.");
  }

  const pageBySlug = await pool.query<{
    id: string;
    title: string;
    verified: boolean;
    verified_by: string | null;
    verified_at: unknown;
    verification_tags: string[] | null;
  }>(
    `UPDATE pages
        SET verified = $2,
            verified_by = $3,
            verified_at = CASE WHEN $2 THEN now() ELSE NULL END,
            ${VERIFY_OWNER_TAG_SQL},
            updated_at = now()
      WHERE slug = $1
      RETURNING id, title, verified, verified_by, verified_at, verification_tags`,
    [lookup, verified, by],
  );
  if (!pageBySlug.rows[0]) throw new BrainError("not_found", "Not found.");
  const row = pageBySlug.rows[0];
  await recordAudit(pool, {
    agentId: verifiedBy,
    action: verified ? "verify" : "unverify",
    itemId: row.id,
    allowed: true,
    detail: { type: "page", verified },
  });
  return {
    type: "page",
    id: row.id,
    title: row.title,
    verified: Boolean(row.verified),
    verifiedBy: row.verified_by,
    verifiedAt: toIso(row.verified_at),
    verificationTags: row.verification_tags ?? [],
  };
}

const ANSWER_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "which",
  "who", "whom", "whose", "why", "how", "does", "did", "was", "were", "are", "is", "has",
  "have", "had", "can", "could", "should", "would", "will", "about", "into", "over",
  "under", "your", "you", "our", "their", "they", "them", "his", "her", "its", "not",
  "but", "any", "all", "some", "more", "most", "much", "many", "there", "here", "then",
  "than", "also", "just", "like", "know", "tell", "give", "please", "remember", "memory",
  "second", "brain",
]);

function answerTerms(question: string): string[] {
  const words = question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{1,}/gu) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of words) {
    if (word.length < 3 || ANSWER_STOPWORDS.has(word)) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    terms.push(word);
    if (terms.length >= 12) break;
  }
  return terms;
}

export interface AnswerabilityHit {
  ownerType: string;
  ownerId: string;
  title: string;
  kind: string | null;
  scope: string;
  verified: boolean;
  snippet: string;
}

export interface AnswerabilityResult {
  question: string;
  answerable: boolean;
  termCoverage: number;
  semanticSimilarity: number | null;
  coverage: number;
  matchedTerms: string[];
  missingTerms: string[];
  hitCount: number;
  top: AnswerabilityHit[];
  ontologyLinks: CertifiedOntologyLink[];
  ontologyGraph: OntologyGraphExpansion;
  guidance: string;
}

export async function checkAnswerability(
  pool: Pool,
  access: Access,
  question: string,
  sessionId?: string,
): Promise<AnswerabilityResult> {
  const q = String(question ?? "").trim();
  if (!q) throw new BrainError("invalid", "Question is required.");
  const terms = answerTerms(q);
  const hits = await searchBrain(pool, access, { query: q, limit: 8 }, sessionId);
  const linkTargets = hits
    .filter((hit) => (hit.ownerType === "item" || hit.ownerType === "page") && UUID_RE.test(hit.ownerId))
    .slice(0, 8)
    .map((hit) => ({
      targetKind: hit.ownerType as "item" | "page",
      targetId: hit.ownerId,
    }));
  const ontologyLinks = await listCertifiedOntologyLinksForTargets(pool, access, linkTargets, {
    limitPerTarget: 4,
    maxTotal: 12,
  });
  let ontologyGraph: OntologyGraphExpansion = { nodes: [], items: [], pages: [] };
  if (linkTargets.length > 0) {
    ontologyGraph = await exploreOntologyForTargets(pool, access, linkTargets, {
      maxDepth: 2,
      maxRows: 80,
      maxOntologyNodes: 12,
      maxMemoryNodes: 8,
    });
  }

  const haystacks = hits.map((hit) => `${hit.title} ${hit.snippet}`.toLowerCase());
  for (const link of ontologyLinks) {
    haystacks.push(
      `${link.name} ${link.slug} ${link.definition} ${link.note}`.toLowerCase(),
    );
  }
  for (const node of ontologyGraph.nodes) {
    haystacks.push(
      `${node.name} ${node.slug} ${node.definition} ${node.termId ?? ""} ${node.sourceSlug}`.toLowerCase(),
    );
  }
  const wordSets = haystacks.map(
    (text) => new Set((text.match(/[\p{L}\p{N}_-]+/gu) ?? []).filter((word) => word.length >= 3)),
  );
  const matchesTerm = (term: string): boolean => {
    if (haystacks.some((text) => text.includes(term))) return true;
    const stem = term.length >= 5 ? term.slice(0, Math.max(4, term.length - 2)) : term;
    return wordSets.some((words) =>
      Array.from(words).some(
        (word) =>
          word.startsWith(stem) ||
          (word.length >= 4 && term.startsWith(word.slice(0, Math.max(4, word.length - 2)))),
      ),
    );
  };
  const matchedTerms = terms.filter(matchesTerm);
  const missingTerms = terms.filter((term) => !matchedTerms.includes(term));
  const termCoverage = terms.length > 0 ? Number((matchedTerms.length / terms.length).toFixed(3)) : hits.length > 0 ? 1 : 0;

  // Semantic answerability signal (query embedding vs best allowed chunk).
  let semanticSimilarity: number | null = null;
  try {
    const embeddingConfig = loadConfig();
    const qvec = (await embeddingStateMatches(pool, "memory_chunks", embeddingConfig))
      ? await embedQuery(q, embeddingConfig, 5_000, {
          db: pool,
          telemetry: { feature: "answerable", operation: "embed_query", actor: access.agentId },
        })
      : null;
    if (qvec) {
      const { scopeIds, maxSensitivities } = readFilterArrays(access);
      if (scopeIds.length > 0) {
        const sim = await pool.query<{ sim: string | number | null }>(
          `SELECT max(1 - (sc.embedding <=> $3::vector)) AS sim
             FROM searchable_chunks sc
            WHERE sc.embedding IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS allowed(scope_id, max_sens)
                 WHERE allowed.scope_id = sc.scope_id AND sc.sensitivity <= allowed.max_sens
              )`,
          [scopeIds, maxSensitivities, vectorLiteral(qvec)],
        );
        const value = sim.rows[0]?.sim;
        if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
          semanticSimilarity = Number(Number(value).toFixed(3));
        }
      }
    }
  } catch {
    semanticSimilarity = null;
  }

  const semanticHit = semanticSimilarity !== null && semanticSimilarity >= 0.6 && hits.length > 0;
  const lexicalHit = hits.length > 0 && termCoverage >= 0.5;
  const answerable = lexicalHit || semanticHit;
  const coverage = Number(
    Math.max(termCoverage, semanticSimilarity !== null && semanticSimilarity >= 0.45 ? semanticSimilarity : 0).toFixed(2),
  );

  const top: AnswerabilityHit[] = hits.slice(0, 5).map((hit) => ({
    ownerType: hit.ownerType,
    ownerId: hit.ownerId,
    title: hit.title,
    kind: hit.kind,
    scope: hit.scope,
    verified: hit.verified,
    snippet: excerpt(hit.snippet, 240),
  }));

  const readable = access.grants.some((grant) => grant.canRead);
  let guidance: string;
  if (!readable) {
    guidance = "This agent has no readable memory scopes. Say memory is unavailable for this question; do not imply hidden knowledge exists.";
  } else if (answerable) {
    const gaps = missingTerms.length > 0 ? ` Missing terms/gaps: ${missingTerms.join(", ")}. State any uncertainty.` : "";
    const ontoNames = [
      ...ontologyLinks.map((l) => `${l.ontologyKind}:${l.slug}${l.version !== null ? `@v${l.version}` : ""}`),
      ...ontologyGraph.nodes.map((n) => `${n.nodeKind}:${n.slug}${n.version !== null ? `@v${n.version}` : ""}`),
    ];
    const ontoHint = ontoNames.length
      ? ` Linked certified ontology definitions: ${Array.from(new Set(ontoNames)).slice(0, 8).join(", ")}.`
      : "";
    guidance = `Memory has coverage (term coverage ${termCoverage.toFixed(2)}, semantic similarity ${semanticSimilarity ?? "n/a"}). Answer from the top hits, cite item ids, and do not overstate beyond what the sources say.${ontoHint}${gaps}`;
  } else {
    const gaps = terms.length > 0 ? ` Terms with no coverage: ${missingTerms.join(", ") || "none"}.` : "";
    guidance = `Insufficient coverage in this agent's readable scopes (term coverage ${termCoverage.toFixed(2)}, semantic similarity ${semanticSimilarity ?? "n/a"}). Tell the user the Second Brain does not have enough information to answer. Do not invent facts or claim a hidden/restricted memory exists.${gaps}`;
  }

  await recordAudit(pool, {
    agentId: access.agentId,
    sessionId: sessionId ?? null,
    action: "answerability",
    query: q,
    allowed: true,
    detail: {
      answerable,
      termCoverage,
      semanticSimilarity,
      hits: hits.length,
      ontologyLinks: ontologyLinks.length,
      ontologyGraphNodes: ontologyGraph.nodes.length,
    },
  });

  return {
    question: q,
    answerable,
    termCoverage,
    semanticSimilarity,
    coverage,
    matchedTerms,
    missingTerms,
    hitCount: hits.length,
    top,
    ontologyLinks,
    ontologyGraph,
    guidance,
  };
}

// ---------------------------------------------------------------------------
// Misc queries
// ---------------------------------------------------------------------------

export async function getStats(db: Queryable): Promise<Record<string, unknown>> {
  const counts = await db.query<{
    items: string;
    active_items: string;
    pending_review: string;
    pages: string;
    episodes: string;
    chunks: string;
    embedded_chunks: string;
    edges: string;
    scopes: string;
    agents: string;
    grants: string;
    audit: string;
    verified_items: string;
    verified_pages: string;
  }>(`
    SELECT
      (SELECT count(*) FROM items)::text AS items,
      (SELECT count(*) FROM items WHERE status = 'active')::text AS active_items,
      (SELECT count(*) FROM items WHERE status = 'pending_review')::text AS pending_review,
      (SELECT count(*) FROM pages)::text AS pages,
      (SELECT count(*) FROM episodes)::text AS episodes,
      (SELECT count(*) FROM chunks)::text AS chunks,
      (SELECT count(*) FROM chunks WHERE embedding IS NOT NULL)::text AS embedded_chunks,
      (SELECT count(*) FROM edges WHERE status = 'active')::text AS edges,
      (SELECT count(*) FROM scopes)::text AS scopes,
      (SELECT count(*) FROM agents)::text AS agents,
      (SELECT count(*) FROM grants)::text AS grants,
      (SELECT count(*) FROM audit_log)::text AS audit,
      (SELECT count(*) FROM items WHERE verified)::text AS verified_items,
      (SELECT count(*) FROM pages WHERE verified)::text AS verified_pages
  `);
  const row = counts.rows[0];
  return {
    items: Number(row.items),
    activeItems: Number(row.active_items),
    pendingReview: Number(row.pending_review),
    pages: Number(row.pages),
    episodes: Number(row.episodes),
    chunks: Number(row.chunks),
    embeddedChunks: Number(row.embedded_chunks),
    edges: Number(row.edges),
    scopes: Number(row.scopes),
    agents: Number(row.agents),
    grants: Number(row.grants),
    verifiedItems: Number(row.verified_items),
    verifiedPages: Number(row.verified_pages),
    auditEntries: Number(row.audit),
  };
}

export async function listRecentAudit(
  db: Queryable,
  options: { limit?: number; agentId?: string } = {},
): Promise<
  Array<{
    at: string;
    agentId: string | null;
    sessionId: string | null;
    action: string;
    scopeSlug: string | null;
    itemId: string | null;
    query: string | null;
    allowed: boolean;
  }>
> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
  const params: unknown[] = [limit];
  let where = "";
  if (options.agentId) {
    params.push(options.agentId);
    where = `WHERE agent_id = $${params.length}`;
  }
  const result = await db.query<{
    at: unknown;
    agent_id: string | null;
    session_id: string | null;
    action: string;
    scope_slug: string | null;
    item_id: string | null;
    query: string | null;
    allowed: boolean;
  }>(
    `SELECT at, agent_id, session_id, action, scope_slug, item_id, query, allowed
       FROM audit_log ${where} ORDER BY at DESC, id DESC LIMIT $1`,
    params,
  );
  return result.rows.map((row) => ({
    at: toIsoRequired(row.at),
    agentId: row.agent_id,
    sessionId: row.session_id,
    action: row.action,
    scopeSlug: row.scope_slug,
    itemId: row.item_id,
    query: row.query,
    allowed: row.allowed,
  }));
}

export async function getAgentAccessSummary(
  db: Queryable,
  agentId: string,
): Promise<Access> {
  return loadAccess(db, agentId);
}
