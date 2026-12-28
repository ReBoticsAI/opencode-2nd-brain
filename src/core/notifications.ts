// Owner-only notification ledger for Second Brain.
// Background events (dream results, handoff proposals, review backlog) are written
// here once with stable dedupe keys. The Desktop GUI polls unread counts and renders
// a sidebar dot; no routine OS/mobile toasts are emitted.

import type { Pool } from "pg";
import type { Queryable } from "./db.ts";
import { BrainError } from "./errors.ts";
import { redactSecrets } from "./text.ts";

export const NOTIFICATION_KINDS = [
  "dream_completed",
  "review_pending",
  "handoff_proposed",
  "dream_error",
  "ontology_compile",
  "council_review",
  "council_revision",
  "system",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NotificationInput {
  kind: NotificationKind;
  title: string;
  body?: string;
  sessionId?: string | null;
  directory?: string | null;
  scopeSlug?: string | null;
  deepLink?: Record<string, unknown>;
  dedupeKey?: string | null;
  priority?: number;
  payload?: Record<string, unknown>;
}

export interface Notification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sessionId: string | null;
  directory: string | null;
  scopeSlug: string | null;
  deepLink: Record<string, unknown>;
  dedupeKey: string | null;
  priority: number;
  payload: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
  dismissedAt: string | null;
  read: boolean;
}

export interface NotificationCounts {
  unreadCount: number;
  /** Memory review queue (items + episodes) shown in the Review tab. */
  pendingReviewCount: number;
  /** Ontology drafts (terms/joins/calculations) shown in the Ontology tab. */
  ontologyPendingCount: number;
  /** Curated Council synthesis notes (metadata.source = 'council') still pending owner review. */
  councilPendingCount: number;
}

interface NotificationRow {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  session_id: string | null;
  directory: string | null;
  scope_slug: string | null;
  deep_link: Record<string, unknown> | null;
  dedupe_key: string | null;
  priority: number;
  payload: Record<string, unknown> | null;
  created_at: unknown;
  read_at: unknown;
  dismissed_at: unknown;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function toIsoRequired(value: unknown): string {
  return toIso(value) ?? new Date(0).toISOString();
}

function mapNotification(row: NotificationRow): Notification {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body ?? "",
    sessionId: row.session_id,
    directory: row.directory,
    scopeSlug: row.scope_slug,
    deepLink: row.deep_link && typeof row.deep_link === "object" ? row.deep_link : {},
    dedupeKey: row.dedupe_key,
    priority: Number(row.priority ?? 3),
    payload: row.payload && typeof row.payload === "object" ? row.payload : {},
    createdAt: toIsoRequired(row.created_at),
    readAt: toIso(row.read_at),
    dismissedAt: toIso(row.dismissed_at),
    read: row.read_at !== null && row.read_at !== undefined,
  };
}

function cleanText(value: unknown, maxChars: number): string {
  return redactSecrets(String(value ?? "").replace(/\r\n/g, "\n")).trim().slice(0, maxChars);
}

function cleanJsonObject(value: unknown, maxSerialized = 8_000): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  try {
    const raw = JSON.stringify(value);
    if (raw.length > maxSerialized) return { truncated: true, bytes: raw.length };
    return JSON.parse(redactSecrets(raw)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function createNotification(
  pool: Pool,
  input: NotificationInput,
): Promise<Notification> {
  if (!NOTIFICATION_KINDS.includes(input.kind)) {
    throw new BrainError("invalid", `Unknown notification kind: ${String(input.kind)}`);
  }
  const title = cleanText(input.title, 160);
  if (!title) throw new BrainError("invalid", "Notification title is required.");
  const body = cleanText(input.body ?? "", 600);
  const dedupeKey = input.dedupeKey ? String(input.dedupeKey).trim().slice(0, 200) : null;
  const deepLink = cleanJsonObject(input.deepLink ?? {}, 2_000);
  const payload = cleanJsonObject(input.payload ?? {}, 8_000);
  const priority = Math.min(Math.max(Math.round(Number(input.priority ?? 3)) || 3, 1), 5);

  const result = await pool.query<NotificationRow>(
    `INSERT INTO brain_notifications
       (kind, title, body, session_id, directory, scope_slug, deep_link, dedupe_key, priority, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE
       SET kind = EXCLUDED.kind,
           title = EXCLUDED.title,
           body = EXCLUDED.body,
           session_id = EXCLUDED.session_id,
           directory = EXCLUDED.directory,
           scope_slug = EXCLUDED.scope_slug,
           deep_link = EXCLUDED.deep_link,
           priority = EXCLUDED.priority,
           payload = EXCLUDED.payload,
           created_at = now(),
           read_at = NULL,
           dismissed_at = NULL
     RETURNING id, kind, title, body, session_id, directory, scope_slug, deep_link,
               dedupe_key, priority, payload, created_at, read_at, dismissed_at`,
    [
      input.kind,
      title,
      body,
      input.sessionId ?? null,
      input.directory ?? null,
      input.scopeSlug ?? null,
      JSON.stringify(deepLink),
      dedupeKey,
      priority,
      JSON.stringify(payload),
    ],
  );
  return mapNotification(result.rows[0]);
}

export async function pendingReviewCount(db: Queryable): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT (
       (SELECT count(*) FROM items WHERE status = 'pending_review') +
       (SELECT count(*) FROM episodes WHERE status = 'pending_review')
     )::int AS count`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function ontologyPendingCount(db: Queryable): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT (
       (SELECT count(*) FROM ontology_terms WHERE status = 'pending_review') +
       (SELECT count(*) FROM ontology_joins WHERE status = 'pending_review') +
       (SELECT count(*) FROM ontology_sql_attributes WHERE status = 'pending_review')
     )::int AS count`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function councilPendingCount(db: Queryable): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM items
      WHERE status = 'pending_review' AND metadata->>'source' = 'council'`,
  );
  return Number(result.rows[0]?.count ?? 0);
}

export async function getNotificationCounts(db: Queryable): Promise<NotificationCounts> {
  const result = await db.query<{
    unread_count: number;
    pending_count: number;
    ontology_pending_count: number;
    council_pending_count: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM brain_notifications
         WHERE read_at IS NULL AND dismissed_at IS NULL) AS unread_count,
       (
         (SELECT count(*) FROM items WHERE status = 'pending_review') +
         (SELECT count(*) FROM episodes WHERE status = 'pending_review')
       )::int AS pending_count,
       (
         (SELECT count(*) FROM ontology_terms WHERE status = 'pending_review') +
         (SELECT count(*) FROM ontology_joins WHERE status = 'pending_review') +
         (SELECT count(*) FROM ontology_sql_attributes WHERE status = 'pending_review')
       )::int AS ontology_pending_count,
       (
         SELECT count(*) FROM items
          WHERE status = 'pending_review' AND metadata->>'source' = 'council'
       )::int AS council_pending_count`,
  );
  return {
    unreadCount: Number(result.rows[0]?.unread_count ?? 0),
    pendingReviewCount: Number(result.rows[0]?.pending_count ?? 0),
    ontologyPendingCount: Number(result.rows[0]?.ontology_pending_count ?? 0),
    councilPendingCount: Number(result.rows[0]?.council_pending_count ?? 0),
  };
}

export async function listNotifications(
  pool: Pool,
  options: { limit?: number; unreadOnly?: boolean; includeRead?: boolean } = {},
): Promise<Notification[]> {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 200);
  const conditions = ["dismissed_at IS NULL"];
  if (options.unreadOnly) conditions.push("read_at IS NULL");
  if (options.includeRead === false) conditions.push("read_at IS NULL");
  const result = await pool.query<NotificationRow>(
    `SELECT id, kind, title, body, session_id, directory, scope_slug, deep_link,
            dedupe_key, priority, payload, created_at, read_at, dismissed_at
       FROM brain_notifications
      WHERE ${conditions.join(" AND ")}
      ORDER BY (read_at IS NULL) DESC, created_at DESC, id DESC
      LIMIT $1`,
    [limit],
  );
  return result.rows.map(mapNotification);
}

export async function getNotificationsView(
  pool: Pool,
  options: { limit?: number; unreadOnly?: boolean } = {},
): Promise<{
  items: Notification[];
  unreadCount: number;
  pendingReviewCount: number;
  ontologyPendingCount: number;
  councilPendingCount: number;
  total: number;
}> {
  const [items, counts, totalResult] = await Promise.all([
    listNotifications(pool, options),
    getNotificationCounts(pool),
    pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM brain_notifications WHERE dismissed_at IS NULL",
    ),
  ]);
  return {
    items,
    unreadCount: counts.unreadCount,
    pendingReviewCount: counts.pendingReviewCount,
    ontologyPendingCount: counts.ontologyPendingCount,
    councilPendingCount: counts.councilPendingCount,
    total: Number(totalResult.rows[0]?.count ?? 0),
  };
}

async function getNotificationById(db: Queryable, id: string): Promise<Notification | null> {
  if (!UUID_RE.test(id)) return null;
  const result = await db.query<NotificationRow>(
    `SELECT id, kind, title, body, session_id, directory, scope_slug, deep_link,
            dedupe_key, priority, payload, created_at, read_at, dismissed_at
       FROM brain_notifications WHERE id = $1`,
    [id],
  );
  return result.rows[0] ? mapNotification(result.rows[0]) : null;
}

export async function markNotificationRead(
  pool: Pool,
  id: string,
): Promise<{
  updated: number;
  notification: Notification | null;
  unreadCount: number;
  pendingReviewCount: number;
  ontologyPendingCount: number;
  councilPendingCount: number;
}> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Notification not found.");
  const result = await pool.query(
    `UPDATE brain_notifications
        SET read_at = coalesce(read_at, now())
      WHERE id = $1 AND dismissed_at IS NULL`,
    [id],
  );
  if ((result.rowCount ?? 0) === 0) {
    const existing = await getNotificationById(pool, id);
    if (!existing) throw new BrainError("not_found", "Notification not found.");
  }
  const [notification, counts] = await Promise.all([
    getNotificationById(pool, id),
    getNotificationCounts(pool),
  ]);
  return { updated: result.rowCount ?? 0, notification, ...counts };
}

export async function markAllNotificationsRead(
  pool: Pool,
): Promise<{
  updated: number;
  unreadCount: number;
  pendingReviewCount: number;
  ontologyPendingCount: number;
  councilPendingCount: number;
}> {
  const result = await pool.query(
    `UPDATE brain_notifications
        SET read_at = now()
      WHERE read_at IS NULL AND dismissed_at IS NULL`,
  );
  const counts = await getNotificationCounts(pool);
  return { updated: result.rowCount ?? 0, ...counts };
}

export async function dismissNotification(
  pool: Pool,
  id: string,
): Promise<{
  updated: number;
  notification: Notification | null;
  unreadCount: number;
  pendingReviewCount: number;
  ontologyPendingCount: number;
  councilPendingCount: number;
}> {
  if (!UUID_RE.test(id)) throw new BrainError("not_found", "Notification not found.");
  const result = await pool.query(
    `UPDATE brain_notifications
        SET dismissed_at = coalesce(dismissed_at, now()),
            read_at = coalesce(read_at, now())
      WHERE id = $1`,
    [id],
  );
  if ((result.rowCount ?? 0) === 0) throw new BrainError("not_found", "Notification not found.");
  const [notification, counts] = await Promise.all([
    getNotificationById(pool, id),
    getNotificationCounts(pool),
  ]);
  return { updated: result.rowCount ?? 0, notification, ...counts };
}

export async function pruneNotifications(pool: Pool, retentionDays = 90): Promise<number> {
  const days = Math.min(Math.max(Math.round(Number(retentionDays) || 90), 1), 3650);
  const result = await pool.query(
    `DELETE FROM brain_notifications
      WHERE (read_at IS NOT NULL OR dismissed_at IS NOT NULL)
        AND created_at < now() - ($1::int * interval '1 day')`,
    [days],
  );
  return result.rowCount ?? 0;
}
