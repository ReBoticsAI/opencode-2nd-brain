// @ts-nocheck
// Second Brain — OpenCode Desktop GUI plugin half.
//
// Contract 1.22 (experimental host API). Runs inside OpenCode Desktop; the server half owns
// PostgreSQL, policy, dreams and notifications. This half only renders native `ui.*` nodes and
// calls `Server.RpcAsync("brain", method, input)` (capability "server-rpc"). It performs no direct
// fetch, filesystem, process, SQLite or Postgres access. Documented RPC input/output shapes and
// assumptions live in gui/RPC.md. No toasts or OS notifications are emitted for background events;
// unread state is shown by the sidebar dot, the header badges and the Notifications tab.
//
// Layout: a single entry file on purpose (the host strips TS directly; a single module avoids any
// ambiguity about sibling-module resolution while the GUI plugin API is experimental).

import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const RPC_ID = "brain";
const POLL_SECONDS = 25;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PANEL_ID = "workspace";
const TAB_STORE = "workspace-tab";

const TABS = [
  { id: "overview", label: "Overview", icon: "window-analytics" },
  { id: "memory", label: "Memory", icon: "cube" },
  { id: "review", label: "Review", icon: "review" },
  { id: "council", label: "Council", icon: "shield" },
  { id: "pages", label: "Pages", icon: "file-document" },
  { id: "sources", label: "Sources", icon: "folder" },
  { id: "episodes", label: "Episodes", icon: "clock" },
  { id: "graph", label: "Graph", icon: "share" },
  { id: "ontology", label: "Ontology", icon: "cube" },
  { id: "sessions", label: "Sessions", icon: "sessions-stack" },
  { id: "dreams", label: "Dreams", icon: "bolt" },
  { id: "audit", label: "Audit", icon: "shield" },
  { id: "grants", label: "Grants", icon: "key" },
  { id: "notifications", label: "Notifications", icon: "notifications" },
];
const TAB_IDS = TABS.map((t) => t.id);

const ITEM_KINDS = [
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
];
const ITEM_STATUSES = ["active", "pending_review", "superseded", "retracted", "archived"];
const EPISODE_STATUSES = ["active", "pending_review", "retracted"];
const DREAM_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "no_candidates",
  "needs_review",
  "skipped",
  "error",
  "cancelled",
];
const SOURCE_KINDS = ["note", "text", "web", "file", "markdown", "doc"];

const FALLBACK_SCOPES = [
  { slug: "work", name: "Work", sensitivity: 2, exportable: true },
  { slug: "research", name: "Research", sensitivity: 2, exportable: true },
  { slug: "core", name: "Core", sensitivity: 2, exportable: false },
  { slug: "personal", name: "Personal", sensitivity: 3, exportable: false },
  { slug: "finance", name: "Finance", sensitivity: 3, exportable: false },
  { slug: "health", name: "Health", sensitivity: 3, exportable: false },
  { slug: "owner-only", name: "Owner only", sensitivity: 4, exportable: false },
];

const STATUS_VARIANT: Record<string, string> = {
  active: "success",
  pending_review: "warning",
  superseded: "subtle",
  retracted: "danger",
  archived: "subtle",
  queued: "accent",
  running: "accent",
  succeeded: "success",
  no_candidates: "neutral",
  needs_review: "warning",
  skipped: "neutral",
  error: "danger",
  cancelled: "subtle",
  dream_completed: "accent",
  review_pending: "warning",
  handoff_proposed: "accent",
  dream_error: "danger",
  ontology_compile: "accent",
  council_review: "accent",
  council_revision: "accent",
  certified: "success",
  rejected: "danger",
  deprecated: "subtle",
  draft: "subtle",
  system: "neutral",
};

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function isObj(v: any): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** First non-null/undefined value among keys. */
function pick(obj: any, keys: string[]): any {
  if (!isObj(obj)) return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function str(obj: any, keys: string[], fallback = ""): string {
  const v = pick(obj, keys);
  if (v === undefined) return fallback;
  return String(v);
}

function num(obj: any, keys: string[], fallback = 0): number {
  const v = pick(obj, keys);
  if (v === undefined) return fallback;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(obj: any, keys: string[], fallback = false): boolean {
  const v = pick(obj, keys);
  if (v === undefined) return fallback;
  if (typeof v === "string") return v === "true" || v === "t" || v === "yes" || v === "1";
  return Boolean(v);
}

function clampNum(n: number, min: number, max: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function clampInt(n: any, min: number, max: number, fallback?: number): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback === undefined ? min : clampInt(fallback, min, max, min);
  return Math.min(max, Math.max(min, v));
}

function asArray(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return [v];
  return [];
}

/** Pulls a list out of a response with common wrapper names, tolerating bare arrays. */
function listFrom(data: any, keys: string[]): any[] {
  if (Array.isArray(data)) return data;
  if (!isObj(data)) return [];
  for (const k of keys) {
    if (Array.isArray(data[k])) return data[k];
  }
  const nested = data.data !== undefined ? data.data : data.result;
  if (nested && nested !== data) {
    if (Array.isArray(nested)) return nested;
    if (isObj(nested)) {
      for (const k of keys) {
        if (Array.isArray(nested[k])) return nested[k];
      }
    }
  }
  return [];
}

function uniqueStrings(values: any[]): string[] {
  const out: string[] = [];
  for (const v of values || []) {
    const s = String(v === null || v === undefined ? "" : v).trim();
    if (s && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

function truncateText(text: any, max: number): string {
  const s = String(text === null || text === undefined ? "" : text);
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

function idShort(id: any): string {
  const s = String(id || "");
  if (!s) return "—";
  return s.length > 10 ? s.slice(0, 8) : s;
}

function looksLikeUuid(id: any): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id || ""));
}

function scrubErrorText(text: any): string {
  return String(text === null || text === undefined ? "" : text)
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "postgres://[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]");
}

function errText(err: any): string {
  if (!err) return "Request failed";
  const raw = typeof err === "string" ? err : err.message || String(err);
  return scrubErrorText(raw) || "Request failed";
}

/** Extracts a displayable error from a ServerResponse. */
function okError(res: any): string {
  if (!res) return "Request failed";
  const j = res.json;
  if (isObj(j)) {
    const e = j.error;
    if (typeof e === "string" && e) return scrubErrorText(e);
    if (isObj(e)) {
      const m = pick(e, ["message", "error", "detail"]);
      if (m) return scrubErrorText(String(m));
    }
    const m = pick(j, ["message", "detail"]);
    if (typeof m === "string" && m) return scrubErrorText(m);
  }
  if (res.error) return scrubErrorText(String(res.error));
  if (res.status) return `Request failed (HTTP ${res.status})`;
  if (typeof res.text === "string" && res.text && res.text.length < 300) return scrubErrorText(res.text);
  return "Request failed";
}

// ---------------------------------------------------------------------------
// Time and number formatting
// ---------------------------------------------------------------------------

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/** Accepts ISO strings, Date, epoch seconds or epoch milliseconds. */
function tsMs(v: any): number {
  if (v === null || v === undefined || v === "") return 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v < 100000000000 ? v * 1000 : v;
  const s = String(v);
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n < 100000000000 ? n * 1000 : n;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

function fmtDateTime(v: any): string {
  const ms = tsMs(v);
  if (!ms) return "—";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtRel(v: any): string {
  const ms = tsMs(v);
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 0) return fmtDateTime(ms);
  if (diff < 45000) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return fmtDateTime(ms);
}

function fmtNum(n: any): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toFixed(abs >= 1e10 ? 1 : 2).replace(/\.0+$/, "") + "B";
  if (abs >= 1e6) return (v / 1e6).toFixed(abs >= 1e7 ? 1 : 2).replace(/\.0+$/, "") + "M";
  if (abs >= 1e4) return (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  const s = String(Math.round(v));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fmtCost(n: any): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v === 0) return "$0.00";
  if (Math.abs(v) < 0.01) return "$" + v.toFixed(4);
  return "$" + v.toFixed(2);
}

function fmtPct(n: any): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0%";
  return (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1)) + "%";
}

function fmtBytes(n: any): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v < 1024) return String(Math.round(v));
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
  return (v / (1024 * 1024)).toFixed(1) + " MB";
}

function fmtJson(v: any, maxLen = 6000): string {
  let text = "";
  try {
    text = JSON.stringify(v === undefined ? null : v, null, 2);
  } catch (e) {
    text = String(v);
  }
  if (typeof text !== "string") text = String(text);
  return text.length > maxLen ? text.slice(0, maxLen) + "\n…" : text;
}

function parseAliasesText(text: string): string[] {
  return uniqueStrings(String(text || "").split(/[,\n]/));
}

function dayLabel(day: any): string {
  const s = String(day || "");
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[2]}-${m[3]}` : s.slice(0, 10);
}

function plural(n: number, one: string, many?: string): string {
  return `${fmtNum(n)} ${n === 1 ? one : many || one + "s"}`;
}

// ---------------------------------------------------------------------------
// Response normalizers (tolerant of camelCase / snake_case and wrapper variants)
// ---------------------------------------------------------------------------

function normScope(s: any): any {
  if (typeof s === "string") return { slug: s, name: s, description: "", sensitivity: 2, exportable: false };
  if (!isObj(s)) return { slug: "", name: "", description: "", sensitivity: 2, exportable: false };
  const slug = str(s, ["slug", "id", "scope"]);
  return {
    slug,
    name: str(s, ["name"], slug),
    description: str(s, ["description"]),
    sensitivity: num(s, ["sensitivity", "defaultSensitivity", "default_sensitivity"], 2),
    exportable: bool(s, ["exportable"], false),
  };
}

function normAgent(a: any): any {
  if (typeof a === "string") return { id: a, name: a, kind: "agent", notes: "" };
  if (!isObj(a)) return { id: "", name: "", kind: "agent", notes: "" };
  const id = str(a, ["id", "agent", "agentId", "agent_id"]);
  return { id, name: str(a, ["name"], id), kind: str(a, ["kind"], "agent"), notes: str(a, ["notes"]) };
}

function normMeta(data: any): any {
  const root = isObj(data) && isObj(data.data) ? data.data : data;
  const scopes = listFrom(root, ["scopes"]).map(normScope).filter((s: any) => s.slug);
  const agents = listFrom(root, ["agents"]).map(normAgent).filter((a: any) => a.id);
  const schemaRaw = pick(root, ["schemaVersion", "schema_version", "version"]);
  const schemaVersion = schemaRaw === undefined || schemaRaw === null ? null : Number(schemaRaw);
  return { scopes, agents, schemaVersion: Number.isFinite(schemaVersion as number) ? schemaVersion : null };
}

function normVerificationTags(raw: any, verified: any): string[] {
  const src = Array.isArray(raw) ? raw.map((x: any) => String(x)) : [];
  const out: string[] = [];
  for (const tag of src) {
    if ((tag === "owner_verified" || tag === "council_verified") && out.indexOf(tag) < 0) out.push(tag);
  }
  if (verified === true && out.indexOf("owner_verified") < 0) out.push("owner_verified");
  return out;
}

function normItem(raw: any): any {
  if (!isObj(raw)) {
    const id = raw === null || raw === undefined ? "" : String(raw);
    return {
      id,
      kind: "note",
      scopeSlug: "",
      scopeId: "",
      title: "(untitled)",
      body: "",
      summary: "",
      attributes: {},
      metadata: {},
      aliases: [],
      sensitivity: 2,
      status: "active",
      confidence: 0.8,
      importance: 3,
      validFrom: null,
      validTo: null,
      recordedAt: null,
      updatedAt: null,
      lastVerifiedAt: null,
      createdBy: "",
      supersededBy: null,
      verified: false,
      verifiedBy: null,
      verificationTags: [],
    };
  }
  const attrs = pick(raw, ["attributes"]);
  const meta = pick(raw, ["metadata"]);
  const aliasesRaw = pick(raw, ["aliases"]);
  const verifiedBool = bool(raw, ["verified"], false);
  return {
    raw,
    id: String(pick(raw, ["id", "itemId", "item_id"]) ?? ""),
    kind: str(raw, ["kind"], "note"),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope", "scopeName"]),
    scopeId: str(raw, ["scopeId", "scope_id"]),
    title: str(raw, ["title"], "(untitled)"),
    body: str(raw, ["body"], ""),
    summary: str(raw, ["summary"], ""),
    attributes: isObj(attrs) ? attrs : {},
    metadata: isObj(meta) ? meta : {},
    aliases: Array.isArray(aliasesRaw) ? aliasesRaw.map(String) : (typeof aliasesRaw === "string" ? parseAliasesText(aliasesRaw) : []),
    sensitivity: num(raw, ["sensitivity"], 2),
    status: str(raw, ["status"], "active"),
    confidence: num(raw, ["confidence"], 0.8),
    importance: num(raw, ["importance"], 3),
    validFrom: pick(raw, ["validFrom", "valid_from"]) ?? null,
    validTo: pick(raw, ["validTo", "valid_to"]) ?? null,
    recordedAt: pick(raw, ["recordedAt", "recorded_at"]) ?? null,
    updatedAt: pick(raw, ["updatedAt", "updated_at"]) ?? null,
    lastVerifiedAt: pick(raw, ["lastVerifiedAt", "last_verified_at"]) ?? null,
    createdBy: str(raw, ["createdBy", "created_by"]),
    supersededBy: pick(raw, ["supersededBy", "superseded_by"]) ?? null,
    verified: verifiedBool,
    verifiedBy: pick(raw, ["verifiedBy", "verified_by"]) ?? null,
    verificationTags: normVerificationTags(pick(raw, ["verificationTags", "verification_tags"]), verifiedBool),
  };
}

function normEdge(raw: any): any {
  if (!isObj(raw)) return { id: "", fromId: "", toId: "", fromTitle: "", toTitle: "", fromKind: "", toKind: "", type: "relates_to", note: "", weight: 1, status: "active" };
  return {
    id: str(raw, ["id", "edgeId", "edge_id"]),
    fromId: str(raw, ["fromId", "from_id", "from"]),
    toId: str(raw, ["toId", "to_id", "to"]),
    fromTitle: str(raw, ["fromTitle", "from_title"]),
    toTitle: str(raw, ["toTitle", "to_title"]),
    fromKind: str(raw, ["fromKind", "from_kind"]),
    toKind: str(raw, ["toKind", "to_kind"]),
    type: str(raw, ["type", "edgeType", "edge_type"], "relates_to"),
    note: str(raw, ["note"]),
    weight: num(raw, ["weight"], 1),
    status: str(raw, ["status"], "active"),
  };
}

function normRevision(raw: any): any {
  if (!isObj(raw)) return { version: 0, changedBy: "", changeReason: "", createdAt: null, title: "", status: "", verified: undefined };
  return {
    version: num(raw, ["version"], 0),
    changedBy: str(raw, ["changedBy", "changed_by"]),
    changeReason: str(raw, ["changeReason", "change_reason", "reason"]),
    createdAt: pick(raw, ["createdAt", "created_at"]) ?? null,
    title: str(raw, ["title"]),
    status: str(raw, ["status"]),
    verified: pick(raw, ["verified"]),
  };
}

function normItemDetail(data: any): any {
  if (!isObj(data)) return { item: null, edges: [], revisions: [], old: null };
  const root = isObj(data.data) && (data.data.item || data.data.edges || data.data.revisions) ? data.data : data;
  const rawItem = isObj(root.item) ? root.item : root;
  const item = rawItem && (rawItem.id || rawItem.title) ? normItem(rawItem) : null;
  const rawEdges = Array.isArray(root.edges) ? root.edges : (Array.isArray(root.connections) ? root.connections : []);
  const rawRevs = Array.isArray(root.revisions) ? root.revisions : [];
  const oldRaw = pick(root, ["supersedes", "old", "previous"]);
  const old = isObj(oldRaw) && (oldRaw.id || oldRaw.title) ? normItem(oldRaw) : null;
  const polish = isObj(root.polish) ? root.polish : null;
  const ontologyLinks = Array.isArray(root.ontologyLinks) ? root.ontologyLinks : [];
  const ontologyGraph = normGraphExpansion(root.ontologyGraph);
  return { item, edges: rawEdges.map(normEdge), revisions: rawRevs.map(normRevision), old, polish, ontologyLinks, ontologyGraph };
}

function normPage(raw: any): any {
  if (!isObj(raw)) {
    return {
      id: String(raw || ""),
      slug: "",
      title: "(untitled page)",
      body: "",
      scopeSlug: "",
      scopeId: "",
      sensitivity: 2,
      status: "active",
      version: 1,
      compiledFrom: [],
      createdAt: null,
      updatedAt: null,
      aliases: [],
      verified: false,
      verifiedBy: null,
      verifiedAt: null,
      verificationTags: [],
      excerpt: "",
      pendingDraft: null,
      polish: null,
      ontologyLinks: [],
    };
  }
  const aliasesRaw = pick(raw, ["aliases"]);
  const pageVerified = bool(raw, ["verified"], false);
  return {
    raw,
    id: String(pick(raw, ["id", "pageId", "page_id"]) ?? ""),
    slug: str(raw, ["slug"]),
    title: str(raw, ["title"], "(untitled page)"),
    body: str(raw, ["body"], ""),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    scopeId: str(raw, ["scopeId", "scope_id"]),
    sensitivity: num(raw, ["sensitivity"], 2),
    status: str(raw, ["status"], "active"),
    version: num(raw, ["version"], 1),
    compiledFrom: pick(raw, ["compiledFrom", "compiled_from"]) ?? [],
    createdAt: pick(raw, ["createdAt", "created_at"]) ?? null,
    updatedAt: pick(raw, ["updatedAt", "updated_at"]) ?? null,
    aliases: Array.isArray(aliasesRaw) ? aliasesRaw.map(String) : (typeof aliasesRaw === "string" ? parseAliasesText(aliasesRaw) : []),
    verified: pageVerified,
    verifiedBy: pick(raw, ["verifiedBy", "verified_by"]) ?? null,
    verifiedAt: pick(raw, ["verifiedAt", "verified_at"]) ?? null,
    verificationTags: normVerificationTags(pick(raw, ["verificationTags", "verification_tags"]), pageVerified),
    excerpt: str(raw, ["excerpt", "summary"]),
    pendingDraft: isObj(raw.pendingDraft) ? normPageDraft(raw.pendingDraft) : null,
    polish: isObj(raw.polish) ? raw.polish : null,
    ontologyLinks: Array.isArray(raw.ontologyLinks) ? raw.ontologyLinks : [],
  };
}

function normPageDraft(raw: any): any {
  if (!isObj(raw)) {
    return {
      id: raw === null || raw === undefined ? "" : String(raw),
      pageId: null,
      slug: "",
      title: "(untitled page draft)",
      body: "",
      scopeSlug: "",
      sensitivity: 2,
      compiledFrom: [],
      aliases: [],
      baseVersion: 0,
      metadata: {},
      createdBy: "",
      origin: "",
      status: "pending_review",
      councilRunId: null,
      error: null,
      createdAt: null,
      updatedAt: null,
    };
  }
  const aliasesRaw = pick(raw, ["aliases"]);
  return {
    raw,
    id: String(pick(raw, ["id", "draftId", "draft_id"]) ?? ""),
    pageId: pick(raw, ["pageId", "page_id"]) ?? null,
    slug: str(raw, ["slug"]),
    title: str(raw, ["title"], "(untitled page draft)"),
    body: str(raw, ["body"], ""),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    scopeId: str(raw, ["scopeId", "scope_id"]),
    sensitivity: num(raw, ["sensitivity"], 2),
    compiledFrom: pick(raw, ["compiledFrom", "compiled_from"]) ?? [],
    aliases: Array.isArray(aliasesRaw) ? aliasesRaw.map(String) : [],
    baseVersion: num(raw, ["baseVersion", "base_version"], 0),
    metadata: isObj(raw.metadata) ? raw.metadata : {},
    createdBy: str(raw, ["createdBy", "created_by"]),
    origin: str(raw, ["origin"]),
    status: str(raw, ["status"], "pending_review"),
    councilRunId: pick(raw, ["councilRunId", "council_run_id"]) ?? null,
    error: pick(raw, ["error"]) ?? null,
    createdAt: pick(raw, ["createdAt", "created_at"]) ?? null,
    updatedAt: pick(raw, ["updatedAt", "updated_at"]) ?? null,
  };
}

function normBacklink(raw: any): any {
  if (typeof raw === "string") return { slug: raw, id: raw, title: raw, scopeSlug: "", verified: false };
  if (!isObj(raw)) return { slug: "", id: "", title: "", scopeSlug: "", verified: false };
  const slug = str(raw, ["slug", "id"]);
  return {
    slug,
    id: str(raw, ["id"], slug),
    title: str(raw, ["title"], slug),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    verified: bool(raw, ["verified"], false),
  };
}

function normPageDetail(data: any): any {
  if (!isObj(data)) return { page: null, backlinks: [], pendingDraft: null, polish: null, ontologyLinks: [] };
  const root = isObj(data.data) && (data.data.page || data.data.backlinks) ? data.data : data;
  const rawPage = isObj(root.page) ? root.page : root;
  const page = rawPage && (rawPage.id || rawPage.slug || rawPage.title) ? normPage(rawPage) : null;
  const pendingDraft = isObj(root.pendingDraft) ? normPageDraft(root.pendingDraft) : (isObj(root.pending_draft) ? normPageDraft(root.pending_draft) : null);
  const polish = isObj(root.polish) ? root.polish : null;
  const ontologyLinks = Array.isArray(root.ontologyLinks) ? root.ontologyLinks : [];
  const ontologyGraph = normGraphExpansion(root.ontologyGraph);
  if (page) {
    page.pendingDraft = pendingDraft;
    page.polish = polish;
    page.ontologyLinks = ontologyLinks;
    page.ontologyGraph = ontologyGraph;
  }
  const rawBacklinks = Array.isArray(root.backlinks) ? root.backlinks : (Array.isArray(root.links) ? root.links : []);
  return { page, backlinks: rawBacklinks.map(normBacklink).filter((b: any) => b.slug || b.id), pendingDraft, polish, ontologyLinks, ontologyGraph };
}

function compiledList(cf: any): any[] {
  if (Array.isArray(cf)) {
    const out: any[] = [];
    for (const x of cf) {
      if (typeof x === "string" && x.trim()) out.push({ id: x.trim(), title: "" });
      else if (isObj(x)) out.push({ id: str(x, ["id", "itemId", "item_id"]), title: str(x, ["title"]) });
    }
    return out.filter((x: any) => x.id || x.title);
  }
  if (typeof cf === "string" && cf.trim()) {
    try {
      const parsed = JSON.parse(cf);
      if (Array.isArray(parsed)) return compiledList(parsed);
    } catch (e) {
      return [{ id: cf.trim(), title: "" }];
    }
  }
  return [];
}

function normSource(raw: any): any {
  if (!isObj(raw)) {
    return { id: String(raw || ""), kind: "note", uri: null, title: "(untitled source)", scopeSlug: "", sensitivity: 2, retrievedAt: null, metadata: {}, chars: 0, excerpt: "", contentHash: null };
  }
  const meta = pick(raw, ["metadata"]);
  return {
    raw,
    id: String(pick(raw, ["id", "sourceId", "source_id"]) ?? ""),
    kind: str(raw, ["kind"], "note"),
    uri: pick(raw, ["uri"]) ?? null,
    title: str(raw, ["title"], "(untitled source)"),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    scopeId: str(raw, ["scopeId", "scope_id"]),
    sensitivity: num(raw, ["sensitivity"], 2),
    retrievedAt: pick(raw, ["retrievedAt", "retrieved_at", "createdAt", "created_at"]) ?? null,
    metadata: isObj(meta) ? meta : {},
    chars: num(raw, ["chars", "charCount", "char_count", "length"], 0),
    excerpt: str(raw, ["excerpt", "summary"]),
    contentHash: pick(raw, ["contentHash", "content_hash"]) ?? null,
  };
}

function normSourceDetail(data: any): any {
  if (!isObj(data)) return { source: null, body: "" };
  const root = isObj(data.data) && (data.data.source || data.data.body || data.data.chunks) ? data.data : data;
  const rawSource = isObj(root.source) ? root.source : root;
  const source = rawSource && (rawSource.id || rawSource.title) ? normSource(rawSource) : null;
  let body = "";
  if (typeof root.body === "string") body = root.body;
  else if (typeof root.text === "string") body = root.text;
  else if (typeof root.content === "string") body = root.content;
  else if (typeof (rawSource || {}).body === "string") body = rawSource.body;
  else if (typeof (rawSource || {}).text === "string") body = rawSource.text;
  else if (typeof (rawSource || {}).content === "string") body = rawSource.content;
  else if (Array.isArray(root.chunks)) {
    body = root.chunks.map((c: any) => (typeof c === "string" ? c : str(c, ["text", "content"]))).filter(Boolean).join("\n\n");
  } else if (Array.isArray((rawSource || {}).chunks)) {
    body = rawSource.chunks.map((c: any) => (typeof c === "string" ? c : str(c, ["text", "content"]))).filter(Boolean).join("\n\n");
  } else if (source && source.excerpt) body = source.excerpt;
  return { source, body };
}

function normEpisode(raw: any): any {
  if (!isObj(raw)) {
    return {
      id: String(raw || ""),
      title: "(untitled episode)",
      summary: "",
      body: "",
      sessionId: null,
      agentId: null,
      directory: null,
      scopeSlug: "",
      scopeId: "",
      sensitivity: 2,
      status: "active",
      startedAt: null,
      endedAt: null,
      metadata: {},
      createdBy: "",
      verificationTags: [],
    };
  }
  const meta = pick(raw, ["metadata"]);
  const summary = str(raw, ["summary"], "");
  const bodyRaw = pick(raw, ["body", "content"]);
  return {
    raw,
    id: String(pick(raw, ["id", "episodeId", "episode_id"]) ?? ""),
    title: str(raw, ["title"], "(untitled episode)"),
    summary,
    body: bodyRaw === undefined ? "" : String(bodyRaw),
    sessionId: pick(raw, ["sessionId", "session_id"]) ?? null,
    agentId: pick(raw, ["agentId", "agent_id", "createdBy", "created_by"]) ?? null,
    directory: pick(raw, ["directory"]) ?? null,
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    scopeId: str(raw, ["scopeId", "scope_id"]),
    sensitivity: num(raw, ["sensitivity"], 2),
    status: str(raw, ["status"], "active"),
    startedAt: pick(raw, ["startedAt", "started_at"]) ?? null,
    endedAt: pick(raw, ["endedAt", "ended_at"]) ?? null,
    metadata: isObj(meta) ? meta : {},
    createdBy: str(raw, ["createdBy", "created_by"]),
    verificationTags: normVerificationTags(pick(raw, ["verificationTags", "verification_tags"]), pick(raw, ["verified"]) === true),
  };
}

function normEpisodeDetail(data: any): any {
  if (!isObj(data)) return { episode: null };
  const root = isObj(data.data) && (data.data.episode || data.data.handoff) ? data.data : data;
  const rawEp = isObj(root.episode) ? root.episode : (isObj(root.handoff) ? root.handoff : root);
  const episode = rawEp && (rawEp.id || rawEp.title) ? normEpisode(rawEp) : null;
  if (episode && !episode.body) {
    const extra = typeof root.body === "string" ? root.body : (typeof root.content === "string" ? root.content : "");
    if (extra) episode.body = extra;
  }
  return { episode };
}

function normReviewList(data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.items || data.data.episodes || data.data.pages) ? data.data : data;
  const items = listFrom(isObj(root) ? { items: root.items || root.pendingItems || root.pending_items } : root, ["items"]).map(normItem);
  const episodes = listFrom(
    isObj(root) ? { episodes: root.episodes || root.handoffs || root.pendingEpisodes || root.pending_episodes } : root,
    ["episodes"]
  ).map(normEpisode);
  const pages = listFrom(
    isObj(root) ? { pages: root.pages || root.pageDrafts || root.page_drafts || root.pendingPages || root.pending_pages } : root,
    ["pages"]
  ).map(normPageDraft);
  const countsRaw = isObj(root) && isObj(root.counts) ? root.counts : {};
  const itemCount = num(countsRaw, ["items", "pendingItems", "pending_items", "itemCount", "item_count"], items.length);
  const episodeCount = num(countsRaw, ["episodes", "handoffs", "pendingEpisodes", "pending_episodes", "episodeCount", "episode_count"], episodes.length);
  const pageCount = num(countsRaw, ["pages", "pageDrafts", "page_drafts", "pageCount", "page_count"], pages.length);
  const totalRaw = num(countsRaw, ["total", "pendingReview", "pending_review", "pending", "count"], itemCount + episodeCount + pageCount);
  const total = Math.max(totalRaw, itemCount + episodeCount + pageCount);
  return { items, episodes, pages, counts: { items: itemCount, episodes: episodeCount, pages: pageCount, total } };
}

function normReviewShow(kind: string, data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.item || data.data.episode || data.data.handoff || data.data.draft) ? data.data : data;
  if (kind === "page") {
    const rawDraft = isObj(root.draft) ? root.draft : (isObj(root.pageDraft) ? root.pageDraft : root);
    const main = rawDraft && (rawDraft.id || rawDraft.title) ? normPageDraft(rawDraft) : null;
    const live = isObj(root.page) && (root.page.id || root.page.slug || root.page.title) ? normPage(root.page) : null;
    return { kind, main, live, old: null };
  }
  if (kind === "episode") {
    const rawEp = isObj(root.episode) ? root.episode : (isObj(root.handoff) ? root.handoff : root);
    const main = rawEp && (rawEp.id || rawEp.title) ? normEpisode(rawEp) : null;
    const oldRaw = pick(root, ["old", "previous", "existing", "currentEpisode", "oldEpisode", "old_episode"]);
    return { kind, main, old: isObj(oldRaw) ? normEpisode(oldRaw) : null };
  }
  const rawItem = isObj(root.item) ? root.item : root;
  const main = rawItem && (rawItem.id || rawItem.title) ? normItem(rawItem) : null;
  const oldRaw = pick(root, ["old", "previous", "existing", "shadowed", "oldItem", "old_item", "supersededItem", "superseded_item"]);
  return { kind, main, old: isObj(oldRaw) ? normItem(oldRaw) : null };
}

function normNotification(raw: any): any {
  if (!isObj(raw)) {
    return { id: String(raw || ""), kind: "system", title: "(untitled notification)", body: "", sessionId: null, directory: null, scopeSlug: "", deepLink: {}, dedupeKey: null, priority: 3, payload: {}, createdAt: null, readAt: null, dismissedAt: null, read: false };
  }
  const dlRaw = pick(raw, ["deepLink", "deep_link"]);
  let deepLink: any = {};
  if (isObj(dlRaw)) deepLink = dlRaw;
  else if (typeof dlRaw === "string" && dlRaw.trim()) {
    try {
      const parsed = JSON.parse(dlRaw);
      if (isObj(parsed)) deepLink = parsed;
    } catch (e) {
      deepLink = {};
    }
  }
  const payloadRaw = pick(raw, ["payload"]);
  const readAt = pick(raw, ["readAt", "read_at"]) ?? null;
  const dismissedAt = pick(raw, ["dismissedAt", "dismissed_at"]) ?? null;
  const read = raw.read !== undefined ? Boolean(raw.read) : Boolean(readAt);
  return {
    id: String(pick(raw, ["id", "notificationId", "notification_id"]) ?? ""),
    kind: str(raw, ["kind", "type"], "system"),
    title: str(raw, ["title"], "(untitled notification)"),
    body: str(raw, ["body"], ""),
    sessionId: pick(raw, ["sessionId", "session_id"]) ?? null,
    directory: pick(raw, ["directory"]) ?? null,
    scopeSlug: str(raw, ["scopeSlug", "scope_slug"]),
    deepLink,
    dedupeKey: pick(raw, ["dedupeKey", "dedupe_key"]) ?? null,
    priority: num(raw, ["priority"], 3),
    payload: isObj(payloadRaw) ? payloadRaw : {},
    createdAt: pick(raw, ["createdAt", "created_at"]) ?? null,
    readAt,
    dismissedAt,
    read,
  };
}

function normNotifications(data: any): any {
  if (Array.isArray(data)) {
    const items = data.map(normNotification).filter((n: any) => !n.dismissedAt);
    return { items, unreadCount: items.filter((n: any) => !n.read).length, pendingReviewCount: null, ontologyPendingCount: null, councilPendingCount: null, total: items.length };
  }
  const root = isObj(data) && isObj(data.data) && (Array.isArray(data.data.items) || Array.isArray(data.data.notifications)) ? data.data : data;
  const rawItems = listFrom(root, ["items", "notifications"]);
  const items = rawItems.map(normNotification).filter((n: any) => !n.dismissedAt);
  let unreadCount: number | null = null;
  const ucRaw = pick(root, ["unreadCount", "unread_count", "totalUnread", "total_unread"]);
  if (typeof ucRaw === "number" || (typeof ucRaw === "string" && ucRaw !== "" && Number.isFinite(Number(ucRaw)))) unreadCount = Math.max(0, Number(ucRaw));
  if (unreadCount === null && isObj(root) && isObj(root.counts)) {
    const c = pick(root.counts, ["unread", "unreadCount", "unread_count"]);
    if (typeof c === "number" || (typeof c === "string" && Number.isFinite(Number(c)))) unreadCount = Math.max(0, Number(c));
  }
  if (unreadCount === null) unreadCount = items.filter((n: any) => !n.read).length;
  let pending: number | null = null;
  const pcRaw = pick(root, ["pendingReviewCount", "pending_review_count", "pendingCount", "pending_count", "pendingReview"]);
  if (typeof pcRaw === "number" || (typeof pcRaw === "string" && pcRaw !== "" && Number.isFinite(Number(pcRaw)))) pending = Math.max(0, Number(pcRaw));
  if (pending === null && isObj(pcRaw)) {
    const n = num(pcRaw, ["total", "count"], NaN);
    if (Number.isFinite(n)) pending = Math.max(0, n);
  }
  if (pending === null && isObj(root) && isObj(root.counts)) {
    const c = pick(root.counts, ["pendingReviewCount", "pending_review_count", "pendingReview", "pending_review", "pending"]);
    if (typeof c === "number") pending = Math.max(0, c);
  }
  const total = num(root, ["total"], items.length);
  let ontologyPending: number | null = null;
  const opRaw = pick(root, ["ontologyPendingCount", "ontology_pending_count", "ontologyPending"]);
  if (typeof opRaw === "number" || (typeof opRaw === "string" && opRaw !== "" && Number.isFinite(Number(opRaw)))) ontologyPending = Math.max(0, Number(opRaw));
  if (ontologyPending === null && isObj(root) && isObj(root.counts)) {
    const c = pick(root.counts, ["ontologyPendingCount", "ontology_pending_count", "ontologyPending"]);
    if (typeof c === "number") ontologyPending = Math.max(0, c);
  }
  let councilPending: number | null = null;
  const cpRaw = pick(root, ["councilPendingCount", "council_pending_count", "councilPending"]);
  if (typeof cpRaw === "number" || (typeof cpRaw === "string" && cpRaw !== "" && Number.isFinite(Number(cpRaw)))) councilPending = Math.max(0, Number(cpRaw));
  if (councilPending === null && isObj(root) && isObj(root.counts)) {
    const c = pick(root.counts, ["councilPendingCount", "council_pending_count", "councilPending"]);
    if (typeof c === "number") councilPending = Math.max(0, c);
  }
  return { items, unreadCount, pendingReviewCount: pending, ontologyPendingCount: ontologyPending, councilPendingCount: councilPending, total };
}

function normDreamRun(raw: any): any {
  if (!isObj(raw)) {
    return { id: String(raw || ""), sessionId: "", title: "", directory: "", projectId: "", agent: "", trigger: "", status: "queued", scheduledAt: null, startedAt: null, finishedAt: null, watermark: "", digestSha256: "", digestChars: 0, candidateCount: 0, handoffProposed: false, handoffEpisodeId: null, model: "", attempts: 0, error: null, metadata: {}, createdAt: null, updatedAt: null };
  }
  const meta = pick(raw, ["metadata"]);
  return {
    id: String(pick(raw, ["id", "runId", "run_id"]) ?? ""),
    sessionId: str(raw, ["sessionId", "session_id"]),
    title: str(raw, ["title"]),
    directory: str(raw, ["directory"]),
    projectId: str(raw, ["projectId", "project_id"]),
    agent: str(raw, ["agent"]),
    trigger: str(raw, ["trigger"]),
    status: str(raw, ["status"], "queued"),
    scheduledAt: pick(raw, ["scheduledAt", "scheduled_at"]) ?? null,
    startedAt: pick(raw, ["startedAt", "started_at"]) ?? null,
    finishedAt: pick(raw, ["finishedAt", "finished_at"]) ?? null,
    watermark: str(raw, ["watermark"]),
    digestSha256: str(raw, ["digestSha256", "digest_sha256"]),
    digestChars: num(raw, ["digestChars", "digest_chars"], 0),
    candidateCount: num(raw, ["candidateCount", "candidate_count"], 0),
    handoffProposed: bool(raw, ["handoffProposed", "handoff_proposed"], false),
    handoffEpisodeId: pick(raw, ["handoffEpisodeId", "handoff_episode_id"]) ?? null,
    model: str(raw, ["model"]),
    attempts: num(raw, ["attempts"], 0),
    error: pick(raw, ["error"]) ?? null,
    metadata: isObj(meta) ? meta : {},
    createdAt: pick(raw, ["createdAt", "created_at"]) ?? null,
    updatedAt: pick(raw, ["updatedAt", "updated_at"]) ?? null,
  };
}

function countOrLen(v: any): number {
  if (Array.isArray(v)) return v.length;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function normDreamStatus(data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.config || data.data.queue || data.data.counts) ? data.data : data;
  const r = isObj(root) ? root : {};
  const cfg = isObj(r.config) ? r.config : (isObj(r.dreams) ? r.dreams : r);
  const queue = isObj(r.queue) ? r.queue : {};
  const counts = isObj(r.counts) ? r.counts : {};
  const totals = isObj(r.totals) ? r.totals : {};
  const config = {
    enabled: bool(cfg, ["enabled"], false),
    idleMs: num(cfg, ["idleMs", "idle_ms"], 600000),
    model: str(cfg, ["model"], ""),
    concurrency: num(cfg, ["concurrency"], 1),
    retentionDays: num(cfg, ["retentionDays", "retention_days"], 90),
    agent: str(cfg, ["agent"], ""),
    timeoutMs: num(cfg, ["timeoutMs", "timeout_ms"], 0),
    pollMs: num(cfg, ["pollMs", "poll_ms"], 0),
  };
  const rawQueued = pick(queue, ["queued"]) !== undefined ? queue.queued : (pick(counts, ["queued"]) !== undefined ? counts.queued : r.queued);
  const rawRunning = pick(queue, ["running"]) !== undefined ? queue.running : (pick(counts, ["running"]) !== undefined ? counts.running : r.running);
  const activeRun = pick(queue, ["activeRun", "active_run", "runningRun"]) ?? pick(r, ["activeRun", "active_run", "runningRun"]) ?? (Array.isArray(rawRunning) && rawRunning.length && isObj(rawRunning[0]) ? normDreamRun(rawRunning[0]) : null);
  const lastRunRaw = pick(r, ["lastRun", "last_run", "latestRun", "latest_run"]);
  const runningCountRaw = countOrLen(rawRunning);
  return {
    config,
    queue: {
      queued: countOrLen(rawQueued),
      running: runningCountRaw,
      nextScheduledAt: pick(queue, ["nextScheduledAt", "next_scheduled_at", "nextScheduled"]) ?? pick(counts, ["nextScheduledAt", "next_scheduled_at"]) ?? pick(r, ["nextScheduledAt", "next_scheduled_at", "nextRunAt"]) ?? null,
      activeRun: isObj(activeRun) && activeRun.id ? normDreamRun(activeRun) : null,
      lastRun: isObj(lastRunRaw) && lastRunRaw.id ? normDreamRun(lastRunRaw) : null,
    },
    totals: {
      queued: countOrLen(rawQueued),
      running: runningCountRaw,
      succeeded: num(totals, ["succeeded"], num(counts, ["succeeded"], num(r, ["succeeded"], 0))),
      needsReview: num(totals, ["needsReview", "needs_review"], num(counts, ["needsReview", "needs_review"], 0)),
      errors: num(totals, ["error", "errors"], num(counts, ["error", "errors"], 0)),
      total: num(totals, ["total", "runs"], num(counts, ["total", "runs"], 0)),
    },
  };
}

function normTelSession(raw: any): any {
  if (!isObj(raw)) {
    return { sessionId: "", parentId: null, isSubagent: false, agent: "", title: "", directory: "", modelId: "", modelProvider: "", modelVariant: "", startedAt: null, updatedAt: null, lastMessageAt: null, userMessages: 0, assistantMessages: 0, toolCalls: 0, toolFailed: 0, tokensInput: 0, tokensOutput: 0, tokensReasoning: 0, tokensCacheRead: 0, cost: 0, idleOutcome: "" };
  }
  return {
    sessionId: str(raw, ["sessionId", "session_id", "id"]),
    parentId: pick(raw, ["parentId", "parent_id"]) ?? null,
    isSubagent: bool(raw, ["isSubagent", "is_subagent"], false) || Boolean(pick(raw, ["parentId", "parent_id"])),
    agent: str(raw, ["agent"]),
    title: str(raw, ["title"]),
    directory: str(raw, ["directory"]),
    modelId: str(raw, ["modelId", "model_id"]),
    modelProvider: str(raw, ["modelProvider", "model_provider"]),
    modelVariant: str(raw, ["modelVariant", "model_variant"]),
    startedAt: pick(raw, ["startedAt", "started_at"]) ?? null,
    updatedAt: pick(raw, ["updatedAt", "updated_at"]) ?? null,
    lastMessageAt: pick(raw, ["lastMessageAt", "last_message_at"]) ?? null,
    userMessages: num(raw, ["userMessages", "user_messages"], 0),
    assistantMessages: num(raw, ["assistantMessages", "assistant_messages"], 0),
    toolCalls: num(raw, ["toolCalls", "tool_calls"], 0),
    toolFailed: num(raw, ["toolFailed", "tool_failed"], 0),
    tokensInput: num(raw, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(raw, ["tokensOutput", "tokens_output"], 0),
    tokensReasoning: num(raw, ["tokensReasoning", "tokens_reasoning"], 0),
    tokensCacheRead: num(raw, ["tokensCacheRead", "tokens_cache_read"], 0),
    cost: num(raw, ["cost"], 0),
    idleOutcome: str(raw, ["idleOutcome", "idle_outcome"]),
  };
}

function normTelSummary(data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.stats || data.data.summary) ? data.data : (isObj(data) ? data : {});
  const s = isObj(root.stats) ? root.stats : (isObj(root.summary) ? root.summary : root);
  const filtersRaw = isObj(root.filters) ? root.filters : {};
  const stats = {
    topLevelSessions: num(s, ["topLevelSessions", "top_level_sessions", "sessions"], 0),
    subagentSessions: num(s, ["subagentSessions", "subagent_sessions"], 0),
    prompts: num(s, ["prompts", "userPrompts", "user_prompts"], 0),
    allUserMessages: num(s, ["allUserMessages", "all_user_messages"], 0),
    steps: num(s, ["steps"], 0),
    toolCalls: num(s, ["toolCalls", "tool_calls"], 0),
    toolSucceeded: num(s, ["toolSucceeded", "tool_succeeded"], 0),
    toolFailed: num(s, ["toolFailed", "tool_failed"], 0),
    toolUnfinished: num(s, ["toolUnfinished", "tool_unfinished"], 0),
    toolSuccessRate: num(s, ["toolSuccessRate", "tool_success_rate"], 0),
    tokensInput: num(s, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(s, ["tokensOutput", "tokens_output"], 0),
    tokensReasoning: num(s, ["tokensReasoning", "tokens_reasoning"], 0),
    tokensCacheRead: num(s, ["tokensCacheRead", "tokens_cache_read"], 0),
    tokensCacheWrite: num(s, ["tokensCacheWrite", "tokens_cache_write"], 0),
    cost: num(s, ["cost"], 0),
    activeDays: num(s, ["activeDays", "active_days"], 0),
  };
  const byAgent = asArray(root.byAgent || root.by_agent).filter(isObj).map((a: any) => ({
    agent: str(a, ["agent"], "unknown"),
    topLevelSessions: num(a, ["topLevelSessions", "top_level_sessions", "topLevel", "top_level"], 0),
    subagentSessions: num(a, ["subagentSessions", "subagent_sessions", "subagent"], 0),
    prompts: num(a, ["prompts"], 0),
    steps: num(a, ["steps"], 0),
    toolCalls: num(a, ["toolCalls", "tool_calls"], 0),
    toolSucceeded: num(a, ["toolSucceeded", "tool_succeeded"], 0),
    toolFailed: num(a, ["toolFailed", "tool_failed"], 0),
    tokensInput: num(a, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(a, ["tokensOutput", "tokens_output"], 0),
    tokensReasoning: num(a, ["tokensReasoning", "tokens_reasoning"], 0),
    tokensCacheRead: num(a, ["tokensCacheRead", "tokens_cache_read"], 0),
    cost: num(a, ["cost"], 0),
    lastActive: pick(a, ["lastActive", "last_active"]) ?? null,
  }));
  const byModel = asArray(root.byModel || root.by_model).filter(isObj).map((m: any) => ({
    model: str(m, ["model", "modelId", "model_id", "model_name"], "unknown"),
    provider: str(m, ["provider", "modelProvider", "model_provider"]),
    variant: str(m, ["variant", "modelVariant", "model_variant"]),
    sessions: num(m, ["sessions"], 0),
    steps: num(m, ["steps"], 0),
    prompts: num(m, ["prompts"], 0),
    tokensInput: num(m, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(m, ["tokensOutput", "tokens_output"], 0),
    tokensReasoning: num(m, ["tokensReasoning", "tokens_reasoning"], 0),
    tokensCacheRead: num(m, ["tokensCacheRead", "tokens_cache_read"], 0),
    cost: num(m, ["cost"], 0),
  }));
  const byDay = asArray(root.byDay || root.by_day).filter(isObj).map((d: any) => ({
    day: str(d, ["day", "date"], ""),
    sessions: num(d, ["sessions", "session_count"], 0),
    prompts: num(d, ["prompts"], 0),
    steps: num(d, ["steps"], 0),
    toolCalls: num(d, ["toolCalls", "tool_calls"], 0),
    tokensInput: num(d, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(d, ["tokensOutput", "tokens_output"], 0),
    tokensCacheRead: num(d, ["tokensCacheRead", "tokens_cache_read"], 0),
    cost: num(d, ["cost"], 0),
  }));
  byDay.sort((a: any, b: any) => String(a.day).localeCompare(String(b.day)));
  const byProject = asArray(root.byProject || root.by_project).filter(isObj).map((p: any) => ({
    directory: str(p, ["directory", "project", "project_directory"], "(unknown)"),
    sessions: num(p, ["sessions"], 0),
    prompts: num(p, ["prompts"], 0),
    steps: num(p, ["steps"], 0),
    toolCalls: num(p, ["toolCalls", "tool_calls"], 0),
    tokensInput: num(p, ["tokensInput", "tokens_input"], 0),
    tokensOutput: num(p, ["tokensOutput", "tokens_output"], 0),
    cost: num(p, ["cost"], 0),
  }));
  const tools = asArray(root.tools).filter(isObj).map((t: any) => ({
    tool: str(t, ["tool", "name"], "unknown"),
    calls: num(t, ["calls", "count"], 0),
    succeeded: num(t, ["succeeded", "success"], 0),
    failed: num(t, ["failed"], 0),
    unfinished: num(t, ["unfinished"], 0),
    successRate: num(t, ["successRate", "success_rate"], NaN),
    avgMs: num(t, ["avgMs", "avg_ms"], 0),
  }));
  const recentSessions = listFrom(root, ["recentSessions", "recent_sessions", "sessions"]).map(normTelSession);
  const lastSyncRaw = pick(root, ["lastSync", "last_sync"]);
  const lastSync = isObj(lastSyncRaw) ? lastSyncRaw : null;
  const projects = uniqueStrings(asArray(filtersRaw.projects));
  const agents = uniqueStrings(asArray(filtersRaw.agents));
  if (!projects.length) uniqueStrings(byProject.map((p: any) => p.directory)).forEach((d: string) => { if (d && d !== "(unknown)") projects.push(d); });
  if (!agents.length) uniqueStrings(byAgent.map((a: any) => a.agent)).forEach((a: string) => { if (a) agents.push(a); });
  return {
    filters: { days: num(filtersRaw, ["days"], 30), project: str(filtersRaw, ["project"]), agent: str(filtersRaw, ["agent"]), projects, agents },
    lastSync,
    stats,
    byAgent,
    byModel,
    byProject,
    byDay,
    tools,
    recentSessions,
  };
}

function normAuditEntry(raw: any): any {
  if (!isObj(raw)) return { at: null, agentId: "", sessionId: null, action: "", scopeSlug: "", itemId: null, query: "", allowed: true, detail: {} };
  const detail = pick(raw, ["detail"]);
  return {
    at: pick(raw, ["at", "createdAt", "created_at", "time"]) ?? null,
    agentId: str(raw, ["agentId", "agent_id", "agent"]),
    sessionId: pick(raw, ["sessionId", "session_id"]) ?? null,
    action: str(raw, ["action"], ""),
    scopeSlug: str(raw, ["scopeSlug", "scope_slug", "scope"]),
    itemId: pick(raw, ["itemId", "item_id"]) ?? null,
    query: str(raw, ["query"]),
    allowed: bool(raw, ["allowed"], true),
    detail: isObj(detail) ? detail : {},
  };
}

function normGrant(raw: any): any {
  if (!isObj(raw)) return { agent: "", scope: "", canRead: false, canWrite: false, requireReview: false, maxSensitivity: 4 };
  return {
    agent: str(raw, ["agent", "agentId", "agent_id"]),
    scope: str(raw, ["scope", "scopeSlug", "scope_slug"]),
    canRead: bool(raw, ["canRead", "can_read", "read"], false),
    canWrite: bool(raw, ["canWrite", "can_write", "write"], false),
    requireReview: bool(raw, ["requireReview", "require_review", "review"], false),
    maxSensitivity: num(raw, ["maxSensitivity", "max_sensitivity", "maxSens"], 4),
  };
}

function normGrants(data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.grants || data.data.scopes || data.data.agents) ? data.data : (isObj(data) ? data : {});
  return {
    scopes: listFrom(root, ["scopes"]).map(normScope).filter((s: any) => s.slug),
    agents: listFrom(root, ["agents"]).map(normAgent).filter((a: any) => a.id),
    grants: listFrom(root, ["grants"]).map(normGrant).filter((g: any) => g.agent && g.scope),
  };
}

function normGraphNode(raw: any): any {
  const base = isObj(raw) && isObj(raw.item) ? Object.assign({}, raw.item, raw) : (isObj(raw) ? raw : {});
  const id = str(base, ["id", "itemId", "item_id", "nodeId", "node_id"]);
  const kind = str(base, ["kind"], "");
  const nodeTypeRaw = str(base, ["nodeType", "node_type"], "");
  const isOntologyId = /^(term|sql_attribute|join):/.test(id);
  const nodeType = nodeTypeRaw || (isOntologyId ? "ontology" : kind === "page" ? "page" : "item");
  return {
    id,
    title: str(base, ["title", "label", "name"], "(untitled)"),
    kind: kind || (nodeType === "page" ? "page" : nodeType === "ontology" ? "term" : ""),
    nodeType,
    ontologyKind: str(base, ["ontologyKind", "ontology_kind", "nodeKind", "node_kind"], nodeType === "ontology" ? (kind || "") : ""),
    ontologyId: str(base, ["ontologyId", "ontology_id"]),
    nodeKind: str(base, ["nodeKind", "node_kind"], kind),
    slug: str(base, ["slug"]),
    name: str(base, ["name"]),
    definition: str(base, ["definition", "description"]),
    sourceSlug: str(base, ["sourceSlug", "source_slug"]),
    version: pick(base, ["version"]) ?? null,
    certifiedBy: str(base, ["certifiedBy", "certified_by"]),
    termId: str(base, ["termId", "term_id"]),
    leftEntity: str(base, ["leftEntity", "left_entity"]),
    rightEntity: str(base, ["rightEntity", "right_entity"]),
    scopeSlug: str(base, ["scopeSlug", "scope_slug", "scope"]),
    sensitivity: num(base, ["sensitivity"], 2),
    importance: num(base, ["importance"], nodeType === "ontology" ? 4 : nodeType === "page" ? 2 : 3),
    verified: bool(base, ["verified"], false),
    status: str(base, ["status"], "active"),
    depth: num(base, ["depth"], 0),
    edgePath: Array.isArray(base.edgePath) ? base.edgePath.map(String) : [],
  };
}

function normGraphEdge(raw: any): any {
  if (!isObj(raw)) return { id: "", fromId: "", toId: "", type: "relates_to", edgeKind: "memory", note: "", weight: 1, status: "active" };
  let from = pick(raw, ["fromId", "from_id", "source", "from"]);
  let to = pick(raw, ["toId", "to_id", "target", "to"]);
  if (isObj(from)) from = str(from, ["id", "itemId", "item_id"]);
  if (isObj(to)) to = str(to, ["id", "itemId", "item_id"]);
  return {
    id: str(raw, ["id", "edgeId", "edge_id"]),
    fromId: from === undefined ? "" : String(from),
    toId: to === undefined ? "" : String(to),
    type: str(raw, ["type", "label", "edgeType", "edge_type"], "relates_to"),
    edgeKind: str(raw, ["edgeKind", "edge_kind"], "memory"),
    note: str(raw, ["note"]),
    weight: num(raw, ["weight"], 1),
    status: str(raw, ["status"], "active"),
  };
}

function normGraph(data: any): any {
  const root = isObj(data) && isObj(data.data) && (data.data.nodes || data.data.edges) ? data.data : (isObj(data) ? data : {});
  const rawNodes = listFrom(root, ["nodes", "items", "vertices"]);
  const rawEdges = listFrom(root, ["edges", "links"]);
  const nodes = rawNodes.map((n: any) => (typeof n === "string" ? normGraphNode({ id: n, title: n }) : normGraphNode(n))).filter((n: any) => n.id);
  const seen: Record<string, boolean> = {};
  const uniqueNodes: any[] = [];
  for (const n of nodes) {
    if (seen[n.id]) continue;
    seen[n.id] = true;
    uniqueNodes.push(n);
  }
  const ids: Record<string, boolean> = {};
  for (const n of uniqueNodes) ids[n.id] = true;
  const edges = rawEdges.map(normGraphEdge).filter((e: any) => {
    // Graph payloads may reference node indexes; map numeric strings when ids are UUIDs.
    if (!ids[e.fromId] && /^\d+$/.test(e.fromId) && uniqueNodes[Number(e.fromId)]) e.fromId = uniqueNodes[Number(e.fromId)].id;
    if (!ids[e.toId] && /^\d+$/.test(e.toId) && uniqueNodes[Number(e.toId)]) e.toId = uniqueNodes[Number(e.toId)].id;
    return ids[e.fromId] && ids[e.toId];
  });
  return { nodes: uniqueNodes, edges, counts: isObj(root.counts) ? root.counts : null };
}

function normGraphExpansion(raw: any): any {
  const og = isObj(raw) ? raw : {};
  const normSummary = (x: any, fallbackType: string) => {
    if (!isObj(x)) return null;
    const n = normGraphNode(Object.assign({ nodeType: fallbackType, kind: fallbackType === "page" ? "page" : x.kind || "note" }, x));
    return n && n.id ? n : null;
  };
  return {
    nodes: listFrom(og, ["nodes"]).map((x: any) => normGraphNode(Object.assign({ nodeType: "ontology" }, x))).filter((n: any) => n.id),
    items: listFrom(og, ["items"]).map((x: any) => normSummary(x, "item")).filter(Boolean),
    pages: listFrom(og, ["pages"]).map((x: any) => normSummary(x, "page")).filter(Boolean),
  };
}

function normGraphExplore(data: any): any {
  const root = isObj(data) && isObj(data.data) ? data.data : (isObj(data) ? data : {});
  const arr = listFrom(root, ["items", "nodes", "neighbors", "results", "related"]);
  const items: any[] = [];
  for (const x of arr) {
    if (!isObj(x)) {
      if (typeof x === "string") items.push({ item: normItem({ id: x, title: x }), depth: 0, edgeType: "" });
      continue;
    }
    const item = isObj(x.item) ? normItem(x.item) : normItem(x);
    items.push({
      item,
      depth: num(x, ["depth", "hops"], 0),
      edgeType: str(x, ["edgeType", "edge_type", "type", "via"]),
      note: str(x, ["note"]),
    });
  }
  return {
    items: items.filter((x: any) => x.item && x.item.id),
    ontology: normGraphExpansion(root.ontology),
    includeOntology: root.includeOntology !== false,
  };
}

function normGraphPath(data: any): any {
  const root = isObj(data) && isObj(data.data) ? data.data : (isObj(data) ? data : {});
  const rawSteps = listFrom(root, ["steps", "path", "items", "nodes"]);
  const found = root.found !== undefined ? Boolean(root.found) : rawSteps.length > 0;
  const steps: any[] = [];
  for (const s of rawSteps) {
    if (typeof s === "string") {
      steps.push({ id: s, title: s, sub: "", nodeType: "item", nodeKind: "" });
      continue;
    }
    if (!isObj(s)) continue;
    if (isObj(s.item)) {
      const it = normItem(s.item);
      const via = pick(s, ["edge", "edgeLabel", "viaEdge", "via_edge", "via", "edgeType", "edge_type"]);
      const viaType = isObj(via) ? str(via, ["type", "edgeType", "edge_type"]) : (via ? String(via) : "");
      steps.push({ id: it.id, title: it.title, sub: viaType ? `via ${viaType}` : "", nodeType: "item", nodeKind: it.kind || "" });
      continue;
    }
    const id = str(s, ["id", "itemId", "item_id", "nodeId", "node_id"]);
    const edgeType = pick(s, ["edgeLabel", "edgeType", "edge_type", "type", "via"]);
    const viaType = edgeType ? (isObj(edgeType) ? str(edgeType, ["type", "edgeType", "edge_type"]) : String(edgeType)) : "";
    steps.push({
      id,
      title: str(s, ["title", "label"], id || "(node)"),
      sub: viaType ? `via ${viaType}` : "",
      nodeType: str(s, ["nodeType", "node_type"], /^(term|sql_attribute|join):/.test(id) ? "ontology" : "item"),
      nodeKind: str(s, ["nodeKind", "node_kind", "kind"], ""),
    });
  }
  return { found, steps, length: num(root, ["length", "hops", "distance"], Math.max(0, steps.length - 1)) };
}

export default plugin.defineWindow((ctx: any) => {
  // Host services (all part of contract 1.22; no privileged capabilities beyond server-rpc).
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Store = ctx.GetService("Store");
  const System = ctx.GetService("System");
  const Theme = ctx.GetService("Theme");

  // Reactive signals: `changed` redraws the workspace panel; `badgeChanged` redraws the sidebar
  // row, panel header counts and hint. Both versions are part of the memo keys.
  const changed = ctx.CreateSignal();
  const badgeChanged = ctx.CreateSignal();
  const tabStore = Store.Value(TAB_STORE, "overview");

  // -------------------------------------------------------------------------
  // Mutable UI state (hot reload drops selections; only the active tab persists)
  // -------------------------------------------------------------------------

  const badge = { unread: 0, pending: 0, ontologyPending: 0, councilPending: 0, live: false, connected: false, error: "", loaded: false };
  let badgeFiredState = "";
  let badgeInFlight = false;
  let badgeQueued = false;
  let hint = "";
  let hintSeq = 0;
  let stopped = false;
  let pollHandle: any = null;
  let sidebarServer = "";

  // Software update state shown in the bottom-left sidebar footer.
  const updateState: any = {
    loaded: false,
    loading: false,
    currentVersion: "",
    latestVersion: "",
    installedVersion: "",
    updateAvailable: false,
    canUpdate: false,
    installKind: "",
    reason: "",
    releaseUrl: "",
    error: "",
    checkedAt: 0,
    updating: false,
    updated: false,
  };
  let updateInFlight = false;

  let busyAction = "";
  let actionError = "";
  let actionNotice = "";
  let noticeSeq = 0;

  const cache: Record<string, any> = {};

  // Memory view
  let memSelectedId = "";
  let memQuery = "";
  const memFilters: any = { scope: "", kind: "", status: "", verified: "", sensitivity: "" };
  let memShowNew = false;
  const memNew: any = { kind: "note", scope: "", sensitivity: 2, importance: 3, confidence: 0.8 };
  let memEditOpen = false;
  let memAttrsOpen = false;
  let memMetaOpen = false;

  // Review view
  const reviewExpanded: Record<string, boolean> = {};
  const revisionExpanded: Record<string, boolean> = {};
  let reviewEditKey = "";
  let reviewSort = "newest";
  let reviewSource = "all";
  let reviewLayout = "grouped";
  let reviewPriority = "all";
  let reviewFocus: any = null;
  let reviewScrollNonce = 0;
  const reviewGroupOpen: Record<string, boolean> = {};

  // Pages view
  let pagesSelectedKey = "";
  let pagesQuery = "";
  let pagesNew = false;
  let pagesEdit = false;
  let pagesEditMode = "edit";
  let pagesPreviewText = "";
  let pagesEditScope = "";
  let pagesEditSens = 2;
  let pagesNewScope = "";
  let pagesNewSens = 2;

  // Sources view
  let sourcesSelectedId = "";
  let sourcesQuery = "";
  let sourcesNew = false;
  const sourcesNewState: any = { kind: "note", scope: "", sensitivity: 2 };

  // Episodes view
  let epSelectedId = "";
  let epStatus = "";
  let epMetaOpen = false;

  // Graph view (3D combined memory + certified ontology graph)
  const GRAPH_W = 1000;
  const GRAPH_H = 620;
  const GRAPH_MAX_PLOT = 120;
  const GRAPH_COLORS = [
    "accent",
    "status-info",
    "status-success",
    "status-warning",
    "avatar-orange",
    "avatar-purple",
    "avatar-cyan",
    "avatar-pink",
    "avatar-blue",
    "avatar-green",
    "avatar-red",
    "avatar-yellow",
  ];
  let graphScope = "";
  let graphKind = "";
  let graphNodeType = "all";
  let graphSelectedId = "";
  let graphHoverId = "";
  let graphZoom = 1;
  const graphCamera = { yaw: -0.62, pitch: 0.34, panX: 0, panY: 0 };
  let graphDrag: any = null;
  let graphLastClickId = "";
  let graphLastClickAt = 0;
  let graphNodesOpen = false;
  let graphPathOpen = false;
  let graphExploreFor = "";
  const graphExploreState: any = { loading: false, error: "", data: null };
  const graphPathState: any = { loading: false, error: "", data: null };
  const graphCache: any = { key: "", positions: {}, plottedIds: [], clusterCount: 0, edgeCount: 0, edgeTotal: 0 };

  // Ontology view
  let ontologySub = "glossary";
  let ontologySource = "";
  let ontologyScrollNonce = 0;
  let ontologyDraftFocus: any = null;
  const ontologyDraftGroupsOpen: Record<string, boolean> = {};
  let ontologyTermStatus = "";
  let ontologySelectedTermId = "";
  let ontologySelectedEntityId = "";
  let ontologyEditOpen = false;
  let ontologyEditId = "";
  let ontologyEditSource = "";
  let ontologyEditKind = "entity";
  let ontologyEditScope = "work";
  let ontologyEditSens = 2;
  let ontologySqlOpen = false;
  let ontologySqlTermId = "";
  let ontologyLinkKind = "item";
  let ontologyLinkRelation = "rationale";
  let ontologyQueryResult: any = null;
  let ontologyQueryError = "";
  let ontologyLastCompile: any = null;

  // Sessions / telemetry view
  let telDays = 30;
  let telProject = "";
  let telAgent = "";

  // Dreams view
  let dreamsFilter = "";
  const dreamsDraft: any = { idleMinutes: 10, model: "", retentionDays: 90, concurrency: 1 };
  let dreamsFormSig = "";
  let dreamsDirty = false;

  // Model providers settings (embeddings + decisions; dreams stay OpenCode Go)
  const modelsDraft: any = { embeddingsProvider: "opencode-go", decisionsProvider: "opencode-go" };
  let modelsFormSig = "";
  let modelsDirty = false;

  // Autonomy Review Council view/settings
  let councilFilter = "";
  let councilSelectedId = "";
  const councilDraft: any = {
    enabled: true,
    mode: "auto",
    triageEnabled: true,
    autoCategories: ["memory_item", "handoff_episode", "wiki_page", "ontology_term", "ontology_sql_attribute", "ontology_join"],
    seats: { evidenceAuditor: "", skepticArchivist: "", domainData: "", privacyScope: "", chairman: "" },
    autoScopes: [],
    maxDailyCostUsd: 10,
    curationEnabled: true,
    curationIncludeShadow: true,
    curationAutoActivate: true,
    curationCategories: ["memory_item", "handoff_episode", "wiki_page"],
    revisionEnabled: true,
    revisionMaxRounds: 3,
    revisionAutoShadow: true,
    revisionAutoFresh: true,
    ownerPolishEnabled: true,
    ownerRoutingEnabled: true,
    ownerRoutingNotify: true,
    ownerRoutingRules: "[]",
    autoTriageGating: false,
    reconsiderationEnabled: true,
  };
  let councilFormSig = "";
  let councilDirty = false;

  // Audit view
  let auditAgent = "";
  let auditAction = "";
  let auditLimit = 100;
  let auditSelected: any = null;

  // Grants view
  let grantAgent = "";
  let grantScope = "";
  let grantDraft: any = { read: true, write: false, requireReview: false, maxSensitivity: 2 };
  let grantDraftFor = "";

  // Notifications view
  let notifFilter = "all";

  // -------------------------------------------------------------------------
  // Editors (host-owned text fields; cached by name so a render never recreates one)
  // -------------------------------------------------------------------------

  const editorCache: Record<string, any> = {};
  function ed(name: string, initial = ""): any {
    let e = editorCache[name];
    if (!e) {
      try {
        e = ctx.CreateEditor(initial);
      } catch (err) {
        e = null;
      }
      editorCache[name] = e;
    }
    return e;
  }
  function setEditorText(name: string, text: any): void {
    const e = ed(name);
    if (!e) return;
    try {
      e.SetText(String(text === null || text === undefined ? "" : text));
    } catch (err) {
      /* ignore */
    }
  }
  function editorText(name: string): string {
    const e = ed(name);
    try {
      return e ? String(e.Text() || "") : "";
    } catch (err) {
      return "";
    }
  }
  function aliasesFromEditor(name: string): string[] {
    return parseAliasesText(editorText(name));
  }

  for (const name of [
    "mem.q",
    "mem.new.title",
    "mem.new.body",
    "mem.new.aliases",
    "mem.edit.title",
    "mem.edit.body",
    "mem.edit.aliases",
    "mem.edit.reason",
    "review.edit.title",
    "review.edit.body",
    "review.edit.reason",
    "pages.q",
    "pages.new.title",
    "pages.new.slug",
    "pages.new.body",
    "pages.new.aliases",
    "page.title",
    "page.body",
    "page.aliases",
    "sources.q",
    "sources.new.title",
    "sources.new.uri",
    "sources.new.body",
    "audit.agent",
    "audit.action",
    "dreams.model",
    "models.embeddingsModel",
    "models.embeddingsCustomUrl",
    "models.embeddingsCustomApiKeyEnv",
    "models.decisionsModel",
    "council.evidenceAuditor",
    "council.skepticArchivist",
    "council.domainData",
    "council.privacyScope",
    "council.chairman",
    "council.approveMin",
    "council.rejectMin",
    "council.maxSens",
    "council.maxAutoPerHour",
    "council.curationMin",
    "council.revisionMaxRounds",
    "council.autoScopes",
    "council.maxDailyCost",
    "council.needsOwnerMax",
    "council.autoEligibleMin",
    "council.minReviewerAccepts",
    "council.maxReviewerRejects",
    "council.retryBaseMs",
    "council.retryMaxMs",
    "council.persistentAlertAfter",
    "council.circuitThreshold",
    "council.circuitCooldownMs",
    "council.fallbackModels",
    "council.reconsMax",
    "council.reconsCooldownMs",
    "council.reconsSimilarityMin",
    "council.ownerRoutingRules",
    "graph.from",
    "graph.to",
    "onto.q",
    "onto.edit.name",
    "onto.edit.slug",
    "onto.edit.definition",
    "onto.edit.aliases",
    "onto.edit.columns",
    "onto.sql.name",
    "onto.sql.slug",
    "onto.sql.description",
    "onto.sql.expression",
    "onto.sql.returnType",
    "onto.link.target",
    "onto.link.note",
    "onto.query.sql",
    "onto.query.terms",
  ]) {
    ed(name, "");
  }

  // The model editor marks the dreams form dirty so poll-driven refreshes never overwrite typing.
  try {
    const modelEditor = ed("dreams.model");
    if (modelEditor && modelEditor.Changed && modelEditor.Changed.Connect) {
      modelEditor.Changed.Connect(() => {
        dreamsDirty = true;
      });
    }
  } catch (err) {
    /* ignore */
  }
  for (const name of ["models.embeddingsModel", "models.embeddingsCustomUrl", "models.embeddingsCustomApiKeyEnv", "models.decisionsModel"]) {
    try {
      const modelEditor = ed(name);
      if (modelEditor && modelEditor.Changed && modelEditor.Changed.Connect) {
        modelEditor.Changed.Connect(() => {
          modelsDirty = true;
        });
      }
    } catch (err) {
      /* ignore */
    }
  }
  for (const name of [
    "council.evidenceAuditor",
    "council.skepticArchivist",
    "council.domainData",
    "council.privacyScope",
    "council.chairman",
    "council.approveMin",
    "council.rejectMin",
    "council.maxSens",
    "council.maxAutoPerHour",
    "council.curationMin",
    "council.revisionMaxRounds",
    "council.autoScopes",
    "council.maxDailyCost",
    "council.needsOwnerMax",
    "council.autoEligibleMin",
    "council.minReviewerAccepts",
    "council.maxReviewerRejects",
    "council.retryBaseMs",
    "council.retryMaxMs",
    "council.persistentAlertAfter",
    "council.circuitThreshold",
    "council.circuitCooldownMs",
    "council.fallbackModels",
    "council.reconsMax",
    "council.reconsCooldownMs",
    "council.reconsSimilarityMin",
    "council.ownerRoutingRules",
  ]) {
    try {
      const editor = ed(name);
      if (editor && editor.Changed && editor.Changed.Connect) {
        editor.Changed.Connect(() => {
          councilDirty = true;
        });
      }
    } catch (err) {
      /* ignore */
    }
  }

  // -------------------------------------------------------------------------
  // RPC helpers (all server access goes through Server.RpcAsync("brain", ...))
  // -------------------------------------------------------------------------

  // Desktop's Server.RpcAsync returns the raw HTTP JSON body, and plugin RPC responses
  // are wrapped as { output: <handler result> }. Unwrap the envelope once so every view
  // normalizer sees the handler's plain object (while staying tolerant if a host already
  // unwraps it).
  function normalizeRpcResponse(res: any): any {
    if (!isObj(res) || !isObj(res.json)) return res;
    const body = res.json;
    let unwrapped: any = body;
    if (Object.prototype.hasOwnProperty.call(body, "output")) {
      unwrapped = body.output;
    } else if (isObj(body.data) && Object.prototype.hasOwnProperty.call(body.data, "output")) {
      unwrapped = body.data.output;
    }
    return unwrapped === body ? res : { ...res, json: unwrapped };
  }

  async function rpc(method: string, input?: any, opts?: any): Promise<any> {
    if (!Server.IsLive()) {
      return { ok: false, status: 0, json: undefined, text: "", error: "Server offline" };
    }
    try {
      const timeout = opts && opts.timeout ? opts.timeout : 30;
      const res = await Server.RpcAsync(RPC_ID, method, input === undefined ? {} : input, { timeout });
      return normalizeRpcResponse(res);
    } catch (err) {
      return { ok: false, status: 0, json: undefined, text: "", error: errText(err) };
    }
  }

  async function rpcData(method: string, input?: any, opts?: any): Promise<any> {
    const res = await rpc(method, input, opts);
    if (!res || !res.ok) throw new Error(okError(res));
    return res.json === undefined ? null : res.json;
  }

  function assertOk(res: any): void {
    if (!res || !res.ok) throw new Error(okError(res));
  }

  // -------------------------------------------------------------------------
  // Cache with loading / error / retry state
  // -------------------------------------------------------------------------

  function ensure(key: string, load: () => Promise<any>, force = false): any {
    let e = cache[key];
    if (!e) {
      e = cache[key] = { data: null, error: "", loading: false, loaded: false, loadedAt: 0, seq: 0 };
    }
    if (e.loading) return e;
    if (e.loaded && !force) return e;
    if (!Server.IsLive()) {
      e.loading = false;
      e.loaded = true;
      e.error = "Server offline";
      e.loadedAt = Date.now();
      return e;
    }
    e.loading = true;
    e.loaded = false;
    e.error = "";
    e.loadedAt = 0;
    const seq = ++e.seq;
    // Deferred so starting a fetch never mutates state during the synchronous render pass.
    task.defer(() => {
      task.spawn(async () => {
        let data: any = null;
        let error = "";
        try {
          data = await load();
        } catch (err) {
          error = errText(err);
        }
        if (seq !== e.seq) return;
        e.loading = false;
        e.loaded = true;
        e.loadedAt = Date.now();
        if (error) {
          e.error = error;
        } else {
          e.error = "";
          e.data = data;
        }
        changed.Fire();
      });
    });
    return e;
  }

  /** Marks entries stale (keeps old data as scaffolding) and cancels in-flight loads. */
  function invalidatePrefix(prefix: string): void {
    for (const k of Object.keys(cache)) {
      if (prefix && k.indexOf(prefix) !== 0) continue;
      const e = cache[k];
      if (!e) continue;
      e.seq++;
      e.loading = false;
      e.loaded = false;
      e.loadedAt = 0;
      e.error = "";
    }
  }

  function invalidateAll(): void {
    invalidatePrefix("");
  }

  function retryKey(key: string): void {
    const e = cache[key];
    if (e) {
      e.seq++;
      e.loading = false;
      e.loaded = false;
      e.loadedAt = 0;
      e.error = "";
    }
  }

  // -------------------------------------------------------------------------
  // Badge (unread + pending review counts) and polling
  // -------------------------------------------------------------------------

  function applyCountsToBadge(n: any): void {
    if (!n) return;
    if (typeof n.unreadCount === "number" && Number.isFinite(n.unreadCount)) badge.unread = Math.max(0, n.unreadCount);
    if (typeof n.pendingReviewCount === "number" && Number.isFinite(n.pendingReviewCount)) badge.pending = Math.max(0, n.pendingReviewCount);
    if (typeof n.ontologyPendingCount === "number" && Number.isFinite(n.ontologyPendingCount)) badge.ontologyPending = Math.max(0, n.ontologyPendingCount);
    if (typeof n.councilPendingCount === "number" && Number.isFinite(n.councilPendingCount)) badge.councilPending = Math.max(0, n.councilPendingCount);
  }

  function applyCountsFromResponse(j: any): void {
    if (!isObj(j)) return;
    let dirty = false;
    const u = pick(j, ["unreadCount", "unread_count"]);
    if (typeof u === "number" && Number.isFinite(u)) {
      badge.unread = Math.max(0, u);
      dirty = true;
    }
    const p = pick(j, ["pendingReviewCount", "pending_review_count"]);
    if (typeof p === "number" && Number.isFinite(p)) {
      badge.pending = Math.max(0, p);
      dirty = true;
    }
    const op = pick(j, ["ontologyPendingCount", "ontology_pending_count"]);
    if (typeof op === "number" && Number.isFinite(op)) {
      badge.ontologyPending = Math.max(0, op);
      dirty = true;
    }
    const cp = pick(j, ["councilPendingCount", "council_pending_count"]);
    if (typeof cp === "number" && Number.isFinite(cp)) {
      badge.councilPending = Math.max(0, cp);
      dirty = true;
    }
    if (dirty) publishBadge(false);
  }

  function publishBadge(force = false): void {
    const key = `${badge.unread}|${badge.pending}|${badge.ontologyPending}|${badge.councilPending}|${badge.live ? 1 : 0}|${badge.connected ? 1 : 0}|${hint}`;
    if (force || key !== badgeFiredState) {
      badgeFiredState = key;
      badgeChanged.Fire();
    }
  }

  async function refreshBadge(force = false): Promise<void> {
    if (badgeInFlight) {
      badgeQueued = true;
      return;
    }
    if (!Server.IsLive()) {
      const changedState = badge.live !== false || badge.connected !== false;
      badge.live = false;
      badge.connected = false;
      if (changedState || force) publishBadge(true);
      return;
    }
    badgeInFlight = true;
    try {
      const res = await rpc("notifications.list", { limit: 1 }, { timeout: 20 });
      if (res && res.ok && res.json !== undefined) {
        const n = normNotifications(res.json);
        applyCountsToBadge(n);
        badge.error = "";
        badge.loaded = true;
      } else {
        badge.error = okError(res);
      }
    } catch (err) {
      badge.error = errText(err);
    } finally {
      badgeInFlight = false;
      const liveNow = Server.IsLive();
      badge.live = liveNow;
      badge.connected = liveNow;
      publishBadge(force);
      if (badgeQueued) {
        badgeQueued = false;
        task.spawn(() => refreshBadge(false));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Software update check + click-to-update (sidebar.footer pill)
  // -------------------------------------------------------------------------

  function applyUpdateStatus(raw: any): void {
    if (!isObj(raw)) return;
    const st = isObj(raw.update) ? raw.update : raw;
    const current = pick(st, ["currentVersion", "current_version"]);
    const latest = pick(st, ["latestVersion", "latest_version"]);
    if (current !== undefined && current !== null) updateState.currentVersion = String(current);
    if (latest !== undefined && latest !== null) updateState.latestVersion = String(latest);
    updateState.updateAvailable = pick(st, ["updateAvailable", "update_available"]) === true;
    updateState.canUpdate = pick(st, ["canUpdate", "can_update"]) === true;
    updateState.installKind = String(pick(st, ["installKind", "install_kind"]) || "");
    updateState.reason = String(pick(st, ["reason"]) || "");
    updateState.releaseUrl = String(pick(st, ["releaseUrl", "release_url"]) || "");
    const err = pick(st, ["error"]);
    updateState.error = err ? String(err) : "";
    updateState.loaded = true;
  }

  async function refreshUpdate(force = false): Promise<void> {
    if (updateInFlight || updateState.updated || updateState.updating) return;
    if (!Server.IsLive()) return;
    updateInFlight = true;
    updateState.loading = true;
    try {
      const res = await rpc("update.status", force ? { force: true } : {}, { timeout: 20 });
      if (res && res.ok && res.json !== undefined) {
        applyUpdateStatus(res.json);
      } else {
        updateState.loaded = true;
        updateState.error = okError(res);
      }
    } catch (err) {
      updateState.loaded = true;
      updateState.error = errText(err);
    } finally {
      updateInFlight = false;
      updateState.loading = false;
      updateState.checkedAt = Date.now();
      badgeChanged.Fire();
    }
  }

  function maybeRefreshUpdate(): void {
    if (updateInFlight || updateState.updated || updateState.updating) return;
    if (updateState.checkedAt && Date.now() - updateState.checkedAt < UPDATE_CHECK_INTERVAL_MS) return;
    task.spawn(() => refreshUpdate(false));
  }

  async function handleUpdatePress(): Promise<void> {
    if (updateState.updating) return;
    if (updateState.updated) {
      try {
        await Dialog.AlertAsync({
          title: "Restart OpenCode to finish",
          body: `Second Brain v${updateState.installedVersion || updateState.latestVersion} is installed. Fully quit and reopen OpenCode Desktop so the updated plugin and GUI load.`,
          okLabel: "OK",
        });
      } catch (err) {
        /* ignore */
      }
      return;
    }
    if (!updateState.updateAvailable) return;
    if (!updateState.canUpdate) {
      const parts = [
        `Installed: v${updateState.currentVersion || "?"}`,
        `Latest: v${updateState.latestVersion || "?"}`,
      ];
      if (updateState.reason) parts.push(updateState.reason);
      try {
        await Dialog.AlertAsync({
          title: "Second Brain update needs manual steps",
          body: parts.join("\n\n"),
          okLabel: "OK",
        });
      } catch (err) {
        /* ignore */
      }
      return;
    }
    let confirmed = false;
    try {
      confirmed = await Dialog.ConfirmAsync({
        title: `Update Second Brain to v${updateState.latestVersion}?`,
        body: `Second Brain ${updateState.currentVersion ? `v${updateState.currentVersion} ` : ""}will be updated to v${updateState.latestVersion}.\n\n${
          updateState.installKind === "git"
            ? "This updates the official git checkout (git pull, npm ci, npm run build)."
            : "This refreshes the managed Second Brain app files and applies database migrations."
        }\n\nAfter updating, fully quit and reopen OpenCode Desktop to load the new version.`,
        confirmLabel: "Update now",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      return;
    }
    if (!confirmed) return;
    updateState.updating = true;
    updateState.error = "";
    badgeChanged.Fire();
    try {
      const res = await rpc("update.apply", { confirm: true }, { timeout: 420 });
      if (!res || !res.ok) throw new Error(okError(res));
      const data = isObj(res.json) ? res.json : {};
      const applied = String(
        pick(data, ["toVersion", "to_version", "installedVersion", "installed_version"]) || updateState.latestVersion
      );
      updateState.updating = false;
      updateState.updated = true;
      updateState.installedVersion = applied;
      updateState.updateAvailable = false;
      updateState.error = "";
      badgeChanged.Fire();
      changed.Fire();
      try {
        await Dialog.AlertAsync({
          title: "Second Brain updated",
          body: `Second Brain was updated to v${applied}. Fully quit and reopen OpenCode Desktop to finish loading the new version.`,
          okLabel: "OK",
        });
      } catch (err) {
        /* ignore */
      }
    } catch (err) {
      updateState.updating = false;
      updateState.error = scrubErrorText(errText(err));
      badgeChanged.Fire();
      try {
        await Dialog.AlertAsync({
          title: "Second Brain update failed",
          body: updateState.error || "The update could not be completed.",
          okLabel: "OK",
        });
      } catch (err2) {
        /* ignore */
      }
    }
  }

  /** While viewing Overview/Dreams/Council, refresh relevant status/list caches on the poll tick. */
  function maybeAutoRefreshDreams(): void {
    if (!Server.IsLive() || busyAction) return;
    const tab = tabStore.Get();
    let touched = false;
    const refreshKeys = (predicate: (key: string) => boolean) => {
      for (const k of Object.keys(cache)) {
        if (!predicate(k)) continue;
        const e = cache[k];
        if (!e) continue;
        if (e.loaded || e.loading || e.error) {
          e.seq++;
          e.loading = false;
          e.loaded = false;
          e.loadedAt = 0;
          e.error = "";
          touched = true;
        }
      }
    };
    if (tab === "dreams" || tab === "overview") {
      refreshKeys((k) => k === "dreams.status" || k.indexOf("dreams.list") === 0);
    }
    if (tab === "council") {
      refreshKeys(
        (k) => k === "council.status" || k.indexOf("council.list") === 0 || k.indexOf("council.detail") === 0,
      );
    }
    if (tab === "review") {
      refreshKeys(
        (k) =>
          k === "review.list" ||
          k === "council.status" ||
          k.indexOf("council.list") === 0 ||
          k === "council.revisions",
      );
    }
    if (touched) changed.Fire();
  }

  async function pollTick(): Promise<void> {
    const before = `${badge.unread}|${badge.pending}|${badge.councilPending}`;
    await refreshBadge(false);
    const after = `${badge.unread}|${badge.pending}|${badge.councilPending}`;
    if (after !== before && Server.IsLive()) {
      // Something changed server-side: refresh lists that show notifications/review/overview.
      invalidatePrefix("notifications.list");
      invalidatePrefix("review.list");
      invalidatePrefix("overview");
      invalidatePrefix("council.");
      changed.Fire();
    }
    maybeAutoRefreshDreams();
    maybeRefreshUpdate();
  }

  async function pollLoop(): Promise<void> {
    while (!stopped) {
      try {
        await pollTick();
      } catch (err) {
        /* keep polling */
      }
      if (stopped) break;
      try {
        await task.wait(POLL_SECONDS);
      } catch (err) {
        break;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Action helpers: busy label, inline banners, success notices (no toasts)
  // -------------------------------------------------------------------------

  function setNotice(text: string): void {
    actionNotice = String(text || "");
    actionError = "";
    const seq = ++noticeSeq;
    changed.Fire();
    try {
      task.delay(8, () => {
        if (seq === noticeSeq && actionNotice === text) {
          actionNotice = "";
          changed.Fire();
        }
      });
    } catch (err) {
      /* ignore */
    }
  }

  function setError(text: string): void {
    actionError = scrubErrorText(String(text || "Something went wrong"));
    actionNotice = "";
    noticeSeq++;
    changed.Fire();
  }

  function clearBanner(): void {
    actionNotice = "";
    actionError = "";
    noticeSeq++;
    changed.Fire();
  }

  async function runAction(label: string, fn: () => Promise<void>): Promise<boolean> {
    if (busyAction) return false;
    busyAction = label;
    actionError = "";
    actionNotice = "";
    noticeSeq++;
    changed.Fire();
    let ok = false;
    try {
      await fn();
      ok = true;
    } catch (err) {
      actionError = scrubErrorText(errText(err));
      ok = false;
    } finally {
      busyAction = "";
      changed.Fire();
    }
    return ok;
  }

  function refreshAll(): void {
    actionError = "";
    invalidateAll();
    changed.Fire();
    badgeChanged.Fire();
    task.spawn(() => refreshBadge(true));
  }

  // -------------------------------------------------------------------------
  // Meta helpers (scopes/agents with static fallbacks)
  // -------------------------------------------------------------------------

  function loadMeta(): Promise<any> {
    return rpcData("meta", {}).then(normMeta);
  }

  function metaData(): any {
    const e = cache["meta"];
    return e && e.data ? e.data : null;
  }

  function metaScopes(): any[] {
    const m = metaData();
    if (m && Array.isArray(m.scopes) && m.scopes.length) return m.scopes;
    return FALLBACK_SCOPES;
  }

  function metaAgents(): any[] {
    const m = metaData();
    if (m && Array.isArray(m.agents) && m.agents.length) return m.agents;
    const g = cache["grants.list"] && cache["grants.list"].data;
    return g && Array.isArray(g.agents) ? g.agents : [];
  }

  function scopeOptions(allLabel = "All scopes"): any[] {
    const opts = [{ value: "", label: allLabel }];
    for (const s of metaScopes()) {
      if (s && s.slug && !opts.some((o: any) => o.value === s.slug)) opts.push({ value: s.slug, label: s.slug });
    }
    return opts;
  }

  function scopeSelectOptions(): any[] {
    return metaScopes().filter((s: any) => s && s.slug).map((s: any) => ({ value: s.slug, label: s.slug }));
  }

  function defaultScope(): string {
    const scopes = metaScopes().filter((s: any) => s && s.slug);
    for (const s of scopes) if (s.slug === "work") return "work";
    return scopes.length ? scopes[0].slug : "work";
  }

  function defaultScopeSensitivity(slug: string): number {
    const s = metaScopes().find((x: any) => x && x.slug === slug);
    return clampInt(s && s.sensitivity ? s.sensitivity : 2, 1, 4);
  }

  // -------------------------------------------------------------------------
  // Navigation helpers
  // -------------------------------------------------------------------------

  function goTab(tab: string): void {
    if (TAB_IDS.indexOf(tab) < 0) return;
    if (tabStore.Get() !== tab) tabStore.Set(tab);
    changed.Fire();
  }

  function openMemoryItem(id: string): void {
    if (!id) return;
    memSelectedId = String(id);
    memEditOpen = false;
    memAttrsOpen = false;
    memMetaOpen = false;
    if (tabStore.Get() !== "memory") tabStore.Set("memory");
    changed.Fire();
  }

  function openPage(key: string): void {
    if (!key) return;
    pagesSelectedKey = String(key);
    pagesNew = false;
    pagesEdit = false;
    pagesEditMode = "edit";
    pagesPreviewText = "";
    if (tabStore.Get() !== "pages") tabStore.Set("pages");
    changed.Fire();
  }

  function openSource(id: string): void {
    if (!id) return;
    sourcesSelectedId = String(id);
    sourcesNew = false;
    if (tabStore.Get() !== "sources") tabStore.Set("sources");
    changed.Fire();
  }

  function openEpisode(id: string): void {
    if (!id) return;
    epSelectedId = String(id);
    epMetaOpen = false;
    if (tabStore.Get() !== "episodes") tabStore.Set("episodes");
    changed.Fire();
  }

  function openSessionInMain(sessionId: any, directory?: any): void {
    const sid = String(sessionId || "");
    if (!sid) return;
    let opened: any = null;
    try {
      const spec: any = { sessionId: sid, focus: true };
      if (directory) spec.directory = String(directory);
      opened = Tabs.Open(spec);
    } catch (err) {
      opened = null;
    }
    if (!opened) {
      try {
        System.CopyText(sid);
      } catch (err) {
        /* ignore */
      }
      setNotice(`Opened session unavailable; session id copied: ${sid}`);
    }
  }

  // -------------------------------------------------------------------------
  // Sidebar click + inline hint when there is no routed session / no sessions
  // -------------------------------------------------------------------------

  function clearHint(): void {
    if (!hint) return;
    hint = "";
    hintSeq++;
    publishBadge(true);
  }

  function showHint(text: string): void {
    hint = text;
    const seq = ++hintSeq;
    publishBadge(true);
    try {
      task.delay(9, () => {
        if (seq === hintSeq && hint === text) {
          hint = "";
          publishBadge(true);
        }
      });
    } catch (err) {
      /* ignore */
    }
  }

  function sidebarClick(): void {
    clearHint();
    let routed: any = null;
    try {
      routed = Sessions.Routed();
    } catch (err) {
      routed = null;
    }
    if (routed && routed.id) {
      try {
        Layout.TogglePanel(PANEL_ID);
      } catch (err) {
        try {
          Layout.OpenPanel(PANEL_ID);
        } catch (err2) {
          showHint("Could not toggle the Second Brain panel here.");
          return;
        }
      }
      publishBadge(true);
      return;
    }
    // No routed session: open the most recent session (prefer top-level), then open the panel.
    let sessions: any[] = [];
    try {
      sessions = Sessions.List(sidebarServer ? { server: sidebarServer } : {}) || [];
    } catch (err) {
      sessions = [];
    }
    if ((!sessions || !sessions.length) && sidebarServer) {
      try {
        sessions = Sessions.List({}) || [];
      } catch (err) {
        sessions = [];
      }
    }
    const valid = (sessions || []).filter((s: any) => s && s.id);
    if (!valid.length) {
      showHint("No sessions yet. Start a session, then open Second Brain.");
      return;
    }
    const top = valid.filter((s: any) => !s.parentId);
    const pool = top.length ? top : valid;
    pool.sort((a: any, b: any) => {
      const ta = Number(a.updated || a.created || 0);
      const tb = Number(b.updated || b.created || 0);
      return tb - ta;
    });
    const pick = pool[0];
    let opened: any = null;
    try {
      const spec: any = { sessionId: pick.id, focus: true };
      if (pick.serverId) spec.server = pick.serverId;
      if (pick.directory) spec.directory = pick.directory;
      opened = Tabs.Open(spec);
    } catch (err) {
      opened = null;
    }
    if (opened === null || opened === undefined) {
      showHint(`Could not open recent session ${idShort(pick.id)}. Open a session, then click again.`);
      return;
    }
    let panelOpened = false;
    try {
      Layout.OpenPanel(PANEL_ID, { sessionId: pick.id });
      panelOpened = true;
    } catch (err) {
      try {
        Layout.TogglePanel(PANEL_ID, { sessionId: pick.id });
        panelOpened = true;
      } catch (err2) {
        panelOpened = false;
      }
    }
    if (!panelOpened) showHint(`Opened session ${idShort(pick.id)}. Click Second Brain again to show the panel.`);
    publishBadge(true);
  }

  // -------------------------------------------------------------------------
  // Shared UI building blocks (native ui.* nodes, semantic tokens only)
  // -------------------------------------------------------------------------

  function badgeEl(text: any, variant?: string, icon?: string): any {
    const props: any = { text: String(text === null || text === undefined ? "" : text) };
    if (variant) props.variant = variant;
    if (icon) props.icon = icon;
    return ui.badge(props);
  }

  function statusBadge(status: any): any {
    const s = String(status || "unknown");
    return badgeEl(s.replace(/_/g, " "), STATUS_VARIANT[s] || "neutral");
  }

  function kindBadge(kind: any): any {
    if (!kind) return null;
    return badgeEl(String(kind).replace(/_/g, " "), "neutral");
  }

  function scopeBadge(scope: any): any {
    if (!scope) return null;
    return badgeEl(String(scope), "subtle", "lock");
  }

  function verifiedBadge(verified: any): any {
    if (!verified) return null;
    return badgeEl("owner verified", "success", "circle-check");
  }

  function verificationBadges(verified: any, tags: any): any[] {
    const set = new Set<string>(Array.isArray(tags) ? tags.map((x: any) => String(x)) : []);
    if (verified === true) set.add("owner_verified");
    const out: any[] = [];
    if (verified === true || set.has("owner_verified")) out.push(badgeEl("owner verified", "success", "circle-check"));
    if (set.has("council_verified")) out.push(badgeEl("council verified", "accent", "shield"));
    return out;
  }

  function polishStatusLine(polish: any): any {
    if (!isObj(polish)) return null;
    const st = String(polish.status || "");
    if (!st) return null;
    const label =
      st === "queued" || st === "running" ? "Polishing" :
      st === "applied" ? "Polished" :
      st === "suggested" ? "Polish suggestion" :
      st === "skipped" ? "Polish skipped" :
      st === "conflict" ? "Polish conflict" :
      st === "failed" ? "Polish failed" : `Polish ${st}`;
    const summary = String(polish.changeSummary || polish.error || (Array.isArray(polish.suggestions) ? polish.suggestions[0] : "") || "");
    return ui.text(`${label}${summary ? `: ${summary}` : ""}`, {
      size: 11,
      color: st === "failed" || st === "conflict" ? "status-danger-strong" : st === "suggested" ? "status-warning" : "text-weaker",
      maxLines: 2,
    });
  }

  function ontologyLinkRows(links: any): any[] {
    if (!Array.isArray(links) || !links.length) return [];
    const rows: any[] = [];
    for (const l of links.slice(0, 8)) {
      if (!isObj(l)) continue;
      const kind = String(l.ontologyKind || l.ontology_kind || "term");
      const slug = String(l.slug || l.ontologyId || "");
      const name = String(l.name || "");
      const ver = l.version !== null && l.version !== undefined ? `@v${l.version}` : "";
      const cert = l.certifiedBy ? ` · certified by ${l.certifiedBy}` : "";
      rows.push(
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          badgeEl(kind, "accent"),
          ui.text(`${slug}${ver} ${name}${cert}`, { size: 11, color: "text-weak", grow: 1, truncate: true }),
        ])
      );
    }
    return rows;
  }

  function ontologyGraphRows(view: any, og: any): any[] {
    if (!isObj(og)) return [];
    const rows: any[] = [];
    const nodes = Array.isArray(og.nodes) ? og.nodes : [];
    const items = Array.isArray(og.items) ? og.items : [];
    const pages = Array.isArray(og.pages) ? og.pages : [];
    for (const node of nodes.slice(0, 8)) {
      if (!isObj(node) || !node.id) continue;
      const kind = String(node.ontologyKind || node.nodeKind || node.kind || "term");
      const version = node.version !== null && node.version !== undefined ? `@v${node.version}` : "";
      rows.push(
        ui.row(
          {
            w: "full",
            gap: 6,
            align: "center",
            wrap: true,
            radius: 6,
            hover: "surface-hover",
            role: "button",
            label: `Open ontology ${node.title || node.name || kind}`,
            onPress: view.Handler(() => openGraphNode(node)),
          },
          [
            badgeEl("ontology " + kind, "accent"),
            ui.text(`${node.title || node.name || node.slug || node.id}${version ? ` ${version}` : ""}${node.sourceSlug ? ` | ${node.sourceSlug}` : ""}`, { size: 11, color: "text-interactive", grow: 1, maxLines: 2 }),
            node.depth ? badgeEl("d" + node.depth, "subtle") : null,
          ].filter(Boolean)
        )
      );
    }
    for (const item of items.slice(0, 6)) {
      if (!isObj(item) || !item.id) continue;
      rows.push(
        ui.row(
          {
            w: "full",
            gap: 6,
            align: "center",
            wrap: true,
            radius: 6,
            hover: "surface-hover",
            role: "button",
            label: `Open linked item ${item.title || item.id}`,
            onPress: view.Handler(() => openMemoryItem(item.id)),
          },
          [
            badgeEl("linked " + (item.kind || "item"), "neutral"),
            ui.text(item.title || item.id, { size: 11, color: "text-interactive", grow: 1, truncate: true }),
            item.depth ? badgeEl("d" + item.depth, "subtle") : null,
          ].filter(Boolean)
        )
      );
    }
    for (const page of pages.slice(0, 6)) {
      if (!isObj(page) || !page.id) continue;
      rows.push(
        ui.row(
          {
            w: "full",
            gap: 6,
            align: "center",
            wrap: true,
            radius: 6,
            hover: "surface-hover",
            role: "button",
            label: `Open linked page ${page.title || page.id}`,
            onPress: view.Handler(() => openPage(page.id)),
          },
          [
            badgeEl("linked page", "neutral"),
            ui.text(page.title || page.slug || page.id, { size: 11, color: "text-interactive", grow: 1, truncate: true }),
            page.depth ? badgeEl("d" + page.depth, "subtle") : null,
          ].filter(Boolean)
        )
      );
    }
    return rows;
  }

  function dotEl(color: string, size = 8, help?: string): any {
    const props: any = { w: size, h: size, radius: size / 2, fill: color };
    if (help) props.help = help;
    return ui.box(props);
  }

  function card(children: any[], props?: any): any {
    return ui.col(Object.assign({ w: "full", pad: 12, gap: 8, fill: "surface-1", border: "border-weak", radius: 8 }, props || {}), children || []);
  }

  function sectionHeader(title: string, rightNodes?: any[], hintText?: string): any {
    const kids: any[] = [ui.text(title, { size: 12, weight: "semibold", color: "text-weak", noWrap: true }), ui.spacer()];
    for (const r of rightNodes || []) if (r) kids.push(r);
    const colKids: any[] = [ui.row({ w: "full", align: "center", gap: 6 }, kids)];
    if (hintText) colKids.push(ui.text(hintText, { size: 11, color: "text-weaker" }));
    return ui.col({ w: "full", gap: 2 }, colKids);
  }

  function statCard(label: string, value: any, text?: string, opts?: any): any {
    const o = opts || {};
    const n = Number(value);
    const numeric = Number.isFinite(n) ? n : 0;
    const kids: any[] = [
      ui.text(label, { size: 11, color: "text-weak", noWrap: true, truncate: true }),
      ui.metric({ value: numeric, text: text || fmtNum(numeric), size: 20, weight: "semibold", color: o.color || "text-strong", animate: false }),
    ];
    if (o.hint) kids.push(ui.text(String(o.hint), { size: 11, color: o.hintColor || "text-weaker", noWrap: true, truncate: true }));
    return ui.col({ grow: 1, minW: 0, pad: 10, gap: 3, fill: "surface-1", border: "border-weak", radius: 8 }, kids);
  }

  function statGrid(cards: any[], contentWidth: number): any {
    const cols = contentWidth >= 640 ? 4 : contentWidth >= 460 ? 3 : 2;
    const rows: any[] = [];
    for (let i = 0; i < cards.length; i += cols) {
      const rowCards: any[] = cards.slice(i, i + cols);
      for (let j = rowCards.length; j < cols; j++) rowCards.push(ui.box({ grow: 1 }));
      rows.push(ui.row({ w: "full", gap: 8, align: "stretch" }, rowCards));
    }
    return ui.col({ w: "full", gap: 8 }, rows);
  }

  function loadingState(label: string): any {
    return ui.col({ w: "full", grow: 1, minH: 0, center: true, pad: 20, gap: 8 }, [
      ui.loader({ size: 18 }),
      ui.text(label, { size: 12, color: "text-weak", textAlign: "center" }),
    ]);
  }

  function inlineLoading(text: string): any {
    return ui.row({ gap: 6, align: "center" }, [ui.loader({ size: 12 }), ui.text(text, { size: 11, color: "text-weaker" })]);
  }

  function retryKeys(keys: string[]): void {
    for (const k of keys) retryKey(k);
    changed.Fire();
    task.spawn(() => refreshBadge(true));
  }

  function errorState(view: any, message: string, keys: string[], title = "Couldn't load this view"): any {
    return ui.col({ w: "full", grow: 1, minH: 0, center: true, pad: 20, gap: 8 }, [
      ui.icon("warning", { size: 20, color: "status-warning" }),
      ui.text(title, { size: 13, weight: "medium", color: "text-strong", textAlign: "center" }),
      ui.text(message, { size: 12, color: "text-weak", textAlign: "center", maxLines: 4 }),
      ui.button({
        text: "Retry",
        icon: "refresh",
        size: "small",
        variant: "outline",
        onPress: view.Handler(() => retryKeys(keys)),
      }),
    ]);
  }

  function emptyState(view: any, icon: string, title: string, hintText?: string, actionText?: string, onPress?: () => void): any {
    const kids: any[] = [
      ui.icon(icon, { size: 22, color: "icon-weaker" }),
      ui.text(title, { size: 13, weight: "medium", color: "text-weak", textAlign: "center" }),
    ];
    if (hintText) kids.push(ui.text(hintText, { size: 12, color: "text-weaker", textAlign: "center", maxLines: 3 }));
    if (actionText && onPress) {
      kids.push(ui.button({ text: actionText, size: "small", variant: "outline", onPress: view.Handler(onPress) }));
    }
    return ui.col({ w: "full", grow: 1, minH: 0, center: true, pad: 24, gap: 8 }, kids);
  }

  function staleBanner(view: any, message: string, keys: string[]): any {
    return ui.row({ w: "full", px: 10, py: 6, gap: 8, align: "center", fill: "status-danger-bg", radius: 6 }, [
      ui.icon("warning", { size: 14, color: "status-danger-strong" }),
      ui.text(message, { size: 12, color: "status-danger-strong", grow: 1, maxLines: 2 }),
      ui.button({ text: "Retry", size: "small", variant: "ghost", onPress: view.Handler(() => retryKeys(keys)) }),
    ]);
  }

  function bannerRow(view: any, kind: string, text: string): any {
    const danger = kind === "danger";
    const fill = danger ? "status-danger-bg" : kind === "warning" ? "status-warning-bg" : kind === "success" ? "status-success-bg" : "status-info-bg";
    const icon = danger ? "warning" : kind === "warning" ? "warning" : kind === "success" ? "circle-check" : "info";
    const ink = danger ? "status-danger-strong" : "text-weak";
    return ui.row({ w: "full", px: 12, py: 6, gap: 8, align: "center", fill }, [
      ui.icon(icon, { size: 14, color: danger || kind === "warning" ? "status-warning" : kind === "success" ? "status-success" : "status-info" }),
      ui.text(text, { size: 12, color: ink, grow: 1, maxLines: 3 }),
      ui.iconButton({
        key: "banner-close",
        icon: "xmark-small",
        label: "Dismiss message",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => clearBanner()),
      }),
    ]);
  }

  function fieldEl(name: string, props: any): any {
    return ui.field(Object.assign({ editor: ed(name) }, props || {}));
  }

  /** Only http(s) links are allowed to leave the app from rendered Markdown. */
  function openMarkdownLink(href: any): void {
    const s = String(href || "").trim();
    if (/^https?:\/\//i.test(s)) {
      try {
        System.OpenExternal(s);
      } catch (err) {
        /* ignore */
      }
    }
    // Everything else (javascript:, data:, file:, relative) is intentionally not opened.
  }

  function markdownEl(view: any, source: any, props?: any): any {
    return ui.markdown(
      Object.assign(
        {
          source: String(source === null || source === undefined ? "" : source),
          size: 13,
          onLink: view.Handler((ev: any) => openMarkdownLink(ev && ev.href)),
        },
        props || {}
      )
    );
  }

  function metaBadgeRow(pairs: any[]): any {
    const kids: any[] = [];
    for (const p of pairs) if (p) kids.push(p);
    return ui.row({ w: "full", gap: 5, align: "center", wrap: true }, kids);
  }

  // -------------------------------------------------------------------------
  // Review / notification actions (all through RPC; no silent auto-approval)
  // -------------------------------------------------------------------------

  async function markRelatedNotificationsRead(kind: string, id: string, responseJson: any): Promise<void> {
    try {
      const lr = await rpc("notifications.list", { limit: 100 }, { timeout: 20 });
      if (!lr.ok || !lr.json) return;
      const n = normNotifications(lr.json);
      const pending = n.pendingReviewCount;
      const targets = n.items.filter((item: any) => {
        if (item.read || item.dismissedAt) return false;
        const dl = isObj(item.deepLink) ? item.deepLink : {};
        const pl = isObj(item.payload) ? item.payload : {};
        const payloadItemIds = asArray(pick(pl, ["itemIds", "item_ids", "ids"])).map(String);
        const direct =
          String(pick(dl, ["id", "itemId", "item_id", "episodeId", "episode_id"]) || "") === id ||
          String(pick(pl, ["itemId", "item_id", "episodeId", "episode_id", "id"]) || "") === id ||
          payloadItemIds.indexOf(id) >= 0;
        if (direct) return true;
        const reviewRelated =
          item.kind === "review_pending" ||
          item.kind === "handoff_proposed" ||
          item.kind === "dream_completed" ||
          String(pick(dl, ["view", "tab"]) || "") === "review";
        return pending === 0 && reviewRelated;
      });
      for (const t of targets) {
        await rpc("notifications.markRead", { id: t.id }, { timeout: 20 });
      }
      invalidatePrefix("notifications.list");
      if (!targets.length && pending !== null) {
        applyCountsToBadge(n);
        publishBadge(false);
      }
    } catch (err) {
      /* notification bookkeeping must never fail the reviewed action */
    }
  }

  async function afterReviewDecision(kind: string, id: string, responseJson: any): Promise<void> {
    const key = `${kind}:${id}`;
    if (reviewEditKey === key) reviewEditKey = "";
    delete reviewExpanded[key];
    invalidateAll();
    changed.Fire();
    await markRelatedNotificationsRead(kind, id, responseJson);
    invalidatePrefix("notifications.list");
    invalidatePrefix("review.list");
    invalidatePrefix("overview");
    changed.Fire();
    await refreshBadge(true);
  }

  async function approvePending(kind: string, id: string, title: string, scope?: string, opts?: { councilNote?: boolean }): Promise<void> {
    const councilNote = !!(opts && opts.councilNote);
    const noun = councilNote ? "Council review note" : kind === "item" ? "memory item" : kind === "episode" ? "handoff proposal" : "page draft";
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: councilNote ? "Save Council review note to memory?" : `Approve ${noun}?`,
        body: `${title}${scope ? ` · ${scope}` : ""}\n\n${councilNote ? "Saving this note publishes the Council review summary as active work memory. It does NOT approve the draft that was reviewed or mark anything verified. This owner decision is recorded in the audit log." : kind === "page" ? "Approving publishes this draft: a new page becomes live, or an existing live page is swapped to the approved content. This owner decision is recorded in the audit log." : "Approving makes it active and searchable. This owner decision is recorded in the audit log."}`,
        confirmLabel: councilNote ? "Save note" : "Approve",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(councilNote ? "Saving note" : "Approving", async () => {
      const res = await rpc("review.approve", { kind, id });
      assertOk(res);
      await afterReviewDecision(kind, id, res.json);
      setNotice(councilNote ? "Council review note saved to memory" : kind === "item" ? "Memory item approved" : kind === "episode" ? "Handoff proposal approved" : "Page draft approved and published");
    });
  }

  async function resolveCouncilSummaryDecisionFlow(noteItem: any, decision: "approve" | "reject"): Promise<void> {
    const approve = decision === "approve";
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: approve ? "Approve draft + save Council summary?" : "Reject draft + discard Council summary?",
        body: `${noteItem.title}\n\n${
          approve
            ? "This is one decision: the reviewed draft is approved (active and searchable) AND this Council summary is saved to memory as unverified Council synthesis."
            : "This is one decision: the reviewed draft is rejected (retracted) AND this Council summary is discarded without saving it."
        } Both actions are recorded in the audit log.`,
        confirmLabel: approve ? "Approve draft + save" : "Reject draft + discard",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(approve ? "Approving draft and saving summary" : "Rejecting draft and discarding summary", async () => {
      const res = await rpc("review.resolveCouncilSummary", { id: noteItem.id, decision }, { timeout: 30 });
      assertOk(res);
      const key = `item:${noteItem.id}`;
      if (reviewEditKey === key) reviewEditKey = "";
      delete reviewExpanded[key];
      invalidateAll();
      changed.Fire();
      await markRelatedNotificationsRead("item", noteItem.id, res.json);
      invalidatePrefix("notifications.list");
      invalidatePrefix("review.list");
      invalidatePrefix("overview");
      changed.Fire();
      await refreshBadge(true);
      setNotice(approve ? "Reviewed draft approved and Council summary saved to memory" : "Reviewed draft rejected and Council summary discarded");
    });
  }

  async function rejectPending(kind: string, id: string, title: string, scope?: string, opts?: { councilNote?: boolean }): Promise<void> {
    const councilNote = !!(opts && opts.councilNote);
    const noun = councilNote ? "Council review note" : kind === "item" ? "memory candidate" : kind === "episode" ? "handoff proposal" : "page draft";
    let reasonRes: any = null;
    try {
      reasonRes = await Dialog.PromptAsync({
        title: councilNote ? "Discard Council review note?" : `Reject ${noun}`,
        body: `${title}${scope ? ` · ${scope}` : ""}\n\n${councilNote ? "Discarding this note removes the Council review summary from the queue without saving it; the draft that was reviewed is unchanged. Optional reason (leave blank to discard without one)." : "Optional reason (leave blank to reject without one)."}`,
        placeholder: "Reason (optional)",
        confirmLabel: councilNote ? "Discard note" : "Reject",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (reasonRes === null || reasonRes === undefined) return;
    const reason = String(reasonRes).trim();
    await runAction(councilNote ? "Discarding note" : "Rejecting", async () => {
      const input: any = { kind, id };
      if (reason) input.reason = reason;
      const res = await rpc("review.reject", input);
      assertOk(res);
      await afterReviewDecision(kind, id, res.json);
      setNotice(councilNote ? "Council review note discarded" : kind === "item" ? "Candidate rejected" : kind === "episode" ? "Handoff proposal rejected" : "Page draft rejected (live page untouched)");
    });
  }

  function startReviewEdit(kind: string, id: string, entry: any): void {
    reviewEditKey = `${kind}:${id}`;
    setEditorText("review.edit.title", entry.title || "");
    setEditorText("review.edit.body", kind === "item" ? entry.body || entry.summary || "" : entry.summary || entry.body || "");
    setEditorText("review.edit.reason", "");
    changed.Fire();
  }

  async function saveReviewEdit(kind: string, id: string): Promise<void> {
    const title = editorText("review.edit.title").trim();
    const body = editorText("review.edit.body");
    const reason = editorText("review.edit.reason").trim();
    if (!title) {
      setError("Title is required.");
      return;
    }
    await runAction("Saving draft", async () => {
      const input: any = { kind, id, title, body };
      if (reason) input.reason = reason;
      const res = await rpc("review.revise", input);
      assertOk(res);
      reviewEditKey = "";
      invalidatePrefix("review.list");
      invalidatePrefix(`review.show:${kind}:${id}`);
      changed.Fire();
      setNotice("Draft updated");
    });
  }

  // -------------------------------------------------------------------------
  // Notification actions and deep links
  // -------------------------------------------------------------------------

  function markNotificationRead(n: any): void {
    if (!n || n.read) return;
    task.spawn(async () => {
      try {
        const res = await rpc("notifications.markRead", { id: n.id }, { timeout: 20 });
        if (!res.ok) {
          setError(okError(res));
          return;
        }
        applyCountsFromResponse(res.json);
        invalidatePrefix("notifications.list");
        invalidatePrefix("overview");
        changed.Fire();
        await refreshBadge(true);
      } catch (err) {
        setError(errText(err));
      }
    });
  }

  async function markAllReadFlow(): Promise<void> {
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Mark all notifications read?",
        body: "This clears the unread dot. Notifications stay in the list until dismissed.",
        confirmLabel: "Mark all read",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Marking all read", async () => {
      const res = await rpc("notifications.markAllRead", {});
      assertOk(res);
      applyCountsFromResponse(res.json);
      invalidatePrefix("notifications.list");
      invalidatePrefix("overview");
      changed.Fire();
      await refreshBadge(true);
      setNotice("All notifications marked read");
    });
  }

  async function dismissNotificationFlow(n: any): Promise<void> {
    await runAction("Dismissing notification", async () => {
      const res = await rpc("notifications.dismiss", { id: n.id }, { timeout: 20 });
      assertOk(res);
      applyCountsFromResponse(res.json);
      invalidatePrefix("notifications.list");
      invalidatePrefix("overview");
      changed.Fire();
      await refreshBadge(true);
    });
  }

  function routeNotification(n: any): void {
    const dl = isObj(n.deepLink) ? n.deepLink : {};
    const view = String(pick(dl, ["view", "tab", "target"]) || "").toLowerCase();
    const dlKind = String(pick(dl, ["kind", "entity"]) || "").toLowerCase();
    const idRaw = pick(dl, ["id", "itemId", "item_id", "episodeId", "episode_id", "pageId", "page_id", "sourceId", "source_id", "runId", "run_id"]);
    const id = idRaw === undefined ? "" : String(idRaw);
    if (view === "review") {
      if (id) {
        if (dlKind === "episode" || pick(dl, ["episodeId", "episode_id"])) reviewExpanded[`episode:${id}`] = true;
        else if (dlKind !== "dream" && dlKind !== "run") reviewExpanded[`item:${id}`] = true;
      }
      goTab("review");
      return;
    }
    if (view === "memory") {
      if (id) openMemoryItem(id);
      else goTab("memory");
      return;
    }
    if (view === "pages") {
      if (id) openPage(id);
      else goTab("pages");
      return;
    }
    if (view === "sources") {
      if (id) openSource(id);
      else goTab("sources");
      return;
    }
    if (view === "episodes") {
      if (id) openEpisode(id);
      else goTab("episodes");
      return;
    }
    if (view === "dreams") {
      goTab("dreams");
      return;
    }
    if (view === "council") {
      const parentRunId = pick(dl, ["runId", "run_id"]);
      if (parentRunId) councilSelectedId = String(parentRunId);
      const dlRevisionId = pick(dl, ["revisionId", "revision_id"]);
      if (dlRevisionId) revisionExpanded[String(dlRevisionId)] = true;
      councilFilter = "";
      goTab("council");
      return;
    }
    if (view === "ontology") {
      const src = pick(dl, ["source", "sourceSlug"]);
      if (src) ontologySource = String(src);
      ontologySub = "drafts";
      goTab("ontology");
      return;
    }
    if (view === "notifications") {
      goTab("notifications");
      return;
    }
    if (view === "graph" || view === "audit" || view === "grants") {
      goTab(view);
      return;
    }
    if (view === "sessions" || view === "telemetry") {
      goTab("sessions");
      return;
    }
    // No explicit view: infer from notification kind.
    if (n.kind === "review_pending" || n.kind === "handoff_proposed" || n.kind === "dream_completed") {
      if (id && dlKind === "episode") reviewExpanded[`episode:${id}`] = true;
      else if (id && dlKind === "item") reviewExpanded[`item:${id}`] = true;
      goTab("review");
      return;
    }
    if (n.kind === "dream_error") {
      goTab("dreams");
      return;
    }
    if (n.kind === "council_review") {
      const councilRunId = pick(dl, ["runId", "run_id"]);
      if (councilRunId) councilSelectedId = String(councilRunId);
      goTab("council");
      return;
    }
    if (n.sessionId) {
      openSessionInMain(n.sessionId, n.directory);
      return;
    }
    goTab("notifications");
  }

  function openNotification(n: any): void {
    if (!n) return;
    if (!n.read) markNotificationRead(n);
    routeNotification(n);
  }

  // -------------------------------------------------------------------------
  // Telemetry sync
  // -------------------------------------------------------------------------

  async function syncTelemetryFlow(): Promise<void> {
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Sync session telemetry?",
        body: `Reads OpenCode's local session database in read-only mode and refreshes the analytics snapshot (currently filtered to the last ${telDays} days).`,
        confirmLabel: "Sync now",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Syncing telemetry", async () => {
      const res = await rpc("telemetry.sync", { days: telDays, force: true }, { timeout: 240 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const s = isObj(j.summary) ? j.summary : j;
      const bits: string[] = [];
      const sessions = Number(pick(s, ["sessions", "sessionsSynced", "syncedSessions", "totalSessions"]) ?? NaN);
      if (Number.isFinite(sessions)) bits.push(plural(sessions, "session"));
      invalidateAll();
      changed.Fire();
      setNotice("Telemetry synced" + (bits.length ? ` (${bits.join(", ")})` : ""));
    });
  }

  // -------------------------------------------------------------------------
  // Dreams actions and settings form sync
  // -------------------------------------------------------------------------

  function syncDreamForm(st: any, force = false): boolean {
    if (!st || !st.config) return false;
    const c = st.config;
    const sig = [c.enabled, c.idleMs, c.model, c.concurrency, c.retentionDays, c.agent, c.timeoutMs, c.pollMs].join("|");
    if (!force && sig === dreamsFormSig) return false;
    if (dreamsDirty && !force) return false;
    dreamsFormSig = sig;
    dreamsDraft.idleMinutes = clampInt(Math.round(Number(c.idleMs || 600000) / 60000), 1, 120, 10);
    dreamsDraft.model = c.model || "";
    dreamsDraft.retentionDays = clampInt(c.retentionDays || 90, 1, 3650, 90);
    dreamsDraft.concurrency = 1;
    setEditorText("dreams.model", dreamsDraft.model);
    return true;
  }

  function loadDreamsStatus(): Promise<any> {
    return rpcData("dreams.status", {}).then((raw: any) => {
      const st = normDreamStatus(raw);
      syncDreamForm(st, false);
      return st;
    });
  }

  async function toggleDreamsEnabled(next: boolean, status: any): Promise<void> {
    if (next) {
      const cfg = status && status.config ? status.config : {};
      const idleMin = clampInt(Math.round(Number(cfg.idleMs || 600000) / 60000), 1, 120, 10);
      let ok = false;
      try {
        ok = await Dialog.ConfirmAsync({
          title: "Enable automatic dreams?",
          body: `Idle eligible sessions will queue a dream after ${idleMin} minute${idleMin === 1 ? "" : "s"} using ${cfg.model || "the configured dream model"}. Dreams consume model allowance, and candidates still wait for your approval.`,
          confirmLabel: "Enable dreams",
          cancelLabel: "Cancel",
        });
      } catch (err) {
        setError(errText(err));
        return;
      }
      if (!ok) return;
    }
    await runAction(next ? "Enabling dreams" : "Disabling dreams", async () => {
      const res = await rpc("dreams.config", { enabled: next });
      assertOk(res);
      dreamsFormSig = "";
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      changed.Fire();
      await refreshBadge(true);
      setNotice(next ? "Dreams enabled" : "Dreams disabled");
    });
  }

  async function saveDreamSettings(): Promise<void> {
    const model = editorText("dreams.model").trim();
    const idleMinutes = clampInt(dreamsDraft.idleMinutes, 1, 120, 10);
    const retentionDays = clampInt(dreamsDraft.retentionDays, 1, 3650, 90);
    if (!model) {
      setError("Model is required, for example opencode-go/deepseek-v4.1-flash#low.");
      return;
    }
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save dream settings?",
        body: `Model: ${model}\nIdle delay: ${idleMinutes} min\nNotification retention: ${retentionDays} days\n\nStored on the server via RPC. Environment overrides may still take precedence.`,
        confirmLabel: "Save settings",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving dream settings", async () => {
      const res = await rpc("dreams.config", { idleMs: idleMinutes * 60000, model, retentionDays });
      assertOk(res);
      let extra = "";
      if (isObj(res.json)) {
        const eo = asArray(pick(res.json, ["envOverrides", "env_overrides"]))
          .map(String)
          .filter(Boolean);
        if (eo.length) extra = ` (environment override active: ${eo.join(", ")})`;
      }
      dreamsDirty = false;
      dreamsFormSig = "";
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      changed.Fire();
      setNotice("Dream settings saved" + extra);
    });
  }

  function resetDreamForm(status: any): void {
    dreamsDirty = false;
    dreamsFormSig = "";
    if (status) syncDreamForm(status, true);
    changed.Fire();
  }

  function syncModelsForm(status: any, force = false): boolean {
    if (!isObj(status) || !isObj(status.embeddings) || !isObj(status.decisions)) return false;
    const e = status.embeddings;
    const d = status.decisions;
    const sig = [e.provider, e.model, e.customUrl, e.customModel, e.customApiKeyEnv, d.provider, d.model].join("|");
    if (!force && sig === modelsFormSig) return false;
    if (modelsDirty && !force) return false;
    modelsFormSig = sig;
    modelsDraft.embeddingsProvider = e.provider === "custom" ? "custom" : e.provider === "local" ? "local" : "opencode-go";
    modelsDraft.decisionsProvider = d.provider === "local" ? "local" : "opencode-go";
    setEditorText("models.embeddingsModel", String(e.model || ""));
    setEditorText("models.embeddingsCustomUrl", String(e.customUrl || ""));
    setEditorText("models.embeddingsCustomApiKeyEnv", String(e.customApiKeyEnv || "BRAIN_EMBEDDINGS_API_KEY"));
    setEditorText("models.decisionsModel", String(d.model || ""));
    return true;
  }

  function loadModelsStatus(): Promise<any> {
    return rpcData("models.status", {}).then((raw: any) => {
      syncModelsForm(raw, false);
      return raw;
    });
  }

  function resetModelsForm(): void {
    modelsDirty = false;
    modelsFormSig = "";
    const me = cache["models.status"];
    if (me && me.data) syncModelsForm(me.data, true);
    changed.Fire();
  }

  async function testModelRole(role: string): Promise<void> {
    const isEmbeddings = role === "embeddings";
    const provider = isEmbeddings ? modelsDraft.embeddingsProvider : modelsDraft.decisionsProvider;
    const model = editorText(isEmbeddings ? "models.embeddingsModel" : "models.decisionsModel").trim();
    await runAction(isEmbeddings ? "Testing embeddings provider" : "Testing decisions provider", async () => {
      const params: any = { role, provider, model: model || undefined };
      if (isEmbeddings && modelsDraft.embeddingsProvider === "custom") {
        params.customUrl = editorText("models.embeddingsCustomUrl").trim();
        params.customModel = model;
        const envName = editorText("models.embeddingsCustomApiKeyEnv").trim();
        if (envName) params.customApiKeyEnv = envName;
      }
      const res = await rpc("models.test", params, { timeout: 30 });
      const j = isObj(res.json) ? res.json : {};
      if (!res.ok || j.ok !== true) {
        throw new Error(String(j.error || okError(res)));
      }
      if (isEmbeddings) {
        setNotice(`Embeddings OK: ${j.provider}/${j.model} (${j.dim} dims, ${j.latencyMs}ms)`);
      } else {
        const ans = isObj(j.answers) ? JSON.stringify(j.answers) : "{}";
        setNotice(`Decisions OK: ${j.provider}/${j.model} ${ans} (${j.latencyMs}ms)`);
      }
    });
  }

  async function reembedModelsEmbeddingsFlow(silentStart = false): Promise<void> {
    let ok = silentStart;
    if (!silentStart) {
      try {
        ok = await Dialog.ConfirmAsync({
          title: "Re-embed all vectors?",
          body: "Clears and re-embeds all memory chunks and ontology search documents with the active embeddings provider. Semantic search falls back to lexical results until this finishes.",
          confirmLabel: "Re-embed vectors",
          cancelLabel: "Cancel",
        });
      } catch (err) {
        setError(errText(err));
        return;
      }
    }
    if (!ok) return;
    await runAction("Re-embedding vectors", async () => {
      const res = await rpc("models.reembedEmbeddings", { confirm: true }, { timeout: 330 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      if (j.ok === false) throw new Error(String(j.error || "Re-embed incomplete"));
      modelsDirty = false;
      modelsFormSig = "";
      invalidatePrefix("models.");
      changed.Fire();
      setNotice(`Re-embedded ${fmtNum(Number(j.chunks && j.chunks.embedded) || 0)} chunk(s) and ${fmtNum(Number(j.ontology && j.ontology.embedded) || 0)} ontology doc(s)`);
    });
  }

  async function saveModelsSettings(): Promise<void> {
    const embeddingsProvider = modelsDraft.embeddingsProvider === "custom" ? "custom" : modelsDraft.embeddingsProvider === "local" ? "local" : "opencode-go";
    const decisionsProvider = modelsDraft.decisionsProvider === "local" ? "local" : "opencode-go";
    const embeddingsModel = editorText("models.embeddingsModel").trim();
    const decisionsModel = editorText("models.decisionsModel").trim();
    if (!embeddingsModel || !decisionsModel) {
      setError("Embeddings model and decisions model are required.");
      return;
    }
    const customUrl = editorText("models.embeddingsCustomUrl").trim();
    const customApiKeyEnv = editorText("models.embeddingsCustomApiKeyEnv").trim() || "BRAIN_EMBEDDINGS_API_KEY";
    if (embeddingsProvider === "custom") {
      if (!customUrl) {
        setError("Custom embeddings require an OpenAI-compatible endpoint URL.");
        return;
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(customApiKeyEnv)) {
        setError("Custom embeddings API key env var must be a valid environment variable name.");
        return;
      }
    }
    let reembedNeeded = false;
    let savedExtra = "";
    const ok = await runAction("Saving model settings", async () => {
      const payload: any = { embeddingsProvider, embeddingsModel, decisionsProvider, decisionsModel };
      if (embeddingsProvider === "custom") {
        payload.embeddingsCustomUrl = customUrl;
        payload.embeddingsCustomApiKeyEnv = customApiKeyEnv;
      }
      const res = await rpc("models.config", payload, { timeout: 30 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      reembedNeeded = j.reembedRequired === true || j.embeddingsChanged === true;
      if (Array.isArray(j.envOverrides) && j.envOverrides.length) {
        savedExtra = ` (environment override active: ${j.envOverrides.join(", ")})`;
      }
      modelsDirty = false;
      modelsFormSig = "";
      invalidatePrefix("models.");
      invalidatePrefix("overview");
      changed.Fire();
      setNotice(reembedNeeded ? "Model settings saved. Re-embedding vectors now..." : "Model settings saved" + savedExtra);
    });
    if (ok && reembedNeeded) {
      await reembedModelsEmbeddingsFlow(true);
    } else if (ok && savedExtra) {
      setNotice("Model settings saved" + savedExtra);
    }
  }

  async function runDreamNowFlow(): Promise<void> {
    let routed: any = null;
    try {
      routed = Sessions.Routed();
    } catch (err) {
      routed = null;
    }
    const initial = routed && routed.id ? routed.id : "";
    let sidRes: any = null;
    try {
      sidRes = await Dialog.PromptAsync({
        title: "Run a dream now",
        body: "Optional session id. Leave blank to dispatch the next due queued dream.",
        initial,
        placeholder: "ses_… (optional)",
        confirmLabel: "Continue",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (sidRes === null || sidRes === undefined) return;
    const sid = String(sidRes).trim();
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Start a dream now?",
        body: sid
          ? `Run a dream for session ${sid}. This invokes the dreamer model and may consume model allowance; candidates still need review.`
          : "Dispatch the next due queued dream now. This invokes the dreamer model and may consume model allowance; candidates still need review.",
        confirmLabel: "Run dream",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Starting dream", async () => {
      const input: any = {};
      if (sid) input.sessionId = sid;
      const res = await rpc("dreams.runNow", input, { timeout: 300 });
      assertOk(res);
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      changed.Fire();
      setNotice("Dream run requested");
      task.spawn(() => refreshBadge(true));
    });
  }

  async function queueDreamFlow(): Promise<void> {
    let routed: any = null;
    try {
      routed = Sessions.Routed();
    } catch (err) {
      routed = null;
    }
    const initial = routed && routed.id ? routed.id : "";
    let sidRes: any = null;
    try {
      sidRes = await Dialog.PromptAsync({
        title: "Queue a dream",
        body: "Session id to schedule for its next idle window using the configured idle delay.",
        initial,
        placeholder: "ses_…",
        confirmLabel: "Queue",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (sidRes === null || sidRes === undefined) return;
    const sid = String(sidRes).trim();
    if (!sid) {
      setError("A session id is required to queue a dream.");
      return;
    }
    await runAction("Queueing dream", async () => {
      const res = await rpc("dreams.queue", { sessionId: sid });
      assertOk(res);
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      changed.Fire();
      setNotice("Dream queued");
      task.spawn(() => refreshBadge(true));
    });
  }

  async function cancelDreamRun(run: any): Promise<void> {
    const label = run.title || idShort(run.sessionId) || idShort(run.id);
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Cancel dream run?",
        body: `Cancel the ${run.status || "active"} dream for ${label}?`,
        confirmLabel: "Cancel run",
        cancelLabel: "Keep run",
        destructive: true,
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Cancelling dream", async () => {
      const res = await rpc("dreams.cancel", { id: run.id });
      assertOk(res);
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      changed.Fire();
      setNotice("Dream cancelled");
      task.spawn(() => refreshBadge(true));
    });
  }

  async function runQueuedDreamNow(run: any): Promise<void> {
    const label = run.title || idShort(run.sessionId) || idShort(run.id);
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Run queued dream now?",
        body: `Start the queued dream for ${label} immediately? It may consume model allowance; candidates still need review.`,
        confirmLabel: "Run now",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Starting queued dream", async () => {
      const res = await rpc("dreams.runNow", { id: run.id }, { timeout: 300 });
      assertOk(res);
      invalidatePrefix("dreams.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      changed.Fire();
      setNotice("Dream run requested");
      task.spawn(() => refreshBadge(true));
    });
  }

  // -------------------------------------------------------------------------
  // Grants actions
  // -------------------------------------------------------------------------

  function grantBaseDraft(agent: string, scope: string): any {
    const data = cache["grants.list"] && cache["grants.list"].data;
    const g = data && Array.isArray(data.grants) ? data.grants.find((x: any) => x.agent === agent && x.scope === scope) : null;
    if (g) return { read: !!g.canRead, write: !!g.canWrite, requireReview: !!g.requireReview, maxSensitivity: clampInt(g.maxSensitivity || 4, 1, 4, 4) };
    return { read: true, write: false, requireReview: false, maxSensitivity: 2 };
  }

  function currentGrantDraft(agent: string, scope: string): any {
    if (grantDraftFor === `${agent}|${scope}`) return grantDraft;
    return grantBaseDraft(agent, scope);
  }

  function updateGrantDraft(agent: string, scope: string, patch: any): void {
    const next = Object.assign({}, currentGrantDraft(agent, scope), patch);
    if (patch.write === true && patch.read === undefined) next.read = true;
    if (patch.read === false && next.write === true) next.write = false;
    next.maxSensitivity = clampInt(next.maxSensitivity, 1, 4, 2);
    grantDraft = next;
    grantDraftFor = `${agent}|${scope}`;
    changed.Fire();
  }

  async function saveGrantFlow(agent: string, scope: string, draft: any): Promise<void> {
    if (!agent || !scope) {
      setError("Select an agent and a scope first.");
      return;
    }
    if (!draft.read && !draft.write && !draft.requireReview) {
      setError("A grant needs at least one of read, write, or require review. Use Revoke to remove access.");
      return;
    }
    const desc = [draft.read ? "read" : "", draft.write ? "write" : "", draft.requireReview ? "require review" : "", `max sensitivity ${draft.maxSensitivity}`]
      .filter(Boolean)
      .join(", ");
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save access grant?",
        body: `${agent} → ${scope}: ${desc}. This changes what the agent can read or write.`,
        confirmLabel: "Save grant",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving grant", async () => {
      const res = await rpc("grants.grant", {
        agent,
        scope,
        read: !!draft.read,
        write: !!draft.write,
        requireReview: !!draft.requireReview,
        maxSensitivity: clampInt(draft.maxSensitivity, 1, 4, 2),
      });
      assertOk(res);
      grantDraftFor = "";
      invalidatePrefix("grants.");
      invalidatePrefix("audit.");
      changed.Fire();
      setNotice(`Grant saved for ${agent} → ${scope}`);
    });
  }

  async function revokeGrantFlow(agent: string, scope: string): Promise<void> {
    if (!agent || !scope) {
      setError("Select an agent and a scope first.");
      return;
    }
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Revoke access?",
        body: `${agent} will lose all access to ${scope}.`,
        confirmLabel: "Revoke",
        cancelLabel: "Cancel",
        destructive: true,
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Revoking grant", async () => {
      const res = await rpc("grants.revoke", { agent, scope });
      assertOk(res);
      grantDraftFor = "";
      invalidatePrefix("grants.");
      invalidatePrefix("audit.");
      changed.Fire();
      setNotice(`Grant revoked for ${agent} → ${scope}`);
    });
  }

  // -------------------------------------------------------------------------
  // Audit filters
  // -------------------------------------------------------------------------

  function applyAuditFilters(): void {
    auditAgent = editorText("audit.agent").trim();
    auditAction = editorText("audit.action").trim();
    changed.Fire();
  }

  function clearAuditFilters(): void {
    auditAgent = "";
    auditAction = "";
    setEditorText("audit.agent", "");
    setEditorText("audit.action", "");
    auditSelected = null;
    changed.Fire();
  }

  // -------------------------------------------------------------------------
  // Overview view
  // -------------------------------------------------------------------------

  function statusLabel(s: any): string {
    return String(s || "unknown").replace(/_/g, " ");
  }

  function copyText(text: any): void {
    const s = String(text === null || text === undefined ? "" : text);
    if (!s) return;
    try {
      System.CopyText(s);
      setNotice("Copied to clipboard");
    } catch (err) {
      setError("Could not copy to clipboard.");
    }
  }

  function renderOverview(view: any, L: any): any {
    const oe = ensure("overview", () => rpcData("overview", {}));
    const dse = ensure("dreams.status", loadDreamsStatus);
    if (!oe.data && oe.error) return errorState(view, oe.error, ["overview"], "Couldn't load overview");
    if (!oe.data) return loadingState("Loading overview…");

    const o = isObj(oe.data) ? (isObj((oe.data as any).data) ? (oe.data as any).data : oe.data) : {};
    const statsRaw = isObj(o.stats) ? o.stats : (isObj(o.counts) ? o.counts : o);
    const items = num(statsRaw, ["items", "totalItems", "total_items", "item_count"], 0);
    const active = num(statsRaw, ["active", "activeItems", "active_items", "active_count"], items);
    const pendingItems = num(statsRaw, ["pending_review", "pendingReview", "pendingItems", "pending_items"], 0);
    const pendingEpisodes = num(statsRaw, ["pending_episodes", "pendingEpisodes", "pendingHandoffs", "pending_handoffs"], 0);
    const pagesN = num(statsRaw, ["pages", "page_count"], 0);
    const pagesVerified = num(statsRaw, ["verified_pages", "verifiedPages"], 0);
    const sourcesN = num(statsRaw, ["sources", "source_count"], 0);
    const episodesN = num(statsRaw, ["episodes", "episode_count"], 0);
    const edgesN = num(statsRaw, ["edges", "edge_count"], 0);
    const embedded = num(statsRaw, ["embedded_chunks", "embeddedChunks", "embeddings"], 0);
    const chunks = num(statsRaw, ["chunks", "chunk_count"], 0);
    const verifiedItems = num(statsRaw, ["verified_items", "verifiedItems"], 0);
    const pendingFromStats = pendingItems + pendingEpisodes;
    const pendingTotal = Math.max(badge.pending, pendingFromStats);

    const kids: any[] = [];
    if (oe.error) kids.push(staleBanner(view, oe.error, ["overview"]));
    if (oe.loading) kids.push(inlineLoading("Refreshing overview…"));

    kids.push(
      statGrid(
        [
          statCard("Active items", active, fmtNum(active), { hint: `${fmtNum(items)} total · ${fmtNum(pendingItems)} pending` }),
          statCard("Pending review", pendingTotal, fmtNum(pendingTotal), {
            color: pendingTotal > 0 ? "status-warning" : "text-strong",
            hint: `${fmtNum(pendingItems)} items · ${fmtNum(pendingEpisodes)} handoffs`,
          }),
          statCard("Pages", pagesN, fmtNum(pagesN), { hint: pagesVerified ? `${fmtNum(pagesVerified)} verified` : "compiled wiki" }),
          statCard("Sources", sourcesN, fmtNum(sourcesN), { hint: "raw evidence" }),
          statCard("Episodes", episodesN, fmtNum(episodesN), { hint: "handoffs and sessions" }),
          statCard("Edges", edgesN, fmtNum(edgesN), { hint: "active graph links" }),
          statCard("Embeddings", embedded, fmtNum(embedded), { hint: chunks ? `of ${fmtNum(chunks)} chunks` : "vector chunks" }),
          statCard("Verified", verifiedItems + pagesVerified, fmtNum(verifiedItems + pagesVerified), {
            hint: `${fmtNum(verifiedItems)} items · ${fmtNum(pagesVerified)} pages`,
          }),
        ],
        L.contentW
      )
    );

    // Needs attention
    const attentionKids: any[] = [sectionHeader("Needs attention")];
    attentionKids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.row({ gap: 8, align: "center", grow: 1, minW: 160 }, [
          dotEl(badge.unread > 0 ? "status-info" : "status-success", 8),
          ui.col({ gap: 1, grow: 1, minW: 0 }, [
            ui.text(badge.unread > 0 ? plural(badge.unread, "unread notification") : "No unread notifications", {
              size: 13,
              weight: "medium",
              color: "text-strong",
            }),
            ui.text(
              pendingTotal > 0
                ? `${plural(pendingTotal, "pending item")} awaiting owner review${badge.councilPending > 0 ? ` (${plural(badge.councilPending, "Council synthesis note")})` : ""}`
                : "Review queue is clear",
              { size: 11, color: "text-weaker" },
            ),
          ]),
        ]),
        ui.button({
          text: pendingTotal > 0 ? `Review (${fmtNum(pendingTotal)})` : "Open review",
          icon: "review",
          variant: pendingTotal > 0 ? "primary" : "outline",
          size: "small",
          onPress: view.Handler(() => goTab("review")),
        }),
        ...(badge.councilPending > 0
          ? [
              ui.button({
                text: `Council notes (${fmtNum(badge.councilPending)})`,
                icon: "shield",
                variant: "outline",
                size: "small",
                onPress: view.Handler(() => {
                  reviewSource = "council";
                  reviewFocus = null;
                  reviewSort = "newest";
                  goTab("review");
                }),
              }),
            ]
          : []),
        ui.button({
          text: badge.unread > 0 ? `Notifications (${fmtNum(badge.unread)})` : "Notifications",
          icon: "notifications",
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => goTab("notifications")),
        }),
      ])
    );
    kids.push(card(attentionKids));

    // Dreams status
    const dreamKids: any[] = [
      sectionHeader("Dreams", [
        ui.button({ text: "Open dreams", icon: "bolt", size: "small", variant: "ghost", onPress: view.Handler(() => goTab("dreams")) }),
      ]),
    ];
    if (dse.data) {
      const ds = dse.data;
      const cfg = ds.config;
      const q = ds.queue;
      dreamKids.push(
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          badgeEl(cfg.enabled ? "enabled" : "disabled", cfg.enabled ? "success" : "neutral"),
          badgeEl(`${fmtNum(q.queued)} queued`, q.queued > 0 ? "accent" : "subtle"),
          badgeEl(`${fmtNum(q.running)} running`, q.running > 0 ? "accent" : "subtle"),
          q.nextScheduledAt ? ui.text(`Next scheduled: ${fmtDateTime(q.nextScheduledAt)}`, { size: 11, color: "text-weak" }) : null,
        ].filter(Boolean)),
        ui.text(
          cfg.model
            ? `Model ${cfg.model} · idle ${clampInt(Math.round(cfg.idleMs / 60000), 1, 1440, 10)} min`
            : "No dream model configured yet.",
          { size: 11, color: "text-weaker", truncate: true, noWrap: true }
        )
      );
      if (q.lastRun) {
        const lr = q.lastRun;
        dreamKids.push(
          ui.text(`Last run: ${statusLabel(lr.status)} · ${fmtRel(lr.finishedAt || lr.updatedAt || lr.scheduledAt)}${lr.candidateCount ? ` · ${plural(lr.candidateCount, "candidate")}` : ""}`, {
            size: 11,
            color: "text-weaker",
            truncate: true,
            noWrap: true,
          })
        );
      }
      if (dse.error) dreamKids.push(ui.text(`Refresh failed: ${dse.error}`, { size: 11, color: "status-danger-strong" }));
    } else if (dse.error) {
      dreamKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(`Dream status unavailable: ${dse.error}`, { size: 12, color: "text-weak", grow: 1, maxLines: 2 }),
          ui.button({ text: "Retry", size: "small", variant: "outline", onPress: view.Handler(() => retryKeys(["dreams.status"])) }),
        ])
      );
    } else {
      dreamKids.push(inlineLoading("Loading dream status…"));
    }
    kids.push(card(dreamKids));

    // Scope distribution
    const scopeRaw = listFrom(o, ["scopeCounts", "scope_counts", "scopes"]);
    const scopeRows = scopeRaw
      .map((s: any) => ({
        slug: str(s, ["slug", "scope", "name"]),
        items: num(s, ["items", "count", "item_count", "active"], 0),
      }))
      .filter((s: any) => s.slug);
    const maxScope = Math.max(1, ...scopeRows.map((s: any) => s.items));
    const scopeKids: any[] = [sectionHeader("Scope distribution")];
    if (!scopeRows.length) {
      scopeKids.push(ui.text("No per-scope counts reported.", { size: 12, color: "text-weaker" }));
    } else {
      for (const r of scopeRows) {
        scopeKids.push(
          ui.col({ w: "full", gap: 4 }, [
            ui.row({ w: "full", gap: 8, align: "center" }, [
              ui.text(r.slug, { size: 12, color: "text-base", grow: 1, truncate: true }),
              ui.text(fmtNum(r.items), { size: 12, color: "text-weak", tabular: true }),
            ]),
            ui.progressBar({ value: clampNum(r.items, 0, maxScope), max: maxScope, tone: "accent", height: 4, label: `${r.slug} active items` }),
          ])
        );
      }
    }
    kids.push(card(scopeKids));

    // Recent memory
    const recentItems = listFrom(o, ["recentItems", "recent_items"]).map(normItem).filter((it: any) => it.id);
    const recentItemKids: any[] = [
      sectionHeader("Recent memory", [
        ui.button({ text: "Open memory", size: "small", variant: "ghost", onPress: view.Handler(() => goTab("memory")) }),
      ]),
    ];
    if (!recentItems.length) {
      recentItemKids.push(ui.text("No active memory items yet.", { size: 12, color: "text-weaker" }));
    } else {
      for (const it of recentItems.slice(0, 8)) {
        recentItemKids.push(
          ui.row(
            {
              w: "full",
              px: 8,
              py: 6,
              gap: 8,
              align: "center",
              radius: 6,
              hover: "surface-hover",
              press: "surface-press",
              role: "button",
              label: `Open memory ${it.title}`,
              onPress: view.Handler(() => openMemoryItem(it.id)),
            },
            [
              ui.icon("cube", { size: 14, color: "icon-weak" }),
              ui.col({ grow: 1, minW: 0, gap: 1 }, [
                ui.text(it.title, { size: 13, color: "text-base", truncate: true }),
                ui.text(it.summary || truncateText(it.body, 100) || statusLabel(it.kind), { size: 11, color: "text-weaker", truncate: true }),
              ]),
              it.scopeSlug ? scopeBadge(it.scopeSlug) : null,
              it.verified ? ui.icon("circle-check", { size: 14, color: "status-success", help: "verified" }) : null,
              ui.text(fmtRel(it.updatedAt || it.recordedAt), { size: 11, color: "text-weaker", noWrap: true }),
            ].filter(Boolean)
          )
        );
      }
    }
    kids.push(card(recentItemKids));

    // Recent episodes
    const recentEpisodes = listFrom(o, ["recentEpisodes", "recent_episodes"]).map(normEpisode).filter((ep: any) => ep.id);
    const recentEpKids: any[] = [
      sectionHeader("Recent episodes", [
        ui.button({ text: "Open episodes", size: "small", variant: "ghost", onPress: view.Handler(() => goTab("episodes")) }),
      ]),
    ];
    if (!recentEpisodes.length) {
      recentEpKids.push(ui.text("No episodes yet.", { size: 12, color: "text-weaker" }));
    } else {
      for (const ep of recentEpisodes.slice(0, 5)) {
        recentEpKids.push(
          ui.row(
            {
              w: "full",
              px: 8,
              py: 6,
              gap: 8,
              align: "center",
              radius: 6,
              hover: "surface-hover",
              press: "surface-press",
              role: "button",
              label: `Open episode ${ep.title}`,
              onPress: view.Handler(() => openEpisode(ep.id)),
            },
            [
              ui.icon("clock", { size: 14, color: "icon-weak" }),
              ui.col({ grow: 1, minW: 0, gap: 1 }, [
                ui.text(ep.title, { size: 13, color: "text-base", truncate: true }),
                ui.text(ep.summary || ep.agentId || statusLabel(ep.status), { size: 11, color: "text-weaker", truncate: true }),
              ]),
              scopeBadge(ep.scopeSlug),
              statusBadge(ep.status),
              ui.text(fmtRel(ep.endedAt), { size: 11, color: "text-weaker", noWrap: true }),
            ].filter(Boolean)
          )
        );
      }
    }
    kids.push(card(recentEpKids));

    // Optional recent audit entries
    const recentAudit = listFrom(o, ["recentAudit", "recent_audit"]).map(normAuditEntry);
    if (recentAudit.length) {
      const auditKids: any[] = [
        sectionHeader("Recent activity", [
          ui.button({ text: "Open audit", size: "small", variant: "ghost", onPress: view.Handler(() => goTab("audit")) }),
        ]),
      ];
      for (const a of recentAudit.slice(0, 6)) {
        auditKids.push(
          ui.row({ w: "full", gap: 8, align: "center", px: 6, py: 4 }, [
            badgeEl(a.action || "action", "subtle", "shield"),
            ui.text(a.agentId || "owner", { size: 12, color: "text-base", grow: 1, truncate: true }),
            a.allowed ? null : badgeEl("denied", "danger"),
            ui.text(fmtRel(a.at), { size: 11, color: "text-weaker", noWrap: true }),
          ].filter(Boolean))
        );
      }
      kids.push(card(auditKids));
    }

    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Memory view (list + detail + revise/new/retract/verify flows)
  // -------------------------------------------------------------------------

  function memListParams(): any {
    const p: any = { limit: 100, offset: 0 };
    if (memQuery) p.q = memQuery;
    if (memFilters.scope) p.scope = memFilters.scope;
    if (memFilters.kind) p.kind = memFilters.kind;
    if (memFilters.status) p.status = memFilters.status;
    if (memFilters.verified === "yes") p.verified = true;
    else if (memFilters.verified === "no") p.verified = false;
    if (memFilters.sensitivity) p.sensitivity = Number(memFilters.sensitivity);
    return p;
  }

  function loadItemsList(params: any): Promise<any> {
    return rpcData("items.list", params).then((raw: any) => {
      const rawItems = listFrom(raw, ["items", "rows", "results"]);
      return {
        items: rawItems.map(normItem),
        total: num(raw, ["total", "count"], rawItems.length),
      };
    });
  }

  function clearMemoryFilters(): void {
    memFilters.scope = "";
    memFilters.kind = "";
    memFilters.status = "";
    memFilters.verified = "";
    memFilters.sensitivity = "";
    memQuery = "";
    setEditorText("mem.q", "");
    changed.Fire();
  }

  function openMemoryNewForm(open?: boolean): void {
    const next = open === undefined ? !memShowNew : !!open;
    memShowNew = next;
    if (next) {
      setEditorText("mem.new.title", "");
      setEditorText("mem.new.body", "");
      setEditorText("mem.new.aliases", "");
      memNew.kind = "note";
      memNew.scope = defaultScope();
      memNew.sensitivity = defaultScopeSensitivity(memNew.scope);
      memNew.importance = 3;
      memNew.confidence = 0.8;
    }
    changed.Fire();
  }

  async function submitNewMemory(): Promise<void> {
    const title = editorText("mem.new.title").trim();
    const body = editorText("mem.new.body");
    const aliases = aliasesFromEditor("mem.new.aliases");
    if (!title) {
      setError("Title is required.");
      return;
    }
    const scope = memNew.scope || defaultScope();
    if (!scope) {
      setError("Scope is required.");
      return;
    }
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save new memory?",
        body: `${memNew.kind} · ${scope} · sensitivity ${memNew.sensitivity} · importance ${memNew.importance}\n\n${title}`,
        confirmLabel: "Save memory",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving memory", async () => {
      const res = await rpc("items.remember", {
        kind: memNew.kind,
        title,
        body,
        scope,
        aliases,
        sensitivity: clampInt(memNew.sensitivity, 1, 4, 2),
        importance: clampInt(memNew.importance, 1, 5, 3),
        confidence: clampNum(memNew.confidence, 0, 1),
      });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const saved = isObj(j.item) ? normItem(j.item) : null;
      setEditorText("mem.new.title", "");
      setEditorText("mem.new.body", "");
      setEditorText("mem.new.aliases", "");
      memShowNew = false;
      invalidateAll();
      if (saved && saved.id) {
        memSelectedId = saved.id;
        memEditOpen = false;
      } else {
        changed.Fire();
      }
      setNotice(saved && saved.status === "pending_review" ? "Memory queued for review" : "Memory saved");
    });
  }

  function openReviseForm(item: any): void {
    setEditorText("mem.edit.title", item.title || "");
    setEditorText("mem.edit.body", item.body || "");
    setEditorText("mem.edit.aliases", (item.aliases || []).join(", "));
    setEditorText("mem.edit.reason", "");
    memEditOpen = true;
    changed.Fire();
  }

  async function submitReviseForm(item: any): Promise<void> {
    const title = editorText("mem.edit.title").trim();
    const body = editorText("mem.edit.body");
    const aliases = aliasesFromEditor("mem.edit.aliases");
    const reason = editorText("mem.edit.reason").trim();
    if (!title) {
      setError("Title is required.");
      return;
    }
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save revision?",
        body: `A new active revision will supersede “${item.title}”. The old version stays in history, and verification resets until you verify again.`,
        confirmLabel: "Save revision",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving revision", async () => {
      const input: any = { id: item.id, title, body, aliases };
      if (reason) input.reason = reason;
      const res = await rpc("items.revise", input);
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const newItem = isObj(j.item) ? normItem(j.item) : null;
      memEditOpen = false;
      invalidateAll();
      if (newItem && newItem.id) memSelectedId = newItem.id;
      changed.Fire();
      setNotice("Revision saved");
    });
  }

  async function setItemVerifiedFlow(item: any, verified: boolean): Promise<void> {
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: verified ? "Verify this memory?" : "Unverify this memory?",
        body: verified
          ? `Mark “${item.title}” as owner-verified. Verified items are preferred when sources conflict.`
          : `Remove owner verification from “${item.title}”?`,
        confirmLabel: verified ? "Verify" : "Unverify",
        cancelLabel: "Cancel",
        destructive: !verified,
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(verified ? "Verifying memory" : "Unverifying memory", async () => {
      const res = await rpc(verified ? "items.verify" : "items.unverify", { id: item.id, verified });
      assertOk(res);
      invalidatePrefix("items.");
      invalidatePrefix("overview");
      invalidatePrefix("review.list");
      changed.Fire();
      setNotice(verified ? "Memory verified" : "Verification removed");
    });
  }

  async function retractItemFlow(item: any): Promise<void> {
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Retract this memory?",
        body: `“${item.title}” will be removed from search and marked retracted. Its history is preserved.`,
        confirmLabel: "Continue",
        cancelLabel: "Cancel",
        destructive: true,
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    let reasonRes: any = null;
    try {
      reasonRes = await Dialog.PromptAsync({
        title: "Retract memory",
        body: "Optional reason for the audit trail. Leave blank to retract without one.",
        placeholder: "Reason (optional)",
        confirmLabel: "Retract",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (reasonRes === null || reasonRes === undefined) return;
    const reason = String(reasonRes).trim();
    await runAction("Retracting memory", async () => {
      const input: any = { id: item.id };
      if (reason) input.reason = reason;
      const res = await rpc("items.retract", input);
      assertOk(res);
      invalidatePrefix("items.");
      invalidatePrefix("overview");
      invalidatePrefix("review.list");
      changed.Fire();
      setNotice("Memory retracted");
    });
  }

  function renderMemoryRow(view: any, it: any): any {
    const excerpt = it.summary || truncateText(it.body, 140);
    const rowKids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.text(it.title, { size: 13, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
        it.verified ? ui.icon("circle-check", { size: 14, color: "status-success", help: "verified" }) : null,
        ui.text(fmtRel(it.updatedAt || it.recordedAt), { size: 11, color: "text-weaker", noWrap: true }),
      ].filter(Boolean)),
      ui.row({ w: "full", gap: 4, align: "center" }, [
        kindBadge(it.kind),
        scopeBadge(it.scopeSlug),
        it.status !== "active" ? statusBadge(it.status) : null,
        badgeEl("S" + it.sensitivity, "subtle"),
        ui.spacer(),
        ui.text(`importance ${it.importance}`, { size: 10, color: "text-weaker", noWrap: true }),
      ].filter(Boolean)),
    ];
    if (excerpt) rowKids.push(ui.text(excerpt, { size: 12, color: "text-weak", truncate: true }));
    return ui.col(
      {
        w: "full",
        px: 10,
        py: 8,
        gap: 4,
        fill: "surface-1",
        border: "border-weak",
        radius: 6,
        hover: "surface-hover",
        press: "surface-press",
        role: "button",
        label: `Open memory ${it.title}`,
        onPress: view.Handler(() => openMemoryItem(it.id)),
      },
      rowKids
    );
  }

  function renderMemoryNewForm(view: any): any {
    const scopeVal = memNew.scope || defaultScope();
    return card(
      [
        sectionHeader("New memory", [
          ui.text("Saved through items.remember", { size: 11, color: "text-weaker" }),
        ]),
        fieldEl("mem.new.title", { key: "mem-new-title", placeholder: "Title", size: "small", w: "full" }),
        fieldEl("mem.new.body", {
          key: "mem-new-body",
          placeholder: "Body (Markdown supported). Store durable learnings, decisions and pointers, not raw data.",
          multiline: true,
          minH: 90,
          w: "full",
        }),
        ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [
          fieldEl("mem.new.aliases", { key: "mem-new-aliases", placeholder: "Aliases (comma-separated, optional)", grow: 1, minW: 150, size: "small" }),
          ui.select({
            key: "mem-new-kind",
            value: memNew.kind,
            options: ITEM_KINDS.map((k) => ({ value: k, label: k })),
            w: 130,
            onChange: view.Handler((ev: any) => {
              memNew.kind = ev.value || "note";
              changed.Fire();
            }),
          }),
          ui.select({
            key: "mem-new-scope",
            value: scopeVal,
            options: scopeSelectOptions(),
            w: 116,
            onChange: view.Handler((ev: any) => {
              memNew.scope = ev.value || defaultScope();
              memNew.sensitivity = defaultScopeSensitivity(memNew.scope);
              changed.Fire();
            }),
          }),
          ui.select({
            key: "mem-new-sens",
            value: String(memNew.sensitivity),
            options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` })),
            w: 96,
            onChange: view.Handler((ev: any) => {
              memNew.sensitivity = clampInt(ev.value, 1, 4, 2);
              changed.Fire();
            }),
          }),
          ui.select({
            key: "mem-new-imp",
            value: String(memNew.importance),
            options: [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `imp ${n}` })),
            w: 92,
            onChange: view.Handler((ev: any) => {
              memNew.importance = clampInt(ev.value, 1, 5, 3);
              changed.Fire();
            }),
          }),
          ui.select({
            key: "mem-new-conf",
            value: String(memNew.confidence),
            options: [0.5, 0.6, 0.7, 0.8, 0.9, 1].map((n) => ({ value: String(n), label: `conf ${n}` })),
            w: 108,
            onChange: view.Handler((ev: any) => {
              const v = Number(ev.value);
              memNew.confidence = Number.isFinite(v) ? clampNum(v, 0, 1) : 0.8;
              changed.Fire();
            }),
          }),
        ]),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            text: "Save memory",
            icon: "check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Saving memory",
            onPress: view.Handler(() => submitNewMemory()),
          }),
          ui.button({ text: "Cancel", variant: "ghost", size: "small", onPress: view.Handler(() => openMemoryNewForm(false)) }),
          ui.text("Owner writes are active immediately. Sensitivity 3–4 stays in restricted scopes.", { size: 11, color: "text-weaker", grow: 1 }),
        ]),
      ],
      { gap: 8 }
    );
  }

  function renderMemoryList(view: any, L: any): any {
    const params = memListParams();
    const key = "items.list:" + JSON.stringify(params);
    const e = ensure(key, () => loadItemsList(params));
    const hasFilters = !!(memQuery || memFilters.scope || memFilters.kind || memFilters.status || memFilters.verified || memFilters.sensitivity);

    const filterKids: any[] = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        fieldEl("mem.q", {
          key: "mem-search",
          placeholder: "Search memory…",
          icon: "magnifying-glass",
          clearable: true,
          grow: 1,
          minW: 120,
          size: "small",
          onSubmit: view.Handler((ev: any) => {
            memQuery = String(ev.text || "").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: "Search",
          icon: "magnifying-glass",
          variant: "primary",
          size: "small",
          onPress: view.Handler(() => {
            memQuery = editorText("mem.q").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: memShowNew ? "Close" : "New",
          icon: memShowNew ? "xmark-small" : "plus",
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => openMemoryNewForm()),
        }),
      ]),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.select({
          key: "mem-f-scope",
          value: memFilters.scope,
          options: scopeOptions(),
          w: 118,
          onChange: view.Handler((ev: any) => {
            memFilters.scope = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.select({
          key: "mem-f-kind",
          value: memFilters.kind,
          options: [{ value: "", label: "All kinds" }].concat(ITEM_KINDS.map((k) => ({ value: k, label: k }))),
          w: 126,
          onChange: view.Handler((ev: any) => {
            memFilters.kind = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.select({
          key: "mem-f-status",
          value: memFilters.status,
          options: [{ value: "", label: "Any status" }].concat(ITEM_STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))),
          w: 130,
          onChange: view.Handler((ev: any) => {
            memFilters.status = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.select({
          key: "mem-f-verified",
          value: memFilters.verified,
          options: [
            { value: "", label: "Any verification" },
            { value: "yes", label: "Verified" },
            { value: "no", label: "Unverified" },
          ],
          w: 136,
          onChange: view.Handler((ev: any) => {
            memFilters.verified = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.select({
          key: "mem-f-sens",
          value: memFilters.sensitivity,
          options: [{ value: "", label: "Any sensitivity" }].concat([1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` }))),
          w: 136,
          onChange: view.Handler((ev: any) => {
            memFilters.sensitivity = ev.value || "";
            changed.Fire();
          }),
        }),
        hasFilters
          ? ui.button({ text: "Clear", icon: "xmark-small", variant: "ghost", size: "small", onPress: view.Handler(() => clearMemoryFilters()) })
          : null,
      ].filter(Boolean)),
    ];
    if (memShowNew) filterKids.push(renderMemoryNewForm(view));
    if (e.data) {
      const shown = e.data.items.length;
      const total = e.data.total;
      filterKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(
            `${fmtNum(shown)} shown${total > shown ? ` of ${fmtNum(total)}` : ""}${memQuery ? ` · search “${truncateText(memQuery, 40)}”` : ""}`,
            { size: 11, color: "text-weaker", grow: 1, truncate: true }
          ),
          e.loading ? ui.loader({ size: 12 }) : null,
        ].filter(Boolean))
      );
    }
    if (e.error && e.data) filterKids.push(staleBanner(view, e.error, [key]));

    const filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, filterKids);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, errorState(view, e.error, [key], "Couldn't load memory items")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, loadingState("Loading memory…")]);
    }
    const rows = e.data.items;
    if (!rows.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        filterCol,
        emptyState(
          view,
          "cube",
          hasFilters ? "No memories match" : "No memories yet",
          hasFilters ? "Try a broader search or clear the filters." : "Store decisions, lessons, preferences and pointers to authoritative files.",
          hasFilters ? "Clear filters" : "New memory",
          hasFilters ? clearMemoryFilters : () => openMemoryNewForm(true)
        ),
      ]);
    }
    const listNode = ui.virtualList({
      key: "mem-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 74,
      gap: 6,
      version: `${key}:${e.loadedAt}:${e.loading ? 1 : 0}:${memShowNew ? 1 : 0}`,
      rowKey: (i: number) => rows[i].id || String(i),
      renderRow: (i: number) => renderMemoryRow(view, rows[i]),
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      filterCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  function renderMemoryDetail(view: any, L: any): any {
    const id = memSelectedId;
    const key = "items.get:" + id;
    const e = ensure(key, () => rpcData("items.get", { id }).then(normItemDetail));
    const topBar = ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
      ui.button({
        text: "Back",
        icon: "arrow-left",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => {
          memSelectedId = "";
          memEditOpen = false;
          changed.Fire();
        }),
      }),
      ui.text("Memory item", { size: 12, color: "text-weak", grow: 1, truncate: true }),
      e.loading && e.data ? ui.loader({ size: 12 }) : null,
      ui.iconButton({
        icon: "refresh",
        label: "Refresh item",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => {
          invalidatePrefix(key);
          changed.Fire();
        }),
      }),
    ].filter(Boolean));

    let bodyNode: any;
    if (!e.data && e.error) {
      bodyNode = errorState(view, e.error, [key], "Couldn't load this memory item");
    } else if (!e.data) {
      bodyNode = loadingState("Loading memory item…");
    } else if (!e.data.item) {
      bodyNode = emptyState(view, "cube", "Memory item not found", "It may have been removed or the id is stale.", "Back to memory", () => {
        memSelectedId = "";
        changed.Fire();
      });
    } else {
      const item = e.data.item;
      const edges = Array.isArray(e.data.edges) ? e.data.edges : [];
      const revisions = Array.isArray(e.data.revisions) ? e.data.revisions : [];
      const oldItem = isObj(e.data.old) && e.data.old.id ? e.data.old : null;
      const kids: any[] = [];
      if (e.error) kids.push(staleBanner(view, e.error, [key]));

      // Header card
      const headerKids: any[] = [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.text(item.title, { size: 16, weight: "semibold", color: "text-strong", grow: 1 }),
          ...verificationBadges(item.verified, item.verificationTags),
          statusBadge(item.status),
        ].filter(Boolean)),
        metaBadgeRow([
          kindBadge(item.kind),
          scopeBadge(item.scopeSlug),
          badgeEl(`sensitivity ${item.sensitivity}`, "subtle"),
          badgeEl(`importance ${item.importance}`, "subtle"),
          badgeEl(`confidence ${item.confidence}`, "subtle"),
          item.createdBy ? badgeEl(`by ${item.createdBy}`, "subtle") : null,
        ]),
        ui.text(
          `Updated ${fmtDateTime(item.updatedAt)}${item.recordedAt ? ` · recorded ${fmtDateTime(item.recordedAt)}` : ""}${item.validFrom ? ` · valid from ${fmtDateTime(item.validFrom)}` : ""}${item.validTo ? ` · valid to ${fmtDateTime(item.validTo)}` : ""}`,
          { size: 11, color: "text-weaker" }
        ),
      ];
      if (item.verified) {
        headerKids.push(
          ui.text(
            `Verified${item.verifiedBy ? ` by ${item.verifiedBy}` : ""}${item.lastVerifiedAt ? ` · ${fmtDateTime(item.lastVerifiedAt)}` : ""}`,
            { size: 11, color: "status-success" }
          )
        );
      }
      const itemPolishLine = polishStatusLine(e.data.polish);
      if (itemPolishLine) headerKids.push(itemPolishLine);
      for (const ontologyRow of ontologyLinkRows(e.data.ontologyLinks)) headerKids.push(ontologyRow);
      if (item.aliases && item.aliases.length) {
        headerKids.push(ui.text(`Aliases: ${item.aliases.join(", ")}`, { size: 12, color: "text-weak" }));
      }
      if (item.summary) {
        headerKids.push(ui.text(item.summary, { size: 12, color: "text-weak" }));
      }
      headerKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            text: item.verified ? "Unverify" : "Verify",
            icon: item.verified ? "circle-x" : "circle-check",
            variant: "outline",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => setItemVerifiedFlow(item, !item.verified)),
          }),
          ui.button({
            text: memEditOpen ? "Editing…" : "Revise",
            icon: "edit",
            variant: "outline",
            size: "small",
            disabled: !!busyAction,
            pressed: memEditOpen,
            onPress: view.Handler(() => openReviseForm(item)),
          }),
          ui.button({
            text: "Retract",
            icon: "trash",
            variant: "danger",
            size: "small",
            disabled: !!busyAction || item.status === "retracted",
            onPress: view.Handler(() => retractItemFlow(item)),
          }),
        ])
      );
      kids.push(card(headerKids));
      const itemOgRows = ontologyGraphRows(view, e.data.ontologyGraph);
      if (itemOgRows.length) {
        kids.push(card([sectionHeader("Related via certified ontology"), ...itemOgRows], { gap: 6 }));
      }

      // Revise form
      if (memEditOpen) {
        kids.push(
          card(
            [
              sectionHeader("Revise memory", [ui.text("Creates a superseding revision", { size: 11, color: "text-weaker" })]),
              fieldEl("mem.edit.title", { key: "mem-edit-title", placeholder: "Title", size: "small", w: "full" }),
              fieldEl("mem.edit.body", { key: "mem-edit-body", placeholder: "Body (Markdown)", multiline: true, minH: 140, w: "full" }),
              ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                fieldEl("mem.edit.aliases", { key: "mem-edit-aliases", placeholder: "Aliases (comma-separated)", grow: 1, minW: 150, size: "small" }),
                fieldEl("mem.edit.reason", { key: "mem-edit-reason", placeholder: "Reason (optional)", grow: 1, minW: 150, size: "small" }),
              ]),
              ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
                ui.button({
                  text: "Save revision",
                  icon: "check",
                  variant: "primary",
                  size: "small",
                  disabled: !!busyAction,
                  loading: busyAction === "Saving revision",
                  onPress: view.Handler(() => submitReviseForm(item)),
                }),
                ui.button({
                  text: "Cancel",
                  variant: "ghost",
                  size: "small",
                  onPress: view.Handler(() => {
                    memEditOpen = false;
                    changed.Fire();
                  }),
                }),
                ui.text("Edits clear verification; old certification stays in revision history.", { size: 11, color: "text-weaker", grow: 1 }),
              ]),
            ],
            { gap: 8, fill: "surface-1", border: "border-strong" }
          )
        );
      }

      // Body
      kids.push(
        card([
          sectionHeader("Body"),
          item.body
            ? markdownEl(view, item.body, { w: "full" })
            : ui.text("No body recorded.", { size: 12, color: "text-weaker" }),
        ])
      );

      // Attributes / metadata
      const attrCount = Object.keys(item.attributes || {}).length;
      const metaCount = Object.keys(item.metadata || {}).length;
      if (attrCount) {
        kids.push(
          ui.collapsible(
            {
              key: "mem-attrs",
              title: "Attributes",
              icon: "code",
              badge: String(attrCount),
              open: memAttrsOpen,
              onToggle: view.Handler((ev: any) => {
                memAttrsOpen = ev.open === true;
                changed.Fire();
              }),
            },
            [ui.code({ content: fmtJson(item.attributes, 8000), language: "json", wrap: true, maxLines: 20 })]
          )
        );
      }
      if (metaCount) {
        kids.push(
          ui.collapsible(
            {
              key: "mem-meta",
              title: "Metadata",
              icon: "info",
              badge: String(metaCount),
              open: memMetaOpen,
              onToggle: view.Handler((ev: any) => {
                memMetaOpen = ev.open === true;
                changed.Fire();
              }),
            },
            [ui.code({ content: fmtJson(item.metadata, 8000), language: "json", wrap: true, maxLines: 20 })]
          )
        );
      }

      // Connections
      const connKids: any[] = [sectionHeader("Connections", [badgeEl(String(edges.length), edges.length ? "subtle" : "neutral")])];
      if (!edges.length) {
        connKids.push(ui.text("No active connections.", { size: 12, color: "text-weaker" }));
      } else {
        for (const edge of edges) {
          const outgoing = edge.fromId === item.id;
          const otherId = outgoing ? edge.toId : edge.fromId;
          const otherTitle = outgoing ? edge.toTitle || (edge.toId === item.id ? item.title : "") : edge.fromTitle || (edge.fromId === item.id ? item.title : "");
          const canOpen = !!otherId && otherId !== item.id;
          connKids.push(
            ui.row(
              {
                w: "full",
                px: 8,
                py: 5,
                gap: 6,
                align: "center",
                radius: 6,
                hover: canOpen ? "surface-hover" : undefined,
                press: canOpen ? "surface-press" : undefined,
                role: canOpen ? "button" : undefined,
                label: canOpen ? `Open connected item ${otherTitle || otherId}` : undefined,
                onPress: canOpen ? view.Handler(() => openMemoryItem(otherId)) : undefined,
              },
              [
                ui.text(outgoing ? "→" : "←", { size: 13, color: "text-weaker", mono: true, help: outgoing ? "outgoing" : "incoming" }),
                badgeEl(String(edge.type || "relates_to").replace(/_/g, " "), "subtle"),
                ui.col({ grow: 1, minW: 0, gap: 1 }, [
                  ui.text(otherTitle || otherId || "(unknown item)", { size: 12, color: canOpen ? "text-interactive" : "text-base", truncate: true }),
                  edge.note ? ui.text(edge.note, { size: 11, color: "text-weaker", truncate: true }) : null,
                ].filter(Boolean)),
              ]
            )
          );
        }
      }
      kids.push(card(connKids));

      // Revisions and supersedes chain
      const revKids: any[] = [sectionHeader("History & revisions", [badgeEl(String(revisions.length), revisions.length ? "subtle" : "neutral")])];
      const chainRows: any[] = [];
      if (item.supersededBy) {
        chainRows.push(
          ui.row({ w: "full", gap: 8, align: "center", px: 8, py: 4 }, [
            badgeEl("superseded by", "warning"),
            ui.text(String(item.supersededBy), { size: 11, color: "text-weak", mono: true, grow: 1, truncate: true }),
            ui.button({ text: "Open", size: "small", variant: "ghost", onPress: view.Handler(() => openMemoryItem(String(item.supersededBy))) }),
          ])
        );
      }
      if (oldItem) {
        chainRows.push(
          ui.row({ w: "full", gap: 8, align: "center", px: 8, py: 4 }, [
            badgeEl("supersedes", "subtle"),
            ui.text(`${oldItem.title}`, { size: 12, color: "text-base", grow: 1, truncate: true }),
            ui.text(idShort(oldItem.id), { size: 10, color: "text-weaker", mono: true, noWrap: true }),
            ui.button({ text: "Open", size: "small", variant: "ghost", onPress: view.Handler(() => openMemoryItem(String(oldItem.id))) }),
          ])
        );
      }
      const oldId = isObj(item.metadata) ? pick(item.metadata, ["supersedesId", "supersedes_id", "supersedes", "previousItemId", "previous_item_id"]) : undefined;
      if (!oldItem && typeof oldId === "string" && oldId && oldId !== item.id) {
        chainRows.push(
          ui.row({ w: "full", gap: 8, align: "center", px: 8, py: 4 }, [
            badgeEl("supersedes", "subtle"),
            ui.text(oldId, { size: 11, color: "text-weak", mono: true, grow: 1, truncate: true }),
            ui.button({ text: "Open", size: "small", variant: "ghost", onPress: view.Handler(() => openMemoryItem(oldId)) }),
          ])
        );
      }
      for (const c of chainRows) revKids.push(c);
      if (!revisions.length) {
        revKids.push(ui.text("No revisions recorded.", { size: 12, color: "text-weaker" }));
      } else {
        for (const rev of revisions) {
          revKids.push(
            ui.row({ w: "full", gap: 8, align: "start", px: 8, py: 4 }, [
              badgeEl(`v${rev.version || "?"}`, "subtle"),
              ui.col({ grow: 1, minW: 0, gap: 1 }, [
                ui.text(
                  `${rev.changedBy || "unknown"}${rev.changeReason ? ` — ${rev.changeReason}` : ""}`,
                  { size: 12, color: "text-base" }
                ),
                ui.text(
                  `${fmtDateTime(rev.createdAt)}${rev.title ? ` · ${rev.title}` : ""}${rev.status ? ` · ${statusLabel(rev.status)}` : ""}`,
                  { size: 11, color: "text-weaker", truncate: true }
                ),
              ]),
            ])
          );
        }
      }
      kids.push(card(revKids));

      bodyNode = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
    }
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topBar, bodyNode]);
  }

  function renderMemory(view: any, L: any): any {
    if (memSelectedId) return renderMemoryDetail(view, L);
    return renderMemoryList(view, L);
  }

  // -------------------------------------------------------------------------
  // Review view (pending memory candidates + pending handoff proposals)
  // -------------------------------------------------------------------------

  function loadReviewList(): Promise<any> {
    return rpcData("review.list", {}).then((raw: any) => {
      const r = normReviewList(raw);
      const councilPending = r.items.filter((it: any) => reviewOrigin(it).key === "council").length;
      applyCountsToBadge({ pendingReviewCount: r.counts.total, councilPendingCount: councilPending });
      publishBadge(false);
      return r;
    });
  }

  function reviewOrigin(entry: any): { key: string; label: string; variant: string } {
    const m = isObj(entry.metadata) ? entry.metadata : {};
    const source = String(pick(m, ["source"]) || "").trim().toLowerCase();
    const provenance = String(pick(m, ["provenance"]) || "").trim().toLowerCase();
    if (source === "council" || provenance === "council_synthesis") {
      return { key: "council", label: "Council synthesis", variant: "accent" };
    }
    if (source === "dream" || source === "dream_handoff") return { key: "dream", label: "Dream", variant: "accent" };
    if (source === "session_miner") return { key: "session_miner", label: "Session mined", variant: "subtle" };
    if (source === "manual") return { key: "manual", label: "Manual", variant: "neutral" };
    const by = String(entry.createdBy || entry.agentId || "").trim();
    if (by === "owner") return { key: "manual", label: "Manual", variant: "neutral" };
    if (by === "council") return { key: "council", label: "Council synthesis", variant: "accent" };
    if (by) return { key: "other", label: by, variant: "subtle" };
    if (source) return { key: "other", label: source.replace(/_/g, " "), variant: "subtle" };
    return { key: "other", label: "Other", variant: "neutral" };
  }

  function reviewOriginBadge(entry: any): any {
    const o = reviewOrigin(entry);
    return badgeEl(o.label, o.variant);
  }

  function reviewTimestamp(entry: any): number {
    const raw = pick(entry, ["recordedAt", "recorded_at", "updatedAt", "updated_at", "endedAt", "ended_at", "startedAt", "started_at", "createdAt", "created_at"]);
    const t = Date.parse(String(raw || ""));
    return Number.isFinite(t) ? t : 0;
  }

  function sortReviewEntries(list: any[]): any[] {
    const copy = list.slice();
    const byTitle = (a: any, b: any) => String(a.title || "").localeCompare(String(b.title || ""));
    const byConfidence = (a: any, b: any) => (Number(a.confidence) || 0) - (Number(b.confidence) || 0);
    if (reviewSort === "oldest") {
      copy.sort((a, b) => reviewTimestamp(a) - reviewTimestamp(b) || byTitle(a, b));
    } else if (reviewSort === "title") {
      copy.sort((a, b) => byTitle(a, b) || reviewTimestamp(b) - reviewTimestamp(a));
    } else if (reviewSort === "confidence") {
      copy.sort((a, b) => byConfidence(b, a) || reviewTimestamp(b) - reviewTimestamp(a) || byTitle(a, b));
    } else {
      copy.sort((a, b) => reviewTimestamp(b) - reviewTimestamp(a) || byTitle(a, b));
    }
    return copy;
  }

  function provenanceLines(entry: any, kind: string): string[] {
    const m = isObj(entry.metadata) ? entry.metadata : {};
    const lines: string[] = [];
    const source = str(m, ["source"]);
    const provenance = str(m, ["provenance"]);
    if (source) lines.push(`Source: ${source === "council" ? "council synthesis" : source.replace(/_/g, " ")}`);
    if (provenance === "council_synthesis") lines.push("Provenance: Council synthesis - NOT independent evidence, unverified until owner review");
    const councilRunId = str(m, ["councilRunId", "council_run_id"]);
    if (councilRunId) lines.push(`Council run: ${idShort(councilRunId)}`);
    const councilTargetKind = str(m, ["councilTargetKind", "council_target_kind"]);
    const councilTargetId = str(m, ["councilTargetId", "council_target_id"]);
    if (councilTargetKind || councilTargetId) {
      lines.push(`Council target: ${councilTargetKind || "target"}${councilTargetId ? ` ${idShort(councilTargetId)}` : ""}`);
    }
    const councilVerdict = str(m, ["councilVerdict", "council_verdict"]);
    const councilConfidenceRaw = pick(m, ["councilConfidence", "council_confidence"]);
    const councilConfidence = typeof councilConfidenceRaw === "number" || (typeof councilConfidenceRaw === "string" && councilConfidenceRaw !== "")
      ? Number(councilConfidenceRaw)
      : NaN;
    if (councilVerdict) {
      lines.push(`Council recommendation: ${councilVerdict.replace(/_/g, " ")}${Number.isFinite(councilConfidence) ? ` (${councilConfidence.toFixed(2)})` : ""}`);
    }
    const sessTitle = str(m, ["sessionTitle", "session_title", "opencodeSessionTitle", "opencode_session_title"]);
    const sid = str(m, ["opencodeSessionId", "opencode_session_id", "sessionId", "session_id"]) || (entry.sessionId ? String(entry.sessionId) : "");
    if (sid || sessTitle) lines.push(`Session: ${sessTitle ? `${sessTitle} (${idShort(sid)})` : sid}`);
    const dir = str(m, ["directory"]) || (entry.directory ? String(entry.directory) : "");
    if (dir) lines.push(`Directory: ${dir}`);
    const runId = str(m, ["dreamRunId", "dream_run_id"]);
    if (runId) lines.push(`Dream run: ${idShort(runId)}`);
    const model = str(m, ["model"]);
    if (model) lines.push(`Model: ${model}`);
    const oldId = str(m, ["supersedesId", "supersedes_id", "supersedes", "supersededId", "oldItemId"]);
    if (oldId) lines.push(`Shadows existing item: ${oldId}`);
    const rationale = str(m, ["rationale", "reason"]);
    if (rationale) lines.push(`Rationale: ${rationale}`);
    if (!lines.length) {
      const by = entry.createdBy || entry.agentId || "";
      lines.push(by ? `Provenance: created by ${by}` : "Provenance: no extra metadata recorded");
    }
    return lines;
  }

  function reviewCouncilGuidance(verdict: any): any {
    const v = String(verdict || "").toLowerCase();
    if (v === "approve") {
      return {
        key: "approve",
        badge: "Council says: APPROVE",
        variant: "success",
        action: "Council recommends approving this draft.",
        explanation: "The draft looks ready to use as written; no blocking issues were found.",
      };
    }
    if (v === "reject") {
      return {
        key: "reject",
        badge: "Council says: REJECT",
        variant: "danger",
        action: "Council recommends rejecting this draft.",
        explanation: "Council judged the draft unsuitable to keep or rely on as written.",
      };
    }
    if (v === "needs_changes") {
      return {
        key: "needs_changes",
        badge: "Council says: REVISE FIRST",
        variant: "warning",
        action: "Council recommends revising this draft before relying on it.",
        explanation: "The draft is not approved as written; it has specific issues to fix first.",
      };
    }
    if (v === "escalate") {
      return {
        key: "escalate",
        badge: "Council: OWNER DECISION",
        variant: "warning",
        action: "Council did not settle on a recommendation.",
        explanation: "Reviewers disagreed or evidence was insufficient; owner judgment is needed.",
      };
    }
    return {
      key: "unknown",
      badge: "Council review",
      variant: "neutral",
      action: "Council review summary.",
      explanation: "No clear Council recommendation was recorded.",
    };
  }

  function renderCouncilCurationSummary(item: any): any[] {
    const m = isObj(item.metadata) ? item.metadata : {};
    const g = reviewCouncilGuidance(m.councilVerdict);
    const targetTitle = str(m, ["councilTargetTitle", "council_target_title"]) || "the draft that was reviewed";
    const targetSummary = str(m, ["councilTargetSummary", "council_target_summary"]);
    const recSummary = str(m, ["councilRecommendationSummary", "council_recommendation_summary"]) || item.summary || "";
    const actionsRaw = Array.isArray(m.councilSuggestedActions)
      ? m.councilSuggestedActions.map((a: any) => String(a || "").trim()).filter(Boolean)
      : [];
    const runId = str(m, ["councilRunId", "council_run_id"]);
    const targetKind = str(m, ["councilTargetKind", "council_target_kind"]);
    const targetId = str(m, ["councilTargetId", "council_target_id"]);
    const revRoundNum = Number(m.revisionRound ?? m.revision_round) || 0;
    const revRequestId = str(m, ["revisionRequestId", "revision_request_id"]);
    const revCount = Math.max(0, revRoundNum - 1);
    const confRaw = pick(m, ["councilConfidence", "council_confidence"]);
    const conf = typeof confRaw === "number" || (typeof confRaw === "string" && confRaw !== "") ? Number(confRaw) : NaN;
    const kids: any[] = [];

    kids.push(
      ui.col({ w: "full", gap: 4, pad: 8, radius: 6, fill: "bg-weak" }, [
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          badgeEl(g.badge, g.variant),
          Number.isFinite(conf) ? ui.text(`Chairman confidence ${conf.toFixed(2)}`, { size: 11, color: "text-weak" }) : null,
        ].filter(Boolean)),
        ui.text(g.action, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.text(g.explanation, { size: 11, color: "text-weak" }),
        ui.text("This card is the Council review summary, not the draft. Saving this summary does not approve the draft.", {
          size: 11,
          color: "text-weaker",
        }),
      ])
    );

    kids.push(
      ui.col({ w: "full", gap: 2, pad: 8, radius: 6, fill: "surface-1", border: "border-weak" }, [
        ui.text("Draft Council reviewed", { size: 11, weight: "semibold", color: "text-weak" }),
        ui.text(targetTitle, { size: 12, weight: "medium", color: "text-strong", maxLines: 2 }),
        revRoundNum > 1
          ? ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              badgeEl(`sent back for revision ${revCount}× before final review`, "accent"),
              ui.text(`Final review round ${revRoundNum}`, { size: 11, color: "text-weak" }),
              revRequestId ? ui.text(`revision ${idShort(revRequestId)}`, { size: 10, color: "text-weaker", mono: true }) : null,
            ].filter(Boolean))
          : null,
        targetSummary
          ? ui.text(`Claim / content: ${targetSummary}`, { size: 11, color: "text-weak", maxLines: 3 })
          : null,
        ui.text(
          `Target: ${targetKind || "target"}${targetId ? ` ${idShort(targetId)}` : ""} — saving this summary does not approve or change the draft.`,
          { size: 10, color: "text-weaker" }
        ),
      ].filter(Boolean))
    );

    if (actionsRaw.length || recSummary) {
      const suggestionKids: any[] = [ui.text("What Council suggests you do", { size: 11, weight: "semibold", color: "text-weak" })];
      if (actionsRaw.length) {
        for (const action of actionsRaw.slice(0, 4)) {
          suggestionKids.push(ui.text(`• ${action}`, { size: 11, color: "text-weak", maxLines: 3 }));
        }
        if (recSummary) {
          suggestionKids.push(ui.text(`Chairman summary: ${recSummary}`, { size: 11, color: "text-weaker", maxLines: 3 }));
        }
      } else {
        suggestionKids.push(ui.text(recSummary, { size: 11, color: "text-weak", maxLines: 4 }));
      }
      kids.push(ui.col({ w: "full", gap: 3, pad: 8, radius: 6, fill: "bg-weak" }, suggestionKids));
    }

    kids.push(
      ui.text(
        `Council synthesis — not independent evidence${runId ? ` · Council run ${idShort(runId)}` : ""}. Stays unverified until you verify it.`,
        { size: 10, color: "text-weaker" }
      )
    );
    return kids;
  }

  function councilDraftKindLabel(targetKind: any): string {
    const k = String(targetKind || "").toLowerCase();
    if (k === "item") return "memory item draft";
    if (k === "episode") return "handoff episode draft";
    if (k === "wiki_page" || k === "page") return "wiki page draft";
    if (k === "ontology_term") return "ontology term draft";
    if (k === "ontology_sql_attribute") return "ontology SQL calculation draft";
    if (k === "ontology_join") return "ontology join draft";
    return "draft";
  }

  function councilShowDraftLabel(targetKind: any): string {
    const k = String(targetKind || "").toLowerCase();
    if (k === "item") return "Show memory draft";
    if (k === "episode") return "Show handoff draft";
    if (k === "wiki_page" || k === "page") return "Show page draft";
    if (k === "ontology_term") return "Show ontology term draft";
    if (k === "ontology_sql_attribute") return "Show ontology SQL draft";
    if (k === "ontology_join") return "Show ontology join draft";
    return "Show draft";
  }

  function showCouncilNoteTarget(item: any): void {
    const m = isObj(item && item.metadata) ? item.metadata : {};
    const targetId = str(m, ["councilTargetId", "council_target_id"]);
    if (!targetId) {
      setNotice("No draft target recorded on this Council summary.");
      return;
    }
    const targetKind = str(m, ["councilTargetKind", "council_target_kind"]) || "item";
    if (targetKind === "ontology_term" || targetKind === "ontology_sql_attribute" || targetKind === "ontology_join") {
      ontologySub = "drafts";
      ontologySource = "";
      ontologyScrollNonce += 1;
      ontologyDraftFocus = { kind: targetKind, id: targetId, label: councilDraftKindLabel(targetKind) };
      if (targetKind === "ontology_term") ontologySelectTerm(targetId);
      goTab("ontology");
      setNotice(`Showing the reviewed ${councilDraftKindLabel(targetKind)} at the top of Ontology > Drafts.`);
      changed.Fire();
      return;
    }
    const focusKind = targetKind === "episode" ? "episode" : (targetKind === "wiki_page" || targetKind === "page") ? "page" : "item";
    reviewSource = "all";
    reviewSort = "newest";
    reviewFocus = { kind: focusKind, id: targetId, label: councilDraftKindLabel(targetKind) };
    reviewExpanded[`${focusKind}:${targetId}`] = true;
    reviewScrollNonce += 1;
    setNotice(`Showing the reviewed ${councilDraftKindLabel(targetKind)} at the top of Review.`);
    changed.Fire();
  }

  function renderReviewItemCard(view: any, item: any, councilHint?: any): any {
    const k = `item:${item.id}`;
    const expanded = !!reviewExpanded[k];
    const editing = reviewEditKey === k;
    const isCouncilNote = reviewOrigin(item).key === "council";
    const noteMeta = isCouncilNote && isObj(item.metadata) ? item.metadata : {};
    const noteTargetKind = isCouncilNote ? str(noteMeta, ["councilTargetKind", "council_target_kind"]) : "";
    const noteTargetId = isCouncilNote ? str(noteMeta, ["councilTargetId", "council_target_id"]) : "";
    const reviewCacheData = cache["review.list"] && isObj(cache["review.list"].data) ? cache["review.list"].data : null;
    let noteTargetPending = false;
    if (noteTargetId && (noteTargetKind === "item" || noteTargetKind === "episode" || noteTargetKind === "wiki_page" || noteTargetKind === "page")) {
      const poolList =
        noteTargetKind === "episode"
          ? (reviewCacheData && Array.isArray(reviewCacheData.episodes) ? reviewCacheData.episodes : [])
          : (noteTargetKind === "wiki_page" || noteTargetKind === "page")
            ? (reviewCacheData && Array.isArray(reviewCacheData.pages) ? reviewCacheData.pages : [])
            : (reviewCacheData && Array.isArray(reviewCacheData.items) ? reviewCacheData.items : []);
      noteTargetPending = poolList.some((x: any) => String(x.id) === noteTargetId);
    }
    const kids: any[] = [];

    kids.push(
      ui.row({ w: "full", gap: 8, align: "start" }, [
        ui.text(item.title, { size: 13, weight: "semibold", color: "text-strong", grow: 1, maxLines: 2 }),
        ui.text(fmtRel(item.recordedAt || item.updatedAt), { size: 11, color: "text-weaker", noWrap: true }),
      ])
    );
    kids.push(
      metaBadgeRow(isCouncilNote ? [
        statusBadge(item.status || "pending_review"),
        reviewOriginBadge(item),
        badgeEl("review note", "neutral"),
        ...verificationBadges(item.verified, item.verificationTags),
        scopeBadge(item.scopeSlug),
        badgeEl(`sensitivity ${item.sensitivity}`, "subtle"),
      ] : [
        statusBadge(item.status || "pending_review"),
        reviewOriginBadge(item),
        kindBadge(item.kind),
        ...verificationBadges(item.verified, item.verificationTags),
        scopeBadge(item.scopeSlug),
        badgeEl(`sensitivity ${item.sensitivity}`, "subtle"),
        badgeEl(`importance ${item.importance}`, "subtle"),
        badgeEl(`candidate confidence ${item.confidence}`, "subtle"),
      ])
    );
    if (isCouncilNote) {
      for (const node of renderCouncilCurationSummary(item)) kids.push(node);
    } else {
      const excerpt = item.summary || truncateText(item.body, 300);
      if (councilHint) kids.push(renderCouncilHintRow(view, councilHint));
      if (excerpt && !councilHint) kids.push(ui.text(excerpt, { size: 12, color: "text-weak", maxLines: 3 }));

      const lines = provenanceLines(item, "item");
      kids.push(
        ui.col(
          { w: "full", gap: 2, pad: 8, fill: "bg-weak", radius: 6 },
          lines.map((ln) => ui.text(ln, { size: 11, color: "text-weak", selectable: true }))
        )
      );
    }

    if (!isCouncilNote) {
      const revBlock = renderTargetRevisionBlock(view, "item", item.id);
      if (revBlock) kids.push(revBlock);
    }

    if (editing) {
      kids.push(
        ui.col({ w: "full", gap: 6, pad: 8, fill: "surface-1", border: "border-strong", radius: 6 }, [
          ui.text("Edit draft (stays pending until approved)", { size: 11, weight: "semibold", color: "text-weak" }),
          fieldEl("review.edit.title", { key: "rev-edit-title", placeholder: "Title", size: "small", w: "full" }),
          fieldEl("review.edit.body", { key: "rev-edit-body", placeholder: "Proposed body (Markdown)", multiline: true, minH: 110, w: "full" }),
          fieldEl("review.edit.reason", { key: "rev-edit-reason", placeholder: "Reason for edit (optional)", size: "small", w: "full" }),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.button({
              text: "Save draft",
              icon: "check",
              variant: "primary",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Saving draft",
              onPress: view.Handler(() => saveReviewEdit("item", item.id)),
            }),
            ui.button({
              text: "Cancel",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                reviewEditKey = "";
                changed.Fire();
              }),
            }),
          ]),
        ])
      );
    }

    const actionButtons: any[] = [];
    if (isCouncilNote) {
      if (noteTargetId && noteTargetPending) {
        // Combined decision: approving the summary also approves the draft it
        // reviews (and rejecting discards the summary + rejects the draft).
        actionButtons.push(
          ui.button({
            text: councilShowDraftLabel(noteTargetKind),
            icon: "eye",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => showCouncilNoteTarget(item)),
          }),
          ui.button({
            text: "Approve draft + save summary",
            icon: "circle-check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Approving draft and saving summary",
            onPress: view.Handler(() => resolveCouncilSummaryDecisionFlow(item, "approve")),
          }),
          ui.button({
            text: "Reject draft + discard summary",
            icon: "circle-x",
            variant: "danger",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Rejecting draft and discarding summary",
            onPress: view.Handler(() => resolveCouncilSummaryDecisionFlow(item, "reject")),
          }),
          ui.button({
            text: editing ? "Editing summary" : "Edit summary",
            icon: "edit",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => startReviewEdit("item", item.id, item)),
          }),
        );
      } else {
        if (noteTargetId) {
          actionButtons.push(
            ui.button({
              text: councilShowDraftLabel(noteTargetKind),
              icon: "eye",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              onPress: view.Handler(() => showCouncilNoteTarget(item)),
            }),
          );
        }
        actionButtons.push(
          ui.button({
            text: "Save summary to memory",
            icon: "circle-check",
            variant: "outline",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => approvePending("item", item.id, item.title, item.scopeSlug, { councilNote: true })),
          }),
          ui.button({
            text: "Discard summary",
            icon: "circle-x",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => rejectPending("item", item.id, item.title, item.scopeSlug, { councilNote: true })),
          }),
          ui.button({
            text: editing ? "Editing summary" : "Edit summary",
            icon: "edit",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => startReviewEdit("item", item.id, item)),
          }),
        );
      }
    } else {
      actionButtons.push(
        ui.button({
          text: "Approve",
          icon: "circle-check",
          variant: "primary",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => approvePending("item", item.id, item.title, item.scopeSlug)),
        }),
        ui.button({
          text: "Reject",
          icon: "circle-x",
          variant: "danger",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => rejectPending("item", item.id, item.title, item.scopeSlug)),
        }),
        ui.button({
          text: editing ? "Editing draft" : "Edit draft",
          icon: "edit",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => startReviewEdit("item", item.id, item)),
        }),
        ui.button({
          text: "Run Council",
          icon: "shield",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Running Council",
          onPress: view.Handler(() => runCouncilOnTarget("item", item.id, item.title)),
        }),
      );
      if (needsFreshRevision(councilHint)) {
        actionButtons.push(
          ui.button({
            text: "Revise & re-review",
            icon: "edit",
            variant: "outline",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Queuing fresh revision",
            onPress: view.Handler(() => freshRevisionFlow("item", item.id, item.title)),
          }),
        );
      }
    }
    actionButtons.push(
      ui.button({
        text: expanded ? "Hide details" : "Details",
        icon: expanded ? "chevron-down" : "chevron-right",
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => {
          reviewExpanded[k] = !expanded;
          changed.Fire();
        }),
      }),
    );
    kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, actionButtons.filter(Boolean)));

    if (expanded) {
      const sk = `review.show:item:${item.id}`;
      const se = ensure(sk, () => rpcData("review.show", { kind: "item", id: item.id }).then((raw: any) => normReviewShow("item", raw)));
      const detailKids: any[] = [];
      if (se.data) {
        const old = se.data.old;
        if (old) {
          detailKids.push(
            ui.col({ w: "full", pad: 8, gap: 4, radius: 6, fill: "status-warning-bg" }, [
              ui.text(`Shadowed existing version: ${old.title}`, { size: 11, weight: "semibold", color: "text-weak" }),
              old.summary || truncateText(old.body, 220)
                ? ui.text(old.summary || truncateText(old.body, 220), { size: 11, color: "text-weak", maxLines: 2 })
                : null,
              markdownEl(view, truncateText(old.body, 2400), { size: 12 }),
            ].filter(Boolean))
          );
        }
        const main = se.data.main || item;
        if (main.body) {
          detailKids.push(
            ui.col({ w: "full", pad: 8, gap: 4, radius: 6, fill: "bg-weak" }, [
              ui.text(isCouncilNote ? "Council review note body" : "Proposed body", { size: 11, weight: "semibold", color: "text-weak" }),
              markdownEl(view, main.body, { size: 12 }),
            ])
          );
        }
        if (main.aliases && main.aliases.length) {
          detailKids.push(ui.text(`Aliases: ${main.aliases.join(", ")}`, { size: 11, color: "text-weak" }));
        }
        const attrs = isObj(main.attributes) ? main.attributes : {};
        if (Object.keys(attrs).length) {
          detailKids.push(
            ui.col({ w: "full", gap: 4 }, [
              ui.text("Attributes", { size: 11, weight: "semibold", color: "text-weak" }),
              ui.code({ content: fmtJson(attrs, 5000), language: "json", wrap: true, maxLines: 12 }),
            ])
          );
        }
        if (se.error) detailKids.push(ui.text(`Could not refresh details: ${se.error}`, { size: 11, color: "status-danger-strong" }));
      } else if (se.error) {
        detailKids.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`Could not load details: ${se.error}`, { size: 11, color: "status-danger-strong", grow: 1, maxLines: 2 }),
            ui.button({ text: "Retry", size: "small", variant: "outline", onPress: view.Handler(() => retryKeys([sk])) }),
          ])
        );
      } else {
        detailKids.push(inlineLoading("Loading details…"));
      }
      if (detailKids.length) kids.push(ui.col({ w: "full", gap: 6 }, detailKids));
    }

    return card(kids, { gap: 7 });
  }

  function renderReviewEpisodeCard(view: any, ep: any, councilHint?: any): any {
    const k = `episode:${ep.id}`;
    const expanded = !!reviewExpanded[k];
    const editing = reviewEditKey === k;
    const kids: any[] = [];

    kids.push(
      ui.row({ w: "full", gap: 8, align: "start" }, [
        ui.text(ep.title, { size: 13, weight: "semibold", color: "text-strong", grow: 1 }),
        ui.text(fmtRel(ep.endedAt), { size: 11, color: "text-weaker", noWrap: true }),
      ])
    );
    kids.push(
      metaBadgeRow([
        statusBadge(ep.status || "pending_review"),
        reviewOriginBadge(ep),
        badgeEl("handoff", "neutral"),
        ...verificationBadges(false, ep.verificationTags),
        scopeBadge(ep.scopeSlug),
        badgeEl(`sensitivity ${ep.sensitivity}`, "subtle"),
        ep.agentId ? badgeEl(`agent ${ep.agentId}`, "subtle") : null,
      ])
    );
    if (ep.summary) kids.push(ui.text(ep.summary, { size: 12, color: "text-weak", maxLines: 4 }));
    if (councilHint) kids.push(renderCouncilHintRow(view, councilHint));

    const lines = provenanceLines(ep, "episode");
    kids.push(
      ui.col(
        { w: "full", gap: 2, pad: 8, fill: "bg-weak", radius: 6 },
        lines.map((ln) => ui.text(ln, { size: 11, color: "text-weak", selectable: true }))
      )
    );
    const epRevBlock = renderTargetRevisionBlock(view, "episode", ep.id);
    if (epRevBlock) kids.push(epRevBlock);

    if (editing) {
      kids.push(
        ui.col({ w: "full", gap: 6, pad: 8, fill: "surface-1", border: "border-strong", radius: 6 }, [
          ui.text("Edit handoff draft (stays pending until approved)", { size: 11, weight: "semibold", color: "text-weak" }),
          fieldEl("review.edit.title", { key: "rev-edit-title", placeholder: "Title", size: "small", w: "full" }),
          fieldEl("review.edit.body", { key: "rev-edit-body", placeholder: "Handoff summary", multiline: true, minH: 110, w: "full" }),
          fieldEl("review.edit.reason", { key: "rev-edit-reason", placeholder: "Reason for edit (optional)", size: "small", w: "full" }),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.button({
              text: "Save draft",
              icon: "check",
              variant: "primary",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Saving draft",
              onPress: view.Handler(() => saveReviewEdit("episode", ep.id)),
            }),
            ui.button({
              text: "Cancel",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                reviewEditKey = "";
                changed.Fire();
              }),
            }),
          ]),
        ])
      );
    }

    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({
          text: "Approve",
          icon: "circle-check",
          variant: "primary",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => approvePending("episode", ep.id, ep.title, ep.scopeSlug)),
        }),
        ui.button({
          text: "Reject",
          icon: "circle-x",
          variant: "danger",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => rejectPending("episode", ep.id, ep.title, ep.scopeSlug)),
        }),
        ui.button({
          text: editing ? "Editing draft" : "Edit draft",
          icon: "edit",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => startReviewEdit("episode", ep.id, ep)),
        }),
        ui.button({
          text: "Run Council",
          icon: "shield",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Running Council",
          onPress: view.Handler(() => runCouncilOnTarget("episode", ep.id, ep.title)),
        }),
        needsFreshRevision(councilHint)
          ? ui.button({
              text: "Revise & re-review",
              icon: "edit",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Queuing fresh revision",
              onPress: view.Handler(() => freshRevisionFlow("episode", ep.id, ep.title)),
            })
          : null,
        ui.button({
          text: expanded ? "Hide details" : "Details",
          icon: expanded ? "chevron-down" : "chevron-right",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => {
            reviewExpanded[k] = !expanded;
            changed.Fire();
          }),
        }),
        ep.sessionId
          ? ui.button({
              text: "Open session",
              icon: "sessions-stack",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => openSessionInMain(ep.sessionId, ep.directory)),
            })
          : null,
      ].filter(Boolean))
    );

    if (expanded) {
      const sk = `review.show:episode:${ep.id}`;
      const se = ensure(sk, () => rpcData("review.show", { kind: "episode", id: ep.id }).then((raw: any) => normReviewShow("episode", raw)));
      const detailKids: any[] = [];
      if (se.data) {
        const old = se.data.old;
        if (old) {
          detailKids.push(
            ui.col({ w: "full", pad: 8, gap: 4, radius: 6, fill: "status-warning-bg" }, [
              ui.text(`Existing handoff for this session: ${old.title}`, { size: 11, weight: "semibold", color: "text-weak" }),
              ui.text(old.summary || truncateText(old.body, 240), { size: 11, color: "text-weak", maxLines: 3 }),
            ])
          );
        }
        const main = se.data.main || ep;
        detailKids.push(
          ui.col({ w: "full", pad: 8, gap: 4, radius: 6, fill: "bg-weak" }, [
            ui.text("Proposed handoff", { size: 11, weight: "semibold", color: "text-weak" }),
            markdownEl(view, main.body || main.summary || "_No summary._", { size: 12 }),
          ])
        );
        const meta = isObj(main.metadata) ? main.metadata : {};
        if (Object.keys(meta).length) {
          detailKids.push(
            ui.col({ w: "full", gap: 4 }, [
              ui.text("Metadata", { size: 11, weight: "semibold", color: "text-weak" }),
              ui.code({ content: fmtJson(meta, 5000), language: "json", wrap: true, maxLines: 12 }),
            ])
          );
        }
        if (se.error) detailKids.push(ui.text(`Could not refresh details: ${se.error}`, { size: 11, color: "status-danger-strong" }));
      } else if (se.error) {
        detailKids.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`Could not load details: ${se.error}`, { size: 11, color: "status-danger-strong", grow: 1, maxLines: 2 }),
            ui.button({ text: "Retry", size: "small", variant: "outline", onPress: view.Handler(() => retryKeys([sk])) }),
          ])
        );
      } else {
        detailKids.push(inlineLoading("Loading details…"));
      }
      if (detailKids.length) kids.push(ui.col({ w: "full", gap: 6 }, detailKids));
    }

    return card(kids, { gap: 7 });
  }

  function renderReviewPageCard(view: any, page: any, councilHint?: any): any {
    const k = `page:${page.id}`;
    const expanded = !!reviewExpanded[k];
    const editing = reviewEditKey === k;
    const kids: any[] = [];
    kids.push(
      ui.row({ w: "full", gap: 8, align: "start" }, [
        ui.text(page.title, { size: 13, weight: "semibold", color: "text-strong", grow: 1, maxLines: 2 }),
        ui.text(fmtRel(page.createdAt || page.updatedAt), { size: 11, color: "text-weaker", noWrap: true }),
      ])
    );
    kids.push(
      metaBadgeRow([
        statusBadge(page.status || "pending_review"),
        reviewOriginBadge(page),
        badgeEl(page.origin || "agent_write", "subtle"),
        page.pageId ? badgeEl("update live page", "warning") : badgeEl("new page", "accent"),
        scopeBadge(page.scopeSlug),
        badgeEl(`sensitivity ${page.sensitivity}`, "subtle"),
        page.pageId ? badgeEl(`base v${page.baseVersion}`, "subtle") : null,
      ])
    );
    if (councilHint) kids.push(renderCouncilHintRow(view, councilHint));
    kids.push(ui.text(`slug: ${page.slug}${page.pageId ? ` · updates live page ${idShort(page.pageId)}` : " · new page (not live until approved)"}`, { size: 11, color: "text-weaker", selectable: true }));
    if (page.body) kids.push(ui.text(truncateText(page.body, 320), { size: 12, color: "text-weak", maxLines: 3 }));
    const lines = provenanceLines(page, "page");
    kids.push(
      ui.col(
        { w: "full", gap: 2, pad: 8, fill: "bg-weak", radius: 6 },
        lines.map((ln: string) => ui.text(ln, { size: 11, color: "text-weak", selectable: true }))
      )
    );
    if (expanded) {
      kids.push(
        ui.col({ w: "full", pad: 8, gap: 4, radius: 6, fill: "bg-weak" }, [
          ui.text("Proposed page body", { size: 11, weight: "semibold", color: "text-weak" }),
          markdownEl(view, page.body || "_Empty page._", { size: 12 }),
          page.aliases && page.aliases.length ? ui.text(`Aliases: ${page.aliases.join(", ")}`, { size: 11, color: "text-weak" }) : null,
        ].filter(Boolean))
      );
    }
    const pageRevBlock = renderTargetRevisionBlock(view, "wiki_page", page.id);
    if (pageRevBlock) kids.push(pageRevBlock);
    if (editing) {
      kids.push(
        ui.col({ w: "full", gap: 6, pad: 8, fill: "surface-1", border: "border-strong", radius: 6 }, [
          ui.text("Edit page draft (stays pending; live page is untouched until approval)", { size: 11, weight: "semibold", color: "text-weak" }),
          fieldEl("review.edit.title", { key: "rev-edit-title", placeholder: "Title", size: "small", w: "full" }),
          fieldEl("review.edit.body", { key: "rev-edit-body", placeholder: "Proposed page body (Markdown)", multiline: true, minH: 110, w: "full" }),
          fieldEl("review.edit.reason", { key: "rev-edit-reason", placeholder: "Reason for edit (optional)", size: "small", w: "full" }),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.button({
              text: "Save draft",
              icon: "check",
              variant: "primary",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Saving draft",
              onPress: view.Handler(() => saveReviewEdit("page", page.id)),
            }),
            ui.button({
              text: "Cancel",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                reviewEditKey = "";
                changed.Fire();
              }),
            }),
          ]),
        ])
      );
    }
    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({
          text: "Approve",
          icon: "circle-check",
          variant: "primary",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => approvePending("page", page.id, page.title, page.scopeSlug)),
        }),
        ui.button({
          text: "Reject",
          icon: "circle-x",
          variant: "danger",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => rejectPending("page", page.id, page.title, page.scopeSlug)),
        }),
        ui.button({
          text: editing ? "Editing draft" : "Edit draft",
          icon: "edit",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => startReviewEdit("page", page.id, page)),
        }),
        ui.button({
          text: "Run Council",
          icon: "shield",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Running Council",
          onPress: view.Handler(() => runCouncilOnTarget("wiki_page", page.id, page.title)),
        }),
        needsFreshRevision(councilHint)
          ? ui.button({
              text: "Revise & re-review",
              icon: "edit",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Queuing fresh revision",
              onPress: view.Handler(() => freshRevisionFlow("wiki_page", page.id, page.title)),
            })
          : null,
        ui.button({
          text: expanded ? "Hide details" : "Details",
          icon: expanded ? "chevron-down" : "chevron-right",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => {
            reviewExpanded[k] = !expanded;
            changed.Fire();
          }),
        }),
      ].filter(Boolean))
    );
    return card(kids, { gap: 7 });
  }

  function reviewPriorityFor(run: any): string {
    if (!run || !isObj(run)) return "unreviewed";
    const action = String(pick(run, ["finalAction", "final_action"]) || "");
    const verdict = String(pick(run, ["verdict"]) || "");
    const reason = String(pick(run, ["finalReason", "final_reason"]) || "");
    const lower = reason.toLowerCase();
    if (lower.includes("sensitivity")) return "sensitive";
    if (lower.includes("no usable source session") || lower.includes("source session is unavailable") || lower.includes("source session is archived") || lower.includes("no_session")) return "blocked";
    if (verdict === "needs_changes" || action === "sent_back" || lower.includes("needs_changes")) return "revise";
    if (action === "escalated" || verdict === "escalate" || lower.includes("escalat") || lower.includes("missing/failed reviewer") || lower.includes("policy escalation")) return "owner";
    return "owner";
  }

  function reviewPriorityMeta(key: string): { label: string; variant: string } {
    if (key === "sensitive") return { label: "Owner-only sensitive", variant: "danger" };
    if (key === "blocked") return { label: "Blocked (no usable source session)", variant: "warning" };
    if (key === "revise") return { label: "Needs revision", variant: "warning" };
    if (key === "owner") return { label: "Owner decision", variant: "accent" };
    if (key === "unreviewed") return { label: "Not reviewed by Council", variant: "subtle" };
    return { label: "Other", variant: "neutral" };
  }

  function reviewGroupInfo(entry: any, kind: string): { key: string; label: string } {
    const m = isObj(entry.metadata) ? entry.metadata : {};
    const origin = reviewOrigin(entry).key;
    if (origin === "session_miner") {
      const sid = str(m, ["opencodeSessionId", "opencode_session_id", "sessionId", "session_id"]) || (entry.sessionId ? String(entry.sessionId) : "");
      const stitle = str(m, ["sessionTitle", "session_title"]);
      const label = stitle || (sid ? `session ${idShort(sid)}` : "unknown session");
      return { key: `session_miner:${sid || stitle || entry.id}`, label: `Session mined: ${label}` };
    }
    if (origin === "dream") {
      const runId = str(m, ["dreamRunId", "dream_run_id"]);
      return { key: `dream:${runId || entry.id}`, label: runId ? `Dream run ${idShort(runId)}` : "Dream candidates" };
    }
    if (origin === "council") return { key: "council_notes", label: "Council review notes" };
    if (origin === "manual") return { key: "manual", label: "Manual drafts" };
    return { key: `other:${origin}:${kind}`, label: reviewOrigin(entry).label };
  }

  function renderReviewGroups(
    view: any,
    kind: string,
    entries: any[],
    latestCouncilByTarget: Record<string, any>,
    renderCard: (entry: any, hint: any) => any,
    runKeyPrefix: string,
  ): any[] {
    if (reviewLayout === "flat") {
      return entries.map((entry) => renderCard(entry, latestCouncilByTarget[`${runKeyPrefix}:${entry.id}`]));
    }
    const groups: Array<{ key: string; label: string; entries: any[] }> = [];
    const byKey: Record<string, { key: string; label: string; entries: any[] }> = {};
    for (const entry of entries) {
      const info = reviewGroupInfo(entry, kind);
      if (!byKey[info.key]) {
        byKey[info.key] = { key: info.key, label: info.label, entries: [] };
        groups.push(byKey[info.key]);
      }
      byKey[info.key].entries.push(entry);
    }
    const nodes: any[] = [];
    for (const group of groups) {
      if (group.entries.length === 1) {
        nodes.push(renderCard(group.entries[0], latestCouncilByTarget[`${runKeyPrefix}:${group.entries[0].id}`]));
        continue;
      }
      const expanded = reviewGroupOpen[group.key] !== undefined ? !!reviewGroupOpen[group.key] : group.entries.length <= 3;
      let groupQueued = 0;
      let groupRunning = 0;
      for (const entry of group.entries) {
        const st = latestCouncilByTarget[`${runKeyPrefix}:${entry.id}`]?.status;
        if (st === "queued") groupQueued += 1;
        else if (st === "running") groupRunning += 1;
      }
      nodes.push(
        card([
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            groupQueued + groupRunning > 0 ? ui.loader({ size: 12 }) : null,
            ui.text(group.label, { size: 12, weight: "semibold", color: "text-strong", grow: 1, minW: 140, maxLines: 2 }),
            badgeEl(`${group.entries.length} pending`, "warning"),
            groupRunning > 0 ? badgeEl(`${groupRunning} reviewing`, "accent", "shield") : null,
            groupQueued > 0 ? badgeEl(`${groupQueued} queued`, "subtle") : null,
            ui.button({
              text: expanded ? "Hide" : "Show",
              icon: expanded ? "chevron-down" : "chevron-right",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                reviewGroupOpen[group.key] = !expanded;
                changed.Fire();
              }),
            }),
            ui.button({
              text: "Approve all",
              icon: "circle-check",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              onPress: view.Handler(() => bulkReviewFlow(kind, group.entries, "approve")),
            }),
            ui.button({
              text: "Reject all",
              icon: "circle-x",
              variant: "ghost",
              size: "small",
              disabled: !!busyAction,
              onPress: view.Handler(() => bulkReviewFlow(kind, group.entries, "reject")),
            }),
          ]),
        ], { gap: 4, pad: 7 })
      );
      if (expanded) {
        for (const entry of group.entries) {
          nodes.push(renderCard(entry, latestCouncilByTarget[`${runKeyPrefix}:${entry.id}`]));
        }
      }
    }
    return nodes;
  }

  function renderReview(view: any, L: any): any {
    const e = ensure("review.list", loadReviewList);
    if (!e.data && e.error) return errorState(view, e.error, ["review.list"], "Couldn't load the review queue");
    if (!e.data) return loadingState("Loading review queue…");
    const r = e.data;
    const items = Array.isArray(r.items) ? r.items : [];
    const episodes = Array.isArray(r.episodes) ? r.episodes : [];
    const pages = Array.isArray(r.pages) ? r.pages : [];
    const total = r.counts && typeof r.counts.total === "number" ? r.counts.total : items.length + episodes.length + pages.length;
    const councilEntry = ensure("council.list:all", () => loadCouncilRuns(""));
    ensure("council.revisions", loadCouncilRevisions);
    const councilRuns = councilEntry.data && Array.isArray(councilEntry.data.runs) ? councilEntry.data.runs : [];
    const latestCouncilByTarget: any = {};
    for (const run of councilRuns) {
      const key = `${run.targetKind}:${run.targetId}`;
      if (!latestCouncilByTarget[key]) latestCouncilByTarget[key] = run;
    }
    const queuedCouncilRuns = councilRuns
      .filter((r: any) => r.status === "queued")
      .slice()
      .sort((a: any, b: any) => Date.parse(String(a.createdAt || "")) - Date.parse(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)));
    queuedCouncilRuns.forEach((r: any, idx: number) => {
      r.__queuePosition = idx + 1;
      r.__queueTotal = queuedCouncilRuns.length;
    });
    let councilQueuedCount = 0;
    let councilRunningCount = 0;
    for (const entry of [...items, ...episodes, ...pages]) {
      const prefix = episodes.includes(entry) ? "episode" : pages.includes(entry) ? "wiki_page" : "item";
      const st = latestCouncilByTarget[`${prefix}:${entry.id}`]?.status;
      if (st === "queued") councilQueuedCount += 1;
      else if (st === "running") councilRunningCount += 1;
    }
    const originCounts: Record<string, number> = { council: 0, dream: 0, session_miner: 0, manual: 0, other: 0 };
    for (const it of items) {
      const k = reviewOrigin(it).key;
      originCounts[k] = (originCounts[k] || 0) + 1;
    }
    for (const ep of episodes) {
      const k = reviewOrigin(ep).key;
      originCounts[k] = (originCounts[k] || 0) + 1;
    }
    for (const pg of pages) {
      const k = reviewOrigin(pg).key;
      originCounts[k] = (originCounts[k] || 0) + 1;
    }
    const focus = reviewFocus && reviewFocus.id ? reviewFocus : null;
    const focusKind = focus && focus.kind === "episode" ? "episode" : focus && focus.kind === "page" ? "page" : "item";
    const focusKey = focus ? `${focusKind}:${focus.id}` : "";
    const focusItem =
      focus && focusKind === "item" ? items.find((x: any) => String(x.id) === String(focus.id)) || null : null;
    const focusEpisode =
      focus && focusKind === "episode" ? episodes.find((x: any) => String(x.id) === String(focus.id)) || null : null;
    const focusPage =
      focus && focusKind === "page" ? pages.find((x: any) => String(x.id) === String(focus.id)) || null : null;
    const matchesSource = (entry: any) => reviewSource === "all" || reviewOrigin(entry).key === reviewSource;
    const priorityCounts: Record<string, number> = { revise: 0, blocked: 0, sensitive: 0, owner: 0, unreviewed: 0 };
    for (const it of items) {
      const pk = reviewPriorityFor(latestCouncilByTarget[`item:${it.id}`]);
      priorityCounts[pk] = (priorityCounts[pk] || 0) + 1;
    }
    for (const ep of episodes) {
      const pk = reviewPriorityFor(latestCouncilByTarget[`episode:${ep.id}`]);
      priorityCounts[pk] = (priorityCounts[pk] || 0) + 1;
    }
    for (const pg of pages) {
      const pk = reviewPriorityFor(latestCouncilByTarget[`wiki_page:${pg.id}`]);
      priorityCounts[pk] = (priorityCounts[pk] || 0) + 1;
    }
    const matchesPriority = (entry: any, runKey: string) =>
      reviewPriority === "all" || reviewPriorityFor(latestCouncilByTarget[runKey]) === reviewPriority;
    const shownItems = sortReviewEntries(
      items.filter((x: any) => matchesSource(x) && matchesPriority(x, `item:${x.id}`)),
    ).filter((x: any) => !focus || `item:${x.id}` !== focusKey);
    const shownEpisodes = sortReviewEntries(
      episodes.filter((x: any) => matchesSource(x) && matchesPriority(x, `episode:${x.id}`)),
    ).filter((x: any) => !focus || `episode:${x.id}` !== focusKey);
    const shownPages = sortReviewEntries(
      pages.filter((x: any) => matchesSource(x) && matchesPriority(x, `wiki_page:${x.id}`)),
    ).filter((x: any) => !focus || `page:${x.id}` !== focusKey);

    const kids: any[] = [];
    if (e.error) kids.push(staleBanner(view, e.error, ["review.list"]));
    if (e.loading) kids.push(inlineLoading("Refreshing review queue…"));

    kids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true, px: 2 }, [
        ui.text(
          `${plural(r.counts ? r.counts.items : items.length, "memory candidate")} · ${plural(r.counts ? r.counts.episodes : episodes.length, "handoff proposal")} · ${fmtNum(total)} pending`,
          { size: 12, color: "text-weak", grow: 1, minW: 160 }
        ),
        ui.button({
          text: "Refresh",
          icon: "refresh",
          size: "small",
          variant: "outline",
          disabled: !!busyAction,
          onPress: view.Handler(() => {
            invalidatePrefix("review.list");
            invalidatePrefix("review.");
            changed.Fire();
          }),
        }),
      ])
    );
    const sortOptions = [
      { value: "newest", label: "Newest first" },
      { value: "oldest", label: "Oldest first" },
      { value: "title", label: "Title A-Z" },
      { value: "confidence", label: "Confidence high-low" },
    ];
    const sourceOptions = [
      { value: "all", label: `All sources (${items.length + episodes.length + pages.length})` },
      { value: "council", label: `Council synthesis (${originCounts.council || 0})` },
      { value: "dream", label: `Dream (${originCounts.dream || 0})` },
      { value: "session_miner", label: `Session mined (${originCounts.session_miner || 0})` },
      { value: "manual", label: `Manual (${originCounts.manual || 0})` },
      { value: "other", label: `Other (${originCounts.other || 0})` },
    ];
    const priorityOptions = [
      { value: "all", label: `All priorities (${items.length + episodes.length + pages.length})` },
      { value: "blocked", label: `Blocked: no source session (${priorityCounts.blocked || 0})` },
      { value: "revise", label: `Needs revision (${priorityCounts.revise || 0})` },
      { value: "sensitive", label: `Owner-only sensitive (${priorityCounts.sensitive || 0})` },
      { value: "owner", label: `Owner decision (${priorityCounts.owner || 0})` },
      { value: "unreviewed", label: `Not reviewed by Council (${priorityCounts.unreviewed || 0})` },
    ];
    kids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true, px: 2 }, [
        ui.select({
          key: "review-sort",
          value: reviewSort,
          options: sortOptions,
          w: 150,
          onChange: view.Handler((ev: any) => {
            reviewSort = String((ev && ev.value) || "newest");
            changed.Fire();
          }),
        }),
        ui.select({
          key: "review-source",
          value: reviewSource,
          options: sourceOptions,
          w: 176,
          onChange: view.Handler((ev: any) => {
            reviewSource = String((ev && ev.value) || "all");
            changed.Fire();
          }),
        }),
        ui.select({
          key: "review-priority",
          value: reviewPriority,
          options: priorityOptions,
          w: 220,
          onChange: view.Handler((ev: any) => {
            reviewPriority = String((ev && ev.value) || "all");
            changed.Fire();
          }),
        }),
        ui.select({
          key: "review-layout",
          value: reviewLayout,
          options: [
            { value: "grouped", label: "Grouped by session/run" },
            { value: "flat", label: "Flat list" },
          ],
          w: 170,
          onChange: view.Handler((ev: any) => {
            reviewLayout = String((ev && ev.value) || "grouped");
            changed.Fire();
          }),
        }),
        ui.text(`Showing ${fmtNum(shownItems.length + shownEpisodes.length + shownPages.length)} of ${fmtNum(total)}`, {
          size: 11,
          color: "text-weaker",
          grow: 1,
          minW: 90,
        }),
        reviewSource !== "all" || reviewSort !== "newest" || reviewPriority !== "all" || reviewLayout !== "grouped" || !!focus
          ? ui.button({
              text: "Reset view",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                reviewSort = "newest";
                reviewSource = "all";
                reviewPriority = "all";
                reviewLayout = "grouped";
                reviewFocus = null;
                reviewScrollNonce += 1;
                changed.Fire();
              }),
            })
          : null,
      ].filter(Boolean))
    );
    kids.push(
      metaBadgeRow([
        badgeEl(`Needs revision: ${priorityCounts.revise || 0}`, (priorityCounts.revise || 0) > 0 ? "warning" : "subtle"),
        badgeEl(`Blocked no session: ${priorityCounts.blocked || 0}`, (priorityCounts.blocked || 0) > 0 ? "warning" : "subtle"),
        badgeEl(`Owner decision: ${priorityCounts.owner || 0}`, (priorityCounts.owner || 0) > 0 ? "accent" : "subtle"),
        badgeEl(`Owner-only sensitive: ${priorityCounts.sensitive || 0}`, (priorityCounts.sensitive || 0) > 0 ? "danger" : "subtle"),
        badgeEl(`Not reviewed: ${priorityCounts.unreviewed || 0}`, "subtle"),
      ])
    );
    if (councilQueuedCount + councilRunningCount > 0) {
      kids.push(
        ui.row(
          { w: "full", gap: 8, align: "center", wrap: true, pad: 7, radius: 7, fill: "surface-1", border: "border-weak" },
          [
            ui.loader({ size: 14 }),
            badgeEl(`Council working: ${councilRunningCount} reviewing`, councilRunningCount > 0 ? "accent" : "subtle", "shield"),
            badgeEl(`${councilQueuedCount} queued`, councilQueuedCount > 0 ? "accent" : "subtle", "clock"),
            ui.text("Dream/agent candidates are auto-queued for Council review. This page refreshes every ~25s; queued/running cards show progress and update automatically.", {
              size: 11,
              color: "text-weak",
              grow: 1,
              minW: 220,
            }),
          ],
        )
      );
    }
    kids.push(
      ui.text("Owner/Council decisions are audited. Approved memories become active and searchable; approved handoffs become active episodes; approved page drafts publish or swap the live page. Sensitive drafts stay in the owner queue.", {
        size: 11,
        color: "text-weaker",
      })
    );

    if (focus) {
      const focusKids: any[] = [
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          badgeEl("Draft linked to Council summary", "accent"),
          badgeEl(String(focus.label || "draft"), "neutral"),
          ui.text(`Pinned at the top of Review (${String(focus.label || "draft")}).`, { size: 11, color: "text-weak", grow: 1 }),
          ui.button({
            text: "Back to full queue",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(() => {
              reviewFocus = null;
              reviewScrollNonce += 1;
              changed.Fire();
            }),
          }),
        ]),
      ];
      if (focusItem) {
        focusKids.push(renderReviewItemCard(view, focusItem, latestCouncilByTarget[`item:${focusItem.id}`]));
      } else if (focusEpisode) {
        focusKids.push(renderReviewEpisodeCard(view, focusEpisode, latestCouncilByTarget[`episode:${focusEpisode.id}`]));
      } else if (focusPage) {
        focusKids.push(renderReviewPageCard(view, focusPage, latestCouncilByTarget[`wiki_page:${focusPage.id}`]));
      } else {
        focusKids.push(
          ui.text("The reviewed draft is no longer pending in Review (it may have been approved or rejected already).", {
            size: 12,
            color: "text-weaker",
          }),
        );
      }
      kids.push(ui.col({ w: "full", gap: 6 }, focusKids));
    }

    {
      const ontE = ensure("ontology.drafts", loadOntologyDraftsData);
      const ontD = ontE.data;
      const ontPending = ontD ? (ontD.terms.length + ontD.joins.length + ontD.attributes.length) : 0;
      if (ontPending > 0) {
        kids.push(
          ui.row({ w: "full", px: 8, py: 6, gap: 8, align: "center", radius: 8, fill: "surface-1", border: "border-weak" }, [
            badgeEl("Ontology", "accent"),
            ui.text(`${plural(ontPending, "ontology draft")} waiting for certification`, { size: 12, color: "text-weak", grow: 1 }),
            ui.button({
              text: "Open ontology drafts",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => {
                ontologySub = "drafts";
                goTab("ontology");
              }),
            }),
          ])
        );
      }
    }

    kids.push(
      sectionHeader("Memory candidates", [
        badgeEl(items.length === shownItems.length ? String(shownItems.length) : `${shownItems.length} / ${items.length}`, shownItems.length ? "warning" : "subtle"),
      ], "")
    );
    if (!shownItems.length) {
      kids.push(card([ui.text(items.length ? "No memory candidates match this filter." : "No memory candidates waiting for review.", { size: 12, color: "text-weaker" })]));
    } else {
      for (const node of renderReviewGroups(
        view,
        "item",
        shownItems,
        latestCouncilByTarget,
        (entry: any, hint: any) => renderReviewItemCard(view, entry, hint),
        "item",
      )) {
        if (node) kids.push(node);
      }
    }

    kids.push(
      sectionHeader("Handoff proposals", [
        badgeEl(episodes.length === shownEpisodes.length ? String(shownEpisodes.length) : `${shownEpisodes.length} / ${episodes.length}`, shownEpisodes.length ? "warning" : "subtle"),
      ], "")
    );
    if (!shownEpisodes.length) {
      kids.push(card([ui.text(episodes.length ? "No handoff proposals match this filter." : "No handoff proposals waiting for review.", { size: 12, color: "text-weaker" })]));
    } else {
      for (const node of renderReviewGroups(
        view,
        "episode",
        shownEpisodes,
        latestCouncilByTarget,
        (entry: any, hint: any) => renderReviewEpisodeCard(view, entry, hint),
        "episode",
      )) {
        if (node) kids.push(node);
      }
    }

    kids.push(
      sectionHeader("Page drafts", [
        badgeEl(pages.length === shownPages.length ? String(shownPages.length) : `${shownPages.length} / ${pages.length}`, shownPages.length ? "warning" : "subtle"),
      ], "")
    );
    if (!shownPages.length) {
      kids.push(card([ui.text(pages.length ? "No page drafts match this filter." : "No page drafts waiting for review.", { size: 12, color: "text-weaker" })]));
    } else {
      for (const node of renderReviewGroups(
        view,
        "page",
        shownPages,
        latestCouncilByTarget,
        (entry: any, hint: any) => renderReviewPageCard(view, entry, hint),
        "wiki_page",
      )) {
        if (node) kids.push(node);
      }
    }

    return ui.col({ key: "review-scroll-" + reviewScrollNonce, w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 10, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Pages view (list, Markdown detail, edit/preview, verify, new page)
  // -------------------------------------------------------------------------

  function slugifyTitle(title: string): string {
    return String(title || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80);
  }

  function savedPageFrom(j: any, fallbackSlug?: string): any {
    const root = isObj(j) && isObj(j.data) ? j.data : j;
    if (isObj(root) && isObj(root.page)) return normPage(root.page);
    if (isObj(root) && (root.id || root.slug || root.title)) return normPage(root);
    if (fallbackSlug) return { id: "", slug: fallbackSlug };
    return null;
  }

  function loadPagesList(): Promise<any> {
    const input: any = { limit: 100 };
    if (pagesQuery) input.q = pagesQuery;
    return rpcData("pages.list", input).then((raw: any) => ({
      pages: listFrom(raw, ["pages", "items", "rows"])
        .map(normPage)
        .filter((p: any) => p.id || p.slug || p.title),
    }));
  }

  function loadPageDetail(key: string): Promise<any> {
    return rpcData("pages.get", { id: key }).then(normPageDetail);
  }

  function openPageNewForm(open?: boolean): void {
    const next = open === undefined ? !pagesNew : !!open;
    pagesNew = next;
    if (next) {
      setEditorText("pages.new.title", "");
      setEditorText("pages.new.slug", "");
      setEditorText("pages.new.body", "");
      setEditorText("pages.new.aliases", "");
      pagesNewScope = defaultScope();
      pagesNewSens = defaultScopeSensitivity(pagesNewScope);
    }
    changed.Fire();
  }

  async function submitNewPage(): Promise<void> {
    const title = editorText("pages.new.title").trim();
    const slug = editorText("pages.new.slug").trim();
    const body = editorText("pages.new.body");
    const aliases = aliasesFromEditor("pages.new.aliases");
    if (!title) {
      setError("Page title is required.");
      return;
    }
    if (!body.trim()) {
      setError("Page body is required.");
      return;
    }
    const scope = pagesNewScope || defaultScope();
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save new page?",
        body: `${title} · ${scope} · sensitivity ${pagesNewSens}${slug ? ` · slug ${slug}` : ""}\n\nThe page is chunked and embedded for retrieval.`,
        confirmLabel: "Save page",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving page", async () => {
      const input: any = {
        title,
        slug: slug || slugifyTitle(title),
        body,
        scope,
        sensitivity: clampInt(pagesNewSens, 1, 4, 2),
        aliases,
      };
      const res = await rpc("pages.save", input);
      assertOk(res);
      const saved = savedPageFrom(res.json, input.slug);
      setEditorText("pages.new.title", "");
      setEditorText("pages.new.slug", "");
      setEditorText("pages.new.body", "");
      setEditorText("pages.new.aliases", "");
      pagesNew = false;
      if (saved) pagesSelectedKey = String(saved.id || saved.slug);
      invalidateAll();
      changed.Fire();
      setNotice("Page saved");
    });
  }

  function startPageEdit(page: any): void {
    setEditorText("page.title", page.title || "");
    setEditorText("page.body", page.body || "");
    setEditorText("page.aliases", (page.aliases || []).join(", "));
    pagesEditScope = page.scopeSlug || defaultScope();
    pagesEditSens = clampInt(page.sensitivity || defaultScopeSensitivity(pagesEditScope), 1, 4, 2);
    pagesEditMode = "edit";
    pagesPreviewText = "";
    pagesEdit = true;
    changed.Fire();
  }

  function cancelPageEdit(): void {
    pagesEdit = false;
    pagesEditMode = "edit";
    pagesPreviewText = "";
    changed.Fire();
  }

  function setPageEditMode(mode: string): void {
    pagesEditMode = mode === "preview" ? "preview" : "edit";
    if (pagesEditMode === "preview") pagesPreviewText = editorText("page.body");
    changed.Fire();
  }

  async function submitPageEdit(page: any): Promise<void> {
    const title = editorText("page.title").trim();
    const body = editorText("page.body");
    const aliases = aliasesFromEditor("page.aliases");
    if (!title) {
      setError("Page title is required.");
      return;
    }
    if (!body.trim()) {
      setError("Page body is required.");
      return;
    }
    const scope = pagesEditScope || page.scopeSlug || defaultScope();
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Save page changes?",
        body: `“${title}” will bump to version ${Number(page.version || 0) + 1} and clear verification until you verify again.`,
        confirmLabel: "Save page",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Saving page", async () => {
      const res = await rpc("pages.save", {
        slug: page.slug,
        title,
        body,
        scope,
        sensitivity: clampInt(pagesEditSens, 1, 4, 2),
        aliases,
        compiledFrom: page.compiledFrom || [],
      });
      assertOk(res);
      const saved = savedPageFrom(res.json, page.slug);
      pagesEdit = false;
      pagesEditMode = "edit";
      pagesPreviewText = "";
      if (saved && saved.id) pagesSelectedKey = String(saved.id);
      invalidateAll();
      changed.Fire();
      setNotice("Page saved");
    });
  }

  async function setPageVerifiedFlow(page: any, verified: boolean): Promise<void> {
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: verified ? "Verify this page?" : "Unverify this page?",
        body: verified ? `Mark “${page.title}” as owner-verified.` : `Remove owner verification from “${page.title}”?`,
        confirmLabel: verified ? "Verify" : "Unverify",
        cancelLabel: "Cancel",
        destructive: !verified,
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(verified ? "Verifying page" : "Unverifying page", async () => {
      // pages.verify / pages.unverify take { id, slug?, idOrSlug? } — no `verified` field in the RPC schema.
      const res = await rpc(verified ? "pages.verify" : "pages.unverify", { id: page.id });
      assertOk(res);
      invalidatePrefix("pages.");
      invalidatePrefix("overview");
      changed.Fire();
      setNotice(verified ? "Page verified" : "Verification removed");
    });
  }

  function renderPagesNewForm(view: any): any {
    const scopeVal = pagesNewScope || defaultScope();
    return card(
      [
        sectionHeader("New page", [ui.text("Saved through pages.save", { size: 11, color: "text-weaker" })]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          fieldEl("pages.new.title", { key: "pages-new-title", placeholder: "Title", grow: 2, minW: 180, size: "small" }),
          fieldEl("pages.new.slug", { key: "pages-new-slug", placeholder: "Slug (optional, derived from title)", grow: 1, minW: 150, size: "small" }),
        ]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          fieldEl("pages.new.aliases", { key: "pages-new-aliases", placeholder: "Aliases (comma-separated)", grow: 1, minW: 140, size: "small" }),
          ui.select({
            key: "pages-new-scope",
            value: scopeVal,
            options: scopeSelectOptions(),
            w: 116,
            onChange: view.Handler((ev: any) => {
              pagesNewScope = ev.value || defaultScope();
              pagesNewSens = defaultScopeSensitivity(pagesNewScope);
              changed.Fire();
            }),
          }),
          ui.select({
            key: "pages-new-sens",
            value: String(pagesNewSens),
            options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` })),
            w: 96,
            onChange: view.Handler((ev: any) => {
              pagesNewSens = clampInt(ev.value, 1, 4, 2);
              changed.Fire();
            }),
          }),
        ]),
        fieldEl("pages.new.body", {
          key: "pages-new-body",
          placeholder: "Markdown body. Use [[wikilinks]] and cite memory ids; keep pages concise.",
          multiline: true,
          minH: 190,
          w: "full",
        }),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            text: "Save page",
            icon: "check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Saving page",
            onPress: view.Handler(() => submitNewPage()),
          }),
          ui.button({ text: "Cancel", variant: "ghost", size: "small", onPress: view.Handler(() => openPageNewForm(false)) }),
        ]),
      ],
      { gap: 8 }
    );
  }

  function renderPagesList(view: any, L: any): any {
    const key = "pages.list:" + JSON.stringify({ q: pagesQuery });
    const e = ensure(key, loadPagesList);
    const filterKids: any[] = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        fieldEl("pages.q", {
          key: "pages-search",
          placeholder: "Search pages…",
          icon: "magnifying-glass",
          clearable: true,
          grow: 1,
          minW: 120,
          size: "small",
          onSubmit: view.Handler((ev: any) => {
            pagesQuery = String(ev.text || "").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: "Search",
          icon: "magnifying-glass",
          variant: "primary",
          size: "small",
          onPress: view.Handler(() => {
            pagesQuery = editorText("pages.q").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: pagesNew ? "Close" : "New page",
          icon: pagesNew ? "xmark-small" : "plus",
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => openPageNewForm()),
        }),
      ]),
    ];
    if (pagesNew) filterKids.push(renderPagesNewForm(view));
    const pendingReviewList = ensure("review.list", loadReviewList);
    const pendingPageDrafts = pendingReviewList.data && Array.isArray(pendingReviewList.data.pages) ? pendingReviewList.data.pages : [];
    if (pendingPageDrafts.length > 0) {
      filterKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true, px: 8, py: 6, radius: 8, fill: "status-warning-bg" }, [
          badgeEl(`${fmtNum(pendingPageDrafts.length)} pending page draft${pendingPageDrafts.length === 1 ? "" : "s"}`, "warning", "shield"),
          ui.text("Updates keep the live page visible until approved; new pages go live only after approval.", { size: 11, color: "text-weak", grow: 1 }),
          ui.button({
            text: "Open Review",
            size: "small",
            variant: "outline",
            onPress: view.Handler(() => goTab("review")),
          }),
        ])
      );
    }
    if (e.data) {
      filterKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(`${plural(e.data.pages.length, "page")}${pagesQuery ? ` matching “${truncateText(pagesQuery, 40)}”` : ""}`, {
            size: 11,
            color: "text-weaker",
            grow: 1,
            truncate: true,
          }),
          e.loading ? ui.loader({ size: 12 }) : null,
        ].filter(Boolean))
      );
    }
    if (e.error && e.data) filterKids.push(staleBanner(view, e.error, [key]));
    const filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, filterKids);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, errorState(view, e.error, [key], "Couldn't load pages")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, loadingState("Loading pages…")]);
    }
    const rows = e.data.pages;
    if (!rows.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        filterCol,
        emptyState(
          view,
          "file-document",
          pagesQuery ? "No pages match" : "No pages yet",
          pagesQuery ? "Try a different search." : "Compile topic pages from memory items and sources.",
          pagesQuery ? "Clear search" : "New page",
          pagesQuery
            ? () => {
                pagesQuery = "";
                setEditorText("pages.q", "");
                changed.Fire();
              }
            : () => openPageNewForm(true)
        ),
      ]);
    }
    const listNode = ui.virtualList({
      key: "pages-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 70,
      gap: 6,
      version: `${key}:${e.loadedAt}:${e.loading ? 1 : 0}:${pagesNew ? 1 : 0}`,
      rowKey: (i: number) => rows[i].id || rows[i].slug || String(i),
      renderRow: (i: number) => {
        const p = rows[i];
        const kids: any[] = [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.text(p.title, { size: 13, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
            ...verificationBadges(p.verified, p.verificationTags),
            ui.text(fmtRel(p.updatedAt || p.createdAt), { size: 11, color: "text-weaker", noWrap: true }),
          ].filter(Boolean)),
          ui.row({ w: "full", gap: 5, align: "center" }, [
            scopeBadge(p.scopeSlug),
            badgeEl("v" + p.version, "subtle"),
            ui.text(p.slug, { size: 11, color: "text-weaker", mono: true, truncate: true, grow: 1 }),
          ].filter(Boolean)),
        ];
        const excerpt = p.excerpt || truncateText(p.body, 120);
        if (excerpt) kids.push(ui.text(excerpt, { size: 12, color: "text-weak", truncate: true }));
        return ui.col(
          {
            w: "full",
            px: 10,
            py: 8,
            gap: 4,
            fill: "surface-1",
            border: "border-weak",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: `Open page ${p.title}`,
            onPress: view.Handler(() => openPage(p.id || p.slug)),
          },
          kids
        );
      },
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      filterCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  function renderPageDetail(view: any, L: any): any {
    const key = pagesSelectedKey;
    const ck = "pages.get:" + key;
    const e = ensure(ck, () => loadPageDetail(key));
    const topBar = ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
      ui.button({
        text: "Back",
        icon: "arrow-left",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => {
          pagesSelectedKey = "";
          pagesEdit = false;
          changed.Fire();
        }),
      }),
      ui.text("Page", { size: 12, color: "text-weak", grow: 1, truncate: true }),
      e.loading && e.data ? ui.loader({ size: 12 }) : null,
      ui.iconButton({
        icon: "refresh",
        label: "Refresh page",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => {
          invalidatePrefix(ck);
          changed.Fire();
        }),
      }),
    ].filter(Boolean));

    let bodyNode: any;
    if (!e.data && e.error) {
      bodyNode = errorState(view, e.error, [ck], "Couldn't load this page");
    } else if (!e.data) {
      bodyNode = loadingState("Loading page…");
    } else if (!e.data.page) {
      bodyNode = emptyState(view, "file-document", "Page not found", "It may have been renamed or removed.", "Back to pages", () => {
        pagesSelectedKey = "";
        changed.Fire();
      });
    } else {
      const page = e.data.page;
      const backlinks = Array.isArray(e.data.backlinks) ? e.data.backlinks : [];
      const kids: any[] = [];
      if (e.error) kids.push(staleBanner(view, e.error, [ck]));

      // Header card
      const headerKids: any[] = [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.text(page.title, { size: 16, weight: "semibold", color: "text-strong", grow: 1 }),
          ...verificationBadges(page.verified, page.verificationTags),
          page.pendingDraft ? badgeEl("pending Council draft", "warning", "shield") : null,
          statusBadge(page.status),
        ].filter(Boolean)),
        metaBadgeRow([
          scopeBadge(page.scopeSlug),
          badgeEl(`sensitivity ${page.sensitivity}`, "subtle"),
          badgeEl("v" + page.version, "subtle"),
          badgeEl(page.slug || "(no slug)", "neutral", "link"),
        ]),
        ui.text(
          `Updated ${fmtDateTime(page.updatedAt)}${page.createdAt ? ` · created ${fmtDateTime(page.createdAt)}` : ""}${page.verified ? `${page.verifiedBy ? ` · verified by ${page.verifiedBy}` : " · verified"}${page.verifiedAt ? ` ${fmtDateTime(page.verifiedAt)}` : ""}` : ""}`,
          { size: 11, color: "text-weaker" }
        ),
      ];
      const pagePolishLine = polishStatusLine(e.data.polish || page.polish);
      if (pagePolishLine) headerKids.push(pagePolishLine);
      if (page.pendingDraft) {
        headerKids.push(
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            badgeEl("Pending update", "warning"),
            ui.text(`Draft: ${page.pendingDraft.title} (live page stays visible until Council/owner approval)`, { size: 11, color: "text-weak", grow: 1, maxLines: 2 }),
            ui.button({
              text: "Open in Review",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => goTab("review")),
            }),
          ])
        );
      }
      for (const ontologyRow of ontologyLinkRows(e.data.ontologyLinks || page.ontologyLinks)) headerKids.push(ontologyRow);
      if (page.aliases && page.aliases.length) headerKids.push(ui.text(`Aliases: ${page.aliases.join(", ")}`, { size: 12, color: "text-weak" }));
      headerKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          pagesEdit
            ? ui.button({
                text: "Save page",
                icon: "check",
                variant: "primary",
                size: "small",
                disabled: !!busyAction,
                loading: busyAction === "Saving page",
                onPress: view.Handler(() => submitPageEdit(page)),
              })
            : ui.button({
                text: "Edit page",
                icon: "edit",
                variant: "outline",
                size: "small",
                disabled: !!busyAction,
                onPress: view.Handler(() => startPageEdit(page)),
              }),
          pagesEdit
            ? ui.button({ text: "Cancel", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => cancelPageEdit()) })
            : null,
          ui.button({
            text: page.verified ? "Unverify" : "Verify",
            icon: page.verified ? "circle-x" : "circle-check",
            variant: "outline",
            size: "small",
            disabled: !!busyAction || pagesEdit,
            onPress: view.Handler(() => setPageVerifiedFlow(page, !page.verified)),
          }),
        ].filter(Boolean))
      );
      kids.push(card(headerKids));
      const pageOgRows = ontologyGraphRows(view, e.data.ontologyGraph || page.ontologyGraph);
      if (pageOgRows.length) {
        kids.push(card([sectionHeader("Related via certified ontology"), ...pageOgRows], { gap: 6 }));
      }

      // Edit form / preview
      if (pagesEdit) {
        const editKids: any[] = [
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.segmented({
              key: "page-mode",
              items: [
                { id: "edit", label: "Edit", icon: "edit" },
                { id: "preview", label: "Preview", icon: "eye" },
              ],
              value: pagesEditMode,
              showLabels: true,
              onChange: view.Handler((ev: any) => setPageEditMode(ev.value || "edit")),
            }),
            ui.text("Saving bumps the version and clears verification. Markdown only; no raw HTML is rendered as markup by the plugin.", {
              size: 11,
              color: "text-weaker",
              grow: 1,
            }),
          ]),
        ];
        if (pagesEditMode === "preview") {
          editKids.push(
            ui.col({ w: "full", pad: 10, gap: 6, fill: "bg-weak", radius: 6 }, [
              ui.text("Preview of current editor content", { size: 11, weight: "semibold", color: "text-weak" }),
              markdownEl(view, pagesPreviewText || "_Empty page._", { w: "full" }),
            ])
          );
        } else {
          editKids.push(
            fieldEl("page.title", { key: "page-title", placeholder: "Title", size: "small", w: "full" }),
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              fieldEl("page.aliases", { key: "page-aliases", placeholder: "Aliases (comma-separated)", grow: 1, minW: 150, size: "small" }),
              ui.select({
                key: "page-scope",
                value: pagesEditScope || page.scopeSlug || defaultScope(),
                options: scopeSelectOptions(),
                w: 116,
                onChange: view.Handler((ev: any) => {
                  pagesEditScope = ev.value || defaultScope();
                  changed.Fire();
                }),
              }),
              ui.select({
                key: "page-sens",
                value: String(pagesEditSens),
                options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` })),
                w: 96,
                onChange: view.Handler((ev: any) => {
                  pagesEditSens = clampInt(ev.value, 1, 4, 2);
                  changed.Fire();
                }),
              }),
            ]),
            fieldEl("page.body", {
              key: "page-body",
              placeholder: "Markdown body",
              multiline: true,
              lineNumbers: true,
              minH: 240,
              w: "full",
            })
          );
        }
        kids.push(card(editKids, { gap: 8, border: "border-strong" }));
      } else {
        kids.push(
          card([
            sectionHeader("Page"),
            page.body ? markdownEl(view, page.body, { w: "full" }) : ui.text("This page has no body yet.", { size: 12, color: "text-weaker" }),
          ])
        );
      }

      // Compiled from
      const compiled = compiledList(page.compiledFrom);
      const compiledKids: any[] = [sectionHeader("Compiled from", [badgeEl(String(compiled.length), compiled.length ? "subtle" : "neutral")])];
      if (!compiled.length) {
        compiledKids.push(ui.text("No compiled-from memory items recorded.", { size: 12, color: "text-weaker" }));
      } else {
        for (const c of compiled) {
          compiledKids.push(
            ui.row({ w: "full", gap: 8, align: "center", px: 8, py: 5, radius: 6, hover: c.id ? "surface-hover" : undefined }, [
              ui.icon("cube", { size: 14, color: "icon-weak" }),
              ui.text(c.title || c.id || "(item)", { size: 12, color: c.id ? "text-interactive" : "text-base", grow: 1, truncate: true }),
              c.id ? badgeEl(idShort(c.id), "subtle", undefined) : null,
              c.id
                ? ui.button({
                    text: "Open",
                    size: "small",
                    variant: "ghost",
                    onPress: view.Handler(() => openMemoryItem(c.id)),
                  })
                : null,
            ].filter(Boolean))
          );
        }
      }
      kids.push(card(compiledKids));

      // Backlinks
      const backKids: any[] = [sectionHeader("Backlinks", [badgeEl(String(backlinks.length), backlinks.length ? "subtle" : "neutral")])];
      if (!backlinks.length) {
        backKids.push(ui.text("No pages link here yet.", { size: 12, color: "text-weaker" }));
      } else {
        for (const b of backlinks) {
          const target = b.id || b.slug;
          backKids.push(
            ui.row({ w: "full", gap: 8, align: "center", px: 8, py: 5, radius: 6, hover: "surface-hover", press: "surface-press", role: "button", onPress: view.Handler(() => openPage(target)) }, [
              ui.icon("file-document", { size: 14, color: "icon-weak" }),
              ui.col({ grow: 1, minW: 0, gap: 1 }, [
                ui.text(b.title || b.slug, { size: 12, color: "text-interactive", truncate: true }),
                b.slug ? ui.text(b.slug, { size: 11, color: "text-weaker", mono: true, truncate: true }) : null,
              ].filter(Boolean)),
              b.scopeSlug ? scopeBadge(b.scopeSlug) : null,
              b.verified ? ui.icon("circle-check", { size: 14, color: "status-success", help: "verified" }) : null,
            ].filter(Boolean))
          );
        }
      }
      kids.push(card(backKids));

      kids.push(
        ui.text(`Page id ${page.id || "—"}`, { size: 11, color: "text-weaker", mono: true, pb: 8 })
      );

      bodyNode = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
    }
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topBar, bodyNode]);
  }

  function renderPages(view: any, L: any): any {
    if (pagesSelectedKey) return renderPageDetail(view, L);
    return renderPagesList(view, L);
  }

  // -------------------------------------------------------------------------
  // Sources view (list, extracted text detail, add source)
  // -------------------------------------------------------------------------

  function loadSourcesList(): Promise<any> {
    const input: any = { limit: 100 };
    if (sourcesQuery) input.q = sourcesQuery;
    return rpcData("sources.list", input).then((raw: any) => ({
      sources: listFrom(raw, ["sources", "items", "rows"])
        .map(normSource)
        .filter((s: any) => s.id),
    }));
  }

  function loadSourceDetail(id: string): Promise<any> {
    return rpcData("sources.get", { id }).then(normSourceDetail);
  }

  function openSourcesNewForm(open?: boolean): void {
    const next = open === undefined ? !sourcesNew : !!open;
    sourcesNew = next;
    if (next) {
      setEditorText("sources.new.title", "");
      setEditorText("sources.new.uri", "");
      setEditorText("sources.new.body", "");
      sourcesNewState.kind = "note";
      sourcesNewState.scope = defaultScope();
      sourcesNewState.sensitivity = defaultScopeSensitivity(sourcesNewState.scope);
    }
    changed.Fire();
  }

  async function submitNewSource(): Promise<void> {
    const title = editorText("sources.new.title").trim();
    const uri = editorText("sources.new.uri").trim();
    const text = editorText("sources.new.body");
    if (!title) {
      setError("Source title is required.");
      return;
    }
    if (!text.trim()) {
      setError("Source text is required.");
      return;
    }
    const scope = sourcesNewState.scope || defaultScope();
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Add source?",
        body: `${title} · ${scope} · sensitivity ${sourcesNewState.sensitivity}\n\nText is chunked, embedded and searchable in the allowed scopes. Raw sources are evidence, not compiled memory.`,
        confirmLabel: "Add source",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Adding source", async () => {
      const input: any = {
        title,
        text,
        scope,
        kind: sourcesNewState.kind || "note",
        sensitivity: clampInt(sourcesNewState.sensitivity, 1, 4, 2),
      };
      if (uri) input.uri = uri;
      const res = await rpc("sources.add", input);
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const saved = isObj(j.source) ? normSource(j.source) : (j.id || j.sourceId ? normSource(j) : null);
      setEditorText("sources.new.title", "");
      setEditorText("sources.new.uri", "");
      setEditorText("sources.new.body", "");
      sourcesNew = false;
      if (saved && saved.id) sourcesSelectedId = saved.id;
      invalidateAll();
      changed.Fire();
      setNotice("Source added");
    });
  }

  function renderSourcesNewForm(view: any): any {
    const scopeVal = sourcesNewState.scope || defaultScope();
    const kindOpts = SOURCE_KINDS.slice();
    if (sourcesNewState.kind && kindOpts.indexOf(sourcesNewState.kind) < 0) kindOpts.push(sourcesNewState.kind);
    return card(
      [
        sectionHeader("Add source", [ui.text("Paste text; the GUI cannot read files directly", { size: 11, color: "text-weaker" })]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          fieldEl("sources.new.title", { key: "src-new-title", placeholder: "Title", grow: 2, minW: 160, size: "small" }),
          fieldEl("sources.new.uri", { key: "src-new-uri", placeholder: "URI (optional)", grow: 1, minW: 140, size: "small" }),
        ]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.select({
            key: "src-new-kind",
            value: sourcesNewState.kind,
            options: kindOpts.map((k) => ({ value: k, label: k })),
            w: 116,
            onChange: view.Handler((ev: any) => {
              sourcesNewState.kind = ev.value || "note";
              changed.Fire();
            }),
          }),
          ui.select({
            key: "src-new-scope",
            value: scopeVal,
            options: scopeSelectOptions(),
            w: 116,
            onChange: view.Handler((ev: any) => {
              sourcesNewState.scope = ev.value || defaultScope();
              sourcesNewState.sensitivity = defaultScopeSensitivity(sourcesNewState.scope);
              changed.Fire();
            }),
          }),
          ui.select({
            key: "src-new-sens",
            value: String(sourcesNewState.sensitivity),
            options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` })),
            w: 96,
            onChange: view.Handler((ev: any) => {
              sourcesNewState.sensitivity = clampInt(ev.value, 1, 4, 2);
              changed.Fire();
            }),
          }),
        ]),
        fieldEl("sources.new.body", {
          key: "src-new-body",
          placeholder: "Extracted source text (Markdown or plain text)…",
          multiline: true,
          minH: 150,
          w: "full",
        }),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            text: "Add source",
            icon: "plus",
            variant: "primary",
            size: "small",
            disabled: !!busyAction,
            loading: busyAction === "Adding source",
            onPress: view.Handler(() => submitNewSource()),
          }),
          ui.button({ text: "Cancel", variant: "ghost", size: "small", onPress: view.Handler(() => openSourcesNewForm(false)) }),
          ui.text("Scope and sensitivity rules apply; restricted scopes stay owner-only by default.", { size: 11, color: "text-weaker", grow: 1 }),
        ]),
      ],
      { gap: 8 }
    );
  }

  function renderSourcesList(view: any, L: any): any {
    const key = "sources.list:" + JSON.stringify({ q: sourcesQuery });
    const e = ensure(key, loadSourcesList);
    const filterKids: any[] = [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        fieldEl("sources.q", {
          key: "sources-search",
          placeholder: "Search sources…",
          icon: "magnifying-glass",
          clearable: true,
          grow: 1,
          minW: 120,
          size: "small",
          onSubmit: view.Handler((ev: any) => {
            sourcesQuery = String(ev.text || "").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: "Search",
          icon: "magnifying-glass",
          variant: "primary",
          size: "small",
          onPress: view.Handler(() => {
            sourcesQuery = editorText("sources.q").trim();
            changed.Fire();
          }),
        }),
        ui.button({
          text: sourcesNew ? "Close" : "Add source",
          icon: sourcesNew ? "xmark-small" : "plus",
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => openSourcesNewForm()),
        }),
      ]),
    ];
    if (sourcesNew) filterKids.push(renderSourcesNewForm(view));
    if (e.data) {
      filterKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(`${plural(e.data.sources.length, "source")}${sourcesQuery ? ` matching “${truncateText(sourcesQuery, 40)}”` : ""}`, {
            size: 11,
            color: "text-weaker",
            grow: 1,
            truncate: true,
          }),
          e.loading ? ui.loader({ size: 12 }) : null,
        ].filter(Boolean))
      );
    }
    if (e.error && e.data) filterKids.push(staleBanner(view, e.error, [key]));
    const filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, filterKids);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, errorState(view, e.error, [key], "Couldn't load sources")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, loadingState("Loading sources…")]);
    }
    const rows = e.data.sources;
    if (!rows.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        filterCol,
        emptyState(
          view,
          "folder",
          sourcesQuery ? "No sources match" : "No sources yet",
          sourcesQuery ? "Try a different search." : "Add raw evidence (notes, articles, docs) to cite from compiled pages.",
          sourcesQuery ? "Clear search" : "Add source",
          sourcesQuery
            ? () => {
                sourcesQuery = "";
                setEditorText("sources.q", "");
                changed.Fire();
              }
            : () => openSourcesNewForm(true)
        ),
      ]);
    }
    const listNode = ui.virtualList({
      key: "sources-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 68,
      gap: 6,
      version: `${key}:${e.loadedAt}:${e.loading ? 1 : 0}:${sourcesNew ? 1 : 0}`,
      rowKey: (i: number) => rows[i].id || String(i),
      renderRow: (i: number) => {
        const s = rows[i];
        const kids: any[] = [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(s.title, { size: 13, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
            ui.text(fmtRel(s.retrievedAt), { size: 11, color: "text-weaker", noWrap: true }),
          ]),
          ui.row({ w: "full", gap: 5, align: "center" }, [
            badgeEl(s.kind || "note", "neutral"),
            scopeBadge(s.scopeSlug),
            badgeEl("S" + s.sensitivity, "subtle"),
            s.chars ? badgeEl(fmtNum(s.chars) + " chars", "subtle") : null,
            ui.text(s.uri || "", { size: 11, color: "text-weaker", mono: true, truncate: true, grow: 1 }),
          ].filter(Boolean)),
        ];
        if (s.excerpt) kids.push(ui.text(truncateText(s.excerpt, 140), { size: 12, color: "text-weak", truncate: true }));
        return ui.col(
          {
            w: "full",
            px: 10,
            py: 8,
            gap: 4,
            fill: "surface-1",
            border: "border-weak",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: `Open source ${s.title}`,
            onPress: view.Handler(() => openSource(s.id)),
          },
          kids
        );
      },
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      filterCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  function renderSourceDetail(view: any, L: any): any {
    const id = sourcesSelectedId;
    const key = "sources.get:" + id;
    const e = ensure(key, () => loadSourceDetail(id));
    const topBar = ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
      ui.button({
        text: "Back",
        icon: "arrow-left",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => {
          sourcesSelectedId = "";
          changed.Fire();
        }),
      }),
      ui.text("Source", { size: 12, color: "text-weak", grow: 1, truncate: true }),
      e.loading && e.data ? ui.loader({ size: 12 }) : null,
      ui.iconButton({
        icon: "refresh",
        label: "Refresh source",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => {
          invalidatePrefix(key);
          changed.Fire();
        }),
      }),
    ].filter(Boolean));

    let bodyNode: any;
    if (!e.data && e.error) {
      bodyNode = errorState(view, e.error, [key], "Couldn't load this source");
    } else if (!e.data) {
      bodyNode = loadingState("Loading source…");
    } else if (!e.data.source) {
      bodyNode = emptyState(view, "folder", "Source not found", "It may have been removed or the id is stale.", "Back to sources", () => {
        sourcesSelectedId = "";
        changed.Fire();
      });
    } else {
      const src = e.data.source;
      const fullBody = String(e.data.body || "");
      const cap = 40000;
      const shownBody = fullBody.length > cap ? fullBody.slice(0, cap) : fullBody;
      const kids: any[] = [];
      if (e.error) kids.push(staleBanner(view, e.error, [key]));
      const uri = src.uri ? String(src.uri) : "";
      const headerKids: any[] = [
        ui.text(src.title, { size: 16, weight: "semibold", color: "text-strong" }),
        metaBadgeRow([
          badgeEl(src.kind || "note", "neutral"),
          scopeBadge(src.scopeSlug),
          badgeEl(`sensitivity ${src.sensitivity}`, "subtle"),
          fullBody ? badgeEl(`${fmtNum(fullBody.length)} chars`, "subtle") : null,
        ]),
        ui.text(`Retrieved ${fmtDateTime(src.retrievedAt)}${src.contentHash ? ` · hash ${idShort(src.contentHash)}` : ""} · id ${src.id}`, {
          size: 11,
          color: "text-weaker",
        }),
      ];
      if (uri) {
        headerKids.push(
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(uri, { size: 12, color: "text-interactive", mono: true, grow: 1, truncate: true, selectable: true }),
            /^https?:\/\//i.test(uri)
              ? ui.iconButton({
                  icon: "arrow-up-right",
                  label: "Open URI in browser",
                  size: "small",
                  variant: "ghost",
                  onPress: view.Handler(() => {
                    try {
                      System.OpenExternal(uri);
                    } catch (err) {
                      setError("Could not open URI.");
                    }
                  }),
                })
              : null,
            ui.iconButton({ icon: "copy", label: "Copy URI", size: "small", variant: "ghost", onPress: view.Handler(() => copyText(uri)) }),
          ].filter(Boolean))
        );
      }
      kids.push(card(headerKids));

      const metaKeys = Object.keys(src.metadata || {});
      if (metaKeys.length) {
        kids.push(
          card([
            sectionHeader("Metadata", [badgeEl(String(metaKeys.length), "subtle")]),
            ui.code({ content: fmtJson(src.metadata, 4000), language: "json", wrap: true, maxLines: 12 }),
          ])
        );
      }

      const textKids: any[] = [sectionHeader("Extracted text", [badgeEl(fmtNum(fullBody.length) + " chars", "subtle")])];
      if (!fullBody) {
        textKids.push(ui.text("No extracted text available for this source.", { size: 12, color: "text-weaker" }));
      } else {
        textKids.push(
          ui.text(shownBody, {
            w: "full",
            size: 13,
            color: "text-base",
            selectable: true,
            wrap: true,
          })
        );
        if (fullBody.length > cap) {
          textKids.push(ui.text(`Showing the first ${fmtNum(cap)} of ${fmtNum(fullBody.length)} characters.`, { size: 11, color: "text-weaker" }));
        }
      }
      kids.push(card(textKids, { gap: 8 }));

      bodyNode = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
    }
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topBar, bodyNode]);
  }

  function renderSources(view: any, L: any): any {
    if (sourcesSelectedId) return renderSourceDetail(view, L);
    return renderSourcesList(view, L);
  }

  // -------------------------------------------------------------------------
  // Episodes view (handoffs: active / pending review / retracted)
  // -------------------------------------------------------------------------

  function loadEpisodesList(): Promise<any> {
    const input: any = { limit: 100 };
    if (epStatus) input.status = epStatus;
    return rpcData("episodes.list", input).then((raw: any) => ({
      episodes: listFrom(raw, ["episodes", "items", "rows"])
        .map(normEpisode)
        .filter((x: any) => x.id),
    }));
  }

  function loadEpisodeDetail(id: string): Promise<any> {
    return rpcData("episodes.get", { id }).then(normEpisodeDetail);
  }

  function renderEpisodesList(view: any, L: any): any {
    const key = "episodes.list:" + JSON.stringify({ status: epStatus });
    const e = ensure(key, loadEpisodesList);
    const filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, [
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.segmented({
          key: "ep-status",
          showLabels: true,
          items: [
            { id: "", label: "All" },
            { id: "active", label: "Active" },
            { id: "pending_review", label: "Pending" },
            { id: "retracted", label: "Retracted" },
          ],
          value: epStatus,
          onChange: view.Handler((ev: any) => {
            epStatus = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.text(e.data ? plural(e.data.episodes.length, "episode") : "", { size: 11, color: "text-weaker", grow: 1 }),
        e.loading && e.data ? ui.loader({ size: 12 }) : null,
      ].filter(Boolean)),
    ]);
    if (e.error && e.data) filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, [
      ui.segmented({
        key: "ep-status",
        showLabels: true,
        items: [
          { id: "", label: "All" },
          { id: "active", label: "Active" },
          { id: "pending_review", label: "Pending" },
          { id: "retracted", label: "Retracted" },
        ],
        value: epStatus,
        onChange: view.Handler((ev: any) => {
          epStatus = ev.value || "";
          changed.Fire();
        }),
      }),
      staleBanner(view, e.error, [key]),
    ]);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, errorState(view, e.error, [key], "Couldn't load episodes")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, loadingState("Loading episodes…")]);
    }
    const rows = e.data.episodes;
    if (!rows.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        filterCol,
        emptyState(
          view,
          "clock",
          epStatus ? "No episodes with this status" : "No episodes yet",
          epStatus ? "Switch the status filter to All." : "Session handoffs and approved dream handoff proposals appear here.",
          epStatus ? "Show all" : undefined,
          epStatus
            ? () => {
                epStatus = "";
                changed.Fire();
              }
            : undefined
        ),
      ]);
    }
    const listNode = ui.virtualList({
      key: "episodes-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 70,
      gap: 6,
      version: `${key}:${e.loadedAt}:${e.loading ? 1 : 0}`,
      rowKey: (i: number) => rows[i].id || String(i),
      renderRow: (i: number) => {
        const ep = rows[i];
        const kids: any[] = [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(ep.title, { size: 13, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
            statusBadge(ep.status),
            ui.text(fmtRel(ep.endedAt), { size: 11, color: "text-weaker", noWrap: true }),
          ].filter(Boolean)),
          ui.row({ w: "full", gap: 5, align: "center" }, [
            scopeBadge(ep.scopeSlug),
            badgeEl("S" + ep.sensitivity, "subtle"),
            ep.agentId ? badgeEl(String(ep.agentId), "subtle") : null,
            ep.sessionId ? ui.text(idShort(ep.sessionId), { size: 11, color: "text-weaker", mono: true }) : null,
          ].filter(Boolean)),
        ];
        if (ep.summary) kids.push(ui.text(truncateText(ep.summary, 160), { size: 12, color: "text-weak", truncate: true }));
        return ui.col(
          {
            w: "full",
            px: 10,
            py: 8,
            gap: 4,
            fill: "surface-1",
            border: "border-weak",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: `Open episode ${ep.title}`,
            onPress: view.Handler(() => openEpisode(ep.id)),
          },
          kids
        );
      },
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      filterCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  function renderEpisodeDetail(view: any, L: any): any {
    const id = epSelectedId;
    const key = "episodes.get:" + id;
    const e = ensure(key, () => loadEpisodeDetail(id));
    const topBar = ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
      ui.button({
        text: "Back",
        icon: "arrow-left",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => {
          epSelectedId = "";
          changed.Fire();
        }),
      }),
      ui.text("Episode", { size: 12, color: "text-weak", grow: 1, truncate: true }),
      e.loading && e.data ? ui.loader({ size: 12 }) : null,
      ui.iconButton({
        icon: "refresh",
        label: "Refresh episode",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => {
          invalidatePrefix(key);
          changed.Fire();
        }),
      }),
    ].filter(Boolean));

    let bodyNode: any;
    if (!e.data && e.error) {
      bodyNode = errorState(view, e.error, [key], "Couldn't load this episode");
    } else if (!e.data) {
      bodyNode = loadingState("Loading episode…");
    } else if (!e.data.episode) {
      bodyNode = emptyState(view, "clock", "Episode not found", "It may have been removed or the id is stale.", "Back to episodes", () => {
        epSelectedId = "";
        changed.Fire();
      });
    } else {
      const ep = e.data.episode;
      const kids: any[] = [];
      if (e.error) kids.push(staleBanner(view, e.error, [key]));

      const headerKids: any[] = [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.text(ep.title, { size: 16, weight: "semibold", color: "text-strong", grow: 1 }),
          statusBadge(ep.status),
        ].filter(Boolean)),
        metaBadgeRow([
          scopeBadge(ep.scopeSlug),
          badgeEl(`sensitivity ${ep.sensitivity}`, "subtle"),
          ep.agentId ? badgeEl(`agent ${ep.agentId}`, "subtle") : null,
          ep.createdBy && ep.createdBy !== ep.agentId ? badgeEl(`by ${ep.createdBy}`, "subtle") : null,
        ]),
        ui.text(`Ended ${fmtDateTime(ep.endedAt)}${ep.startedAt ? ` · started ${fmtDateTime(ep.startedAt)}` : ""}`, { size: 11, color: "text-weaker" }),
      ];
      const actionKids: any[] = [];
      if (ep.status === "pending_review") {
        actionKids.push(
          ui.button({
            text: "Approve handoff",
            icon: "circle-check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => approvePending("episode", ep.id, ep.title, ep.scopeSlug)),
          }),
          ui.button({
            text: "Reject",
            icon: "circle-x",
            variant: "danger",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => rejectPending("episode", ep.id, ep.title, ep.scopeSlug)),
          })
        );
      }
      if (ep.sessionId) {
        actionKids.push(
          ui.button({
            text: "Open session",
            icon: "sessions-stack",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => openSessionInMain(ep.sessionId, ep.directory)),
          }),
          ui.button({
            text: "Copy session id",
            icon: "copy",
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => copyText(ep.sessionId)),
          })
        );
      }
      if (actionKids.length) headerKids.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, actionKids));
      kids.push(card(headerKids));

      kids.push(
        card([
          sectionHeader("Handoff summary"),
          ep.summary || ep.body
            ? markdownEl(view, ep.summary || ep.body, { w: "full" })
            : ui.text("No summary recorded.", { size: 12, color: "text-weaker" }),
        ])
      );

      if (ep.body && ep.summary && ep.body.trim() !== ep.summary.trim()) {
        kids.push(
          card([
            sectionHeader("Episode body"),
            markdownEl(view, ep.body, { w: "full" }),
          ])
        );
      }

      const detailRows: any[] = [];
      if (ep.agentId) detailRows.push(ui.text(`Agent: ${ep.agentId}`, { size: 12, color: "text-weak", selectable: true }));
      if (ep.sessionId) detailRows.push(ui.text(`Session: ${ep.sessionId}`, { size: 12, color: "text-weak", mono: true, selectable: true }));
      if (ep.directory) detailRows.push(ui.text(`Directory: ${ep.directory}`, { size: 12, color: "text-weak", mono: true, selectable: true }));
      detailRows.push(ui.text(`Episode id: ${ep.id}`, { size: 11, color: "text-weaker", mono: true, selectable: true }));
      const detailKids: any[] = [sectionHeader("Details"), ...detailRows];
      const meta = isObj(ep.metadata) ? ep.metadata : {};
      if (Object.keys(meta).length) {
        detailKids.push(
          ui.collapsible(
            {
              key: "ep-meta",
              title: "Metadata",
              icon: "info",
              badge: String(Object.keys(meta).length),
              open: epMetaOpen,
              onToggle: view.Handler((ev: any) => {
                epMetaOpen = ev.open === true;
                changed.Fire();
              }),
            },
            [ui.code({ content: fmtJson(meta, 8000), language: "json", wrap: true, maxLines: 20 })]
          )
        );
      }
      kids.push(card(detailKids));

      bodyNode = ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
    }
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topBar, bodyNode]);
  }

  function renderEpisodes(view: any, L: any): any {
    if (epSelectedId) return renderEpisodeDetail(view, L);
    return renderEpisodesList(view, L);
  }

  // -------------------------------------------------------------------------
  // Graph view (ui.canvas force layout, pan/zoom/drag, inspector, list, path)
  // -------------------------------------------------------------------------

  function hashString(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function round2(n: number): number {
    return Math.round(n * 100) / 100;
  }

  function graphNodeTypeOf(n: any): "item" | "page" | "ontology" {
    if (n && (n.nodeType === "item" || n.nodeType === "page" || n.nodeType === "ontology")) return n.nodeType;
    const id = String((n && n.id) || "");
    if (/^(term|sql_attribute|join):/.test(id)) return "ontology";
    if (n && n.kind === "page") return "page";
    return "item";
  }

  function graphGroup(n: any): string {
    const type = graphNodeTypeOf(n);
    if (type === "ontology") return String((n && (n.ontologyKind || n.nodeKind || n.kind)) || "term");
    if (type === "page") return "page";
    return String((n && n.kind) || "unknown");
  }

  function graphColorMap(nodes: any[]): Record<string, string> {
    const groups = uniqueStrings((nodes || []).map((n: any) => graphGroup(n))).sort();
    const map: Record<string, string> = {};
    groups.forEach((group: string, i: number) => {
      map[group] = GRAPH_COLORS[i % GRAPH_COLORS.length];
    });
    return map;
  }

  function graphColorFor(map: Record<string, string>, group: any): string {
    return map[group] || "accent";
  }

  function graphBaseRadius(n: any): number {
    const type = graphNodeTypeOf(n);
    if (type === "ontology") {
      const kind = n && (n.ontologyKind || n.nodeKind || n.kind);
      return kind === "term" ? 6.4 : kind === "sql_attribute" ? 5.7 : 5.2;
    }
    if (type === "page") return 5.2;
    const imp = clampNum(n && n.importance, 1, 5);
    return 4.4 + imp * 0.85;
  }

  function emptyGraphLayout(colorMap: Record<string, string>, nodeCount: number, edgeTotal: number): any {
    return {
      positions: {},
      plottedIds: [],
      colorMap,
      clusterCount: 0,
      edgeCount: 0,
      connectedCount: 0,
      isolatedCount: nodeCount,
      nodeCount,
      edgeTotal,
    };
  }

  // 3D force layout in an origin-centered world volume. Deterministic per graph payload;
  // connected components are seeded on separate cluster centers and relaxed together.
  function buildGraphLayout(g: any): any {
    const nodes = Array.isArray(g.nodes) ? g.nodes : [];
    const edges = Array.isArray(g.edges) ? g.edges : [];
    const colorMap = graphColorMap(nodes);
    if (!nodes.length) {
      graphCache.key = "empty";
      graphCache.positions = {};
      graphCache.plottedIds = [];
      graphCache.clusterCount = 0;
      graphCache.edgeCount = 0;
      graphCache.edgeTotal = 0;
      return emptyGraphLayout(colorMap, 0, 0);
    }
    const byId: Record<string, any> = {};
    for (const n of nodes) if (n && n.id) byId[n.id] = n;
    const degree: Record<string, number> = {};
    for (const e of edges) {
      if (!e || !byId[e.fromId] || !byId[e.toId] || e.fromId === e.toId) continue;
      degree[e.fromId] = (degree[e.fromId] || 0) + 1;
      degree[e.toId] = (degree[e.toId] || 0) + 1;
    }
    const connected = nodes.filter((n: any) => (degree[n.id] || 0) > 0);
    const isolatedCount = nodes.length - connected.length;
    if (!connected.length) {
      graphCache.key = "no-edges";
      graphCache.positions = {};
      graphCache.plottedIds = [];
      graphCache.clusterCount = 0;
      graphCache.edgeCount = 0;
      graphCache.edgeTotal = edges.length;
      return emptyGraphLayout(colorMap, nodes.length, edges.length);
    }
    const ranked = connected.slice().sort((a: any, b: any) => {
      const da = degree[a.id] || 0;
      const db = degree[b.id] || 0;
      if (db !== da) return db - da;
      const ia = clampNum(a.importance, 1, 5);
      const ib = clampNum(b.importance, 1, 5);
      if (ib !== ia) return ib - ia;
      return String(a.id).localeCompare(String(b.id));
    });
    const plot = ranked.slice(0, GRAPH_MAX_PLOT);
    const plotIds: Record<string, boolean> = {};
    for (const n of plot) plotIds[n.id] = true;
    const key =
      "3d-v1:" +
      plot.length +
      ":" +
      edges.length +
      ":" +
      plot.map((n: any) => `${n.id}:${degree[n.id] || 0}:${graphNodeTypeOf(n)}`).join(",");
    if (graphCache.key === key) {
      return {
        positions: graphCache.positions,
        plottedIds: graphCache.plottedIds,
        colorMap,
        clusterCount: graphCache.clusterCount || 0,
        edgeCount: graphCache.edgeCount || 0,
        connectedCount: connected.length,
        isolatedCount,
        nodeCount: nodes.length,
        edgeTotal: edges.length,
      };
    }

    const adj: Record<string, string[]> = {};
    for (const n of plot) adj[n.id] = [];
    const plotEdges: any[] = [];
    for (const e of edges) {
      if (!e || e.fromId === e.toId) continue;
      if (!plotIds[e.fromId] || !plotIds[e.toId]) continue;
      adj[e.fromId].push(e.toId);
      adj[e.toId].push(e.fromId);
      plotEdges.push(e);
    }
    const componentIndex: Record<string, number> = {};
    const comps: string[][] = [];
    const seen: Record<string, boolean> = {};
    for (const n of plot) {
      if (seen[n.id]) continue;
      const queue = [n.id];
      const comp: string[] = [];
      seen[n.id] = true;
      while (queue.length) {
        const id = queue.pop() as string;
        comp.push(id);
        for (const other of adj[id] || []) {
          if (seen[other]) continue;
          seen[other] = true;
          queue.push(other);
        }
      }
      comps.push(comp);
    }
    comps.sort((a, b) => b.length - a.length || String(a[0]).localeCompare(String(b[0])));
    const compCenters: Array<{ x: number; y: number; z: number }> = [];
    const initial: Record<string, { x: number; y: number; z: number }> = {};
    const wx = 430;
    const wy = 290;
    const wz = 370;
    comps.forEach((comp, ci) => {
      const total = Math.max(1, comps.length);
      const angle = ci * 2.399963 + 0.35;
      const ring = total === 1 ? 0 : Math.sqrt((ci + 0.35) / total);
      const cx = Math.cos(angle) * ring * wx * 0.56;
      const cz = Math.sin(angle) * ring * wz * 0.56;
      const cy = total === 1 ? 0 : (((ci % 3) - 1) * wy * 0.25) * ring;
      compCenters.push({ x: cx, y: cy, z: cz });
      const rad = Math.min(150, 30 + 34 * Math.cbrt(Math.max(1, comp.length)));
      comp.forEach((id, i) => {
        componentIndex[id] = ci;
        const t = (i + 0.5) / comp.length;
        const phi = Math.acos(clampNum(1 - 2 * t, -1, 1));
        const theta = Math.PI * (1 + Math.sqrt(5)) * i + ci * 0.7;
        initial[id] = {
          x: clampNum(cx + Math.cos(theta) * Math.sin(phi) * rad, -wx, wx),
          y: clampNum(cy + Math.cos(phi) * rad, -wy, wy),
          z: clampNum(cz + Math.sin(theta) * Math.sin(phi) * rad, -wz, wz),
        };
      });
    });
    const pts = plot.map((n: any) => ({
      id: n.id,
      x: initial[n.id].x,
      y: initial[n.id].y,
      z: initial[n.id].z,
    }));
    const indexById: Record<string, number> = {};
    pts.forEach((p, i) => {
      indexById[p.id] = i;
    });
    const localEdges: Array<[number, number]> = [];
    for (const e of plotEdges) {
      const a = indexById[e.fromId];
      const b = indexById[e.toId];
      if (a !== undefined && b !== undefined) localEdges.push([a, b]);
    }
    const size = pts.length;
    // Keep the synchronous layout well under the Desktop host's 250ms execution budget.
    const iterations = size > 80 ? 55 : size > 40 ? 70 : 90;
    for (let iter = 0; iter < iterations; iter++) {
      const fx = new Float64Array(size);
      const fy = new Float64Array(size);
      const fz = new Float64Array(size);
      for (let i = 0; i < size; i++) {
        const a = pts[i];
        const ca = compCenters[componentIndex[a.id] || 0];
        for (let j = i + 1; j < size; j++) {
          const b = pts[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dz = a.z - b.z;
          let d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 0.01) {
            dx = 0.7 + ((i + j) % 5) * 0.2;
            dy = 0.4 + ((i * 3 + j) % 4) * 0.2;
            dz = 0.5 + ((i + j * 2) % 3) * 0.2;
            d2 = dx * dx + dy * dy + dz * dz;
          }
          const d = Math.sqrt(d2);
          const sameComp = (componentIndex[a.id] || 0) === (componentIndex[b.id] || 0);
          const rep = sameComp ? 42000 : 9000;
          const f = rep / (d2 + 120);
          const ux = dx / d;
          const uy = dy / d;
          const uz = dz / d;
          fx[i] += ux * f;
          fy[i] += uy * f;
          fz[i] += uz * f;
          fx[j] -= ux * f;
          fy[j] -= uy * f;
          fz[j] -= uz * f;
        }
      }
      for (const pair of localEdges) {
        const a = pts[pair[0]];
        const b = pts[pair[1]];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const d = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
        const f = (d - 92) * 0.035;
        const ux = dx / d;
        const uy = dy / d;
        const uz = dz / d;
        fx[pair[0]] += ux * f;
        fy[pair[0]] += uy * f;
        fz[pair[0]] += uz * f;
        fx[pair[1]] -= ux * f;
        fy[pair[1]] -= uy * f;
        fz[pair[1]] -= uz * f;
      }
      const temp = 20 * (1 - iter / iterations) + 0.8;
      for (let i = 0; i < size; i++) {
        const p = pts[i];
        const center = compCenters[componentIndex[p.id] || 0];
        fx[i] += (center.x - p.x) * 0.012;
        fy[i] += (center.y - p.y) * 0.012;
        fz[i] += (center.z - p.z) * 0.012;
        const len = Math.sqrt(fx[i] * fx[i] + fy[i] * fy[i] + fz[i] * fz[i]);
        if (len > 0.0001) {
          const step = Math.min(len * 0.12, temp);
          p.x = clampNum(p.x + (fx[i] / len) * step, -wx, wx);
          p.y = clampNum(p.y + (fy[i] / len) * step, -wy, wy);
          p.z = clampNum(p.z + (fz[i] / len) * step, -wz, wz);
        }
      }
    }
    const positions: Record<string, { x: number; y: number; z: number }> = {};
    const plottedIds: string[] = [];
    for (const p of pts) {
      positions[p.id] = { x: round2(p.x), y: round2(p.y), z: round2(p.z) };
      plottedIds.push(p.id);
    }
    graphCache.key = key;
    graphCache.positions = positions;
    graphCache.plottedIds = plottedIds;
    graphCache.clusterCount = comps.length;
    graphCache.edgeCount = plotEdges.length;
    graphCache.edgeTotal = edges.length;
    graphDrag = null;
    return {
      positions,
      plottedIds,
      colorMap,
      clusterCount: comps.length,
      edgeCount: plotEdges.length,
      connectedCount: connected.length,
      isolatedCount,
      nodeCount: nodes.length,
      edgeTotal: edges.length,
    };
  }

  function graphProjectPoint(p: { x: number; y: number; z: number }, camera: any, zoom: number): { x: number; y: number; z: number; scale: number } {
    const cy = Math.cos(camera.yaw);
    const sy = Math.sin(camera.yaw);
    const cp = Math.cos(camera.pitch);
    const sp = Math.sin(camera.pitch);
    const x1 = p.x * cy - p.z * sy;
    const z1 = p.x * sy + p.z * cy;
    const y2 = p.y * cp - z1 * sp;
    const z2 = p.y * sp + z1 * cp;
    const depth = 1250;
    const scale = (760 * zoom) / Math.max(160, depth + z2);
    return {
      x: GRAPH_W / 2 + camera.panX + x1 * scale,
      y: GRAPH_H / 2 + camera.panY + y2 * scale,
      z: z2,
      scale,
    };
  }

  function graphProjectedAll(g: any, layout: any): Record<string, { x: number; y: number; z: number; scale: number }> {
    const out: Record<string, { x: number; y: number; z: number; scale: number }> = {};
    for (const id of layout.plottedIds || []) {
      const p = layout.positions[id];
      if (p) out[id] = graphProjectPoint(p, graphCamera, graphZoom);
    }
    return out;
  }

  function graphHitTest(nx: number, ny: number, g: any, layout: any): string {
    const sx = nx * GRAPH_W;
    const sy = ny * GRAPH_H;
    const byId: Record<string, any> = {};
    for (const n of g.nodes || []) byId[n.id] = n;
    let best = "";
    let bestD = Infinity;
    let bestZ = Infinity;
    for (const id of layout.plottedIds || []) {
      const p = layout.positions[id];
      if (!p) continue;
      const sp = graphProjectPoint(p, graphCamera, graphZoom);
      const dx = sp.x - sx;
      const dy = sp.y - sy;
      const d = Math.sqrt(dx * dx + dy * dy);
      const n = byId[id];
      const persp = clampNum(sp.scale / 0.608, 0.4, 2.2);
      const hitR = Math.max(6, graphBaseRadius(n) * persp + 3.5);
      if (d <= hitR && (d < bestD - 0.01 || (Math.abs(d - bestD) <= 0.01 && sp.z < bestZ))) {
        bestD = d;
        bestZ = sp.z;
        best = id;
      }
    }
    return best;
  }

  function openGraphNode(node: any): void {
    if (!node) return;
    const type = graphNodeTypeOf(node);
    if (type === "item") {
      openMemoryItem(node.id);
      return;
    }
    if (type === "page") {
      openPage(node.id);
      return;
    }
    const rawId = String(node.ontologyId || (String(node.id).includes(":") ? String(node.id).slice(String(node.id).indexOf(":") + 1) : node.id));
    const kind = String(node.ontologyKind || node.nodeKind || node.kind || "");
    ontologySub = "glossary";
    if (kind === "term") {
      ontologySelectedTermId = rawId;
      goTab("ontology");
      return;
    }
    if (kind === "sql_attribute" && node.termId) {
      ontologySelectedTermId = String(node.termId);
      goTab("ontology");
      return;
    }
    goTab("ontology");
    setNotice(`Opened Ontology tab; ${kind || "ontology"} details and related links are shown in the graph inspector.`);
  }

  function graphNodeRef(node: any): string {
    if (!node) return "";
    const type = graphNodeTypeOf(node);
    if (type === "page") return `page:${node.id}`;
    if (type === "ontology") {
      const id = String(node.id || "");
      if (id.includes(":")) return id;
      return `${node.ontologyKind || node.nodeKind || "term"}:${id}`;
    }
    return String(node.id || "");
  }

  function graphPointerDown(view: any, g: any, layout: any): any {
    return view.Handler((ev: any) => {
      if (!ev) return;
      const btn = ev.button;
      if (btn !== undefined && btn !== "left" && btn !== "none") return;
      const nx = Number(ev.nx);
      const ny = Number(ev.ny);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      const hit = graphHitTest(nx, ny, g, layout);
      const now = Date.now();
      if (hit) {
        if (graphLastClickId === hit && now - graphLastClickAt < 380) {
          graphLastClickId = "";
          graphLastClickAt = 0;
          graphDrag = null;
          const byId: Record<string, any> = {};
          for (const n of g.nodes || []) byId[n.id] = n;
          openGraphNode(byId[hit]);
          return;
        }
        graphLastClickId = hit;
        graphLastClickAt = now;
        graphSelectedId = hit;
        graphDrag = { kind: "node", id: hit, lastNx: nx, lastNy: ny };
        graphExploreFor = "";
        changed.Fire();
        return;
      }
      graphDrag = {
        kind: "orbit",
        lastNx: nx,
        lastNy: ny,
        yaw0: graphCamera.yaw,
        pitch0: graphCamera.pitch,
      };
      graphLastClickId = "";
      graphLastClickAt = 0;
    });
  }

  function graphPointerMove(view: any, g: any, layout: any): any {
    return view.Handler((ev: any) => {
      if (!ev) return;
      const nx = Number(ev.nx);
      const ny = Number(ev.ny);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      if (!graphDrag) {
        const hit = graphHitTest(nx, ny, g, layout);
        if (hit !== graphHoverId) {
          graphHoverId = hit;
          changed.Fire();
        }
        return;
      }
      if (graphDrag.kind === "node") {
        const p = graphCache.positions[graphDrag.id];
        if (!p) return;
        const dxScreen = ((nx - graphDrag.lastNx) * GRAPH_W);
        const dyScreen = ((ny - graphDrag.lastNy) * GRAPH_H);
        graphDrag.lastNx = nx;
        graphDrag.lastNy = ny;
        const sp = graphProjectPoint(p, graphCamera, graphZoom);
        const scale = Math.max(0.15, sp.scale);
        const shift = Boolean(ev.shiftKey || ev.shift);
        if (shift) {
          p.z = clampNum(p.z - (dyScreen / scale) * 1.4, -370, 370);
        } else {
          const wxCam = dxScreen / scale;
          const wyCam = dyScreen / scale;
          const cp = Math.cos(graphCamera.pitch);
          const spch = Math.sin(graphCamera.pitch);
          const cy = Math.cos(graphCamera.yaw);
          const sy = Math.sin(graphCamera.yaw);
          const x1 = wxCam;
          const y1 = wyCam * cp;
          const z1 = -wyCam * spch;
          const wx = x1 * cy + z1 * sy;
          const wz = -x1 * sy + z1 * cy;
          p.x = clampNum(p.x + wx, -430, 430);
          p.y = clampNum(p.y + y1, -290, 290);
          p.z = clampNum(p.z + wz, -370, 370);
        }
        changed.Fire();
      } else if (graphDrag.kind === "orbit") {
        graphCamera.yaw = graphDrag.yaw0 + (nx - graphDrag.lastNx) * 4.4;
        graphCamera.pitch = clampNum(graphDrag.pitch0 + (ny - graphDrag.lastNy) * 3.2, -1.35, 1.35);
        changed.Fire();
      } else if (graphDrag.kind === "pan") {
        graphCamera.panX = clampNum(graphDrag.panX + (nx - graphDrag.lastNx) * GRAPH_W, -500, 500);
        graphCamera.panY = clampNum(graphDrag.panY + (ny - graphDrag.lastNy) * GRAPH_H, -400, 400);
        changed.Fire();
      }
    });
  }

  function graphPointerUp(view: any): any {
    return view.Handler(() => {
      graphDrag = null;
    });
  }

  function graphScroll(view: any): any {
    return view.Handler((ev: any) => {
      const dy = Number(ev && ev.dy);
      if (!Number.isFinite(dy) || dy === 0) return;
      graphZoom = clampNum(graphZoom * (dy > 0 ? 0.9 : 1.1), 0.35, 3.5);
      graphDrag = null;
      changed.Fire();
    });
  }

  function clearGraphFilters(): void {
    graphScope = "";
    graphKind = "";
    graphNodeType = "all";
    graphSelectedId = "";
    graphHoverId = "";
    graphDrag = null;
    graphExploreFor = "";
    changed.Fire();
  }

  function resetGraphView(): void {
    graphZoom = 1;
    graphCamera.yaw = -0.62;
    graphCamera.pitch = 0.34;
    graphCamera.panX = 0;
    graphCamera.panY = 0;
    graphDrag = null;
    graphHoverId = "";
    changed.Fire();
  }

  function selectGraphNode(id: string): void {
    graphSelectedId = id;
    graphExploreFor = "";
    changed.Fire();
  }

  async function exploreGraphNode(id: string, ref?: string): Promise<void> {
    if (!id) return;
    graphExploreFor = id;
    graphExploreState.loading = true;
    graphExploreState.error = "";
    graphExploreState.data = null;
    changed.Fire();
    try {
      const raw = await rpcData("graph.explore", { id: ref || id, depth: 2, limit: 25 });
      if (graphExploreFor !== id) return;
      graphExploreState.loading = false;
      graphExploreState.data = normGraphExplore(raw);
      changed.Fire();
    } catch (err) {
      if (graphExploreFor !== id) return;
      graphExploreState.loading = false;
      graphExploreState.error = errText(err);
      changed.Fire();
    }
  }

  async function findGraphPath(): Promise<void> {
    const from = editorText("graph.from").trim();
    const to = editorText("graph.to").trim();
    if (!from || !to) {
      graphPathState.error = "Enter both a start node ref and a target node ref.";
      graphPathState.data = null;
      changed.Fire();
      return;
    }
    graphPathState.loading = true;
    graphPathState.error = "";
    graphPathState.data = null;
    changed.Fire();
    try {
      const raw = await rpcData("graph.path", { from, to, maxDepth: 4 });
      graphPathState.loading = false;
      graphPathState.data = normGraphPath(raw);
      changed.Fire();
    } catch (err) {
      graphPathState.loading = false;
      graphPathState.error = errText(err);
      changed.Fire();
    }
  }

  function renderGraphFilters(view: any, g: any): any {
    const nodes = g && Array.isArray(g.nodes) ? g.nodes : [];
    const edges = g && Array.isArray(g.edges) ? g.edges : [];
    const hasFilters = !!(graphScope || graphKind || graphNodeType !== "all");
    const kindOptions = [{ value: "", label: "All kinds" }]
      .concat(ITEM_KINDS.map((k) => ({ value: k, label: k })))
      .concat([
        { value: "page", label: "page" },
        { value: "term", label: "term" },
        { value: "sql_attribute", label: "sql_attribute" },
        { value: "join", label: "join" },
      ]);
    return ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.select({
          key: "graph-f-scope",
          value: graphScope,
          options: scopeOptions(),
          w: 112,
          onChange: view.Handler((ev: any) => {
            graphScope = ev.value || "";
            graphDrag = null;
            changed.Fire();
          }),
        }),
        ui.select({
          key: "graph-f-type",
          value: graphNodeType,
          options: [
            { value: "all", label: "All types" },
            { value: "memory", label: "Memory items" },
            { value: "pages", label: "Pages" },
            { value: "ontology", label: "Certified ontology" },
          ],
          w: 146,
          onChange: view.Handler((ev: any) => {
            graphNodeType = ev.value || "all";
            graphDrag = null;
            changed.Fire();
          }),
        }),
        ui.select({
          key: "graph-f-kind",
          value: graphKind,
          options: kindOptions,
          w: 132,
          onChange: view.Handler((ev: any) => {
            graphKind = ev.value || "";
            graphDrag = null;
            changed.Fire();
          }),
        }),
        hasFilters
          ? ui.button({ text: "Clear filters", icon: "xmark-small", size: "small", variant: "ghost", onPress: view.Handler(() => clearGraphFilters()) })
          : null,
        ui.spacer(),
        ui.text(g ? `${plural(nodes.length, "node")} | ${plural(edges.length, "edge")}` : "", { size: 11, color: "text-weaker", noWrap: true }),
        ui.iconButton({ icon: "minus", label: "Zoom out", size: "small", variant: "ghost", onPress: view.Handler(() => { graphZoom = clampNum(graphZoom * 0.85, 0.35, 3.5); changed.Fire(); }) }),
        ui.text(`${Math.round(graphZoom * 100)}%`, { size: 11, color: "text-weaker", tabular: true, noWrap: true }),
        ui.iconButton({ icon: "plus", label: "Zoom in", size: "small", variant: "ghost", onPress: view.Handler(() => { graphZoom = clampNum(graphZoom * 1.18, 0.35, 3.5); changed.Fire(); }) }),
        ui.iconButton({ icon: "reset", label: "Reset 3D view", size: "small", variant: "ghost", onPress: view.Handler(() => resetGraphView()) }),
      ].filter(Boolean)),
    ]);
  }

  function renderGraph(view: any, L: any): any {
    const input: any = { limit: 500 };
    if (graphScope) input.scope = graphScope;
    if (graphKind) input.kind = graphKind;
    if (graphNodeType && graphNodeType !== "all") input.nodeType = graphNodeType;
    const key = "graph.data:" + JSON.stringify(input);
    const e = ensure(key, () => rpcData("graph.data", input).then(normGraph));

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 8, px: 12, pt: 12 }, [renderGraphFilters(view, null), errorState(view, e.error, [key], "Couldn't load the graph")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 8, px: 12, pt: 12 }, [renderGraphFilters(view, null), loadingState("Loading graph...")]);
    }

    const g = e.data;
    const nodes: any[] = Array.isArray(g.nodes) ? g.nodes : [];
    const edges: any[] = Array.isArray(g.edges) ? g.edges : [];
    const nodeById: Record<string, any> = {};
    for (const n of nodes) nodeById[n.id] = n;
    const selId = graphSelectedId && nodeById[graphSelectedId] ? graphSelectedId : "";
    const hoverId = graphHoverId && nodeById[graphHoverId] ? graphHoverId : "";
    const layout = buildGraphLayout(g);
    const plottedSet: Record<string, boolean> = {};
    for (const id of layout.plottedIds) plottedSet[id] = true;
    const projected = graphProjectedAll(g, layout);

    const neighborIds: Record<string, boolean> = {};
    if (selId) {
      for (const ed of edges) {
        if (ed.fromId === selId) neighborIds[ed.toId] = true;
        if (ed.toId === selId) neighborIds[ed.fromId] = true;
      }
    }

    const shapes: any[] = [];
    const drawEdges = edges
      .filter((ed: any) => plottedSet[ed.fromId] && plottedSet[ed.toId] && projected[ed.fromId] && projected[ed.toId])
      .map((ed: any) => ({
        ed,
        a: projected[ed.fromId],
        b: projected[ed.toId],
        z: (projected[ed.fromId].z + projected[ed.toId].z) / 2,
      }))
      .sort((a: any, b: any) => b.z - a.z);
    let drawnEdges = 0;
    for (const item of drawEdges) {
      const ed = item.ed;
      const a = item.a;
      const b = item.b;
      const hot = !!selId && (ed.fromId === selId || ed.toId === selId);
      const isOntology = ed.edgeKind === "ontology" || ed.edgeKind === "ontology_link";
      const isLink = ed.edgeKind === "ontology_link";
      const depthFactor = clampNum((a.scale + b.scale) / 1.216, 0.45, 1.5);
      shapes.push({
        kind: "line",
        from: [round2(a.x), round2(a.y)],
        to: [round2(b.x), round2(b.y)],
        color: hot ? "accent" : isLink ? "status-info" : isOntology ? "text-weaker" : "border-strong",
        width: round2((hot ? 1.8 : isOntology ? 0.75 : 0.95) * depthFactor),
      });
      drawnEdges++;
      if (drawnEdges >= 900) break;
    }
    const orderedNodes = nodes
      .filter((n: any) => plottedSet[n.id] && projected[n.id])
      .map((n: any) => ({ n, p: projected[n.id] }))
      .sort((a: any, b: any) => b.p.z - a.p.z);
    for (const item of orderedNodes) {
      const n = item.n;
      const sp = item.p;
      const selected = n.id === selId;
      const hovered = n.id === hoverId;
      const neigh = !!neighborIds[n.id];
      const persp = clampNum(sp.scale / 0.608, 0.42, 1.9);
      const r = round2(graphBaseRadius(n) * persp * (selected ? 1.28 : hovered ? 1.18 : 1));
      const fill = graphColorFor(layout.colorMap, graphGroup(n));
      shapes.push({
        kind: "circle",
        center: [round2(sp.x), round2(sp.y)],
        radius: r,
        fill,
        stroke: selected ? "text-strong" : hovered ? "accent" : "bg-base",
        strokeWidth: selected ? 1.8 : hovered ? 1.5 : 1,
      });
      if (selected) {
        shapes.push({ kind: "circle", center: [round2(sp.x), round2(sp.y)], radius: round2(r + 4.5), stroke: "accent", strokeWidth: 1.6 });
      } else if (hovered) {
        shapes.push({ kind: "circle", center: [round2(sp.x), round2(sp.y)], radius: round2(r + 3.2), stroke: "accent", strokeWidth: 1.3 });
      } else if (neigh) {
        shapes.push({ kind: "circle", center: [round2(sp.x), round2(sp.y)], radius: round2(r + 2.5), stroke: "text-weak", strokeWidth: 1 });
      }
      if (shapes.length >= 2600) break;
    }

    const kids: any[] = [];
    kids.push(renderGraphFilters(view, g));
    if (e.error) kids.push(staleBanner(view, e.error, [key]));
    if (e.loading) kids.push(inlineLoading("Refreshing graph..."));

    if (!nodes.length) {
      kids.push(
        card([
          ui.col({ w: "full", center: true, pad: 18, gap: 8 }, [
            ui.icon("share", { size: 22, color: "icon-weaker" }),
            ui.text(graphScope || graphKind || graphNodeType !== "all" ? "No active nodes match these filters" : "No graph data yet", { size: 13, weight: "medium", color: "text-weak", textAlign: "center" }),
            ui.text("The 3D graph shows active memory items, active pages, certified ontology and their links. Pending drafts are excluded; check filters or approve pending items.", {
              size: 12,
              color: "text-weaker",
              textAlign: "center",
              maxLines: 3,
            }),
            graphScope || graphKind || graphNodeType !== "all"
              ? ui.button({ text: "Clear filters", size: "small", variant: "outline", onPress: view.Handler(() => clearGraphFilters()) })
              : ui.box({ w: 1, h: 1 }),
          ]),
        ])
      );
    } else {
      if (layout.plottedIds.length > 0) {
        const canvasBox = ui.col({ w: "full", fill: "bg-weak", border: "border-weak", radius: 8, clip: true }, [
          ui.canvas({
            key: "graph-canvas",
            w: "full",
            viewBox: [GRAPH_W, GRAPH_H],
            h: Math.round(clampNum((Number(L.contentW) || 860) * (GRAPH_H / GRAPH_W), 330, 580)),
            shapes,
            onPointerDown: graphPointerDown(view, g, layout),
            onPointerMove: graphPointerMove(view, g, layout),
            onPointerUp: graphPointerUp(view),
            onScroll: graphScroll(view),
          }),
        ]);
        kids.push(canvasBox);
        const hoverNode = hoverId && nodeById[hoverId] ? nodeById[hoverId] : null;
        if (hoverNode) {
          kids.push(
            ui.row({ w: "full", gap: 6, align: "center", minH: 20 }, [
              dotEl(graphColorFor(layout.colorMap, graphGroup(hoverNode)), 8),
              ui.text(hoverNode.title, { size: 12, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
              hoverNode.nodeType ? badgeEl(String(hoverNode.nodeType === "item" ? hoverNode.kind : hoverNode.nodeType === "page" ? "page" : hoverNode.ontologyKind || hoverNode.kind), "neutral") : null,
              hoverNode.scopeSlug ? badgeEl(hoverNode.scopeSlug, "subtle") : null,
            ].filter(Boolean))
          );
        }
        const plottedKinds = uniqueStrings(
          layout.plottedIds.map((id: string) => graphGroup(nodeById[id]))
        ).sort();
        kids.push(
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(
              layout.connectedCount > layout.plottedIds.length
                ? `${fmtNum(layout.plottedIds.length)} of ${fmtNum(layout.connectedCount)} linked nodes in ${plural(layout.clusterCount, "3D cluster")}`
                : `${fmtNum(layout.connectedCount)} linked ${layout.connectedCount === 1 ? "node" : "nodes"} in ${plural(layout.clusterCount, "3D cluster")}`,
              { size: 11, color: "text-weak", weight: "medium" }
            ),
            ui.text("|", { size: 11, color: "text-weaker" }),
            ui.text(`${plural(layout.edgeCount, "edge")} shown`, { size: 11, color: "text-weaker" }),
            ...(layout.isolatedCount > 0
              ? [
                  ui.text("|", { size: 11, color: "text-weaker" }),
                  ui.text(`${plural(layout.isolatedCount, "isolated node")} in node list`, {
                    size: 11,
                    color: "text-weaker",
                  }),
                ]
              : []),
          ])
        );
        kids.push(
          ui.row({ w: "full", gap: 10, align: "center", wrap: true }, plottedKinds.map((kind: string) =>
            ui.row({ gap: 4, align: "center" }, [
              dotEl(graphColorFor(layout.colorMap, kind), 8),
              ui.text(kind.replace(/_/g, " "), { size: 11, color: "text-weaker" }),
            ])
          ))
        );
        kids.push(
          ui.text("3D view: drag background to orbit | scroll to zoom | drag node to move (Shift+drag depth) | click to inspect | double-click opens Memory / Pages / Ontology.", {
            size: 11,
            color: "text-weaker",
          })
        );
        kids.push(
          ui.text("Lines: memory edges are neutral, ontology relations are gray, ontology links are blue. Exact definitions stay in the inspector/Ontology tab.", {
            size: 11,
            color: "text-weaker",
          })
        );
        if (layout.connectedCount > layout.plottedIds.length) {
          kids.push(
            ui.text(
              `Showing ${fmtNum(layout.plottedIds.length)} of ${fmtNum(layout.connectedCount)} linked nodes (highest degree first); narrow with filters or use the node list.`,
              { size: 11, color: "text-weaker" }
            )
          );
        }
      } else if (nodes.length > 0) {
        kids.push(
          card([
            ui.col({ w: "full", center: true, pad: 18, gap: 6 }, [
              ui.icon("share", { size: 22, color: "icon-weaker" }),
              ui.text("No linked nodes to plot", { size: 13, weight: "medium", color: "text-weak", textAlign: "center" }),
              ui.text(
                "The 3D canvas plots active memory items, pages, certified ontology and links with at least one edge. Isolated nodes are listed below; add links in Memory/Ontology or widen the filters.",
                { size: 12, color: "text-weaker", textAlign: "center", maxLines: 3 }
              ),
            ]),
          ])
        );
      }

      // Selected node inspector
      if (selId) {
        const node = nodeById[selId];
        const nodeType = graphNodeTypeOf(node);
        const incident = edges.filter((ed: any) => ed.fromId === selId || ed.toId === selId);
        const insp: any[] = [
          ui.row({ w: "full", gap: 8, align: "start" }, [
            ui.col({ grow: 1, minW: 0, gap: 2 }, [
              ui.text(node.title, { size: 14, weight: "semibold", color: "text-strong" }),
              ui.text(`id ${node.id}${node.slug ? ` | ${node.slug}` : ""}`, { size: 11, color: "text-weaker", mono: true, selectable: true, truncate: true }),
            ]),
            node.verified ? ui.icon("circle-check", { size: 15, color: "status-success", help: "verified" }) : null,
          ].filter(Boolean)),
          metaBadgeRow([
            nodeType === "item"
              ? kindBadge(node.kind)
              : nodeType === "page"
                ? badgeEl("page", "neutral")
                : badgeEl(String(node.ontologyKind || node.nodeKind || "ontology"), "neutral"),
            nodeType === "ontology" ? badgeEl("certified", "success") : null,
            nodeType === "ontology" && node.sourceSlug ? badgeEl(node.sourceSlug, "subtle") : null,
            nodeType === "ontology" && node.version !== null && node.version !== undefined ? badgeEl("v" + node.version, "subtle") : null,
            scopeBadge(node.scopeSlug || "unknown"),
            nodeType === "item" ? badgeEl("importance " + node.importance, "subtle") : null,
            badgeEl("sensitivity " + node.sensitivity, "subtle"),
            !plottedSet[selId] ? badgeEl("not plotted", "neutral") : null,
          ].filter(Boolean)),
          ...(nodeType === "ontology" && node.definition
            ? [ui.text(node.definition, { size: 12, color: "text-weak", maxLines: 4, selectable: true })]
            : []),
          ...(nodeType === "page" && node.slug
            ? [ui.text(`Page slug: ${node.slug}`, { size: 11, color: "text-weaker", selectable: true })]
            : []),
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.button({
              text: nodeType === "item" ? "Open in Memory" : nodeType === "page" ? "Open in Pages" : "Open in Ontology",
              icon: "cube",
              variant: "primary",
              size: "small",
              onPress: view.Handler(() => openGraphNode(node)),
            }),
            ui.button({
              text: graphExploreFor === selId && graphExploreState.loading ? "Exploring..." : "Explore 2 hops",
              icon: "eye",
              variant: "outline",
              size: "small",
              disabled: graphExploreFor === selId && graphExploreState.loading,
              onPress: view.Handler(() => exploreGraphNode(selId, graphNodeRef(node))),
            }),
            ui.button({ text: "Copy id", icon: "copy", variant: "ghost", size: "small", onPress: view.Handler(() => copyText(selId)) }),
            ui.button({
              text: "Clear",
              icon: "xmark-small",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                graphSelectedId = "";
                graphExploreFor = "";
                graphExploreState.data = null;
                graphExploreState.error = "";
                changed.Fire();
              }),
            }),
          ].filter(Boolean)),
        ];
        if (incident.length) {
          const connKids: any[] = [sectionHeader("Connections", [badgeEl(String(incident.length), "subtle")])];
          const shown = incident.slice(0, 24);
          for (const ed of shown) {
            const otherId = ed.fromId === selId ? ed.toId : ed.fromId;
            const other = nodeById[otherId];
            const outgoing = ed.fromId === selId;
            const relationLabel = String(ed.type || "relates_to").replace(/^ontology_link_/, "").replace(/^ontology_/, "").replace(/_/g, " ");
            connKids.push(
              ui.row(
                {
                  w: "full",
                  px: 8,
                  py: 5,
                  gap: 6,
                  align: "center",
                  radius: 6,
                  hover: other ? "surface-hover" : undefined,
                  press: other ? "surface-press" : undefined,
                  role: other ? "button" : undefined,
                  label: other ? `Select ${other.title}` : undefined,
                  onPress: other ? view.Handler(() => selectGraphNode(otherId)) : undefined,
                },
                [
                  ui.text(outgoing ? "->" : "<-", { size: 12, color: "text-weaker", mono: true }),
                  badgeEl(relationLabel, ed.edgeKind === "memory" ? "subtle" : ed.edgeKind === "ontology_link" ? "accent" : "neutral"),
                  ui.text(other ? other.title : otherId, { size: 12, color: other ? "text-interactive" : "text-weak", grow: 1, truncate: true }),
                  other ? badgeEl(graphNodeTypeOf(other) === "ontology" ? String(other.ontologyKind || other.nodeKind || "ontology") : other.kind || graphNodeTypeOf(other), "neutral") : null,
                ].filter(Boolean)
              )
            );
          }
          if (incident.length > shown.length) connKids.push(ui.text(`Showing ${shown.length} of ${incident.length} connections.`, { size: 11, color: "text-weaker" }));
          insp.push(ui.col({ w: "full", gap: 4 }, connKids));
        } else {
          insp.push(ui.text("No active connections for this node.", { size: 12, color: "text-weaker" }));
        }

        // Explore results for the selected item
        if (graphExploreFor === selId) {
          const exKids: any[] = [sectionHeader("2-hop neighborhood")];
          if (graphExploreState.loading) exKids.push(inlineLoading("Exploring graph..."));
          else if (graphExploreState.error) {
            exKids.push(
              ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.text(graphExploreState.error, { size: 12, color: "status-danger-strong", grow: 1, maxLines: 2 }),
                ui.button({ text: "Retry", size: "small", variant: "outline", onPress: view.Handler(() => exploreGraphNode(selId, graphNodeRef(node))) }),
              ])
            );
          } else if (graphExploreState.data) {
            const exItems = graphExploreState.data.items || [];
            const exOnto = graphExploreState.data.ontology || { nodes: [], items: [], pages: [] };
            if (!exItems.length && !exOnto.nodes.length && !exOnto.items.length && !exOnto.pages.length) {
              exKids.push(ui.text("No neighbors found within 2 hops.", { size: 12, color: "text-weaker" }));
            } else {
              for (const hit of exItems.slice(0, 16)) {
                const it = hit.item;
                exKids.push(
                  ui.row(
                    {
                      w: "full",
                      px: 8,
                      py: 5,
                      gap: 6,
                      align: "center",
                      radius: 6,
                      hover: it.id !== selId && nodeById[it.id] ? "surface-hover" : undefined,
                      role: nodeById[it.id] ? "button" : undefined,
                      label: nodeById[it.id] ? `Select ${it.title}` : undefined,
                      onPress: nodeById[it.id] ? view.Handler(() => selectGraphNode(it.id)) : undefined,
                    },
                    [
                      badgeEl("d" + (hit.depth || 1), "subtle"),
                      hit.edgeType ? badgeEl(String(hit.edgeType).replace(/^ontology_/, "").replace(/_/g, " "), "neutral") : null,
                      ui.text(it.title, { size: 12, color: it.id === selId ? "text-weaker" : "text-interactive", grow: 1, truncate: true }),
                      kindBadge(it.kind),
                    ].filter(Boolean)
                  )
                );
              }
              if (exOnto.nodes.length || exOnto.items.length || exOnto.pages.length) {
                exKids.push(ui.text("Certified ontology and linked memory:", { size: 11, color: "text-weaker", weight: "medium" }));
              }
              for (const on of exOnto.nodes.slice(0, 16)) {
                const canSelect = !!nodeById[on.id];
                exKids.push(
                  ui.row(
                    {
                      w: "full",
                      px: 8,
                      py: 5,
                      gap: 6,
                      align: "center",
                      radius: 6,
                      hover: canSelect ? "surface-hover" : undefined,
                      role: canSelect ? "button" : undefined,
                      label: canSelect ? `Select ${on.title}` : undefined,
                      onPress: canSelect ? view.Handler(() => selectGraphNode(on.id)) : undefined,
                    },
                    [
                      badgeEl("d" + (on.depth || 1), "subtle"),
                      badgeEl("ontology " + String(on.nodeKind || "term"), "accent"),
                      ui.text(on.title, { size: 12, color: canSelect ? "text-interactive" : "text-base", grow: 1, truncate: true }),
                      on.sourceSlug ? badgeEl(on.sourceSlug, "subtle") : null,
                    ].filter(Boolean)
                  )
                );
              }
              for (const hit of exOnto.items.slice(0, 12)) {
                const canSelect = !!nodeById[hit.id];
                exKids.push(
                  ui.row(
                    {
                      w: "full",
                      px: 8,
                      py: 5,
                      gap: 6,
                      align: "center",
                      radius: 6,
                      hover: canSelect ? "surface-hover" : undefined,
                      role: canSelect ? "button" : undefined,
                      label: canSelect ? `Select ${hit.title}` : undefined,
                      onPress: canSelect ? view.Handler(() => selectGraphNode(hit.id)) : undefined,
                    },
                    [
                      badgeEl("d" + (hit.depth || 2), "subtle"),
                      badgeEl("via ontology", "neutral"),
                      ui.text(hit.title, { size: 12, color: canSelect ? "text-interactive" : "text-base", grow: 1, truncate: true }),
                      kindBadge(hit.kind),
                    ].filter(Boolean)
                  )
                );
              }
              for (const hit of exOnto.pages.slice(0, 8)) {
                const canSelect = !!nodeById[hit.id];
                exKids.push(
                  ui.row(
                    {
                      w: "full",
                      px: 8,
                      py: 5,
                      gap: 6,
                      align: "center",
                      radius: 6,
                      hover: canSelect ? "surface-hover" : undefined,
                      role: canSelect ? "button" : undefined,
                      label: canSelect ? `Select ${hit.title}` : undefined,
                      onPress: canSelect ? view.Handler(() => selectGraphNode(hit.id)) : undefined,
                    },
                    [
                      badgeEl("d" + (hit.depth || 2), "subtle"),
                      badgeEl("page via ontology", "neutral"),
                      ui.text(hit.title, { size: 12, color: canSelect ? "text-interactive" : "text-base", grow: 1, truncate: true }),
                    ].filter(Boolean)
                  )
                );
              }
            }
          }
          insp.push(ui.col({ w: "full", gap: 4 }, exKids));
        }
        kids.push(card(insp, { gap: 8, border: "border-strong" }));
      }

      // Shortest path finder
      const pathKids: any[] = [
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          fieldEl("graph.from", { key: "graph-from", placeholder: "From ref (uuid / item: / page: / term: / join:)", grow: 1, minW: 170, size: "small" }),
          fieldEl("graph.to", { key: "graph-to", placeholder: "To ref (uuid / item: / page: / term: / join:)", grow: 1, minW: 170, size: "small" }),
          ui.button({
            text: "Find path",
            icon: "share",
            variant: "outline",
            size: "small",
            disabled: graphPathState.loading,
            loading: graphPathState.loading,
            onPress: view.Handler(() => findGraphPath()),
          }),
          ui.button({
            text: "Selected -> From",
            variant: "ghost",
            size: "small",
            disabled: !selId,
            onPress: view.Handler(() => setEditorText("graph.from", graphNodeRef(nodeById[selId]))),
          }),
          ui.button({
            text: "Selected -> To",
            variant: "ghost",
            size: "small",
            disabled: !selId,
            onPress: view.Handler(() => setEditorText("graph.to", graphNodeRef(nodeById[selId]))),
          }),
        ]),
      ];
      if (graphPathState.loading) pathKids.push(inlineLoading("Finding shortest path..."));
      else if (graphPathState.error) pathKids.push(ui.text(graphPathState.error, { size: 12, color: "status-danger-strong" }));
      else if (graphPathState.data) {
        const pr = graphPathState.data;
        if (!pr.found || !pr.steps || !pr.steps.length) {
          pathKids.push(ui.text("No path found within 4 hops.", { size: 12, color: "text-weak" }));
        } else {
          pathKids.push(ui.text(`${pr.steps.length} node${pr.steps.length === 1 ? "" : "s"} | ${pr.length} hop${pr.length === 1 ? "" : "s"} (memory + certified ontology by default)`, { size: 11, color: "text-weaker" }));
          pr.steps.forEach((st: any, i: number) => {
            const inGraph = !!nodeById[st.id];
            const openable = st.nodeType === "page" || st.nodeType === "ontology" || st.nodeType === "item";
            const edgeLabel = String(st.sub || "").replace(/^via\s+/, "").replace(/^ontology_/, "").replace(/_/g, " ");
            pathKids.push(
              ui.row(
                {
                  w: "full",
                  px: 8,
                  py: 4,
                  gap: 6,
                  align: "center",
                  radius: 6,
                  hover: inGraph || openable ? "surface-hover" : undefined,
                  role: inGraph ? "button" : openable ? "button" : undefined,
                  onPress: inGraph
                    ? view.Handler(() => selectGraphNode(st.id))
                    : openable
                      ? view.Handler(() => openGraphNode({ id: st.id, nodeType: st.nodeType, nodeKind: st.nodeKind, kind: st.nodeKind, title: st.title }))
                      : undefined,
                },
                [
                  badgeEl(String(i + 1), "subtle"),
                  st.nodeType && st.nodeType !== "item" ? badgeEl(st.nodeType === "ontology" ? `ontology ${st.nodeKind || ""}`.trim() : st.nodeType, "neutral") : null,
                  ui.text(st.title || st.id || "(node)", { size: 12, color: inGraph || openable ? "text-interactive" : "text-base", grow: 1, truncate: true }),
                  i > 0 && edgeLabel ? ui.text(`via ${edgeLabel}`, { size: 11, color: "text-weaker", noWrap: true }) : null,
                ].filter(Boolean)
              )
            );
          });
        }
      }
      kids.push(
        ui.collapsible(
          {
            key: "graph-path",
            title: "Shortest path",
            icon: "share",
            open: graphPathOpen,
            onToggle: view.Handler((ev: any) => {
              graphPathOpen = ev.open === true;
              changed.Fire();
            }),
          },
          [ui.col({ w: "full", gap: 6 }, pathKids)]
        )
      );

      // Node list fallback / selector
      const nodeDegree: Record<string, number> = {};
      for (const ed of edges) {
        nodeDegree[ed.fromId] = (nodeDegree[ed.fromId] || 0) + 1;
        nodeDegree[ed.toId] = (nodeDegree[ed.toId] || 0) + 1;
      }
      const sortedNodes = nodes.slice().sort((a: any, b: any) => {
        const ca = (nodeDegree[a.id] || 0) > 0 ? 1 : 0;
        const cb = (nodeDegree[b.id] || 0) > 0 ? 1 : 0;
        if (cb !== ca) return cb - ca;
        const d = clampNum(b.importance, 1, 5) - clampNum(a.importance, 1, 5);
        return d !== 0 ? d : String(a.title).localeCompare(String(b.title));
      });
      const nodeRows: any[] = [];
      if (!sortedNodes.length) {
        nodeRows.push(ui.text("No nodes loaded.", { size: 12, color: "text-weaker" }));
      } else {
        for (const n of sortedNodes.slice(0, 80)) {
          const active = n.id === selId;
          const type = graphNodeTypeOf(n);
          nodeRows.push(
            ui.row(
              {
                w: "full",
                px: 8,
                py: 5,
                gap: 6,
                align: "center",
                radius: 6,
                fill: active ? "surface-selected" : undefined,
                hover: active ? undefined : "surface-hover",
                press: active ? undefined : "surface-press",
                role: "button",
                label: `Select graph node ${n.title}`,
                onPress: view.Handler(() => {
                  selectGraphNode(n.id);
                }),
              },
              [
                dotEl(graphColorFor(layout.colorMap, graphGroup(n)), 8),
                ui.text(n.title, { size: 12, weight: active ? "medium" : "regular", color: "text-base", grow: 1, truncate: true }),
                type === "ontology" ? badgeEl(String(n.ontologyKind || n.nodeKind || "ontology"), "neutral") : n.kind ? badgeEl(n.kind, "neutral") : null,
                n.scopeSlug ? badgeEl(n.scopeSlug, "subtle") : null,
                !(nodeDegree[n.id] > 0) ? badgeEl("isolated", "subtle") : null,
                n.verified ? ui.icon("circle-check", { size: 13, color: "status-success", help: "verified" }) : null,
                type === "item" ? ui.text("imp " + n.importance, { size: 10, color: "text-weaker", noWrap: true }) : null,
              ].filter(Boolean)
            )
          );
        }
        if (sortedNodes.length > 80) {
          nodeRows.push(ui.text(`Showing 80 of ${sortedNodes.length} nodes; narrow the filters to see the rest.`, { size: 11, color: "text-weaker" }));
        }
      }
      kids.push(
        ui.collapsible(
          {
            key: "graph-nodes",
            title: "Nodes",
            icon: "cube",
            badge: String(nodes.length),
            open: graphNodesOpen,
            onToggle: view.Handler((ev: any) => {
              graphNodesOpen = ev.open === true;
              changed.Fire();
            }),
          },
          [ui.col({ w: "full", gap: 2 }, nodeRows)]
        )
      );
    }

    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 10, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Sessions / telemetry view
  // -------------------------------------------------------------------------

  function telParams(): any {
    const p: any = { days: telDays };
    if (telProject) p.project = telProject;
    if (telAgent) p.agent = telAgent;
    return p;
  }

  function loadTelSummary(params: any): Promise<any> {
    return rpcData("telemetry.summary", params).then(normTelSummary);
  }

  function loadTelSessions(params: any): Promise<any> {
    const input = Object.assign({ limit: 50 }, params);
    return rpcData("telemetry.sessions", input)
      .then((raw: any) => ({
        sessions: listFrom(raw, ["sessions", "items", "recentSessions", "recent_sessions"])
          .map(normTelSession)
          .filter((s: any) => s.sessionId),
        error: "",
      }))
      .catch((err: any) => ({ sessions: [], error: errText(err) }));
  }

  function loadMemoryImpact(params: any): Promise<any> {
    return rpcData("telemetry.impact", params);
  }

  async function sendInsightFeedback(sessionId: string, verdict: "helped" | "not_helped", turnId?: string | null): Promise<void> {
    await runAction("Saving memory feedback", async () => {
      const input: any = { sessionId, verdict };
      if (turnId) input.turnId = turnId;
      const res = await rpc("telemetry.feedback", input, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("telemetry.impact");
      invalidatePrefix("telemetry.sessionScore");
      changed.Fire();
      setNotice(verdict === "helped" ? "Marked: memory helped" : "Marked: memory did not help");
    });
  }

  function renderMemoryImpactCard(view: any, ie: any): any {
    const data = ie && ie.data ? ie.data : null;
    const kids: any[] = [];
    const headBadges: any[] = [badgeEl("heuristic", "subtle")];
    if (data && data.telemetry) {
      headBadges.push(badgeEl(data.telemetry.autoSync ? "auto-sync on" : "auto-sync off", data.telemetry.autoSync ? "accent" : "neutral"));
      if (data.telemetry.judge && data.telemetry.judge.enabled) headBadges.push(badgeEl("judge " + String(data.telemetry.judge.model || "").replace(/^.*\//, ""), "subtle"));
    }
    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text("Memory Impact", { size: 13, weight: "semibold", color: "text-strong" }),
        ...headBadges,
      ])
    );
    if (ie && ie.error && !data) {
      kids.push(ui.text(`telemetry.impact failed (${ie.error})`, { size: 11, color: "status-danger-strong", w: "full", maxLines: 2 }));
      return card(kids);
    }
    if (!data) {
      kids.push(inlineLoading("Loading memory impact..."));
      return card(kids);
    }
    if (ie.error) kids.push(staleBanner(view, ie.error, ["telemetry.impact:" + JSON.stringify(telParams())]));
    if (ie.loading) kids.push(inlineLoading("Refreshing memory impact..."));
    const comp = isObj(data.components) ? data.components : {};
    const j = isObj(data.judge) ? data.judge : {};
    const miss = isObj(data.missedOpportunity) ? data.missedOpportunity : {};
    const out = isObj(data.outcomes) ? data.outcomes : {};
    const fb = isObj(data.feedback) ? data.feedback : {};
    const tc = isObj(data.telemetry) ? data.telemetry : {};
    const pctText = (v: any) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "n/a" : Math.round(Number(v) * 100) + "%");
    const outcomeLabels: any = {
      helped: "Helped",
      retrieved_unused: "Retrieved but unused",
      misled: "Misled",
      no_hits: "No relevant hits",
      error: "Retrieval error",
      missed_opportunity: "Missed opportunity",
      no_retrieval: "No retrieval",
    };
    const outcomeTone = (o: any) =>
      o === "helped" ? "success" : o === "misled" || o === "error" ? "danger" : o === "missed_opportunity" || o === "retrieved_unused" ? "warning" : "subtle";
    const outcomeLabel = (o: any) => outcomeLabels[String(o || "")] || String(o || "unknown").replace(/_/g, " ");
    const scored = data.score !== null && data.score !== undefined;
    const detLabel = data.deterministicScore === null || data.deterministicScore === undefined ? "n/a" : `${data.deterministicScore}/100`;
    const minSample = Number(data.filters && data.filters.minSample) || 3;
    const tile = (label: string, value: string, hint: string) =>
      ui.col({ grow: 1, minW: 150, pad: 10, gap: 2, fill: "bg-weak", radius: 6 }, [
        ui.text(label, { size: 10, weight: "medium", color: "text-weaker", noWrap: true, truncate: true }),
        ui.text(value, { size: 18, weight: "semibold", color: "text-strong", noWrap: true }),
        ui.text(hint, { size: 10, color: "text-weaker", w: "full", maxLines: 2 }),
      ]);

    kids.push(
      ui.row({ w: "full", gap: 8, align: "stretch", wrap: true }, [
        tile(
          "Memory Help Score",
          scored ? `${data.score}/100` : "n/a",
          scored ? `Heuristic score · deterministic ${detLabel}` : `Needs at least ${fmtNum(minSample)} sessions and retrieved turns`
        ),
        tile(
          "Adoption",
          pctText(comp.adoptionRate),
          `${fmtNum(Number(comp.sessionsWithRetrieval || 0))} of ${fmtNum(Number(comp.activeSessions || 0))} sessions used memory`
        ),
        tile(
          "Retrieval success",
          pctText(comp.retrievalSuccessRate),
          `${fmtNum(Number(comp.hitEvents || 0))} of ${fmtNum(Number(comp.retrievalEvents || 0))} retrieval events returned hits`
        ),
        tile(
          "Help rate",
          pctText(comp.helpRate),
          `${fmtNum(Number(comp.helpTurns || 0))} of ${fmtNum(Number(comp.turnsWithHits || 0))} retrieved turns helped · judge-aware`
        ),
      ])
    );
    if (data.sampleWarning) {
      kids.push(
        ui.row({ w: "full", gap: 6, align: "center", pad: 8, fill: "status-warning-bg", radius: 6 }, [
          ui.icon("warning", { size: 12, color: "status-warning" }),
          ui.text(String(data.sampleWarning), { size: 11, color: "text-weak", grow: 1, minW: 0, w: "full", maxLines: 3 }),
        ])
      );
    }

    const judgeEnabled = !!(tc.judge && tc.judge.enabled);
    const judgeBadges: any[] = [badgeEl(judgeEnabled ? "Judge on" : "Judge off", judgeEnabled ? "neutral" : "subtle")];
    if (judgeEnabled) {
      const modelName = String(tc.judge.model || "").replace(/^.*\//, "");
      judgeBadges.push(
        badgeEl(`${modelName} · ${String(tc.judge.mode || "all")}`, "subtle"),
        badgeEl(`coverage ${pctText(j.coverage)} (${fmtNum(Number(j.judged || 0))}/${fmtNum(Number(j.eligible || 0))})`, "subtle"),
        badgeEl(`helped ${pctText(j.helpRate)}`, "subtle"),
        badgeEl(`agreement ${pctText(j.agreement)}`, "subtle"),
        Number(j.pending || 0) > 0 ? badgeEl(`${fmtNum(Number(j.pending))} pending`, "warning") : null,
        Number(j.error || 0) > 0 ? badgeEl(`${fmtNum(Number(j.error))} errors`, "danger") : null,
        Number(j.skipped || 0) > 0 ? badgeEl(`${fmtNum(Number(j.skipped))} skipped`, "subtle") : null,
        Number(j.misledCount || 0) > 0 ? badgeEl(`${fmtNum(Number(j.misledCount))} misled`, "danger") : null
      );
    }
    kids.push(
      ui.col({ w: "full", pad: 8, gap: 4, fill: "bg-weak", radius: 6 }, [
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, judgeBadges.filter(Boolean)),
        ui.text(
          judgeEnabled
            ? `Automatic judge verdicts apply to scored turns with at least one memory hit. Runs asynchronously with bounded, redacted excerpts; failures fall back to deterministic signals. Auto-sync ${tc.autoSync ? "on" : "off"} every ${Math.round(Number(tc.syncIntervalMs || 0) / 60000)}m · retention ${Number(tc.retentionDays || 0) === 0 ? "forever" : Number(tc.retentionDays) + " days"}.`
            : "The LLM judge is disabled; Memory Help uses deterministic signals only.",
          { size: 10, color: "text-weaker", w: "full", maxLines: 3 }
        ),
      ])
    );

    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text("Outcomes", { size: 11, weight: "semibold", color: "text-weak" }),
        ...[
          ["helped", "Helped", "success"],
          ["retrieved_unused", "Unused", "warning"],
          ["misled", "Misled", "danger"],
          ["no_hits", "No hits", "subtle"],
          ["error", "Errors", "danger"],
          ["missed_opportunity", "Missed", "warning"],
          ["no_retrieval", "No retrieval", "subtle"],
        ].map(([key, label, tone]) => {
          const count = Number(out[key] || 0);
          return badgeEl(`${label} ${fmtNum(count)}`, count > 0 ? tone : "subtle");
        }),
        Number(fb.total || 0) > 0 ? badgeEl(`Owner feedback: ${fmtNum(Number(fb.helped || 0))} helped / ${fmtNum(Number(fb.notHelped || 0))} not`, "subtle") : null,
        Number(miss.sessions || 0) > 0 ? badgeEl(`${fmtNum(Number(miss.sessions))} missed sessions`, "warning") : null,
      ].filter(Boolean))
    );

    const zero = Array.isArray(data.zeroHitQueries) ? data.zeroHitQueries : [];
    const unused = Array.isArray(data.unusedRefs) ? data.unusedRefs : [];
    if (zero.length) {
      kids.push(
        ui.col({ w: "full", gap: 3 }, [
          ui.text("Zero-hit queries", { size: 11, weight: "semibold", color: "text-weak" }),
          ...zero.slice(0, 3).map((q: any) =>
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              ui.text(`"${String(q.query).slice(0, 90)}"`, { size: 11, color: "text-weak", grow: 1, minW: 0, maxLines: 1 }),
              badgeEl(`×${fmtNum(Number(q.count || 0))}`, "subtle"),
            ])
          ),
          zero.length > 3 ? ui.text(`Showing 3 of ${zero.length} zero-hit queries.`, { size: 10, color: "text-weaker", w: "full" }) : null,
        ].filter(Boolean))
      );
    }
    if (unused.length) {
      kids.push(
        ui.col({ w: "full", gap: 3 }, [
          ui.text("Most returned but unused", { size: 11, weight: "semibold", color: "text-weak" }),
          ...unused.slice(0, 3).map((r: any) =>
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              badgeEl(String(r.kind || "item"), "subtle"),
              ui.text(String(r.title || r.id), { size: 11, color: "text-weak", grow: 1, minW: 0, maxLines: 1 }),
              badgeEl(`×${fmtNum(Number(r.count || 0))}`, "neutral"),
            ])
          ),
          unused.length > 3 ? ui.text(`Showing 3 of ${unused.length} unused refs.`, { size: 10, color: "text-weaker", w: "full" }) : null,
        ].filter(Boolean))
      );
    }

    const agents = Array.isArray(data.byAgent) ? data.byAgent : [];
    if (agents.length) {
      kids.push(
        ui.col({ w: "full", gap: 4 }, [
          ui.text("By agent", { size: 11, weight: "semibold", color: "text-weak" }),
          ...agents.slice(0, 5).map((a: any) => {
            const ac = isObj(a.components) ? a.components : {};
            const missedSessions = Number((a.missedOpportunity || {}).sessions || 0);
            return ui.row({ w: "full", gap: 6, align: "center", wrap: true, pad: 6, fill: "bg-weak", radius: 5 }, [
              ui.text(String(a.agent || "(unknown)"), { size: 11, weight: "semibold", color: "text-strong", minW: 64 }),
              badgeEl(`score ${a.score === null || a.score === undefined ? "n/a" : a.score}`, a.score === null || a.score === undefined ? "subtle" : "neutral"),
              badgeEl(`help ${pctText(ac.helpRate)}`, "subtle"),
              badgeEl(`success ${pctText(ac.retrievalSuccessRate)}`, "subtle"),
              badgeEl(`adoption ${pctText(ac.adoptionRate)}`, "subtle"),
              missedSessions > 0 ? badgeEl(`missed ${fmtNum(missedSessions)}`, "warning") : null,
            ].filter(Boolean));
          }),
        ])
      );
    }

    const judgeLine = (sc: any): { text: string; danger: boolean } | null => {
      const status = String(sc.judgeStatus || "none");
      if (status === "ok" && sc.judgeUsage) {
        const usage = String(sc.judgeUsage);
        const helpful = sc.judgeHelpfulness !== null && sc.judgeHelpfulness !== undefined && Number.isFinite(Number(sc.judgeHelpfulness))
          ? `${Math.round(Number(sc.judgeHelpfulness) * 100)}% helpful` : "";
        const confidence = sc.judgeConfidence ? `${String(sc.judgeConfidence)} confidence` : "";
        const detail = [helpful, confidence].filter(Boolean).join(", ");
        const verb = usage === "used" ? "memory was used"
          : usage === "partial" ? "memory was partially used"
          : usage === "ignored" ? "memory was ignored"
          : usage === "misled" ? "memory misled the answer"
          : "verdict inconclusive";
        const counted = sc.outcome === "helped" ? "counted as helped" : sc.outcome === "retrieved_unused" ? "not counted as helped" : sc.outcome === "misled" ? "marked misled" : "";
        return {
          text: `Judge verdict: ${usage} — ${verb}${detail ? ` (${detail})` : ""}${counted ? ` · ${counted}` : ""}`,
          danger: usage === "misled",
        };
      }
      if (status === "pending") return { text: "Judge verdict: queued — pending evaluation", danger: false };
      if (status === "error") return { text: "Judge verdict: unavailable — deterministic signals used", danger: true };
      if (status === "skipped") return { text: "Judge verdict: skipped — deterministic signals used", danger: false };
      if (status === "none") {
        return Number(sc.hitEventCount || 0) > 0
          ? { text: "Judge verdict: not run (judge disabled or ineligible)", danger: false }
          : { text: "Judge verdict: not applicable (no retrieval hit to judge)", danger: false };
      }
      return null;
    };

    const recent = Array.isArray(data.recentSessions) ? data.recentSessions : [];
    kids.push(
      ui.col({ w: "full", gap: 5, pt: 2 }, [
        ui.text("Recent scored turns", { size: 11, weight: "semibold", color: "text-weak" }),
        ...(recent.length
          ? recent.slice(0, 8).map((sc: any) => {
              const already = sc.feedback && sc.feedback.verdict ? String(sc.feedback.verdict) : "";
              const jl = judgeLine(sc);
              const deterministicNote =
                sc.judgeStatus === "ok" && sc.heuristicOutcome && sc.heuristicOutcome !== sc.outcome
                  ? `Deterministic signals alone suggested: ${outcomeLabel(sc.heuristicOutcome)}`
                  : "";
              const promptExcerpt = sc.outcome === "missed_opportunity" && sc.signals && sc.signals.promptExcerpt
                ? String(sc.signals.promptExcerpt).slice(0, 160)
                : "";
              return ui.col({ w: "full", pad: 8, gap: 4, fill: "bg-weak", radius: 6 }, [
                ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
                  badgeEl(outcomeLabel(sc.outcome), outcomeTone(sc.outcome)),
                  sc.agent ? badgeEl(String(sc.agent), "subtle") : null,
                  ui.text(idShort(String(sc.sessionId || "")) + (sc.turnId ? ` / ${idShort(String(sc.turnId))}` : ""), { size: 10, color: "text-weaker", mono: true }),
                  badgeEl(`score ${Number(sc.score || 0).toFixed(2)}`, "neutral"),
                  ui.spacer(),
                  ui.button({
                    text: "Helped",
                    size: "small",
                    variant: already === "helped" ? "primary" : "outline",
                    disabled: !!busyAction,
                    onPress: view.Handler(() => sendInsightFeedback(String(sc.sessionId || ""), "helped", sc.turnId || null)),
                  }),
                  ui.button({
                    text: "Didn't help",
                    size: "small",
                    variant: already === "not_helped" ? "primary" : "outline",
                    disabled: !!busyAction,
                    onPress: view.Handler(() => sendInsightFeedback(String(sc.sessionId || ""), "not_helped", sc.turnId || null)),
                  }),
                ].filter(Boolean)),
                jl ? ui.text(jl.text, { size: 11, color: jl.danger ? "status-danger-strong" : "text-weak", w: "full", maxLines: 2 }) : null,
                sc.judgeReason ? ui.text(`Judge reason: ${String(sc.judgeReason)}`, { size: 11, color: "text-weaker", w: "full", maxLines: 3 }) : null,
                deterministicNote ? ui.text(deterministicNote, { size: 10, color: "text-weaker", w: "full", maxLines: 1 }) : null,
                promptExcerpt ? ui.text(`Missed prompt: "${promptExcerpt}"`, { size: 11, color: "text-weak", w: "full", maxLines: 2 }) : null,
              ].filter(Boolean));
            })
          : [ui.text("No memory-help scores yet. Use memory tools in a session, then let the session go idle or run Sync now.", { size: 11, color: "text-weaker", w: "full", maxLines: 2 })]),
        recent.length > 8 ? ui.text(`Showing 8 of ${recent.length} recent scored turns.`, { size: 10, color: "text-weaker", w: "full" }) : null,
      ].filter(Boolean))
    );
    return card(kids);
  }
  function renderTelFilters(view: any, s: any, imp?: any): any {
    const projects: string[] = s && s.filters ? s.filters.projects : [];
    const agents: string[] = s && s.filters ? s.filters.agents : [];
    const lastSync = s && s.lastSync ? pick(s.lastSync, ["finished_at", "finishedAt", "completed_at", "completedAt", "synced_at", "syncedAt", "started_at", "startedAt", "at", "created_at", "createdAt"]) : null;
    const tc = imp && isObj(imp.telemetry) ? imp.telemetry : null;
    return ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.select({
          key: "tel-days",
          value: String(telDays),
          options: [7, 30, 90, 365].map((n) => ({ value: String(n), label: `Last ${n} days` })),
          w: 124,
          onChange: view.Handler((ev: any) => {
            telDays = clampInt(ev.value, 1, 3650, 30);
            changed.Fire();
          }),
        }),
        ui.select({
          key: "tel-project",
          value: telProject,
          options: [{ value: "", label: "All projects" }].concat((projects || []).map((d: string) => ({ value: d, label: d }))),
          w: 180,
          onChange: view.Handler((ev: any) => {
            telProject = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.select({
          key: "tel-agent",
          value: telAgent,
          options: [{ value: "", label: "All agents" }].concat((agents || []).map((a: string) => ({ value: a, label: a }))),
          w: 132,
          onChange: view.Handler((ev: any) => {
            telAgent = ev.value || "";
            changed.Fire();
          }),
        }),
        ui.button({
          text: "Sync now",
          icon: "refresh",
          variant: "outline",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Syncing telemetry",
          onPress: view.Handler(() => syncTelemetryFlow()),
        }),
      ]),
      ui.text(
        (lastSync ? `Last sync: ${fmtDateTime(lastSync)}` : "Last sync: never (run Sync now to populate analytics)") +
          (tc ? ` · auto-sync ${tc.autoSync ? "on" : "off"} every ${Math.round(Number(tc.syncIntervalMs || 0) / 60000)}m · retention ${Number(tc.retentionDays || 0) === 0 ? "forever" : Number(tc.retentionDays) + "d"} · judge ${tc.judge && tc.judge.enabled ? String(tc.judge.model) : "off"}` : ""),
        { size: 11, color: "text-weaker" }
      ),
    ]);
  }

  function renderSessions(view: any, L: any): any {
    const params = telParams();
    const sk = "telemetry.summary:" + JSON.stringify(params);
    const qk = "telemetry.sessions:" + JSON.stringify(params);
    const se = ensure(sk, () => loadTelSummary(params));
    const qe = ensure(qk, () => loadTelSessions(params));
    const cfe = ensure("telemetry.calls:feature:" + telDays, () => loadModelCalls("feature"));
    const cme = ensure("telemetry.calls:model:" + telDays, () => loadModelCalls("model"));
    const ie = ensure("telemetry.impact:" + JSON.stringify(params), () => loadMemoryImpact(params));
    if (!se.data && se.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 8, px: 12, pt: 12 }, [
        renderTelFilters(view, null),
        errorState(view, se.error, [sk], "Couldn't load session telemetry"),
      ]);
    }
    if (!se.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 8, px: 12, pt: 12 }, [
        renderTelFilters(view, null),
        loadingState("Loading session telemetry…"),
      ]);
    }
    const s = se.data;
    const st = s.stats;
    const kids: any[] = [];
    kids.push(renderTelFilters(view, s, ie.data));
    if (se.error) kids.push(staleBanner(view, se.error, [sk]));
    if (se.loading) kids.push(inlineLoading("Refreshing telemetry…"));

    const toolSuccessRate = st.toolSuccessRate || (st.toolCalls > 0 ? (st.toolSucceeded / st.toolCalls) * 100 : 0);
    kids.push(
      statGrid(
        [
          statCard("Top-level sessions", st.topLevelSessions, fmtNum(st.topLevelSessions), { hint: `${fmtNum(st.subagentSessions)} subagent sessions` }),
          statCard("Prompts", st.prompts, fmtNum(st.prompts), { hint: `${fmtNum(st.allUserMessages)} user messages total` }),
          statCard("Steps", st.steps, fmtNum(st.steps), { hint: "assistant steps" }),
          statCard("Tool calls", st.toolCalls, fmtNum(st.toolCalls), {
            hint: `${fmtPct(toolSuccessRate)} success · ${fmtNum(st.toolFailed)} failed`,
            hintColor: st.toolFailed > 0 ? "status-warning" : "text-weaker",
          }),
          statCard("Tokens in", st.tokensInput, fmtNum(st.tokensInput), { hint: `${fmtNum(st.tokensCacheRead)} cache read` }),
          statCard("Tokens out", st.tokensOutput, fmtNum(st.tokensOutput), { hint: `${fmtNum(st.tokensReasoning)} reasoning` }),
          statCard("Cost", st.cost, fmtCost(st.cost), { hint: `${fmtNum(st.tokensCacheWrite)} cache write` }),
          statCard("Active days", st.activeDays, fmtNum(st.activeDays), { hint: `last ${s.filters.days || telDays} days` }),
        ],
        L.contentW
      )
    );

    kids.push(renderMemoryImpactCard(view, ie));

    // Daily activity charts
    const byDay = s.byDay || [];
    const chartKids: any[] = [sectionHeader("Daily activity")];
    if (!byDay.length) {
      chartKids.push(ui.text("No daily activity in this range. Run Sync now or widen the days filter.", { size: 12, color: "text-weaker" }));
    } else {
      const labels = byDay.map((d: any) => dayLabel(d.day));
      chartKids.push(ui.text("Steps per day", { size: 11, color: "text-weak" }));
      chartKids.push(
        ui.chart({
          key: "tel-chart-steps",
          kind: "bar",
          labels,
          series: [{ name: "Steps", values: byDay.map((d: any) => d.steps || 0), color: "accent" }],
          height: 140,
          w: "full",
        })
      );
      const sumIn = byDay.reduce((a: number, d: any) => a + (d.tokensInput || 0), 0);
      const sumOut = byDay.reduce((a: number, d: any) => a + (d.tokensOutput || 0), 0);
      if (sumIn > 0 || sumOut > 0) {
        chartKids.push(ui.text("Tokens per day (input / output)", { size: 11, color: "text-weak", pt: 4 }));
        chartKids.push(
          ui.chart({
            key: "tel-chart-tokens",
            kind: "line",
            labels,
            series: [
              { name: "Input", values: byDay.map((d: any) => d.tokensInput || 0), color: "accent" },
              { name: "Output", values: byDay.map((d: any) => d.tokensOutput || 0), color: "status-success" },
            ],
            height: 140,
            w: "full",
          })
        );
      }
    }
    kids.push(card(chartKids));

    // Agents table
    const agentRows = (s.byAgent || []).map((a: any) => ({
      agent: a.agent || "unknown",
      top: a.topLevelSessions,
      sub: a.subagentSessions,
      prompts: a.prompts,
      tools: a.toolCalls,
      failed: a.toolFailed,
      tokens: fmtNum(a.tokensInput + a.tokensOutput),
      cost: fmtCost(a.cost),
    }));
    kids.push(
      card([
        sectionHeader("Agents", [badgeEl(String(agentRows.length), "subtle")]),
        agentRows.length
          ? ui.col({ w: "full", scrollX: true }, [
              ui.table({
                key: "tel-agents-table",
                w: "full",
                minW: 560,
                compact: true,
                striped: true,
                rowKey: "agent",
                columns: [
                  { key: "agent", title: "Agent", minW: 110 },
                  { key: "top", title: "Top", width: 52, align: "end" },
                  { key: "sub", title: "Sub", width: 52, align: "end" },
                  { key: "prompts", title: "Prompts", width: 72, align: "end" },
                  { key: "tools", title: "Tools", width: 64, align: "end" },
                  { key: "failed", title: "Failed", width: 60, align: "end" },
                  { key: "tokens", title: "Tokens", width: 80, align: "end" },
                  { key: "cost", title: "Cost", width: 70, align: "end" },
                ],
                rows: agentRows,
              }),
            ])
          : ui.text("No agent activity in this range.", { size: 12, color: "text-weaker" }),
      ])
    );

    // Models table
    const modelRows = (s.byModel || []).map((m: any) => ({
      model: `${m.provider ? m.provider + " / " : ""}${m.model}${m.variant ? "#" + m.variant : ""}`,
      steps: m.steps,
      tin: fmtNum(m.tokensInput),
      tout: fmtNum(m.tokensOutput),
      cache: fmtNum(m.tokensCacheRead),
      cost: fmtCost(m.cost),
    }));
    kids.push(
      card([
        sectionHeader("Models", [badgeEl(String(modelRows.length), "subtle")]),
        modelRows.length
          ? ui.col({ w: "full", scrollX: true }, [
              ui.table({
                key: "tel-models-table",
                w: "full",
                minW: 520,
                compact: true,
                striped: true,
                rowKey: "model",
                columns: [
                  { key: "model", title: "Model", minW: 170, mono: true },
                  { key: "steps", title: "Steps", width: 64, align: "end" },
                  { key: "tin", title: "Tokens in", width: 84, align: "end" },
                  { key: "tout", title: "Tokens out", width: 84, align: "end" },
                  { key: "cache", title: "Cache read", width: 88, align: "end" },
                  { key: "cost", title: "Cost", width: 70, align: "end" },
                ],
                rows: modelRows,
              }),
            ])
          : ui.text("No model usage in this range.", { size: 12, color: "text-weaker" }),
      ])
    );

    // Tools table
    const toolRows = (s.tools || []).map((t: any) => {
      const rate = Number.isFinite(t.successRate) ? t.successRate : t.calls > 0 ? ((t.succeeded || 0) / t.calls) * 100 : 0;
      return {
        tool: t.tool,
        calls: t.calls,
        succeeded: t.succeeded,
        failed: t.failed,
        unfinished: t.unfinished,
        rate: fmtPct(rate),
        avg: t.avgMs ? fmtNum(Math.round(t.avgMs)) + " ms" : "—",
      };
    });
    kids.push(
      card([
        sectionHeader("Tools", [badgeEl(String(toolRows.length), "subtle")]),
        toolRows.length
          ? ui.col({ w: "full", scrollX: true }, [
              ui.table({
                key: "tel-tools-table",
                w: "full",
                minW: 540,
                compact: true,
                striped: true,
                rowKey: "tool",
                columns: [
                  { key: "tool", title: "Tool", minW: 130, mono: true },
                  { key: "calls", title: "Calls", width: 62, align: "end" },
                  { key: "succeeded", title: "OK", width: 56, align: "end" },
                  { key: "failed", title: "Failed", width: 60, align: "end" },
                  { key: "unfinished", title: "Open", width: 56, align: "end" },
                  { key: "rate", title: "Success", width: 72, align: "end" },
                  { key: "avg", title: "Avg", width: 66, align: "end" },
                ],
                rows: toolRows,
              }),
            ])
          : ui.text("No tool calls recorded in this range.", { size: 12, color: "text-weaker" }),
      ])
    );

    // Projects table
    const projectRows = (s.byProject || []).map((p: any) => ({
      directory: p.directory || "(unknown)",
      sessions: p.sessions,
      prompts: p.prompts,
      steps: p.steps,
      tokens: fmtNum(p.tokensInput + p.tokensOutput),
      cost: fmtCost(p.cost),
    }));
    if (projectRows.length) {
      kids.push(
        card([
          sectionHeader("Projects", [badgeEl(String(projectRows.length), "subtle")]),
          ui.col({ w: "full", scrollX: true }, [
            ui.table({
              key: "tel-projects-table",
              w: "full",
              minW: 520,
              compact: true,
              striped: true,
              rowKey: "directory",
              columns: [
                { key: "directory", title: "Project directory", minW: 170 },
                { key: "sessions", title: "Sessions", width: 72, align: "end" },
                { key: "prompts", title: "Prompts", width: 68, align: "end" },
                { key: "steps", title: "Steps", width: 60, align: "end" },
                { key: "tokens", title: "Tokens", width: 76, align: "end" },
                { key: "cost", title: "Cost", width: 66, align: "end" },
              ],
              rows: projectRows,
            }),
          ]),
        ])
      );
    }

    const callsKids: any[] = [
      sectionHeader("Model calls (Second Brain)", [
        badgeEl(`estimated pricing as of ${(cfe.data && cfe.data.pricingAsOf) || "2026-12-27"}`, "subtle"),
      ]),
    ];
    if (cfe.error) {
      callsKids.push(ui.text(`telemetry.calls failed (${cfe.error})`, { size: 11, color: "status-danger-strong" }));
    } else if (!cfe.data) {
      callsKids.push(inlineLoading("Loading model calls..."));
    } else {
      const ct = isObj(cfe.data.totals) ? cfe.data.totals : {};
      callsKids.push(
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          badgeEl(`${fmtNum(Number(ct.calls) || 0)} calls`, "accent"),
          badgeEl(`${fmtNum(Number(ct.errors) || 0)} errors`, Number(ct.errors) ? "danger" : "subtle"),
          badgeEl(`${fmtNum(Number(ct.inputTokens) || 0)} in / ${fmtNum(Number(ct.outputTokens) || 0)} out`, "subtle"),
          badgeEl(`estimated $${Number(ct.costUsd || 0).toFixed(4)}`, "warning"),
          Number(ct.unknownCostCalls) ? badgeEl(`${fmtNum(Number(ct.unknownCostCalls))} unknown pricing`, "subtle") : null,
        ].filter(Boolean))
      );
      callsKids.push(
        ui.text(
          "Direct Second Brain calls: Council reviewers/Chairman, JEV System 1 and embeddings. Costs are estimates from the OpenCode Go price table (local = free); no prompt or memory content is stored here.",
          { size: 11, color: "text-weaker" }
        )
      );
      const fgroups = Array.isArray(cfe.data.groups) ? cfe.data.groups : [];
      if (fgroups.length) {
        callsKids.push(ui.text("By feature:", { size: 11, weight: "semibold", color: "text-weak" }));
        for (const g of fgroups.slice(0, 12)) {
          callsKids.push(
            ui.text(
              `${String(g.key || "").padEnd(24)} ${fmtNum(g.calls)} calls | ${fmtNum(g.inputTokens)}/${fmtNum(g.outputTokens)} tokens | est. $${Number(g.costUsd || 0).toFixed(6)} | avg ${fmtNum(g.avgLatencyMs)}ms${g.errors ? ` | ${fmtNum(g.errors)} errors` : ""}`,
              { size: 11, color: "text-weak", mono: true, selectable: true, truncate: true }
            )
          );
        }
      }
      const mgroups = cme.data && Array.isArray(cme.data.groups) ? cme.data.groups : [];
      if (mgroups.length) {
        callsKids.push(ui.text("By model:", { size: 11, weight: "semibold", color: "text-weak" }));
        for (const g of mgroups.slice(0, 12)) {
          callsKids.push(
            ui.text(
              `${String(g.key || "").padEnd(28)} ${fmtNum(g.calls)} calls | ${fmtNum(g.inputTokens)}/${fmtNum(g.outputTokens)} tokens | est. $${Number(g.costUsd || 0).toFixed(6)} | avg ${fmtNum(g.avgLatencyMs)}ms`,
              { size: 11, color: "text-weak", mono: true, selectable: true, truncate: true }
            )
          );
        }
      }
    }
    kids.push(card(callsKids));

    // Recent sessions (telemetry.sessions RPC, falling back to summary.recentSessions)
    let sessionsList: any[] = qe.data && Array.isArray(qe.data.sessions) ? qe.data.sessions : [];
    if (!sessionsList.length && Array.isArray(s.recentSessions)) sessionsList = s.recentSessions;
    const sessKids: any[] = [sectionHeader("Recent sessions", [badgeEl(String(sessionsList.length), sessionsList.length ? "subtle" : "neutral")])];
    if (qe.data && qe.data.error) {
      sessKids.push(ui.text(`telemetry.sessions failed (${qe.data.error}); showing summary sessions when available.`, { size: 11, color: "status-danger-strong" }));
    }
    if (!sessionsList.length) {
      sessKids.push(ui.text("No sessions in this range. Run Sync now or widen the days filter.", { size: 12, color: "text-weaker" }));
    } else {
      for (const sess of sessionsList.slice(0, 30)) {
        const modelName = [sess.modelProvider, sess.modelId].filter(Boolean).join("/") + (sess.modelVariant ? "#" + sess.modelVariant : "");
        const when = sess.lastMessageAt || sess.updatedAt || sess.startedAt;
        sessKids.push(
          ui.col({ w: "full", pad: 8, gap: 3, fill: "bg-weak", radius: 6 }, [
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.text(sess.title || idShort(sess.sessionId), { size: 12, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
              sess.isSubagent ? badgeEl("subagent", "neutral") : null,
              sess.agent ? badgeEl(sess.agent, "subtle") : null,
              ui.text(fmtRel(when), { size: 11, color: "text-weaker", noWrap: true }),
            ].filter(Boolean)),
            ui.text(
              `${modelName || "no model"} · ${plural(sess.userMessages, "prompt")} · ${fmtNum(sess.toolCalls)} tools${sess.toolFailed ? ` (${fmtNum(sess.toolFailed)} failed)` : ""} · ${fmtNum(sess.tokensInput)} in / ${fmtNum(sess.tokensOutput)} out · ${fmtCost(sess.cost)}`,
              { size: 11, color: "text-weak", truncate: true }
            ),
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.text(sess.directory || "", { size: 11, color: "text-weaker", mono: true, truncate: true, grow: 1 }),
              ui.text(idShort(sess.sessionId), { size: 10, color: "text-weaker", mono: true }),
              ui.button({
                text: "Open session",
                icon: "arrow-up-right",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => openSessionInMain(sess.sessionId, sess.directory)),
              }),
              ui.iconButton({
                icon: "copy",
                label: "Copy session id",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => copyText(sess.sessionId)),
              }),
            ]),
          ])
        );
      }
      if (sessionsList.length > 30) sessKids.push(ui.text(`Showing 30 of ${sessionsList.length} sessions.`, { size: 11, color: "text-weaker" }));
    }
    if (qe.loading && qe.data) sessKids.push(inlineLoading("Refreshing sessions…"));
    kids.push(card(sessKids));

    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Dreams view (status, settings, queue/history, run-now/cancel)
  // -------------------------------------------------------------------------

  function loadDreamRuns(status: string): Promise<any> {
    const input: any = { limit: 50 };
    if (status) input.status = status;
    return rpcData("dreams.list", input).then((raw: any) => ({
      runs: listFrom(raw, ["runs", "items", "dreams", "rows"])
        .map(normDreamRun)
        .filter((r: any) => r.id),
    }));
  }

  function renderDreamRunRow(view: any, run: any): any {
    const modelLabel = run.model || "";
    const canCancel = run.status === "queued";
    const canReview = run.candidateCount > 0 || run.handoffProposed;
    const kids: any[] = [];
    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(run.title || (run.sessionId ? `Session ${idShort(run.sessionId)}` : "(untitled session)"), { size: 13, weight: "medium", color: "text-strong", grow: 1, truncate: true }),
        run.trigger ? badgeEl(String(run.trigger).replace(/_/g, " "), "subtle") : null,
        statusBadge(run.status),
        ui.text(fmtRel(run.finishedAt || run.startedAt || run.scheduledAt || run.createdAt), { size: 11, color: "text-weaker", noWrap: true }),
      ].filter(Boolean))
    );
    kids.push(
      ui.row({ w: "full", gap: 5, align: "center", wrap: true }, [
        badgeEl(plural(run.candidateCount, "candidate"), run.candidateCount > 0 ? "accent" : "subtle"),
        run.handoffProposed ? badgeEl("handoff proposed", "accent") : null,
        run.attempts > 1 ? badgeEl(`${run.attempts} attempts`, "warning") : null,
        modelLabel ? badgeEl(modelLabel, "neutral") : null,
        run.sessionId ? ui.text(`session ${idShort(run.sessionId)}`, { size: 11, color: "text-weaker", mono: true }) : null,
      ].filter(Boolean))
    );
    const timing = [
      run.scheduledAt ? `scheduled ${fmtDateTime(run.scheduledAt)}` : "",
      run.startedAt ? `started ${fmtDateTime(run.startedAt)}` : "",
      run.finishedAt ? `finished ${fmtDateTime(run.finishedAt)}` : "",
    ].filter(Boolean);
    if (timing.length) kids.push(ui.text(timing.join(" · "), { size: 11, color: "text-weaker" }));
    if (run.error) {
      kids.push(ui.text(String(run.error), { size: 11, color: "status-danger-strong", maxLines: 3 }));
    }
    const actions: any[] = [];
    if (run.status === "queued") {
      actions.push(
        ui.button({
          text: "Run now",
          icon: "bolt",
          size: "small",
          variant: "outline",
          disabled: !!busyAction,
          onPress: view.Handler(() => runQueuedDreamNow(run)),
        })
      );
    }
    if (canCancel) {
      actions.push(
        ui.button({
          text: "Cancel",
          icon: "stop",
          size: "small",
          variant: "danger",
          disabled: !!busyAction,
          onPress: view.Handler(() => cancelDreamRun(run)),
        })
      );
    }
    if (canReview) {
      actions.push(
        ui.button({
          text: "Review candidates",
          icon: "review",
          size: "small",
          variant: "outline",
          onPress: view.Handler(() => goTab("review")),
        })
      );
    }
    if (run.sessionId) {
      actions.push(
        ui.button({
          text: "Open session",
          icon: "sessions-stack",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => openSessionInMain(run.sessionId, run.directory)),
        }),
        ui.iconButton({
          icon: "copy",
          label: "Copy session id",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => copyText(run.sessionId)),
        })
      );
    }
    if (actions.length) kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, actions));
    return ui.col({ w: "full", pad: 10, gap: 5, fill: "surface-1", border: "border-weak", radius: 6 }, kids);
  }

  function renderDreams(view: any, L: any): any {
    const se = ensure("dreams.status", loadDreamsStatus);
    const runsKey = "dreams.list:" + JSON.stringify({ status: dreamsFilter, limit: 50 });
    const re = ensure(runsKey, () => loadDreamRuns(dreamsFilter));

    if (!se.data && se.error) return errorState(view, se.error, ["dreams.status"], "Couldn't load dream status");
    if (!se.data) return loadingState("Loading dreams…");

    const st = se.data;
    const cfg = st.config;
    const q = st.queue;
    const kids: any[] = [];
    if (se.error) kids.push(staleBanner(view, se.error, ["dreams.status"]));
    if (se.loading) kids.push(inlineLoading("Refreshing dream status…"));

    // Status card
    const idleMinutes = clampInt(Math.round(Number(cfg.idleMs || 600000) / 60000), 1, 1440, 10);
    const statusKids: any[] = [
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.text("Dream engine", { size: 13, weight: "semibold", color: "text-strong", grow: 1 }),
        badgeEl(cfg.enabled ? "enabled" : "disabled", cfg.enabled ? "success" : "neutral"),
        ui.text("Automatic dreams", { size: 12, color: "text-weak" }),
        ui.switch({
          key: "dreams-enabled-switch",
          checked: !!cfg.enabled,
          disabled: !!busyAction,
          label: "Automatic dreams",
          onChange: view.Handler((ev: any) => toggleDreamsEnabled(ev.checked === true, st)),
        }),
      ]),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        badgeEl(`${fmtNum(q.queued)} queued`, q.queued > 0 ? "accent" : "subtle"),
        badgeEl(`${fmtNum(q.running)} running`, q.running > 0 ? "accent" : "subtle"),
        badgeEl(`${idleMinutes} min idle delay`, "subtle", "clock"),
        badgeEl(`concurrency ${cfg.concurrency}`, "subtle"),
        badgeEl(`${cfg.retentionDays} day retention`, "subtle"),
        q.nextScheduledAt ? ui.text(`Next scheduled: ${fmtDateTime(q.nextScheduledAt)}`, { size: 11, color: "text-weak" }) : null,
      ].filter(Boolean)),
      ui.text(cfg.model ? `Model: ${cfg.model}` : "Model: not configured", { size: 12, color: "text-weak", mono: true, selectable: true, truncate: true }),
    ];
    if (q.activeRun) {
      statusKids.push(ui.text(`Running: ${q.activeRun.title || idShort(q.activeRun.sessionId)} · started ${fmtRel(q.activeRun.startedAt || q.activeRun.updatedAt)}`, { size: 11, color: "text-weak" }));
    }
    if (q.lastRun) {
      statusKids.push(
        ui.text(`Last run: ${statusLabel(q.lastRun.status)} · ${fmtRel(q.lastRun.finishedAt || q.lastRun.updatedAt || q.lastRun.scheduledAt)}${q.lastRun.candidateCount ? ` · ${plural(q.lastRun.candidateCount, "candidate")}` : ""}`, {
          size: 11,
          color: "text-weaker",
        })
      );
    }
    statusKids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.button({
          text: "Run now",
          icon: "bolt",
          variant: "primary",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Starting dream",
          onPress: view.Handler(() => runDreamNowFlow()),
        }),
        ui.button({
          text: "Queue dream",
          icon: "clock",
          variant: "outline",
          size: "small",
          disabled: !!busyAction,
          loading: busyAction === "Queueing dream",
          onPress: view.Handler(() => queueDreamFlow()),
        }),
        ui.button({
          text: badge.pending > 0 ? `Review candidates (${fmtNum(badge.pending)})` : "Open review",
          icon: "review",
          variant: "outline",
          size: "small",
          onPress: view.Handler(() => goTab("review")),
        }),
      ])
    );
    statusKids.push(
      ui.text("Dreams run the configured low-effort model on eligible idle sessions. Candidates and handoff proposals always stop at owner review; nothing is auto-approved.", {
        size: 11,
        color: "text-weaker",
      })
    );
    kids.push(card(statusKids));

    // Settings card
    const retentionPresets = [7, 30, 60, 90, 180, 365];
    if (retentionPresets.indexOf(Number(dreamsDraft.retentionDays)) < 0) retentionPresets.push(Number(dreamsDraft.retentionDays) || 90);
    retentionPresets.sort((a, b) => a - b);
    const advanced: string[] = [];
    if (cfg.agent) advanced.push(`agent ${cfg.agent}`);
    if (cfg.timeoutMs) advanced.push(`timeout ${Math.round(cfg.timeoutMs / 1000)}s`);
    if (cfg.pollMs) advanced.push(`sweep every ${Math.round(cfg.pollMs / 1000)}s`);
    kids.push(
      card(
        [
          sectionHeader("Dream settings", [
            dreamsDirty ? badgeEl("unsaved changes", "warning") : ui.text("Saved via dreams.config", { size: 11, color: "text-weaker" }),
          ]),
          ui.text("Model (provider/model, optional #variant)", { size: 11, color: "text-weak" }),
          fieldEl("dreams.model", {
            key: "dreams-model",
            placeholder: "opencode-go/deepseek-v4.1-flash#low",
            mono: true,
            size: "small",
            w: "full",
          }),
          ui.slider({
            key: "dreams-idle-slider",
            label: "Idle delay before a dream is scheduled",
            value: clampNum(Number(dreamsDraft.idleMinutes) || 10, 1, 120),
            min: 1,
            max: 120,
            step: 1,
            showValue: true,
            size: "small",
            onChange: view.Handler((ev: any) => {
              const n = Number(ev && ev.numberValue);
              if (Number.isFinite(n)) {
                dreamsDraft.idleMinutes = clampInt(n, 1, 120, 10);
                dreamsDirty = true;
              }
              if (ev && ev.committed) changed.Fire();
            }),
          }),
          ui.text(`Idle delay: ${clampInt(dreamsDraft.idleMinutes, 1, 120, 10)} minute${Number(dreamsDraft.idleMinutes) === 1 ? "" : "s"} after the session becomes idle.`, {
            size: 11,
            color: "text-weaker",
          }),
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.col({ gap: 2 }, [
              ui.text("Notification retention", { size: 11, color: "text-weak" }),
              ui.select({
                key: "dreams-retention",
                value: String(dreamsDraft.retentionDays),
                options: retentionPresets.map((n) => ({ value: String(n), label: `${n} days` })),
                w: 112,
                onChange: view.Handler((ev: any) => {
                  dreamsDraft.retentionDays = clampInt(ev.value, 1, 3650, 90);
                  dreamsDirty = true;
                  changed.Fire();
                }),
              }),
            ]),
            ui.col({ gap: 2 }, [
              ui.text("Concurrency", { size: 11, color: "text-weak" }),
              badgeEl("1 (serialized)", "subtle", "lock"),
            ]),
          ]),
        ].concat(
          advanced.length ? [ui.text(`Server: ${advanced.join(" · ")}`, { size: 11, color: "text-weaker" })] : []
        ).concat([
          ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.button({
              text: "Save settings",
              icon: "check",
              variant: "primary",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Saving dream settings",
              onPress: view.Handler(() => saveDreamSettings()),
            }),
            ui.button({
              text: "Reset",
              icon: "reset",
              variant: "ghost",
              size: "small",
              disabled: !!busyAction,
              onPress: view.Handler(() => resetDreamForm(st)),
            }),
            ui.text("Stored in the server's brain.json; environment overrides may still win.", { size: 11, color: "text-weaker", grow: 1 }),
          ]),
        ]),
        { gap: 8 }
      )
    );

    // Runs card
    const runsKids: any[] = [sectionHeader("Dream runs", [
      ui.select({
        key: "dreams-filter",
        value: dreamsFilter,
        options: [{ value: "", label: "All statuses" }].concat(DREAM_STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))),
        w: 146,
        onChange: view.Handler((ev: any) => {
          dreamsFilter = ev.value || "";
          changed.Fire();
        }),
      }),
    ])];
    if (re.error && re.data) runsKids.push(staleBanner(view, re.error, [runsKey]));
    if (!re.data && re.error) {
      runsKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(`Could not load dream runs: ${re.error}`, { size: 12, color: "text-weak", grow: 1, maxLines: 2 }),
          ui.button({ text: "Retry", size: "small", variant: "outline", onPress: view.Handler(() => retryKeys([runsKey])) }),
        ])
      );
    } else if (!re.data) {
      runsKids.push(inlineLoading("Loading dream runs…"));
    } else {
      const runs = re.data.runs || [];
      if (!runs.length) {
        runsKids.push(ui.text(dreamsFilter ? "No dream runs with this status." : "No dream runs yet. Queue a dream or enable automatic dreams.", { size: 12, color: "text-weaker" }));
      } else {
        for (const run of runs) runsKids.push(renderDreamRunRow(view, run));
      }
      if (re.loading) runsKids.push(inlineLoading("Refreshing dream runs…"));
    }
    kids.push(card(runsKids, { gap: 8 }));

    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Audit view (read-only owner log with agent/action/limit filters)
  // -------------------------------------------------------------------------

  function loadAuditList(): Promise<any> {
    const input: any = { limit: auditLimit };
    if (auditAgent) input.agent = auditAgent;
    if (auditAction) input.action = auditAction;
    return rpcData("audit.list", input).then((raw: any) => ({
      entries: listFrom(raw, ["entries", "items", "rows"]).map(normAuditEntry),
    }));
  }

  function renderAudit(view: any, L: any): any {
    const key = "audit.list:" + JSON.stringify({ agent: auditAgent, action: auditAction, limit: auditLimit });
    const e = ensure(key, loadAuditList);
    const filterKids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        fieldEl("audit.agent", {
          key: "audit-agent",
          placeholder: "Agent id (e.g. desktop-gui)",
          grow: 1,
          minW: 130,
          size: "small",
          onSubmit: view.Handler(() => applyAuditFilters()),
        }),
        fieldEl("audit.action", {
          key: "audit-action",
          placeholder: "Action (e.g. review_approve)",
          grow: 1,
          minW: 130,
          size: "small",
          onSubmit: view.Handler(() => applyAuditFilters()),
        }),
        ui.select({
          key: "audit-limit",
          value: String(auditLimit),
          options: [50, 100, 150, 200].map((n) => ({ value: String(n), label: `${n} rows` })),
          w: 104,
          onChange: view.Handler((ev: any) => {
            auditLimit = clampInt(ev.value, 1, 200, 100);
            changed.Fire();
          }),
        }),
        ui.button({ text: "Apply", icon: "funnel", variant: "primary", size: "small", onPress: view.Handler(() => applyAuditFilters()) }),
        ui.button({ text: "Clear", icon: "xmark-small", variant: "ghost", size: "small", onPress: view.Handler(() => clearAuditFilters()) }),
      ]),
    ];
    if (e.data) {
      filterKids.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(
            `${plural(e.data.entries.length, "entry")}${auditAgent ? ` · agent ${auditAgent}` : ""}${auditAction ? ` · action ${auditAction}` : ""}`,
            { size: 11, color: "text-weaker", grow: 1, truncate: true }
          ),
          e.loading ? ui.loader({ size: 12 }) : null,
        ].filter(Boolean))
      );
    }
    if (e.error && e.data) filterKids.push(staleBanner(view, e.error, [key]));
    if (auditSelected) {
      const a = auditSelected;
      filterKids.push(
        card(
          [
            ui.row({ w: "full", gap: 8, align: "center" }, [
              badgeEl(a.action || "action", "subtle", "shield"),
              a.allowed ? badgeEl("allowed", "success") : badgeEl("denied", "danger"),
              ui.text(fmtDateTime(a.at), { size: 11, color: "text-weaker", grow: 1 }),
              ui.iconButton({
                icon: "xmark-small",
                label: "Close entry detail",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => {
                  auditSelected = null;
                  changed.Fire();
                }),
              }),
            ]),
            ui.text(
              `Agent: ${a.agentId || "—"}${a.scopeSlug ? ` · Scope: ${a.scopeSlug}` : ""}${a.itemId ? ` · Item: ${a.itemId}` : ""}${a.sessionId ? ` · Session: ${a.sessionId}` : ""}`,
              { size: 12, color: "text-weak", selectable: true }
            ),
            ...(a.query ? [ui.text(`Query: ${a.query}`, { size: 12, color: "text-weak", selectable: true, maxLines: 3 })] : []),
            ...(Object.keys(a.detail || {}).length
              ? [ui.code({ content: fmtJson(a.detail, 5000), language: "json", wrap: true, maxLines: 12 })]
              : [ui.text("No detail recorded.", { size: 11, color: "text-weaker" })]),
          ],
          { gap: 6, fill: "bg-weak" }
        )
      );
    }
    const filterCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, filterKids);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, errorState(view, e.error, [key], "Couldn't load the audit log")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [filterCol, loadingState("Loading audit log…")]);
    }
    const entries = e.data.entries || [];
    if (!entries.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        filterCol,
        emptyState(
          view,
          "shield",
          "No audit entries",
          auditAgent || auditAction ? "No entries match these filters." : "Owner actions and agent memory access are recorded here.",
          auditAgent || auditAction ? "Clear filters" : undefined,
          auditAgent || auditAction ? clearAuditFilters : undefined
        ),
      ]);
    }
    const listNode = ui.virtualList({
      key: "audit-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: entries.length,
      estimatedRowHeight: 56,
      gap: 4,
      version: `${key}:${e.loadedAt}:${e.loading ? 1 : 0}:${auditSelected ? auditSelected.at || "x" : ""}`,
      rowKey: (i: number) => `${entries[i].at || ""}:${i}`,
      renderRow: (i: number) => {
        const a = entries[i];
        const selected = !!auditSelected && auditSelected === a;
        const sub = [a.agentId || "—", a.scopeSlug || "", a.itemId ? idShort(a.itemId) : "", a.query ? `“${truncateText(a.query, 40)}”` : ""].filter(Boolean).join(" · ");
        return ui.col(
          {
            w: "full",
            px: 10,
            py: 6,
            gap: 2,
            fill: selected ? "surface-selected" : "surface-1",
            border: "border-weak",
            radius: 6,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            label: `Inspect audit entry ${a.action}`,
            onPress: view.Handler(() => {
              auditSelected = a;
              changed.Fire();
            }),
          },
          [
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.text(a.action || "(no action)", { size: 12, weight: "medium", color: "text-strong", mono: true, grow: 1, truncate: true }),
              a.allowed ? badgeEl("allowed", "success") : badgeEl("denied", "danger"),
              ui.text(fmtRel(a.at), { size: 11, color: "text-weaker", noWrap: true }),
            ]),
            ui.text(sub || "—", { size: 11, color: "text-weaker", truncate: true }),
          ]
        );
      },
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      filterCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  // -------------------------------------------------------------------------
  // Grants view (matrix + grant/revoke with confirmation)
  // -------------------------------------------------------------------------

  function grantSummary(g: any): string {
    if (!g) return "no grant";
    const bits: string[] = [];
    if (g.canRead) bits.push("read");
    if (g.canWrite) bits.push("write");
    if (g.requireReview) bits.push("review required");
    bits.push(`max sensitivity ${g.maxSensitivity}`);
    return bits.join(", ");
  }

  function renderGrants(view: any, L: any): any {
    ensure("meta", loadMeta);
    const e = ensure("grants.list", () => rpcData("grants.list", {}).then(normGrants));
    if (!e.data && e.error) return errorState(view, e.error, ["grants.list"], "Couldn't load grants");
    if (!e.data) return loadingState("Loading grants…");

    const data = e.data;
    const scopes = data.scopes && data.scopes.length ? data.scopes : metaScopes();
    const rawAgents = data.agents && data.agents.length ? data.agents : metaAgents();
    const grants = Array.isArray(data.grants) ? data.grants : [];
    const grantMap: Record<string, any> = {};
    for (const g of grants) grantMap[`${g.agent}|${g.scope}`] = g;

    const nonOwner = rawAgents.filter((a: any) => a && a.id && a.kind !== "owner");
    const agents = nonOwner.length ? nonOwner : rawAgents.filter((a: any) => a && a.id);

    const kids: any[] = [];
    if (e.error) kids.push(staleBanner(view, e.error, ["grants.list"]));
    if (e.loading) kids.push(inlineLoading("Refreshing grants…"));

    // Matrix card
    const matrixKids: any[] = [
      sectionHeader("Access matrix", [
        ui.text("R read · W write · Rev requires review · S≤n max sensitivity", { size: 11, color: "text-weaker" }),
      ]),
    ];
    if (!agents.length || !scopes.length) {
      matrixKids.push(ui.text("No agents or scopes reported yet.", { size: 12, color: "text-weaker" }));
    } else {
      const scopeW = 92;
      const agentW = 156;
      const headerCells: any[] = [ui.text("Agent", { size: 11, weight: "semibold", color: "text-weak", w: agentW, shrink: false })];
      for (const sc of scopes) {
        headerCells.push(ui.text(sc.slug, { size: 11, weight: "semibold", color: "text-weak", mono: true, w: scopeW, shrink: false, truncate: true }));
      }
      const matrixRows: any[] = [ui.row({ w: "full", gap: 0, align: "center", py: 5, px: 6, fill: "bg-weak", radius: 4 }, headerCells)];
      for (const ag of agents) {
        const cells: any[] = [
          ui.col({ w: agentW, shrink: false, gap: 1 }, [
            ui.text(ag.id, { size: 12, weight: "medium", color: "text-strong", truncate: true }),
            ui.text(ag.kind || "agent", { size: 10, color: "text-weaker" }),
          ]),
        ];
        for (const sc of scopes) {
          const g = grantMap[`${ag.id}|${sc.slug}`];
          if (!g) {
            cells.push(ui.text("—", { size: 12, color: "text-weaker", w: scopeW, shrink: false, pl: 4 }));
            continue;
          }
          const badges: any[] = [];
          if (g.canRead) badges.push(badgeEl("R", "success"));
          if (g.canWrite) badges.push(badgeEl("W", "accent"));
          if (g.requireReview) badges.push(badgeEl("Rev", "warning"));
          badges.push(badgeEl("S≤" + g.maxSensitivity, "subtle"));
          cells.push(ui.row({ w: scopeW, shrink: false, gap: 3, wrap: true, align: "center", pl: 2 }, badges));
        }
        matrixRows.push(
          ui.col({ w: "full", gap: 0 }, [
            ui.row({ w: "full", gap: 0, align: "center", py: 6, px: 6 }, cells),
            ui.divider(),
          ])
        );
      }
      matrixKids.push(
        ui.col({ w: "full", scrollX: true }, [
          ui.col({ gap: 0, minW: agentW + scopes.length * scopeW + 16, shrink: false }, matrixRows),
        ])
      );
      matrixKids.push(ui.text("Empty cell = no grant. Owner/CLI access is implicit and not listed.", { size: 11, color: "text-weaker" }));
    }
    kids.push(card(matrixKids));

    // Edit grant card (owner and owner-only scope are not grantable; backend rejects both).
    const agentSel = grantAgent && agents.some((a: any) => a.id === grantAgent) ? grantAgent : agents[0] ? agents[0].id : "";
    const grantableScopes = scopes.filter((s: any) => s && s.slug && s.slug !== "owner-only");
    const scopeSel = grantScope && grantableScopes.some((s: any) => s.slug === grantScope) ? grantScope : grantableScopes[0] ? grantableScopes[0].slug : "";
    const draft = currentGrantDraft(agentSel, scopeSel);
    const existing = agentSel && scopeSel ? grantMap[`${agentSel}|${scopeSel}`] || null : null;

    const editKids: any[] = [
      sectionHeader("Edit grant", [ui.text("Uses grants.grant / grants.revoke", { size: 11, color: "text-weaker" })]),
    ];
    if (!agents.length || !grantableScopes.length) {
      editKids.push(ui.text("Select an agent and a grantable scope once agents and scopes are registered.", { size: 12, color: "text-weaker" }));
    } else {
      editKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.col({ gap: 2 }, [
            ui.text("Agent", { size: 11, color: "text-weak" }),
            ui.select({
              key: "grant-agent",
              value: agentSel,
              options: agents.map((a: any) => ({ value: a.id, label: a.id })),
              w: 156,
              onChange: view.Handler((ev: any) => {
                grantAgent = ev.value || "";
                grantDraftFor = "";
                changed.Fire();
              }),
            }),
          ]),
          ui.col({ gap: 2 }, [
            ui.text("Scope", { size: 11, color: "text-weak" }),
            ui.select({
              key: "grant-scope",
              value: scopeSel,
              options: grantableScopes.map((s: any) => ({ value: s.slug, label: s.slug })),
              w: 140,
              onChange: view.Handler((ev: any) => {
                grantScope = ev.value || "";
                grantDraftFor = "";
                changed.Fire();
              }),
            }),
          ]),
          ui.col({ gap: 2 }, [
            ui.text("Max sensitivity", { size: 11, color: "text-weak" }),
            ui.select({
              key: "grant-sens",
              value: String(draft.maxSensitivity),
              options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: "≤ " + n })),
              w: 96,
              onChange: view.Handler((ev: any) => updateGrantDraft(agentSel, scopeSel, { maxSensitivity: clampInt(ev.value, 1, 4, 2) })),
            }),
          ]),
        ])
      );
      editKids.push(
        ui.row({ w: "full", gap: 12, align: "center", wrap: true }, [
          ui.checkbox({
            key: "grant-read",
            text: "Read",
            checked: !!draft.read,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => updateGrantDraft(agentSel, scopeSel, { read: ev.checked === true })),
          }),
          ui.checkbox({
            key: "grant-write",
            text: "Write",
            checked: !!draft.write,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => updateGrantDraft(agentSel, scopeSel, { write: ev.checked === true })),
          }),
          ui.checkbox({
            key: "grant-review",
            text: "Require review",
            description: "Agent writes wait in the review queue",
            checked: !!draft.requireReview,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => updateGrantDraft(agentSel, scopeSel, { requireReview: ev.checked === true })),
          }),
        ])
      );
      editKids.push(
        ui.text(existing ? `Current grant for ${agentSel} → ${scopeSel}: ${grantSummary(existing)}` : `No existing grant for ${agentSel} → ${scopeSel}. Saving creates one.`, {
          size: 11,
          color: "text-weak",
        })
      );
      editKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            text: existing ? "Update grant" : "Grant access",
            icon: "check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction || !agentSel || !scopeSel,
            loading: busyAction === "Saving grant",
            onPress: view.Handler(() => saveGrantFlow(agentSel, scopeSel, draft)),
          }),
          ui.button({
            text: "Revoke",
            icon: "trash",
            variant: "danger",
            size: "small",
            disabled: !!busyAction || !existing,
            loading: busyAction === "Revoking grant",
            onPress: view.Handler(() => revokeGrantFlow(agentSel, scopeSel)),
          }),
          ui.text("Write implies read. Changes take effect on the next agent memory call and are audited.", { size: 11, color: "text-weaker", grow: 1 }),
        ])
      );
    }
    kids.push(card(editKids, { gap: 8 }));

    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12, pb: 16 }, kids);
  }

  // -------------------------------------------------------------------------
  // Notifications view (unread/read, mark read/all read, dismiss, deep links)
  // -------------------------------------------------------------------------

  function loadNotificationsView(): Promise<any> {
    return rpcData("notifications.list", { limit: 200 }).then((raw: any) => {
      const n = normNotifications(raw);
      applyCountsToBadge(n);
      publishBadge(false);
      return n;
    });
  }

  function notificationTargetLabel(n: any): string {
    const dl = isObj(n.deepLink) ? n.deepLink : {};
    const v = String(pick(dl, ["view", "tab", "target"]) || "").toLowerCase();
    const map: Record<string, string> = {
      review: "Review",
      memory: "Memory",
      dreams: "Dreams",
      pages: "Pages",
      sources: "Sources",
      episodes: "Episodes",
      notifications: "Notifications",
      graph: "Graph",
      ontology: "Ontology",
      council: "Council",
      sessions: "Sessions",
      telemetry: "Sessions",
    };
    if (map[v]) return map[v];
    if (n.kind === "review_pending" || n.kind === "handoff_proposed" || n.kind === "dream_completed") return "Review";
    if (n.kind === "dream_error") return "Dreams";
    if (n.kind === "ontology_compile") return "Ontology";
    if (n.sessionId) return "Session";
    return "";
  }

  function renderNotificationRow(view: any, n: any): any {
    const target = notificationTargetLabel(n);
    const metaBits: string[] = [];
    if (n.sessionId) metaBits.push(`session ${idShort(n.sessionId)}`);
    if (n.directory) metaBits.push(String(n.directory));
    if (n.scopeSlug) metaBits.push(n.scopeSlug);
    const metaLine = metaBits.join(" · ");

    const contentKids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: false }, [
        badgeEl(statusLabel(n.kind), STATUS_VARIANT[n.kind] || "neutral"),
        ui.text(n.title, { size: 13, weight: n.read ? "regular" : "semibold", color: "text-strong", grow: 1, maxLines: 2 }),
        ui.text(fmtRel(n.createdAt), { size: 11, color: "text-weaker", noWrap: true }),
      ]),
    ];
    if (n.body) contentKids.push(ui.text(n.body, { size: 12, color: "text-weak", maxLines: 2 }));
    if (metaLine || target) {
      contentKids.push(
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.text(metaLine || "", { size: 11, color: "text-weaker", mono: false, truncate: true, grow: 1 }),
          target ? badgeEl("→ " + target, "subtle") : null,
        ].filter(Boolean))
      );
    }

    const actions: any[] = [];
    if (!n.read) {
      actions.push(
        ui.iconButton({
          key: "notif-read",
          icon: "check",
          label: "Mark read",
          help: "Mark read",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => markNotificationRead(n)),
        })
      );
    }
    actions.push(
      ui.iconButton({
        key: "notif-dismiss",
        icon: "xmark-small",
        label: "Dismiss notification",
        help: "Dismiss",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => dismissNotificationFlow(n)),
      })
    );

    return ui.row(
      {
        w: "full",
        px: 8,
        py: 8,
        gap: 6,
        align: "start",
        radius: 8,
        fill: n.read ? "bg-weak" : "surface-1",
        border: "border-weak",
      },
      [
        ui.col({ w: 12, pt: 5, align: "center", shrink: false }, [n.read ? ui.box({ w: 8, h: 8 }) : dotEl("status-info", 8, "Unread")]),
        ui.col(
          {
            key: "notif-open",
            grow: 1,
            minW: 0,
            gap: 3,
            role: "button",
            label: `Open notification: ${n.title}`,
            onPress: view.Handler(() => openNotification(n)),
            hover: "surface-hover",
            press: "surface-press",
            radius: 6,
            px: 4,
            py: 2,
          },
          contentKids
        ),
        ui.row({ gap: 2, align: "center", shrink: false }, actions),
      ]
    );
  }

  function renderNotifications(view: any, L: any): any {
    const key = "notifications.list:view";
    const e = ensure(key, loadNotificationsView);
    const topKids: any[] = [];
    if (e.data) {
      const unread = e.data.unreadCount;
      const pending = badge.pending;
      topKids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.segmented({
            key: "notif-filter",
            showLabels: true,
            items: [
              { id: "all", label: "All" },
              { id: "unread", label: "Unread" },
              { id: "read", label: "Read" },
            ],
            value: notifFilter,
            onChange: view.Handler((ev: any) => {
              notifFilter = ev.value || "all";
              changed.Fire();
            }),
          }),
          ui.text(`${fmtNum(unread)} unread | ${fmtNum(pending)} pending review | ${fmtNum(Number(e.data.councilPendingCount || 0))} Council notes | ${fmtNum(Number(e.data.ontologyPendingCount || 0))} ontology drafts`, { size: 12, color: "text-weak", grow: 1, minW: 120 }),
          ui.button({
            text: "Mark all read",
            icon: "check",
            variant: "outline",
            size: "small",
            disabled: !!busyAction || unread === 0,
            loading: busyAction === "Marking all read",
            onPress: view.Handler(() => markAllReadFlow()),
          }),
          ui.iconButton({
            icon: "refresh",
            label: "Refresh notifications",
            size: "small",
            variant: "ghost",
            disabled: !!busyAction,
            onPress: view.Handler(() => {
              invalidatePrefix("notifications.list");
              changed.Fire();
            }),
          }),
        ])
      );
      if (pending > 0) {
        topKids.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`${plural(pending, "memory review item")} waiting in the Review queue.`, { size: 11, color: "text-weaker", grow: 1 }),
            ui.button({ text: "Open review", icon: "review", size: "small", variant: "ghost", onPress: view.Handler(() => goTab("review")) }),
          ])
        );
      }
      const ontologyPending = Number(e.data.ontologyPendingCount || 0);
      if (ontologyPending > 0) {
        topKids.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`${plural(ontologyPending, "ontology draft")} waiting for certification.`, { size: 11, color: "text-weaker", grow: 1 }),
            ui.button({
              text: "Open ontology drafts",
              icon: "cube",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                ontologySub = "drafts";
                goTab("ontology");
              }),
            }),
          ])
        );
      }
      const councilPending = Number(e.data.councilPendingCount || badge.councilPending || 0);
      if (councilPending > 0) {
        topKids.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`${plural(councilPending, "Council synthesis note")} waiting in the Review queue.`, { size: 11, color: "text-weaker", grow: 1 }),
            ui.button({
              text: "Review Council notes",
              icon: "shield",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                reviewSource = "council";
                  reviewFocus = null;
                reviewSort = "newest";
                goTab("review");
              }),
            }),
          ])
        );
      }
    }
    if (e.error && e.data) topKids.push(staleBanner(view, e.error, [key]));
    if (e.loading && e.data) topKids.push(inlineLoading("Refreshing notifications…"));
    const topCol = ui.col({ w: "full", px: 12, pt: 12, pb: 8, gap: 8, shrink: false }, topKids);

    if (!e.data && e.error) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topCol, errorState(view, e.error, [key], "Couldn't load notifications")]);
    }
    if (!e.data) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [topCol, loadingState("Loading notifications…")]);
    }
    const all = e.data.items || [];
    const items = all.filter((it: any) => {
      if (it.dismissedAt) return false;
      if (notifFilter === "unread") return !it.read;
      if (notifFilter === "read") return !!it.read;
      return true;
    });
    if (!items.length) {
      return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
        topCol,
        emptyState(
          view,
          "notifications",
          notifFilter === "unread" ? "No unread notifications" : notifFilter === "read" ? "No read notifications" : "No notifications yet",
          notifFilter === "all" ? "Dream results, review backlogs and handoff proposals appear here. The sidebar dot shows unread count." : "Switch the filter to see other notifications.",
          notifFilter !== "all" ? "Show all" : undefined,
          notifFilter !== "all"
            ? () => {
                notifFilter = "all";
                changed.Fire();
              }
            : undefined
        ),
      ]);
    }
    const listVersion = `${key}:${e.loadedAt}:${notifFilter}:${busyAction ? 1 : 0}:${items.length}`;
    const listNode = ui.virtualList({
      key: "notifications-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: items.length,
      estimatedRowHeight: 92,
      gap: 6,
      version: listVersion,
      rowKey: (i: number) => items[i].id || String(i),
      rowVersions: items.map((it: any) => `${it.id}:${it.read ? 1 : 0}:${busyAction ? 1 : 0}`),
      renderRow: (i: number) => renderNotificationRow(view, items[i]),
    });
    return ui.col({ w: "full", grow: 1, minH: 0, gap: 0 }, [
      topCol,
      ui.col({ w: "full", grow: 1, minH: 0, px: 12, pb: 12 }, [listNode]),
    ]);
  }

  // -------------------------------------------------------------------------
  // Native Settings > Second Brain page (dream controls + workspace shortcut)
  // -------------------------------------------------------------------------

  /** Opens the workspace panel from Settings: never toggles a hidden panel closed. */
  function openWorkspaceFromSettings(): void {
    let routed: any = null;
    try {
      routed = Sessions.Routed();
    } catch (err) {
      routed = null;
    }
    if (routed && routed.id) {
      try {
        Layout.OpenPanel(PANEL_ID, { sessionId: routed.id, transition: "default" });
      } catch (err) {
        try {
          Layout.TogglePanel(PANEL_ID, { sessionId: routed.id });
        } catch (err2) {
          setError("Could not open the Second Brain panel.");
        }
      }
      return;
    }
    // Settings is not a session route: route the most recent session first (same rule as the sidebar).
    let sessions: any[] = [];
    try {
      sessions = Sessions.List({}) || [];
    } catch (err) {
      sessions = [];
    }
    const valid = (sessions || []).filter((s: any) => s && s.id);
    const top = valid.filter((s: any) => !s.parentId);
    const pool = top.length ? top : valid;
    pool.sort((a: any, b: any) => Number(b.updated || b.created || 0) - Number(a.updated || a.created || 0));
    const pick = pool[0];
    if (!pick) {
      try {
        Dialog.AlertAsync({
          title: "Second Brain",
          body: "No sessions yet. Start a session, then open the Second Brain panel.",
          okLabel: "OK",
        });
      } catch (err) {
        /* ignore */
      }
      return;
    }
    try {
      const spec: any = { sessionId: pick.id, focus: true };
      if (pick.serverId) spec.server = pick.serverId;
      if (pick.directory) spec.directory = pick.directory;
      Tabs.Open(spec);
    } catch (err) {
      /* Layout.OpenPanel below can still target the session id */
    }
    try {
      Layout.OpenPanel(PANEL_ID, { sessionId: pick.id });
    } catch (err) {
      try {
        Layout.TogglePanel(PANEL_ID, { sessionId: pick.id });
      } catch (err2) {
        setError("Could not open the Second Brain panel.");
      }
    }
  }

  // -------------------------------------------------------------------------
  // Autonomy Review Council: data, settings and actions
  // -------------------------------------------------------------------------

  function clampFloat(v: any, min: number, max: number, fallback: number): number {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function normCouncilStatus(raw: any): any {
    const r = isObj(raw) ? raw : {};
    const seats = isObj(r.seats) ? r.seats : {};
    const auto = isObj(r.auto) ? r.auto : {};
    return {
      enabled: r.enabled === true,
      mode: r.mode === "auto" ? "auto" : "shadow",
      seats: {
        evidenceAuditor: String(seats.evidenceAuditor || ""),
        skepticArchivist: String(seats.skepticArchivist || ""),
        domainData: String(seats.domainData || ""),
        privacyScope: String(seats.privacyScope || ""),
        chairman: String(seats.chairman || ""),
      },
      triageEnabled: r.triageEnabled !== false,
      auto: {
        categories: Array.isArray(auto.categories) ? auto.categories.map((x: any) => String(x)) : [],
        allowedScopes: Array.isArray(auto.allowedScopes) ? auto.allowedScopes.map((x: any) => String(x)) : [],
        maxSensitivity: clampInt(auto.maxSensitivity ?? 4, 1, 4, 4),
        approveMinConfidence: clampFloat(auto.approveMinConfidence, 0, 1, 0.65),
        rejectMinConfidence: clampFloat(auto.rejectMinConfidence, 0, 1, 0.7),
        maxAutoPerHour: clampInt(auto.maxAutoPerHour ?? 100, 0, 1000, 100),
        maxDailyCostUsd: clampFloat(auto.maxDailyCostUsd ?? 10, 0, 10000, 10),
        needsOwnerMax: clampFloat(auto.needsOwnerMax, 0, 1, 0.75),
        autoEligibleMin: clampFloat(auto.autoEligibleMin, 0, 1, 0.35),
        minReviewerAccepts: clampInt(auto.minReviewerAccepts ?? 2, 1, 4, 2),
        maxReviewerRejects: clampInt(auto.maxReviewerRejects ?? 1, 0, 4, 1),
        triageGating: auto.triageGating === true,
      },
      curation: (() => {
        const c = isObj(r.curation) ? r.curation : {};
        return {
          enabled: c.enabled !== false,
          minConfidence: clampFloat(c.minConfidence, 0, 1, 0.75),
          includeShadow: c.includeShadow !== false,
          autoActivate: c.autoActivate !== false,
          categories: Array.isArray(c.categories) ? c.categories.map((x: any) => String(x)) : ["memory_item", "handoff_episode", "wiki_page"],
        };
      })(),
      ownerPolish: (() => {
        const op = isObj(r.ownerPolish) ? r.ownerPolish : {};
        return { enabled: op.enabled !== false, editorialOnly: true };
      })(),
      polishQueue: isObj(r.polishQueue)
        ? {
            queued: Number(r.polishQueue.queued) || 0,
            running: Number(r.polishQueue.running) || 0,
            applied: Number(r.polishQueue.applied) || 0,
            suggested: Number(r.polishQueue.suggested) || 0,
            failed: Number(r.polishQueue.failed) || 0,
          }
        : { queued: 0, running: 0, applied: 0, suggested: 0, failed: 0 },
      revision: (() => {
        const rv = isObj(r.revision) ? r.revision : {};
        return {
          enabled: rv.enabled !== false,
          maxRounds: clampInt(rv.maxRounds ?? 3, 1, 10, 3),
          autoSendInShadow: rv.autoSendInShadow !== false,
          replyTimeoutMs: clampInt(rv.replyTimeoutMs ?? 900000, 60000, 86400000, 900000),
          maxPerHour: clampInt(rv.maxPerHour ?? 10, 1, 100, 10),
          categories: Array.isArray(rv.categories)
            ? rv.categories.map((x: any) => String(x))
            : ["memory_item", "handoff_episode", "wiki_page", "ontology_term", "ontology_sql_attribute", "ontology_join"],
          autoFreshRevision: rv.autoFreshRevision !== false,
        };
      })(),
      ownerRouting: (() => {
        const or = isObj(r.ownerRouting) ? r.ownerRouting : {};
        return {
          enabled: or.enabled !== false,
          notify: or.notify !== false,
          rules: Array.isArray(or.rules) ? or.rules : [],
        };
      })(),
      resilience: (() => {
        const rs = isObj(r.resilience) ? r.resilience : {};
        return {
          retryBaseMs: clampInt(rs.retryBaseMs ?? 60000, 1000, 3600000, 60000),
          retryMaxMs: clampInt(rs.retryMaxMs ?? 1800000, 1000, 86400000, 1800000),
          persistentAlertAfterAttempts: clampInt(rs.persistentAlertAfterAttempts ?? 3, 1, 100, 3),
          circuitFailureThreshold: clampInt(rs.circuitFailureThreshold ?? 3, 1, 100, 3),
          circuitCooldownMs: clampInt(rs.circuitCooldownMs ?? 900000, 5000, 86400000, 900000),
          fallbackModels: Array.isArray(rs.fallbackModels) ? rs.fallbackModels.map((x: any) => String(x)) : [],
        };
      })(),
      reconsideration: (() => {
        const rc = isObj(r.reconsideration) ? r.reconsideration : {};
        return {
          enabled: rc.enabled !== false,
          maxReconsiderations: clampInt(rc.maxReconsiderations ?? 3, 0, 20, 3),
          cooldownMs: clampInt(rc.cooldownMs ?? 3600000, 0, 2592000000, 3600000),
          similarityMin: clampFloat(rc.similarityMin, 0, 1, 0.78),
        };
      })(),
      reconsiderations: isObj(r.reconsiderations)
        ? {
            watching: Number(r.reconsiderations.watching) || 0,
            queued: Number(r.reconsiderations.queued) || 0,
            approved: Number(r.reconsiderations.approved) || 0,
            stopped: Number(r.reconsiderations.stopped) || 0,
          }
        : { watching: 0, queued: 0, approved: 0, stopped: 0 },
      maxConcurrency: clampInt(r.maxConcurrency ?? 1, 1, 2, 1),
      sweepMs: clampInt(r.sweepMs ?? 30000, 5000, 600000, 30000),
      configPath: String(r.configPath || ""),
      decisions: isObj(r.decisions)
        ? { provider: String(r.decisions.provider || ""), model: String(r.decisions.model || "") }
        : { provider: "", model: "" },
      queue: isObj(r.queue)
        ? { queued: Number(r.queue.queued) || 0, running: Number(r.queue.running) || 0, failed: Number(r.queue.failed) || 0, retryWait: Number(r.queue.retryWait) || 0 }
        : { queued: 0, running: 0, failed: 0, retryWait: 0 },
      recent: isObj(r.recent)
        ? {
            autoApproved: Number(r.recent.autoApproved) || 0,
            autoRejected: Number(r.recent.autoRejected) || 0,
            escalated: Number(r.recent.escalated) || 0,
            shadowRecorded: Number(r.recent.shadowRecorded) || 0,
            sentBack: Number(r.recent.sentBack) || 0,
          }
        : { autoApproved: 0, autoRejected: 0, escalated: 0, shadowRecorded: 0, sentBack: 0 },
      revisionQueue: isObj(r.revisionQueue)
        ? {
            queued: Number(r.revisionQueue.queued) || 0,
            running: Number(r.revisionQueue.running) || 0,
            errors: Number(r.revisionQueue.errors) || 0,
            applied: Number(r.revisionQueue.applied) || 0,
          }
        : { queued: 0, running: 0, errors: 0, applied: 0 },
      circuitOpen: r.circuitOpen === true,
      circuitOpenUntil: r.circuitOpenUntil || null,
      agentFilesOk: r.agentFilesOk !== false,
      missingAgentFiles: Array.isArray(r.missingAgentFiles) ? r.missingAgentFiles.map(String) : [],
    };
  }

  function normCouncilConfidence(v: any): number | null {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function normCouncilRun(raw: any): any {
    const r = isObj(raw) ? raw : {};
    return {
      id: String(r.id || ""),
      profile: String(r.profile || "review"),
      sourceKind: String(r.sourceKind || ""),
      targetKind: String(r.targetKind || ""),
      targetId: String(r.targetId || ""),
      targetTitle: r.targetTitle ? String(r.targetTitle) : "",
      curationItemId: r.curationItemId ? String(r.curationItemId) : "",
      curationItemStatus: r.curationItemStatus ? String(r.curationItemStatus) : "",
      revisionRound: Number(r.revisionRound) || 0,
      revisionRequestId: r.revisionRequestId ? String(r.revisionRequestId) : "",
      revisionOfRunId: r.revisionOfRunId ? String(r.revisionOfRunId) : "",
      revisionRequestStatus: r.revisionRequestStatus ? String(r.revisionRequestStatus) : "",
      sourceSessionId: r.sourceSessionId ? String(r.sourceSessionId) : "",
      sourceDirectory: r.sourceDirectory ? String(r.sourceDirectory) : "",
      scopeSlug: r.scopeSlug ? String(r.scopeSlug) : "",
      parentKind: r.parentKind ? String(r.parentKind) : null,
      parentId: r.parentId ? String(r.parentId) : null,
      sensitivity: normCouncilConfidence(r.sensitivity),
      mode: String(r.mode || "shadow"),
      status: String(r.status || ""),
      nextAttemptAt: r.nextAttemptAt || null,
      deferReason: r.deferReason ? String(r.deferReason) : "",
      verdict: r.verdict ? String(r.verdict) : null,
      confidence: normCouncilConfidence(r.confidence),
      finalAction: String(r.finalAction || "none"),
      finalReason: r.finalReason ? String(r.finalReason) : "",
      error: r.error ? String(r.error) : "",
      attempts: Number(r.attempts) || 0,
      startedAt: r.startedAt || null,
      finishedAt: r.finishedAt || null,
      createdAt: r.createdAt || "",
      durationMs: normCouncilConfidence(r.durationMs),
      cost: normCouncilConfidence(r.cost),
      tokens: isObj(r.tokens) ? r.tokens : null,
      triage: isObj(r.triage) ? r.triage : null,
      deterministic: isObj(r.deterministic) ? r.deterministic : {},
      recommendation: isObj(r.recommendation) ? r.recommendation : null,
      policyVersion: String(r.policyVersion || ""),
      chairmanSummary: r.chairmanSummary ? String(r.chairmanSummary) : "",
      chairmanBrief: r.chairmanBrief ? String(r.chairmanBrief) : "",
    };
  }

  function normCouncilReview(raw: any): any {
    const r = isObj(raw) ? raw : {};
    return {
      id: String(r.id || ""),
      runId: String(r.runId || ""),
      seat: String(r.seat || ""),
      model: String(r.model || ""),
      status: String(r.status || ""),
      verdict: r.verdict ? String(r.verdict) : null,
      confidence: normCouncilConfidence(r.confidence),
      summary: r.summary ? String(r.summary) : "",
      output: isObj(r.output) ? r.output : null,
      error: r.error ? String(r.error) : "",
      latencyMs: normCouncilConfidence(r.latencyMs),
      cost: normCouncilConfidence(r.cost),
      tokens: isObj(r.tokens) ? r.tokens : null,
    };
  }

  function normCouncilRevision(raw: any): any {
    const r = isObj(raw) ? raw : {};
    const base = isObj(r.baseSnapshot) ? r.baseSnapshot : {};
    return {
      id: String(r.id || ""),
      createdAt: r.createdAt ? String(r.createdAt) : "",
      updatedAt: r.updatedAt ? String(r.updatedAt) : "",
      councilRunId: r.councilRunId ? String(r.councilRunId) : "",
      nextRunId: r.nextRunId ? String(r.nextRunId) : "",
      targetKind: String(r.targetKind || ""),
      targetId: String(r.targetId || ""),
      targetTitle: r.targetTitle ? String(r.targetTitle) : base.title ? String(base.title) : "",
      sourceSessionId: r.sourceSessionId ? String(r.sourceSessionId) : "",
      sourceDirectory: r.sourceDirectory ? String(r.sourceDirectory) : "",
      sourceAgent: r.sourceAgent ? String(r.sourceAgent) : "",
      round: Number(r.round) || 1,
      status: String(r.status || "queued"),
      error: r.error ? String(r.error) : "",
      startedAt: r.startedAt || null,
      repliedAt: r.repliedAt || null,
      appliedAt: r.appliedAt || null,
      generateTokens: isObj(r.generateTokens) ? r.generateTokens : null,
      generateCostUsd: typeof r.generateCostUsd === "number" || (typeof r.generateCostUsd === "string" && r.generateCostUsd !== "")
        ? Number(r.generateCostUsd)
        : null,
      generateModel: r.generateModel ? String(r.generateModel) : "",
      changeSummary: r.changeSummary ? String(r.changeSummary) : (isObj(r.proposal) && r.proposal.changeSummary ? String(r.proposal.changeSummary) : ""),
      unresolved: Array.isArray(r.unresolved)
        ? r.unresolved.map((x: any) => String(x))
        : (isObj(r.proposal) && Array.isArray(r.proposal.unresolved) ? r.proposal.unresolved.map((x: any) => String(x)) : []),
      changedFields: Array.isArray(r.changedFields)
        ? r.changedFields.map((x: any) => String(x))
        : (isObj(r.diff) && Array.isArray(r.diff.changedFields) ? r.diff.changedFields.map((x: any) => String(x)) : []),
      diffSummary: r.diffSummary ? String(r.diffSummary) : (isObj(r.diff) && r.diff.summary ? String(r.diff.summary) : ""),
      diff: isObj(r.diff) ? r.diff : null,
      baseSnapshot: base,
      revisedSnapshot: isObj(r.revisedSnapshot) ? r.revisedSnapshot : null,
      proposal: isObj(r.proposal) ? r.proposal : null,
    };
  }

  function loadCouncilRevisions(): Promise<any> {
    return rpcData("council.revisions.list", { limit: 100 }).then((raw: any) => ({
      revisions: listFrom(raw, ["revisions", "items"]).map(normCouncilRevision),
    }));
  }

  function loadRevisionDetail(id: string): Promise<any> {
    return rpcData("council.revision.show", { id }).then((raw: any) => {
      const reqRaw = isObj(raw) && isObj(raw.request) ? raw.request : raw;
      return {
        request: normCouncilRevision(reqRaw),
        diff: isObj(raw) && isObj(raw.diff) ? raw.diff : (isObj(reqRaw) && isObj(reqRaw.diff) ? reqRaw.diff : null),
        snapshots: isObj(raw) && isObj(raw.snapshots) ? raw.snapshots : {},
        runs: isObj(raw) && Array.isArray(raw.runs) ? raw.runs : [],
      };
    });
  }

  function revisionStatusMeta(status: any): { label: string; variant: string } {
    const s = String(status || "");
    if (s === "queued") return { label: "Sent back · queued", variant: "accent" };
    if (s === "running") return { label: "Revising via /btw", variant: "accent" };
    if (s === "reply_received") return { label: "Revision reply received", variant: "accent" };
    if (s === "applied") return { label: "Revision applied", variant: "success" };
    if (s === "council_requeued") return { label: "Re-review queued", variant: "accent" };
    if (s === "completed") return { label: "Re-review complete", variant: "success" };
    if (s === "no_session") return { label: "No source session", variant: "warning" };
    if (s === "send_failed") return { label: "Revision failed", variant: "danger" };
    if (s === "reply_timeout") return { label: "Revision timed out", variant: "warning" };
    if (s === "reply_invalid") return { label: "Invalid revision reply", variant: "danger" };
    if (s === "unable") return { label: "Couldn't revise from context", variant: "warning" };
    if (s === "no_change") return { label: "Revision made no changes", variant: "neutral" };
    if (s === "conflict") return { label: "Target changed", variant: "warning" };
    if (s === "cancelled") return { label: "Revision cancelled", variant: "neutral" };
    if (s === "max_rounds") return { label: "Max rounds reached", variant: "neutral" };
    return { label: s.replace(/_/g, " ") || "revision", variant: "subtle" };
  }

  function revisionIsActive(rev: any): boolean {
    return !!rev && ["queued", "running", "reply_received"].includes(String(rev.status || ""));
  }

  function latestRevisionForTarget(kind: string, id: string): any {
    const e = cache["council.revisions"];
    const list: any[] = e && e.data && Array.isArray(e.data.revisions) ? e.data.revisions : [];
    const matching = list.filter((r: any) => r.targetKind === kind && r.targetId === id);
    if (!matching.length) return null;
    const active = matching.find(revisionIsActive);
    return active || matching[0];
  }

  function renderRevisionBlock(view: any, rev: any): any {
    if (!rev || !rev.id) return null;
    const meta = revisionStatusMeta(rev.status);
    const expanded = !!revisionExpanded[rev.id];
    const kids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        badgeEl(meta.label, meta.variant),
        ui.text(`sent back round ${rev.round}`, { size: 11, color: "text-weak", noWrap: true }),
        rev.generateCostUsd !== null && rev.generateCostUsd !== undefined && Number.isFinite(rev.generateCostUsd)
          ? ui.text(`/btw cost $${Number(rev.generateCostUsd).toFixed(6)}`, { size: 11, color: "text-weaker", noWrap: true })
          : null,
        ui.button({
          text: expanded ? "Hide revision" : "Revision details",
          icon: expanded ? "chevron-down" : "chevron-right",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => {
            revisionExpanded[rev.id] = !expanded;
            changed.Fire();
          }),
        }),
        rev.sourceSessionId
          ? ui.button({
              text: "Open source session",
              icon: "sessions-stack",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => openSessionInMain(rev.sourceSessionId, rev.sourceDirectory || undefined)),
            })
          : null,
      ].filter(Boolean)),
    ];
    if (rev.changeSummary) {
      kids.push(ui.text(`Change: ${rev.changeSummary}`, { size: 11, color: "text-weak", maxLines: 2 }));
    } else if (rev.diffSummary) {
      kids.push(ui.text(`Diff: ${rev.diffSummary}`, { size: 11, color: "text-weak", maxLines: 2 }));
    }
    if (Array.isArray(rev.unresolved) && rev.unresolved.length) {
      kids.push(ui.text(`Unresolved: ${rev.unresolved.join("; ")}`, { size: 11, color: "text-weaker", maxLines: 2 }));
    }
    if (rev.error) {
      kids.push(ui.text(`Revision note: ${rev.error}`, { size: 11, color: "text-weak", maxLines: 2 }));
    }
    if (expanded) {
      const de = ensure("council.revision.show:" + rev.id, () => loadRevisionDetail(rev.id));
      if (de.error) {
        kids.push(ui.text(`Could not load revision: ${de.error}`, { size: 11, color: "status-danger-strong" }));
      } else if (!de.data) {
        kids.push(inlineLoading("Loading revision details..."));
      } else {
        const detail = de.data;
        const diff = isObj(detail.diff) ? detail.diff : (isObj(detail.request.diff) ? detail.request.diff : {});
        const fields = isObj(diff.fields) ? diff.fields : {};
        const keys = Object.keys(fields);
        if (keys.length) {
          const diffKids: any[] = [ui.text("Field changes (before -> after)", { size: 11, weight: "semibold", color: "text-weak" })];
          for (const key of keys.slice(0, 6)) {
            const f = isObj(fields[key]) ? fields[key] : {};
            const before = truncateText(String(f.before ?? "").replace(/\s+/g, " "), 600);
            const after = truncateText(String(f.after ?? "").replace(/\s+/g, " "), 600);
            diffKids.push(
              ui.col({ w: "full", gap: 1 }, [
                ui.text(key, { size: 11, weight: "medium", color: "text-base" }),
                ui.text(`Before: ${before || "(empty)"}`, { size: 11, color: "text-weak", maxLines: 4 }),
                ui.text(`After: ${after || "(empty)"}`, { size: 11, color: "text-base", maxLines: 4 }),
              ])
            );
          }
          kids.push(ui.col({ w: "full", gap: 4, pad: 8, fill: "bg-weak", radius: 6 }, diffKids));
        }
        if (detail.request.sourceSessionId) {
          kids.push(
            ui.text(
              `Source session: ${detail.request.sourceSessionId}${detail.request.sourceDirectory ? ` | ${detail.request.sourceDirectory}` : ""}`,
              { size: 10, color: "text-weaker", selectable: true }
            )
          );
        }
      }
    }
    return ui.col({ w: "full", gap: 3, pad: 8, fill: "surface-1", border: "border-weak", radius: 6 }, kids);
  }

  function renderTargetRevisionBlock(view: any, targetKind: string, targetId: string): any {
    ensure("council.revisions", loadCouncilRevisions);
    const rev = latestRevisionForTarget(targetKind, targetId);
    return rev ? renderRevisionBlock(view, rev) : null;
  }

  async function freshRevisionFlow(kind: string, id: string, title: string): Promise<void> {
    if (!id || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Revise in a fresh session and re-review?",
        body: `Queues an owner-triggered fresh-session revision for "${title || id.slice(0, 8)}" using the latest Council conditions and evidence pack, then automatically re-reviews the revised draft. The draft stays pending until the next Council result. Sensitive drafts must be edited manually.`,
        confirmLabel: "Revise & re-review",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Queuing fresh revision", async () => {
      const res = await rpc("council.revision.fresh", { targetKind: kind, targetId: id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      invalidatePrefix("ontology.");
      invalidatePrefix("notifications.list");
      task.spawn(() => refreshBadge(true));
      changed.Fire();
      setNotice("Fresh revision queued; Council will process and re-review it automatically");
    });
  }

  function needsFreshRevision(run: any): boolean {
    if (!run || !isObj(run)) return false;
    const action = String(pick(run, ["finalAction", "final_action"]) || "");
    const verdict = String(pick(run, ["verdict"]) || "");
    const reason = String(pick(run, ["finalReason", "final_reason"]) || "");
    return verdict === "needs_changes" || action === "sent_back" || reason.includes("needs_changes");
  }

  async function bulkReviewFlow(kind: string, entries: any[], decision: "approve" | "reject"): Promise<void> {
    if (!entries.length || busyAction) return;
    const verb = decision === "approve" ? "Approve" : "Reject";
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: `${verb} ${entries.length} pending ${kind === "page" ? "page draft" : kind === "episode" ? "handoff" : "memory"} candidate${entries.length === 1 ? "" : "s"}?`,
        body: decision === "approve"
          ? "All selected pending drafts become active and searchable (page drafts publish or swap the live page). This owner decision is audited per target."
          : "All selected pending drafts are rejected/retracted (page live versions stay untouched). This owner decision is audited per target.",
        confirmLabel: `${verb} all`,
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(`${verb}ing selected`, async () => {
      const res = await rpc(
        "review.bulkDecide",
        { decision, entries: entries.map((e: any) => ({ kind, id: e.id })) },
        { timeout: 180 },
      );
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const results = Array.isArray(j.results) ? j.results : [];
      const succeeded = results.filter((r: any) => r.ok).length;
      const failed = results.length - succeeded;
      invalidatePrefix("review.");
      invalidatePrefix("items.");
      invalidatePrefix("pages.");
      invalidatePrefix("episodes.");
      invalidatePrefix("council.");
      invalidatePrefix("notifications.list");
      invalidatePrefix("overview");
      changed.Fire();
      await refreshBadge(true);
      setNotice(`${verb} all: ${succeeded} succeeded${failed ? `, ${failed} failed` : ""}`);
    });
  }

  async function ontologyBulkFlow(action: "certify" | "reject", ids: { termIds?: any[]; joinIds?: any[]; attributeIds?: any[] }): Promise<void> {
    const termIds = (ids.termIds || []).map(String).filter(Boolean);
    const joinIds = (ids.joinIds || []).map(String).filter(Boolean);
    const attributeIds = (ids.attributeIds || []).map(String).filter(Boolean);
    const count = termIds.length + joinIds.length + attributeIds.length;
    if (!count || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: `${action === "certify" ? "Certify" : "Reject"} ${count} ontology draft${count === 1 ? "" : "s"}?`,
        body: action === "certify"
          ? "All selected ontology drafts are certified as owner-verified governed definitions. SQL attributes require their parent term certified first."
          : "All selected ontology drafts are marked rejected. This owner decision is audited per ontology object.",
        confirmLabel: action === "certify" ? "Certify all" : "Reject all",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction(`${action === "certify" ? "Certifying" : "Rejecting"} ontology drafts`, async () => {
      const res = await rpc("ontology.bulkReview", { action, termIds, joinIds, attributeIds }, { timeout: 180 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const reviewed = isObj(j.reviewed) ? j.reviewed : {};
      const succeeded = Number(reviewed.terms || 0) + Number(reviewed.joins || 0) + Number(reviewed.attributes || 0);
      const failed = Number(reviewed.failed || 0);
      ontologyAfterChange(`${action === "certify" ? "Certified" : "Rejected"} ${succeeded} ontology draft${succeeded === 1 ? "" : "s"}${failed ? ` (${failed} failed)` : ""}`);
    });
  }

  async function councilRevisionCancelFlow(id: string): Promise<void> {
    if (!id || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Cancel Council revision?",
        body: "Stops the pending /btw revision request. Any already-applied revision stays; the draft remains pending in the review queue.",
        confirmLabel: "Cancel revision",
        cancelLabel: "Keep revision",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Cancelling revision", async () => {
      const res = await rpc("council.revision.cancel", { id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      changed.Fire();
      setNotice("Council revision cancelled");
    });
  }

  async function councilRevisionRequestFlow(run: any): Promise<void> {
    if (!run || !run.id || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Send draft back for revision?",
        body: "Queues a one-shot /btw revision request to the original source session using its existing context. The draft stays pending_review; Council re-reviews automatically if the session returns a valid revision.",
        confirmLabel: "Send back",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Queuing revision", async () => {
      const res = await rpc("council.revision.request", { runId: run.id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      changed.Fire();
      setNotice("Revision request queued for /btw send-back");
    });
  }

  function syncCouncilForm(st: any, force = false): boolean {
    if (!isObj(st)) return false;
    const sig = JSON.stringify([
      st.enabled,
      st.mode,
      st.triageEnabled,
      st.seats,
      st.auto,
      st.curation,
      st.revision,
      st.ownerPolish,
      st.ownerRouting,
      st.resilience,
      st.reconsideration,
    ]);
    if (!force && sig === councilFormSig) return false;
    if (councilDirty && !force) return false;
    councilFormSig = sig;
    councilDraft.enabled = st.enabled;
    councilDraft.mode = st.mode;
    councilDraft.triageEnabled = st.triageEnabled;
    councilDraft.autoCategories = Array.isArray(st.auto.categories) ? st.auto.categories.slice() : [];
    councilDraft.autoScopes = Array.isArray(st.auto.allowedScopes) ? st.auto.allowedScopes.slice() : [];
    councilDraft.maxDailyCostUsd = st.auto.maxDailyCostUsd;
    councilDraft.seats = { ...st.seats };
    councilDraft.curationEnabled = st.curation.enabled;
    councilDraft.curationIncludeShadow = st.curation.includeShadow;
    councilDraft.curationAutoActivate = st.curation.autoActivate;
    councilDraft.curationCategories = Array.isArray(st.curation.categories) ? st.curation.categories.slice() : [];
    councilDraft.revisionEnabled = st.revision.enabled;
    councilDraft.revisionMaxRounds = st.revision.maxRounds;
    councilDraft.revisionAutoShadow = st.revision.autoSendInShadow;
    councilDraft.revisionAutoFresh = st.revision.autoFreshRevision !== false;
    councilDraft.ownerPolishEnabled = st.ownerPolish ? st.ownerPolish.enabled !== false : true;
    councilDraft.ownerRoutingEnabled = st.ownerRouting ? st.ownerRouting.enabled !== false : true;
    councilDraft.ownerRoutingNotify = st.ownerRouting ? st.ownerRouting.notify !== false : true;
    councilDraft.ownerRoutingRules = JSON.stringify(Array.isArray(st.ownerRouting && st.ownerRouting.rules) ? st.ownerRouting.rules : []);
    councilDraft.reconsiderationEnabled = st.reconsideration ? st.reconsideration.enabled !== false : true;
    councilDraft.autoTriageGating = st.auto.triageGating === true;
    setEditorText("council.autoScopes", (councilDraft.autoScopes || []).join(", "));
    setEditorText("council.maxDailyCost", String(councilDraft.maxDailyCostUsd ?? 10));
    setEditorText("council.evidenceAuditor", st.seats.evidenceAuditor);
    setEditorText("council.skepticArchivist", st.seats.skepticArchivist);
    setEditorText("council.domainData", st.seats.domainData);
    setEditorText("council.privacyScope", st.seats.privacyScope);
    setEditorText("council.chairman", st.seats.chairman);
    setEditorText("council.approveMin", String(st.auto.approveMinConfidence));
    setEditorText("council.rejectMin", String(st.auto.rejectMinConfidence));
    setEditorText("council.maxSens", String(st.auto.maxSensitivity));
    setEditorText("council.maxAutoPerHour", String(st.auto.maxAutoPerHour));
    setEditorText("council.needsOwnerMax", String(st.auto.needsOwnerMax));
    setEditorText("council.autoEligibleMin", String(st.auto.autoEligibleMin));
    setEditorText("council.minReviewerAccepts", String(st.auto.minReviewerAccepts));
    setEditorText("council.maxReviewerRejects", String(st.auto.maxReviewerRejects));
    setEditorText("council.curationMin", String(st.curation.minConfidence));
    setEditorText("council.revisionMaxRounds", String(st.revision.maxRounds));
    setEditorText("council.retryBaseMs", String(st.resilience.retryBaseMs));
    setEditorText("council.retryMaxMs", String(st.resilience.retryMaxMs));
    setEditorText("council.persistentAlertAfter", String(st.resilience.persistentAlertAfterAttempts));
    setEditorText("council.circuitThreshold", String(st.resilience.circuitFailureThreshold));
    setEditorText("council.circuitCooldownMs", String(st.resilience.circuitCooldownMs));
    setEditorText("council.fallbackModels", (st.resilience.fallbackModels || []).join(", "));
    setEditorText("council.reconsMax", String(st.reconsideration.maxReconsiderations));
    setEditorText("council.reconsCooldownMs", String(st.reconsideration.cooldownMs));
    setEditorText("council.reconsSimilarityMin", String(st.reconsideration.similarityMin));
    setEditorText("council.ownerRoutingRules", councilDraft.ownerRoutingRules);
    return true;
  }

  function loadCouncilStatus(): Promise<any> {
    return rpcData("council.status", {}).then((raw: any) => {
      const st = normCouncilStatus(raw);
      syncCouncilForm(st, false);
      return st;
    });
  }

  function loadCouncilRuns(filter: string): Promise<any> {
    const input: any = { limit: 100 };
    if (filter === "failed") input.status = "failed";
    else if (filter) input.finalAction = filter;
    return rpcData("council.runs.list", input).then((raw: any) => {
      const runs = listFrom(raw, ["runs"]).map(normCouncilRun);
      return { runs, total: Number(raw && raw.total) || runs.length };
    });
  }

  function loadCouncilDetail(id: string): Promise<any> {
    return rpcData("council.run.show", { id }).then((raw: any) => ({
      run: normCouncilRun(isObj(raw) ? raw.run : null),
      reviews: (isObj(raw) && Array.isArray(raw.reviews) ? raw.reviews : []).map(normCouncilReview),
    }));
  }

  function loadCouncilCalibration(): Promise<any> {
    return rpcData("council.calibration", { days: 30 });
  }

  function loadModelCalls(groupBy: string): Promise<any> {
    return rpcData("telemetry.calls", { days: telDays, groupBy, limit: 5 });
  }

  async function councilCurateFlow(run: any): Promise<void> {
    if (!run || !run.id || busyAction) return;
    await runAction("Saving Council note", async () => {
      const res = await rpc("council.curate", { runId: run.id }, { timeout: 30 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const item = isObj(j.item) ? j.item : null;
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      invalidatePrefix("items.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      task.spawn(() => refreshBadge(true));
      changed.Fire();
      if (item) setNotice(j.created ? "Council note created for review" : "Council note already exists");
      else setNotice(`Not curated: ${String(j.skippedReason || "skipped")}`);
    });
  }

  function resetCouncilForm(): void {
    councilDirty = false;
    councilFormSig = "";
    const ce = cache["council.status"];
    if (ce && ce.data) syncCouncilForm(ce.data, true);
    changed.Fire();
  }

  function councilHasCategory(cat: string): boolean {
    return Array.isArray(councilDraft.autoCategories) && councilDraft.autoCategories.indexOf(cat) >= 0;
  }

  function councilToggleCategory(cat: string, on: boolean): void {
    let cats = Array.isArray(councilDraft.autoCategories) ? councilDraft.autoCategories.slice() : [];
    const idx = cats.indexOf(cat);
    if (on && idx < 0) cats.push(cat);
    else if (!on && idx >= 0) cats.splice(idx, 1);
    councilDraft.autoCategories = cats;
    councilDirty = true;
    changed.Fire();
  }

  async function saveCouncilSettings(): Promise<void> {
    const seats = {
      evidenceAuditor: editorText("council.evidenceAuditor").trim(),
      skepticArchivist: editorText("council.skepticArchivist").trim(),
      domainData: editorText("council.domainData").trim(),
      privacyScope: editorText("council.privacyScope").trim(),
      chairman: editorText("council.chairman").trim(),
    };
    if (!seats.evidenceAuditor || !seats.skepticArchivist || !seats.domainData || !seats.privacyScope || !seats.chairman) {
      setError("All five Council seat models are required.");
      return;
    }
    const nums = {
      approveMin: Number(editorText("council.approveMin")),
      rejectMin: Number(editorText("council.rejectMin")),
      maxSens: Number(editorText("council.maxSens")),
      maxAuto: Number(editorText("council.maxAutoPerHour")),
      maxDailyCost: Number(editorText("council.maxDailyCost")),
      needsOwnerMax: Number(editorText("council.needsOwnerMax")),
      autoEligibleMin: Number(editorText("council.autoEligibleMin")),
      minReviewerAccepts: Number(editorText("council.minReviewerAccepts")),
      maxReviewerRejects: Number(editorText("council.maxReviewerRejects")),
      curationMin: Number(editorText("council.curationMin")),
      revisionMaxRounds: Number(editorText("council.revisionMaxRounds")),
      retryBaseMs: Number(editorText("council.retryBaseMs")),
      retryMaxMs: Number(editorText("council.retryMaxMs")),
      persistentAlertAfter: Number(editorText("council.persistentAlertAfter")),
      circuitThreshold: Number(editorText("council.circuitThreshold")),
      circuitCooldownMs: Number(editorText("council.circuitCooldownMs")),
      reconsMax: Number(editorText("council.reconsMax")),
      reconsCooldownMs: Number(editorText("council.reconsCooldownMs")),
      reconsSimilarityMin: Number(editorText("council.reconsSimilarityMin")),
    };
    if (!Object.values(nums).every((n) => Number.isFinite(n))) {
      setError("Council thresholds must be numbers.");
      return;
    }
    let ownerRules: any[] = [];
    try {
      const parsed = JSON.parse(editorText("council.ownerRoutingRules") || "[]");
      if (!Array.isArray(parsed)) throw new Error("rules must be a JSON array");
      ownerRules = parsed;
    } catch (err) {
      setError("Owner routing rules must be a valid JSON array: " + errText(err));
      return;
    }
    const allowedScopes = editorText("council.autoScopes")
      .split(",")
      .map((x: string) => x.trim().toLowerCase())
      .filter(Boolean);
    const fallbackModels = editorText("council.fallbackModels")
      .split(",")
      .map((x: string) => x.trim())
      .filter(Boolean);
    await runAction("Saving Council settings", async () => {
      const res = await rpc(
        "council.config",
        {
          enabled: !!councilDraft.enabled,
          mode: councilDraft.mode === "auto" ? "auto" : "shadow",
          triageEnabled: !!councilDraft.triageEnabled,
          seats,
          auto: {
            categories: Array.isArray(councilDraft.autoCategories) ? councilDraft.autoCategories.slice() : ["memory_item", "handoff_episode", "wiki_page", "ontology_term", "ontology_sql_attribute", "ontology_join"],
            allowedScopes,
            maxSensitivity: clampInt(nums.maxSens, 1, 4, 4),
            approveMinConfidence: clampFloat(nums.approveMin, 0, 1, 0.65),
            rejectMinConfidence: clampFloat(nums.rejectMin, 0, 1, 0.7),
            maxAutoPerHour: clampInt(nums.maxAuto, 0, 1000, 100),
            maxDailyCostUsd: clampFloat(nums.maxDailyCost, 0, 10000, 10),
            needsOwnerMax: clampFloat(nums.needsOwnerMax, 0, 1, 0.75),
            autoEligibleMin: clampFloat(nums.autoEligibleMin, 0, 1, 0.35),
            minReviewerAccepts: clampInt(nums.minReviewerAccepts, 1, 4, 2),
            maxReviewerRejects: clampInt(nums.maxReviewerRejects, 0, 4, 1),
            triageGating: !!councilDraft.autoTriageGating,
          },
          curation: {
            enabled: !!councilDraft.curationEnabled,
            includeShadow: !!councilDraft.curationIncludeShadow,
            autoActivate: !!councilDraft.curationAutoActivate,
            minConfidence: clampFloat(nums.curationMin, 0, 1, 0.75),
            categories: Array.isArray(councilDraft.curationCategories) && councilDraft.curationCategories.length
              ? councilDraft.curationCategories.slice()
              : ["memory_item", "handoff_episode", "wiki_page"],
          },
          revision: {
            enabled: !!councilDraft.revisionEnabled,
            maxRounds: clampInt(nums.revisionMaxRounds, 1, 10, 3),
            autoSendInShadow: !!councilDraft.revisionAutoShadow,
            autoFreshRevision: councilDraft.revisionAutoFresh !== false,
          },
          ownerPolish: {
            enabled: !!councilDraft.ownerPolishEnabled,
          },
          ownerRouting: {
            enabled: councilDraft.ownerRoutingEnabled !== false,
            notify: councilDraft.ownerRoutingNotify !== false,
            rules: ownerRules,
          },
          resilience: {
            retryBaseMs: clampInt(nums.retryBaseMs, 1000, 3600000, 60000),
            retryMaxMs: clampInt(nums.retryMaxMs, 1000, 86400000, 1800000),
            persistentAlertAfterAttempts: clampInt(nums.persistentAlertAfter, 1, 100, 3),
            circuitFailureThreshold: clampInt(nums.circuitThreshold, 1, 100, 3),
            circuitCooldownMs: clampInt(nums.circuitCooldownMs, 5000, 86400000, 900000),
            fallbackModels,
          },
          reconsideration: {
            enabled: councilDraft.reconsiderationEnabled !== false,
            maxReconsiderations: clampInt(nums.reconsMax, 0, 20, 3),
            cooldownMs: clampInt(nums.reconsCooldownMs, 0, 2592000000, 3600000),
            similarityMin: clampFloat(nums.reconsSimilarityMin, 0, 1, 0.78),
          },
        },
        { timeout: 30 }
      );
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const extra = Array.isArray(j.envOverrides) && j.envOverrides.length ? ` (environment override active: ${j.envOverrides.join(", ")})` : "";
      councilDirty = false;
      councilFormSig = "";
      invalidatePrefix("council.");
      invalidatePrefix("overview");
      changed.Fire();
      setNotice("Council settings saved" + extra);
    });
  }

  async function runCouncilOnTarget(kind: string, id: string, title: string): Promise<void> {
    if (!id || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Run the Council on this candidate?",
        body: `This runs four independent DeepSeek reviewer calls plus a Chairman synthesis${title ? ` for "${title}"` : ""}. Results are recorded in the Council tab.`,
        confirmLabel: "Run Council",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Running Council", async () => {
      const res = await rpc("council.run.start", { targetKind: kind, targetId: id }, { timeout: 330 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      const run = isObj(j.run) ? j.run : j;
      const norm = normCouncilRun(run);
      if (norm.id) councilSelectedId = norm.id;
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      invalidatePrefix("overview");
      invalidatePrefix("notifications.list");
      task.spawn(() => refreshBadge(true));
      changed.Fire();
      setNotice(`Council ${String(norm.finalAction || norm.status || "finished")}${norm.verdict ? ` (${norm.verdict})` : ""}`);
    });
  }

  async function councilRetryFlow(id: string): Promise<void> {
    await runAction("Retrying Council run", async () => {
      const res = await rpc("council.retry", { id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      changed.Fire();
      setNotice("Council run requeued");
    });
  }

  async function councilResetCircuitFlow(): Promise<void> {
    await runAction("Resetting Council circuit", async () => {
      const res = await rpc("council.resetCircuit", {}, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      changed.Fire();
      setNotice("Council circuit reset; deferred runs resume on the next sweep");
    });
  }

  async function councilRetryDeferredFlow(): Promise<void> {
    await runAction("Requeuing deferred runs", async () => {
      const res = await rpc("council.retryDeferred", { all: true }, { timeout: 30 });
      assertOk(res);
      const j = isObj(res.json) ? res.json : {};
      invalidatePrefix("council.");
      changed.Fire();
      setNotice(`Requeued ${Number(j.runs) || 0} deferred run(s)`);
    });
  }

  async function councilCancelFlow(id: string): Promise<void> {
    await runAction("Cancelling Council run", async () => {
      const res = await rpc("council.cancel", { id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      changed.Fire();
      setNotice("Council run cancelled");
    });
  }

  async function councilRestoreFlow(run: any): Promise<void> {
    if (!run || !run.id || busyAction) return;
    let ok = false;
    try {
      ok = await Dialog.ConfirmAsync({
        title: "Restore rejected candidate?",
        body: "This moves the auto-rejected candidate back to pending_review so you can approve or reject it manually. No item is approved automatically.",
        confirmLabel: "Restore to Review",
        cancelLabel: "Cancel",
      });
    } catch (err) {
      setError(errText(err));
      return;
    }
    if (!ok) return;
    await runAction("Restoring rejected candidate", async () => {
      const res = await rpc("council.restore", { runId: run.id }, { timeout: 30 });
      assertOk(res);
      invalidatePrefix("council.");
      invalidatePrefix("review.");
      invalidatePrefix("items.");
      invalidatePrefix("episodes.");
      invalidatePrefix("overview");
      changed.Fire();
      setNotice("Candidate restored to pending review");
    });
  }

  function councilSeatLabel(seat: string): string {
    const map: any = {
      evidence_auditor: "Evidence Auditor",
      skeptic_archivist: "Skeptic / Archivist",
      domain_data: "Domain / Data Reviewer",
      privacy_scope: "Privacy / Scope Guardian",
      chairman: "Chairman",
    };
    return map[String(seat || "")] || String(seat || "Reviewer");
  }

  function councilVerdictVariant(run: any): string {
    const v = String((run && run.verdict) || "");
    const fa = String((run && run.finalAction) || "");
    if (v === "reject" || fa === "auto_rejected") return "danger";
    if (v === "approve" || fa === "auto_approved") return "success";
    if (v === "escalate" || v === "needs_changes" || fa === "escalated" || (run && run.status === "failed")) return "warning";
    if (run && run.mode === "shadow") return "accent";
    if (v === "accept") return "success";
    return "neutral";
  }

  function councilRunTitle(run: any): string {
    if (run && run.targetTitle) return String(run.targetTitle);
    return `${String((run && run.targetKind) || "candidate")}:${idShort(String((run && run.targetId) || ""))}`;
  }

  function councilActionLabel(action: string): string {
    return String(action || "none").replace(/_/g, " ");
  }

  function renderCouncilReviewCard(review: any): any {
    const out = isObj(review.output) ? review.output : {};
    const summary = review.summary || (typeof out.summary === "string" ? out.summary : "");
    const findings = Array.isArray(out.findings) ? out.findings : [];
    const conditions = Array.isArray(out.conditions) ? out.conditions : [];
    const kids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(councilSeatLabel(review.seat), { size: 12, weight: "semibold", color: "text-strong", grow: 1 }),
        badgeEl(review.status || "unknown", review.status === "failed" ? "danger" : "success"),
        review.verdict
          ? badgeEl(String(review.verdict).replace(/_/g, " "), councilVerdictVariant({ verdict: review.verdict, finalAction: "" }))
          : null,
        review.confidence !== null ? badgeEl(`conf ${review.confidence}`, "subtle") : null,
      ].filter(Boolean)),
      ui.text(review.model || "(no model)", { size: 10, color: "text-weaker", mono: true, truncate: true, selectable: true }),
    ];
    if (review.error) kids.push(ui.text(`Error: ${review.error}`, { size: 11, color: "text-weak", maxLines: 2 }));
    if (summary) kids.push(ui.text(summary, { size: 12, color: "text-weak", maxLines: 4 }));
    for (const f of findings.slice(0, 4)) {
      if (!isObj(f)) continue;
      kids.push(ui.text(`- [${String(f.code || "finding")}] ${String(f.message || "")}`, { size: 11, color: "text-weak", maxLines: 2 }));
    }
    if (conditions.length) {
      kids.push(ui.text(`Conditions: ${conditions.join("; ")}`, { size: 11, color: "text-weak", maxLines: 2 }));
    }
    if (typeof out.dissent === "string" && out.dissent) {
      kids.push(ui.text(`Dissent: ${out.dissent}`, { size: 11, color: "text-weaker", maxLines: 2 }));
    }
    return ui.col({ w: "full", gap: 4, pad: 8, fill: "bg-weak", radius: 6 }, kids);
  }

  function renderCouncilRunDetail(view: any, detail: any, cacheKey: string): any {
    const run = detail.run;
    const kids: any[] = [];
    const det = isObj(run.deterministic) ? run.deterministic : {};
    const blockers = Array.isArray(det.blockers) ? det.blockers : [];
    const warnings = Array.isArray(det.warnings) ? det.warnings : [];
    const detLines: string[] = [`Policy ${run.policyVersion || "?"} | attempts ${run.attempts} | sensitivity ${run.sensitivity === null ? "-" : run.sensitivity}`];
    for (const b of blockers.slice(0, 6)) detLines.push(`Blocker [${String(b.code || "blocker")}]: ${String(b.message || "")}`);
    for (const w of warnings.slice(0, 6)) detLines.push(`Warning [${String(w.code || "warning")}]: ${String(w.message || "")}`);
    if (!blockers.length && !warnings.length) detLines.push("Deterministic prechecks passed.");
    kids.push(
      ui.col({ w: "full", gap: 2, pad: 8, fill: "bg-weak", radius: 6 }, detLines.map((ln) => ui.text(ln, { size: 11, color: "text-weak", maxLines: 2 })))
    );
    const triage = isObj(run.triage) ? run.triage : null;
    if (triage) {
      const tLine = triage.enabled === false
        ? "System 1 triage disabled"
        : triage.error
          ? `System 1 triage error: ${String(triage.error)}`
          : `risk ${String(triage.riskLevel || "?")} | needs owner ${triage.needsOwner ?? "?"} | auto eligible ${triage.autoEligible ?? "?"}`;
      kids.push(ui.text(`System 1 (${String(triage.provider || "?")}/${String(triage.model || "?")}): ${tLine}`, { size: 11, color: "text-weak", maxLines: 2 }));
    }
    const rec = isObj(run.recommendation) ? run.recommendation : null;
    if (rec) {
      if (typeof rec.summary === "string" && rec.summary) {
        kids.push(ui.text(`Recommendation: ${rec.summary}`, { size: 12, color: "text-weak", maxLines: 4 }));
      }
      if (Array.isArray(rec.conditions) && rec.conditions.length) {
        kids.push(ui.text(`Conditions: ${rec.conditions.join("; ")}`, { size: 11, color: "text-weak", maxLines: 2 }));
      }
      if (typeof rec.dissent === "string" && rec.dissent) {
        kids.push(ui.text(`Dissent: ${rec.dissent}`, { size: 11, color: "text-weaker", maxLines: 2 }));
      }
    }
    if (detail.reviews.length) {
      for (const review of detail.reviews) kids.push(renderCouncilReviewCard(review));
    } else if (blockers.length) {
      kids.push(ui.text("No reviewer calls were made (deterministic blockers short-circuited the Council).", { size: 11, color: "text-weaker" }));
    }
    const bits: string[] = [];
    if (run.durationMs !== null) bits.push(`${Math.round(run.durationMs)} ms`);
    if (run.cost !== null) bits.push(`est. cost $${Number(run.cost).toFixed(6)}`);
    if (run.curationItemId) bits.push(`note ${run.curationItemId.slice(0, 8)} (${run.curationItemStatus || "?"})`);
    if (run.tokens && isObj(run.tokens)) {
      const tin = Number(run.tokens.input) || 0;
      const tout = Number(run.tokens.output) || 0;
      if (tin || tout) bits.push(`tokens ${tin}/${tout}`);
    }
    if (bits.length) kids.push(ui.text(bits.join(" | "), { size: 11, color: "text-weaker" }));
    void cacheKey;
    return ui.col({ w: "full", gap: 6 }, kids);
  }

  function renderCouncilRunCard(view: any, run: any, detailEntry: any): any {
    const selected = councilSelectedId === run.id;
    const revE = ensure("council.revisions", loadCouncilRevisions);
    const revList: any[] = revE.data && Array.isArray(revE.data.revisions) ? revE.data.revisions : [];
    const runRev = revList.find((r: any) =>
      (run.revisionRequestId && r.id === run.revisionRequestId) ||
      (r.councilRunId && r.councilRunId === run.id) ||
      (r.nextRunId && r.nextRunId === run.id)
    ) || null;
    const targetLatest = latestRevisionForTarget(run.targetKind, run.targetId);
    const revBadge = run.revisionRequestStatus ? revisionStatusMeta(run.revisionRequestStatus) : null;
    const canManualSendBack = run.status === "completed" && run.verdict === "needs_changes" && !revisionIsActive(targetLatest) &&
      (!targetLatest || ["no_session", "send_failed", "reply_timeout", "reply_invalid", "unable", "no_change", "conflict", "cancelled", "max_rounds"].includes(targetLatest.status));
    const kids: any[] = [
      ui.row({ w: "full", gap: 8, align: "start" }, [
        ui.text(councilRunTitle(run), { size: 13, weight: "semibold", color: "text-strong", grow: 1, maxLines: 2 }),
        ui.text(fmtRel(run.finishedAt || run.createdAt), { size: 11, color: "text-weaker", noWrap: true }),
      ]),
      metaBadgeRow([
        badgeEl(run.mode, run.mode === "auto" ? "warning" : "accent"),
        statusBadge(run.status),
        run.verdict ? badgeEl(String(run.verdict).replace(/_/g, " "), councilVerdictVariant(run)) : null,
        badgeEl(`final ${councilActionLabel(run.finalAction)}`, councilVerdictVariant(run)),
        run.confidence !== null ? badgeEl(`conf ${run.confidence}`, "subtle") : null,
        run.scopeSlug ? scopeBadge(run.scopeSlug) : null,
        badgeEl(run.sourceKind.replace(/_/g, " "), "subtle"),
        run.revisionRound ? badgeEl(`round ${run.revisionRound}`, "subtle") : null,
        revBadge ? badgeEl(revBadge.label, revBadge.variant) : null,
        run.curationItemId ? badgeEl(`note ${run.curationItemStatus || "saved"}`, "accent") : null,
      ]),
    ];
    const line = run.finalReason || run.chairmanSummary || run.error || run.targetId;
    if (line) kids.push(ui.text(truncateText(String(line), 300), { size: 12, color: "text-weak", maxLines: 2 }));
    if (runRev) kids.push(renderRevisionBlock(view, runRev));
    kids.push(
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({
          text: selected ? "Hide details" : "Details",
          icon: selected ? "chevron-down" : "chevron-right",
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => {
            councilSelectedId = selected ? "" : run.id;
            changed.Fire();
          }),
        }),
        run.status === "failed" || run.status === "cancelled"
          ? ui.button({
              text: "Retry",
              icon: "refresh",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Retrying Council run",
              onPress: view.Handler(() => councilRetryFlow(run.id)),
            })
          : null,
        run.status === "queued"
          ? ui.button({
              text: "Cancel",
              icon: "circle-x",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Cancelling Council run",
              onPress: view.Handler(() => councilCancelFlow(run.id)),
            })
          : null,
        run.finalAction === "auto_rejected"
          ? ui.button({
              text: "Restore",
              icon: "reset",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Restoring rejected candidate",
              onPress: view.Handler(() => councilRestoreFlow(run)),
            })
          : null,
        targetLatest && revisionIsActive(targetLatest)
          ? ui.button({
              text: "Cancel revision",
              icon: "circle-x",
              variant: "ghost",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Cancelling revision",
              onPress: view.Handler(() => councilRevisionCancelFlow(targetLatest.id)),
            })
          : null,
        canManualSendBack
          ? ui.button({
              text: "Send back for revision",
              icon: "refresh",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Queuing revision",
              onPress: view.Handler(() => councilRevisionRequestFlow(run)),
            })
          : null,
        run.status === "completed" && !run.curationItemId && (run.recommendation || run.verdict)
          ? ui.button({
              text: "Save note",
              icon: "file-document",
              variant: "outline",
              size: "small",
              disabled: !!busyAction,
              loading: busyAction === "Saving Council note",
              onPress: view.Handler(() => councilCurateFlow(run)),
            })
          : null,
        run.curationItemId
          ? ui.button({
              text: "Open note",
              icon: "file-document",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                reviewExpanded["item:" + run.curationItemId] = true;
                goTab("review");
              }),
            })
          : null,
      ].filter(Boolean))
    );
    if (selected && detailEntry) {
      if (detailEntry.data) kids.push(renderCouncilRunDetail(view, detailEntry.data, "council.detail:" + run.id));
      else if (detailEntry.error) kids.push(staleBanner(view, detailEntry.error, ["council.detail:" + run.id]));
      else kids.push(inlineLoading("Loading run detail..."));
    }
    return card(kids);
  }

  function councilReasonSummary(run: any): string {
    const brief = String(run?.chairmanBrief || "").replace(/\s+/g, " ").trim();
    if (brief) return brief;
    const full = String(run?.chairmanSummary || "").replace(/\s+/g, " ").trim();
    if (!full) return "";
    // Prefer a complete sentence from the stored Chairman summary; never truncate mid-sentence.
    const sentence = full.match(/^.*?[.!?](?=\s|$)/)?.[0]?.trim() || "";
    return sentence || full;
  }

  function renderCouncilHintRow(view: any, run: any): any {
    if (!run) return null;
    const openCouncilBtn = ui.button({
      text: "Open Council",
      icon: "shield",
      variant: "ghost",
      size: "small",
      onPress: view.Handler(() => {
        councilSelectedId = run.id;
        councilFilter = "";
        goTab("council");
      }),
    });
    if (run.status === "queued" || run.status === "running") {
      const working = run.status === "running";
      const pos = Number(run.__queuePosition) || 0;
      const total = Number(run.__queueTotal) || 0;
      return ui.col({ w: "full", gap: 4 }, [
        ui.row(
          { w: "full", gap: 8, align: "center", wrap: true, pad: 6, radius: 6, fill: "surface-1", border: "border-weak" },
          [
            ui.loader({ size: 14 }),
            badgeEl(working ? "Council reviewing now" : "Council queued", "accent", working ? "shield" : "clock"),
            ui.text(
              working
                ? "4 reviewers + Chairman are reviewing this draft. The result will appear on this card automatically."
                : `Waiting for the Council worker${pos ? ` (queue position ${pos}${total ? ` of ${total}` : ""})` : ""}. No action needed; this card updates automatically.`,
              { size: 11, color: "text-weak", grow: 1, minW: 190, maxLines: 2 },
            ),
            openCouncilBtn,
          ],
        ),
      ]);
    }
    const label = councilActionLabel(String(run.verdict || run.finalAction || "reviewed"));
    const confNum = run.confidence === null || run.confidence === undefined ? null : Number(run.confidence);
    const confText = confNum !== null && Number.isFinite(confNum) ? confNum.toFixed(2) : "";
    const reason = councilReasonSummary(run);
    const policyReason = String(run.finalReason || "").replace(/\s+/g, " ").trim();
    const rawOutcome = String(run.finalAction || "none");
    const outcomeLabel = councilActionLabel(rawOutcome);
    const whyKids: any[] = [];
    if (reason) {
      whyKids.push(
        ui.text(`Why: ${reason}`, {
          size: 11,
          color: "text-weak",
          maxLines: 8,
          selectable: true,
        }),
      );
    }
    if (policyReason) {
      whyKids.push(
        ui.text(`Auto policy: ${outcomeLabel}${policyReason ? ` — ${policyReason}` : ""}`, {
          size: 11,
          color: rawOutcome === "escalated" ? "status-warning" : "text-weaker",
          maxLines: 8,
          selectable: true,
        }),
      );
    }
    if (whyKids.length === 0) whyKids.push(ui.text("No Chairman summary recorded.", { size: 11, color: "text-weaker" }));
    return ui.col({ w: "full", gap: 4 }, [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true, px: 2 }, [
        badgeEl(`Council recommends: ${label}`, councilVerdictVariant(run)),
        confText ? badgeEl(`Chairman confidence ${confText}`, "subtle") : null,
        badgeEl(`auto: ${outcomeLabel}`, rawOutcome === "auto_approved" ? "success" : rawOutcome === "auto_rejected" ? "danger" : rawOutcome === "escalated" ? "warning" : "subtle"),
        ui.text(run.mode === "shadow" ? "shadow recommendation" : `mode: ${run.mode}`, { size: 11, color: "text-weaker", grow: 1 }),
        openCouncilBtn,
      ].filter(Boolean)),
      ui.col({ w: "full", gap: 2, pad: 7, radius: 6, fill: "bg-weak", border: "border-weak" }, whyKids),
    ]);
  }

  function renderCouncil(view: any, L: any): any {
    const se = ensure("council.status", loadCouncilStatus);
    ensure("council.revisions", loadCouncilRevisions);
    const runsKey = "council.list:" + (councilFilter || "all");
    const re = ensure(runsKey, () => loadCouncilRuns(councilFilter));
    const detailKey = councilSelectedId ? "council.detail:" + councilSelectedId : "";
    const de = detailKey ? ensure(detailKey, () => loadCouncilDetail(councilSelectedId)) : null;

    if (!se.data && se.error) return errorState(view, se.error, ["council.status"], "Couldn't load Council status");
    if (!se.data) return loadingState("Loading Council...");

    const st = se.data;
    const runs = re.data && Array.isArray(re.data.runs) ? re.data.runs : [];
    const kids: any[] = [];
    if (se.error) kids.push(staleBanner(view, se.error, ["council.status"]));
    if (se.loading) kids.push(inlineLoading("Refreshing Council status..."));

    const statusKids: any[] = [
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.text("Autonomy Review Council", { size: 13, weight: "semibold", color: "text-strong", grow: 1 }),
        badgeEl(st.enabled ? st.mode : "disabled", st.enabled ? (st.mode === "auto" ? "warning" : "accent") : "neutral"),
        st.circuitOpen ? badgeEl("circuit open", "danger") : null,
        st.agentFilesOk ? badgeEl("agents ok", "success") : badgeEl("agents missing", "warning"),
      ].filter(Boolean)),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        badgeEl(`${fmtNum(st.queue.queued)} queued`, st.queue.queued ? "accent" : "subtle"),
        badgeEl(`${fmtNum(st.queue.running)} running`, st.queue.running ? "accent" : "subtle"),
        st.queue.retryWait ? badgeEl(`${fmtNum(st.queue.retryWait)} deferred/retry`, "warning") : null,
        badgeEl(`${fmtNum(st.queue.failed)} failed`, st.queue.failed ? "danger" : "subtle"),
        badgeEl(`owner-routing ${st.ownerRouting && st.ownerRouting.enabled === false ? "off" : "on"} [${(st.ownerRouting && st.ownerRouting.rules ? st.ownerRouting.rules.length : 0)}]`, (st.ownerRouting && st.ownerRouting.rules && st.ownerRouting.rules.length) ? "accent" : "subtle"),
        badgeEl(`auto ${fmtNum(st.recent.autoApproved)} approved`, st.recent.autoApproved ? "success" : "subtle"),
        badgeEl(`auto ${fmtNum(st.recent.autoRejected)} rejected`, st.recent.autoRejected ? "warning" : "subtle"),
        badgeEl(`${fmtNum(st.recent.escalated)} escalated`, st.recent.escalated ? "warning" : "subtle"),
        badgeEl(`${fmtNum(st.recent.shadowRecorded)} shadow`, "subtle"),
        badgeEl(`${fmtNum(st.recent.sentBack)} sent back`, st.recent.sentBack ? "accent" : "subtle"),
        st.revisionQueue.queued ? badgeEl(`${fmtNum(st.revisionQueue.queued)} revisions queued`, "accent") : null,
        st.revisionQueue.running ? badgeEl(`${fmtNum(st.revisionQueue.running)} revising`, "accent") : null,
        st.revisionQueue.errors ? badgeEl(`${fmtNum(st.revisionQueue.errors)} revision issues`, "warning") : null,
        badgeEl(`revision ${st.revision.enabled ? "on" : "off"}`, st.revision.enabled ? "success" : "subtle"),
      ].filter(Boolean)),
      ui.text(
        `Revision loop: ${st.revision.enabled ? "on" : "off"} | max ${st.revision.maxRounds} rounds | auto fresh ${st.revision.autoFreshRevision !== false ? "yes" : "no"} | auto send in shadow ${st.revision.autoSendInShadow ? "yes" : "no"} | cap ${st.revision.maxPerHour}/hour | timeout ${Math.round(st.revision.replyTimeoutMs / 60000)}m | source session /btw with automatic fresh reviser fallback`,
        { size: 11, color: "text-weak" }
      ),
      ui.text(
        `Seats: ${st.seats.evidenceAuditor} (all five default to DeepSeek #max unless overridden in Settings)`,
        { size: 11, color: "text-weak", mono: true, selectable: true, truncate: true }
      ),
      ui.text(
        `Auto policy: ${(st.auto.categories || []).join(", ") || "none"} | scopes ${(st.auto.allowedScopes || []).length ? st.auto.allowedScopes.join(", ") : "all"} | sensitivity <= ${st.auto.maxSensitivity} | approve >= ${st.auto.approveMinConfidence} | reject >= ${st.auto.rejectMinConfidence} | reviewers ${st.auto.minReviewerAccepts}/${st.auto.maxReviewerRejects} | triage gating ${st.auto.triageGating ? "on" : "off"} | max ${st.auto.maxAutoPerHour}/hour | cap ${st.auto.maxDailyCostUsd}/day`,
        { size: 11, color: "text-weak" }
      ),
      ui.text(
        `Curation: ${st.curation && st.curation.enabled ? "on" : "off"} | min confidence ${st.curation ? st.curation.minConfidence : "?"} | include shadow ${st.curation && st.curation.includeShadow ? "yes" : "no"} | ${(st.curation && st.curation.categories ? st.curation.categories : []).join(", ") || "none"}`,
        { size: 11, color: "text-weak" }
      ),
      ui.text(
        st.enabled && st.mode === "auto"
          ? "Autonomous mode: all eligible candidates (memory, handoffs, wiki pages, ontology drafts) are auto-approved/rejected/revised/certified by policy; privacy is off by default. Only owner-routing rules and persistent provider/cost/circuit alerts involve the owner. Deferred runs retry automatically."
          : "Shadow mode records recommendations without changing candidate status. Configure mode and seats in Settings > Second Brain > Council.",
        { size: 11, color: "text-weaker" }
      ),
      ui.text(
        `Resilience: retry ${Math.round((st.resilience?.retryBaseMs || 60000) / 1000)}s -> ${Math.round((st.resilience?.retryMaxMs || 1800000) / 1000)}s | circuit ${st.resilience?.circuitFailureThreshold || 3} failures / ${Math.round((st.resilience?.circuitCooldownMs || 900000) / 60000)}m | fallback ${(st.resilience?.fallbackModels || []).join(", ") || "none"} | reconsideration ${st.reconsideration?.enabled === false ? "off" : "on"} (${fmtNum(st.reconsiderations?.watching || 0)} watching, ${fmtNum(st.reconsiderations?.approved || 0)} approved)`,
        { size: 11, color: "text-weaker" }
      ),
    ];
    if (!st.agentFilesOk) {
      statusKids.push(
        ui.text(`Missing agent files: ${st.missingAgentFiles.join(", ")}. Copy deploy/opencode-agents/council-*.md to ~/.config/opencode/agents/.`, {
          size: 11,
          color: "text-weak",
        })
      );
    }
    kids.push(card(statusKids));

    const calE = ensure("council.calibration", loadCouncilCalibration);
    if (calE.data) {
      const ct = isObj(calE.data.totals) ? calE.data.totals : {};
      const followRate = ct.followRate === null || ct.followRate === undefined ? "n/a" : `${Math.round(Number(ct.followRate) * 1000) / 10}%`;
      kids.push(
        ui.row({ w: "full", gap: 6, align: "center", wrap: true, px: 2 }, [
          ui.text("Owner calibration (30d)", { size: 12, weight: "semibold", color: "text-weak" }),
          badgeEl(`${fmtNum(Number(ct.followed) || 0)} followed`, Number(ct.followed) > 0 ? "success" : "subtle"),
          badgeEl(`${fmtNum(Number(ct.overridden) || 0)} overridden`, Number(ct.overridden) > 0 ? "warning" : "subtle"),
          badgeEl(`${fmtNum(Number(ct.resolvedEscalation) || 0)} resolved escalation`, "subtle"),
          badgeEl(`${fmtNum(Number(ct.noRecommendation) || 0)} no rec`, "subtle"),
          badgeEl(`follow rate ${followRate}`, "accent"),
        ])
      );
    }

    if (badge.councilPending > 0) {
      kids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true, px: 2 }, [
          badgeEl(`${fmtNum(badge.councilPending)} Council synthesis note${badge.councilPending === 1 ? "" : "s"} waiting`, "accent"),
          ui.spacer(),
          ui.button({
            text: "Review Council notes",
            icon: "shield",
            size: "small",
            variant: "outline",
            onPress: view.Handler(() => {
              reviewSource = "council";
                  reviewFocus = null;
              reviewSort = "newest";
              goTab("review");
            }),
          }),
        ])
      );
    }

    const filterOptions = [
      { value: "", label: "All runs" },
      { value: "shadow_recorded", label: "Shadow" },
      { value: "escalated", label: "Escalated" },
      { value: "auto_approved", label: "Auto-approved" },
      { value: "auto_rejected", label: "Auto-rejected" },
      { value: "sent_back", label: "Sent back" },
      { value: "deferred", label: "Deferred" },
      { value: "failed", label: "Failed" },
    ];
    kids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true, px: 2 }, [
        ui.select({
          key: "council-filter",
          value: councilFilter,
          options: filterOptions,
          w: 168,
          onChange: view.Handler((ev: any) => {
            if (busyAction) return;
            councilFilter = String((ev && ev.value) || "");
            councilSelectedId = "";
            changed.Fire();
          }),
        }),
        ui.spacer(),
        st.circuitOpen
          ? ui.button({
              text: "Reset circuit",
              icon: "refresh",
              size: "small",
              variant: "outline",
              disabled: !!busyAction,
              loading: busyAction === "Resetting Council circuit",
              onPress: view.Handler(() => councilResetCircuitFlow()),
            })
          : null,
        st.queue.retryWait > 0
          ? ui.button({
              text: `Retry deferred (${fmtNum(st.queue.retryWait)})`,
              icon: "refresh",
              size: "small",
              variant: "outline",
              disabled: !!busyAction,
              loading: busyAction === "Requeuing deferred runs",
              onPress: view.Handler(() => councilRetryDeferredFlow()),
            })
          : null,
        ui.button({
          text: "Refresh",
          icon: "refresh",
          size: "small",
          variant: "outline",
          disabled: !!busyAction,
          onPress: view.Handler(() => {
            invalidatePrefix("council.");
            changed.Fire();
          }),
        }),
      ].filter(Boolean))
    );
    if (re.error) kids.push(staleBanner(view, re.error, [runsKey]));
    if (re.loading) kids.push(inlineLoading("Refreshing Council runs..."));
    if (!runs.length) {
      kids.push(
        card([
          ui.text(
            "No Council runs yet. Run the Council on a pending candidate from the Review tab, or enable shadow mode to review new dream candidates automatically.",
            { size: 12, color: "text-weaker" }
          ),
        ])
      );
    } else {
      for (const run of runs) kids.push(renderCouncilRunCard(view, run, run.id === councilSelectedId ? de : null));
    }
    return ui.col({ w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 10, pb: 16 }, kids);
  }

  function renderSettingsPage(view: any, S: any): any {
    const live = !!S.live;
    const se = ensure("dreams.status", loadDreamsStatus);
    const me = ensure("models.status", loadModelsStatus);
    const ce = ensure("council.status", loadCouncilStatus);
    const kids: any[] = [];

    kids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.row({ gap: 6, align: "center" }, [
          dotEl(live ? "status-success" : "status-danger", 8, live ? "Connected" : "Server offline"),
          ui.text(live ? "Connected to the OpenCode server" : "Server offline — cached settings are shown", {
            size: 12,
            color: live ? "text-weak" : "status-danger-strong",
          }),
        ]),
        ui.spacer(),
        badgeEl(badge.pending > 0 ? `${fmtNum(badge.pending)} pending review` : "review queue clear", badge.pending > 0 ? "warning" : "success"),
        badge.unread > 0 ? badgeEl(`${fmtNum(badge.unread)} unread`, "accent", "notifications") : null,
      ].filter(Boolean))
    );

    if (!live) {
      kids.push(
        ui.row({ w: "full", px: 12, py: 6, gap: 8, align: "center", fill: "status-warning-bg", radius: 6 }, [
          ui.icon("warning", { size: 14, color: "status-warning" }),
          ui.text("Changes need a live server connection. The page refreshes when the connection returns.", {
            size: 12,
            color: "text-weak",
            grow: 1,
          }),
        ])
      );
    }
    if (S.actionError) kids.push(bannerRow(view, "danger", S.actionError));
    else if (S.actionNotice) kids.push(bannerRow(view, "success", S.actionNotice));

    if (!se.data) {
      if (se.error) {
        kids.push(
          ui.settingsList({ key: "sb-settings-error-list", title: "Dreams" }, [
            ui.settingsRow(
              { id: "sb-settings-error", title: "Could not load dream settings", description: se.error },
              ui.button({
                key: "sb-settings-retry",
                text: "Retry",
                icon: "refresh",
                size: "small",
                variant: "outline",
                onPress: view.Handler(() => retryKeys(["dreams.status"])),
              })
            ),
          ])
        );
      } else {
        kids.push(
          ui.settingsList({ key: "sb-settings-loading-list", title: "Dreams" }, [
            ui.settingsRow(
              { id: "sb-settings-loading", title: "Loading dream settings…", description: "Reading dreams.status from the Second Brain server." },
              ui.loader({ size: 16 })
            ),
          ])
        );
      }
      return ui.col({ key: "sb-settings-page", w: "full", gap: 14 }, kids);
    }

    const st = se.data;
    const cfg = st.config;
    const q = st.queue;
    const idleMinutes = clampInt(Math.round(Number(cfg.idleMs || 600000) / 60000), 1, 1440, 10);
    const retentionPresets = [7, 30, 60, 90, 180, 365];
    const currentRetention = Number(dreamsDraft.retentionDays) || 90;
    if (retentionPresets.indexOf(currentRetention) < 0) retentionPresets.push(currentRetention);
    retentionPresets.sort((a, b) => a - b);

    if (se.error) kids.push(staleBanner(view, se.error, ["dreams.status"]));

    kids.push(
      ui.settingsList({ key: "sb-settings-dreams-list", title: "Dreams" }, [
        ui.settingsRow(
          {
            id: "sb-settings-enabled",
            title: "Automatic dreams",
            description: "Queue a dream after eligible sessions go idle and catch up missed sessions. Candidates always wait for owner review.",
          },
          ui.switch({
            key: "sb-settings-enabled-switch",
            label: "Automatic dreams",
            checked: !!cfg.enabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => toggleDreamsEnabled(ev.checked === true, st)),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-idle",
            title: "Idle delay",
            description: `Wait ${idleMinutes} minute${idleMinutes === 1 ? "" : "s"} after a session becomes idle before scheduling a dream.`,
          },
          ui.slider({
            key: "sb-settings-idle-slider",
            value: clampNum(Number(dreamsDraft.idleMinutes) || 10, 1, 120),
            min: 1,
            max: 120,
            step: 1,
            size: "small",
            showValue: true,
            w: 220,
            onChange: view.Handler((ev: any) => {
              const n = Number(ev && ev.numberValue);
              if (Number.isFinite(n)) {
                dreamsDraft.idleMinutes = clampInt(n, 1, 120, 10);
                dreamsDirty = true;
              }
              if (ev && ev.committed) changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-model",
            title: "Dream model",
            description: "Provider/model used by the headless dreamer, optionally with #variant.",
          },
          fieldEl("dreams.model", {
            key: "sb-settings-model-field",
            placeholder: "opencode-go/deepseek-v4.1-flash#low",
            mono: true,
            size: "small",
            w: 290,
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-retention",
            title: "Notification retention",
            description: "Read or dismissed notifications older than this are pruned.",
          },
          ui.select({
            key: "sb-settings-retention-select",
            value: String(currentRetention),
            options: retentionPresets.map((n) => ({ value: String(n), label: `${n} days` })),
            w: 112,
            onChange: view.Handler((ev: any) => {
              dreamsDraft.retentionDays = clampInt(ev.value, 1, 3650, 90);
              dreamsDirty = true;
              changed.Fire();
            }),
          })
        ),
      ])
    );

    kids.push(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.button({
          key: "sb-settings-save",
          text: "Save settings",
          icon: "check",
          variant: "primary",
          size: "small",
          disabled: !!busyAction || !live,
          loading: busyAction === "Saving dream settings",
          onPress: view.Handler(() => saveDreamSettings()),
        }),
        ui.button({
          key: "sb-settings-reset",
          text: "Reset",
          icon: "reset",
          variant: "ghost",
          size: "small",
          disabled: !!busyAction,
          onPress: view.Handler(() => resetDreamForm(st)),
        }),
        ui.button({
          key: "sb-settings-run",
          text: "Run now",
          icon: "bolt",
          variant: "outline",
          size: "small",
          disabled: !!busyAction || !live,
          loading: busyAction === "Starting dream",
          onPress: view.Handler(() => runDreamNowFlow()),
        }),
        dreamsDirty ? badgeEl("unsaved changes", "warning") : null,
        ui.spacer(),
        ui.text(
          `${fmtNum(q.queued)} queued · ${fmtNum(q.running)} running${q.nextScheduledAt ? ` · next ${fmtDateTime(q.nextScheduledAt)}` : ""}`,
          { size: 11, color: "text-weaker", truncate: true }
        ),
      ].filter(Boolean))
    );
    kids.push(
      ui.text(
        "Stored in the server's brain.json via dreams.config; environment overrides (for example BRAIN_DREAM_MODEL) may still take precedence. Owner review is always required before candidates become searchable.",
        { size: 11, color: "text-weaker", w: "full", maxLines: 4 }
      )
    );

    if (me.data) {
      const ms = me.data;
      const emb = isObj(ms.embeddings) ? ms.embeddings : {};
      const dec = isObj(ms.decisions) ? ms.decisions : {};
      const embPending = isObj(emb.pending) ? emb.pending : {};
      const embState = Boolean(
        isObj(emb.matches) &&
          emb.matches.memory_chunks &&
          emb.matches.ontology_docs &&
          !Number(embPending.memoryChunks || 0) &&
          !Number(embPending.ontologyDocs || 0)
      );
      const providerOptions = [
        { value: "opencode-go", label: "OpenCode Go" },
        { value: "local", label: "Local (compatibility)" },
      ];
      const embeddingsProviderOptions = [
        { value: "opencode-go", label: "OpenCode Go" },
        { value: "custom", label: "Custom (OpenAI-compatible)" },
        { value: "local", label: "Local (compatibility)" },
      ];
      const decCred = isObj(dec.credential) ? dec.credential : {};
      kids.push(
        ui.settingsList({ key: "sb-settings-models-list", title: "Models" }, [
          ui.settingsRow(
            {
              id: "sb-settings-embeddings-provider",
              title: "Embeddings provider",
              description: `Active: ${String(emb.provider || "")}/${String(emb.model || "")} (${String(emb.dim || 1024)} dims). ${
                embState
                  ? "Vectors match the active provider."
                  : `Vectors need re-embedding (pending chunks ${fmtNum(Number(embPending.memoryChunks || 0))}, docs ${fmtNum(Number(embPending.ontologyDocs || 0))}).`
              }`,
            },
            ui.select({
              key: "sb-models-emb-provider-select",
              value: modelsDraft.embeddingsProvider,
              options: embeddingsProviderOptions,
              w: 190,
              onChange: view.Handler((ev: any) => {
                if (busyAction) return;
                const p = ev.value === "custom" ? "custom" : ev.value === "local" ? "local" : "opencode-go";
                modelsDraft.embeddingsProvider = p;
                modelsDirty = true;
                setEditorText(
                  "models.embeddingsModel",
                  String(p === "local" ? emb.localModel || "" : p === "custom" ? emb.customModel || "" : emb.goModel || "")
                );
                changed.Fire();
              }),
            })
          ),
          ui.settingsRow(
            {
              id: "sb-settings-embeddings-model",
              title: "Embeddings model",
              description:
                "OpenCode Go default qwen3-embedding-8b; custom providers use the model id required by your endpoint; local is a compatibility option. Fixed at 1024 dimensions; changing provider or model requires a full re-embed.",
            },
            fieldEl("models.embeddingsModel", {
              key: "sb-models-emb-model",
              placeholder:
                modelsDraft.embeddingsProvider === "local"
                  ? "Qwen3-Embedding-0.6B-Q8_0.gguf"
                  : modelsDraft.embeddingsProvider === "custom"
                    ? "text-embedding-3-small"
                    : "qwen3-embedding-8b",
              mono: true,
              size: "small",
              w: 290,
            })
          ),
          ...(modelsDraft.embeddingsProvider === "custom"
            ? [
                ui.settingsRow(
                  {
                    id: "sb-settings-embeddings-custom-url",
                    title: "Custom embeddings URL",
                    description: `Active: ${String(emb.customUrl || "(not configured)")}. OpenAI-compatible POST /embeddings endpoint; must return 1024-dim vectors.`,
                  },
                  fieldEl("models.embeddingsCustomUrl", {
                    key: "sb-models-emb-custom-url",
                    placeholder: "https://api.example.com/v1/embeddings",
                    mono: true,
                    size: "small",
                    w: 290,
                  })
                ),
                ui.settingsRow(
                  {
                    id: "sb-settings-embeddings-custom-key-env",
                    title: "Custom API key env var",
                    description: `Bearer/API key is read from this environment variable when set; brain.json fallback key: ${emb.apiKeyConfigured ? "configured" : "not set"}. Configure a stored key with brain setup or brain models config --embeddings-custom-api-key.`,
                  },
                  fieldEl("models.embeddingsCustomApiKeyEnv", {
                    key: "sb-models-emb-custom-key-env",
                    placeholder: "BRAIN_EMBEDDINGS_API_KEY",
                    mono: true,
                    size: "small",
                    w: 290,
                  })
                ),
              ]
            : []),
          ui.settingsRow(
            {
              id: "sb-settings-decisions-provider",
              title: "Decisions provider",
              description: `Active: ${String(dec.provider || "")}/${String(dec.model || "")}. OpenCode Go Jev 1.16 or a local compatibility endpoint; used for System 1 triage when enabled. If Jev is unavailable, triage is disabled instead of being simulated with a chat model.`,
            },
            ui.select({
              key: "sb-models-dec-provider-select",
              value: modelsDraft.decisionsProvider,
              options: providerOptions,
              w: 160,
              onChange: view.Handler((ev: any) => {
                if (busyAction) return;
                const p = ev.value === "local" ? "local" : "opencode-go";
                modelsDraft.decisionsProvider = p;
                modelsDirty = true;
                setEditorText("models.decisionsModel", String(p === "local" ? dec.localModel || "" : dec.goModel || ""));
                changed.Fire();
              }),
            })
          ),
          ui.settingsRow(
            {
              id: "sb-settings-decisions-model",
              title: "Decisions model",
              description: `Go credential: ${
                decCred.available ? `available (${String(decCred.source || "")})` : "unavailable; run `opencode auth login` or set OPENCODE_API_KEY"
              }. Local endpoint: ${String(dec.localUrl || "http://127.0.0.1:8084/v1/systemone")}.`,
            },
            fieldEl("models.decisionsModel", {
              key: "sb-models-dec-model",
              placeholder: modelsDraft.decisionsProvider === "local" ? "jev-style-2b-v4" : "jev-1.16",
              mono: true,
              size: "small",
              w: 290,
            })
          ),
          ui.settingsRow(
            {
              id: "sb-settings-dreams-provider",
              title: "Dreams provider",
              description: "Dreams stay on OpenCode Go only; no local dream model. Configure the dream model under Dreams above.",
            },
            badgeEl("OpenCode Go", "accent")
          ),
        ])
      );
      kids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            key: "sb-models-save",
            text: "Save models",
            icon: "check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction || !live,
            loading: busyAction === "Saving model settings",
            onPress: view.Handler(() => saveModelsSettings()),
          }),
          ui.button({
            key: "sb-models-reset",
            text: "Reset",
            icon: "reset",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => resetModelsForm()),
          }),
          ui.button({
            key: "sb-models-test-emb",
            text: "Test embeddings",
            icon: "refresh",
            variant: "outline",
            size: "small",
            disabled: !!busyAction || !live,
            loading: busyAction === "Testing embeddings provider",
            onPress: view.Handler(() => testModelRole("embeddings")),
          }),
          ui.button({
            key: "sb-models-test-dec",
            text: "Test decisions",
            icon: "refresh",
            variant: "outline",
            size: "small",
            disabled: !!busyAction || !live,
            loading: busyAction === "Testing decisions provider",
            onPress: view.Handler(() => testModelRole("decisions")),
          }),
          ui.button({
            key: "sb-models-reembed",
            text: "Re-embed vectors",
            icon: "refresh",
            variant: "outline",
            size: "small",
            disabled: !!busyAction || !live,
            loading: busyAction === "Re-embedding vectors",
            onPress: view.Handler(() => reembedModelsEmbeddingsFlow(false)),
          }),
          modelsDirty ? badgeEl("unsaved changes", "warning") : null,
          embState ? badgeEl("vectors current", "success") : badgeEl("re-embed needed", "warning"),
        ].filter(Boolean))
      );
      kids.push(
        ui.text(
          "Stored in brain.json via models.config. Embeddings can use OpenCode Go, a custom OpenAI-compatible endpoint, or a local compatibility endpoint; decisions use OpenCode Go Jev or local compatibility; dreams remain OpenCode Go only. Re-embedding clears and rebuilds memory chunk and ontology vectors with the active provider.",
          { size: 11, color: "text-weaker", w: "full", maxLines: 4 }
        )
      );
    } else if (me.error) {
      kids.push(
        ui.settingsList({ key: "sb-settings-models-error", title: "Models" }, [
          ui.settingsRow(
            { id: "sb-settings-models-error-row", title: "Could not load model settings", description: me.error },
            ui.button({
              key: "sb-settings-models-retry",
              text: "Retry",
              icon: "refresh",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => retryKeys(["models.status"])),
            })
          ),
        ])
      );
    } else {
      kids.push(
        ui.settingsList({ key: "sb-settings-models-loading", title: "Models" }, [
          ui.settingsRow(
            { id: "sb-settings-models-loading-row", title: "Loading model settings...", description: "Reading models.status from the Second Brain server." },
            ui.loader({ size: 16 })
          ),
        ])
      );
    }

    if (ce.data) {
      const cs = ce.data;
      const seatFields: Array<{ name: string; title: string; placeholder: string; hint: string }> = [
        { name: "council.evidenceAuditor", title: "Evidence Auditor model", placeholder: "opencode-go/deepseek-v4.1-flash#max", hint: "Checks claims against evidence" },
        { name: "council.skepticArchivist", title: "Skeptic / Archivist model", placeholder: "opencode-go/deepseek-v4.1-flash#max", hint: "Duplicates, contradictions, staleness" },
        { name: "council.domainData", title: "Domain / Data Reviewer model", placeholder: "opencode-go/deepseek-v4.1-flash#max", hint: "Domain correctness and SQL/joins" },
        { name: "council.privacyScope", title: "Privacy / Scope Guardian model", placeholder: "opencode-go/deepseek-v4.1-flash#max", hint: "Sensitivity, scope, PII and secrets" },
        { name: "council.chairman", title: "Chairman model", placeholder: "opencode-go/deepseek-v4.1-flash#max", hint: "Synthesizes the four reviews" },
      ];
      const councilRows: any[] = [
        ui.settingsRow(
          {
            id: "sb-settings-council-enabled",
            title: "Autonomy Review Council",
            description: `${cs.mode === "auto" ? "Auto" : "Shadow"} mode; ${fmtNum(cs.queue.queued)} queued, ${fmtNum(cs.queue.running)} running, ${fmtNum(cs.queue.failed)} failed. Agent files: ${cs.agentFilesOk ? "installed" : `missing ${cs.missingAgentFiles.join(", ")}`}.`,
          },
          ui.switch({
            key: "sb-council-enabled-switch",
            label: "Council enabled",
            checked: !!councilDraft.enabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.enabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-mode",
            title: "Council mode",
            description: "Shadow records recommendations only. Auto applies approve/reject policy within the thresholds below; everything else escalates.",
          },
          ui.select({
            key: "sb-council-mode-select",
            value: councilDraft.mode,
            options: [
              { value: "shadow", label: "Shadow" },
              { value: "auto", label: "Auto" },
            ],
            w: 140,
            onChange: view.Handler((ev: any) => {
              if (busyAction) return;
              councilDraft.mode = ev.value === "auto" ? "auto" : "shadow";
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-triage",
            title: "System 1 triage",
            description: `Use the configured decisions provider (${cs.decisions.provider || "?"}/${cs.decisions.model || "?"}) for risk, needs-owner and auto-eligibility signals before reviewers run.`,
          },
          ui.switch({
            key: "sb-council-triage-switch",
            label: "System 1 triage enabled",
            checked: !!councilDraft.triageEnabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.triageEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-auto-categories",
            title: "Auto categories",
            description: "Which candidates auto mode may approve or reject. Everything else always escalates to owner review.",
          },
          ui.col({ gap: 4 }, [
            ui.row({ gap: 6, align: "center" }, [
              ui.switch({
                key: "sb-council-cat-memory",
                label: "Memory items",
                checked: councilHasCategory("memory_item"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("memory_item", ev.checked === true)),
              }),
            ]),
            ui.row({ gap: 6, align: "center", wrap: true }, [
              ui.switch({
                key: "sb-council-cat-handoff",
                label: "Handoff episodes",
                checked: councilHasCategory("handoff_episode"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("handoff_episode", ev.checked === true)),
              }),
              ui.switch({
                key: "sb-council-cat-wiki",
                label: "Wiki pages",
                checked: councilHasCategory("wiki_page"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("wiki_page", ev.checked === true)),
              }),
              ui.switch({
                key: "sb-council-cat-onto-term",
                label: "Ontology terms",
                checked: councilHasCategory("ontology_term"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("ontology_term", ev.checked === true)),
              }),
              ui.switch({
                key: "sb-council-cat-onto-sql",
                label: "Ontology SQL attributes",
                checked: councilHasCategory("ontology_sql_attribute"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("ontology_sql_attribute", ev.checked === true)),
              }),
              ui.switch({
                key: "sb-council-cat-onto-join",
                label: "Ontology joins",
                checked: councilHasCategory("ontology_join"),
                disabled: !!busyAction,
                onChange: view.Handler((ev: any) => councilToggleCategory("ontology_join", ev.checked === true)),
              }),
            ]),
          ])
        ),
        ui.settingsRow(
          { id: "sb-settings-council-auto-scopes", title: "Auto scopes", description: "Scopes eligible for autonomous Council decisions (comma-separated). Empty = all scopes (privacy default off). Use owner-routing rules to send specific candidates to the owner." },
          fieldEl("council.autoScopes", { key: "sb-council-auto-scopes-field", placeholder: "all scopes (empty)", size: "small", w: 200 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-max-daily-cost", title: "Daily auto cost cap (USD)", description: "Daily model spend guardrail; when reached, runs defer/retry automatically and the owner gets one system alert. 0 disables the cap." },
          fieldEl("council.maxDailyCost", { key: "sb-council-max-daily-cost-field", placeholder: "10", mono: true, size: "small", w: 110 })
        ),
        ...seatFields.map((sf) =>
          ui.settingsRow(
            { id: "sb-settings-" + sf.name.replace(".", "-"), title: sf.title, description: sf.hint },
            fieldEl(sf.name, {
              key: "sb-" + sf.name.replace(".", "-") + "-field",
              placeholder: sf.placeholder,
              mono: true,
              size: "small",
              w: 290,
            })
          )
        ),
        ui.settingsRow(
          { id: "sb-settings-council-approve-min", title: "Auto-approve minimum confidence", description: "Chairman approve confidence (0-1) required for auto-approval, with the configured reviewer accept/reject thresholds." },
          fieldEl("council.approveMin", { key: "sb-council-approve-min-field", placeholder: "0.65", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-reject-min", title: "Auto-reject minimum confidence", description: "Chairman reject confidence (0-1) required for consensus auto-rejection; unresolved content still defaults to restorable auto-reject." },
          fieldEl("council.rejectMin", { key: "sb-council-reject-min-field", placeholder: "0.70", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-max-sens", title: "Auto sensitivity cap", description: "Candidates above this sensitivity (1-4) route to the owner. Default 4 (privacy default off; secret redaction still always applies)." },
          fieldEl("council.maxSens", { key: "sb-council-max-sens-field", placeholder: "4", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-max-auto", title: "Auto actions per hour", description: "Rolling hourly cap on auto-approved + auto-rejected runs; beyond it runs defer and resume automatically next hour." },
          fieldEl("council.maxAutoPerHour", { key: "sb-council-max-auto-field", placeholder: "100", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-triage-gating",
            title: "Gate on System 1 triage",
            description: "When off (default), triage is advisory. When on, high risk, needsOwner above max or autoEligible below min can block auto-approval (unresolved content becomes restorable auto-reject).",
          },
          ui.switch({
            key: "sb-council-triage-gating-switch",
            label: "Triage gating enabled",
            checked: !!councilDraft.autoTriageGating,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.autoTriageGating = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-min-accepts", title: "Minimum reviewer accepts", description: "Reviewer accept votes required for auto-approval (1-4, default 2)." },
          fieldEl("council.minReviewerAccepts", { key: "sb-council-min-accepts-field", placeholder: "2", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-max-rejects", title: "Maximum reviewer rejects", description: "Low-severity reviewer reject votes tolerated for auto-approval (0-4, default 1)." },
          fieldEl("council.maxReviewerRejects", { key: "sb-council-max-rejects-field", placeholder: "1", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-needs-owner-max", title: "Triage needs-owner max", description: "Maximum triage needsOwner score allowed when triage gating is enabled (default 0.75)." },
          fieldEl("council.needsOwnerMax", { key: "sb-council-needs-owner-max-field", placeholder: "0.75", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-auto-eligible-min", title: "Triage auto-eligible min", description: "Minimum triage autoEligible score required when triage gating is enabled (default 0.35)." },
          fieldEl("council.autoEligibleMin", { key: "sb-council-auto-eligible-min-field", placeholder: "0.35", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-owner-routing-enabled",
            title: "Owner routing rules",
            description: "Optional privacy/owner rules evaluated before any Council model call. Matching candidates route to the owner and skip Council models. Default rules list is empty (privacy default off).",
          },
          ui.switch({
            key: "sb-council-owner-routing-enabled-switch",
            label: "Owner routing enabled",
            checked: councilDraft.ownerRoutingEnabled !== false,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.ownerRoutingEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-owner-routing-notify",
            title: "Notify on owner-routed candidates",
            description: "Create one notification when a candidate matches an owner-routing rule or auto-policy exclusion.",
          },
          ui.switch({
            key: "sb-council-owner-routing-notify-switch",
            label: "Owner-routing notifications",
            checked: councilDraft.ownerRoutingNotify !== false,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.ownerRoutingNotify = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-owner-routing-rules",
            title: "Owner routing rules (JSON)",
            description: "JSON array of rules: {id?, enabled?, scopes?, minSensitivity?, maxSensitivity?, categories?, sourceSlugs?, skipCouncilModels?, reason?}. Example: [{\"scopes\":[\"health\"],\"reason\":\"Health data stays with owner\"}].",
          },
          fieldEl("council.ownerRoutingRules", { key: "sb-council-owner-routing-rules-field", placeholder: "[]", mono: true, size: "small", w: 360 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-reconsideration-enabled",
            title: "New-evidence reconsideration",
            description: "Auto-rejected candidates stay hidden/retracted but are reconsidered automatically only when genuinely new evidence appears.",
          },
          ui.switch({
            key: "sb-council-reconsideration-enabled-switch",
            label: "Reconsideration enabled",
            checked: councilDraft.reconsiderationEnabled !== false,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.reconsiderationEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-recons-max", title: "Max reconsiderations", description: "Maximum new-evidence reconsiderations per rejected target (0-20)." },
          fieldEl("council.reconsMax", { key: "sb-council-recons-max-field", placeholder: "3", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-recons-cooldown", title: "Reconsideration cooldown (ms)", description: "Minimum wait between new-evidence checks for a rejected target." },
          fieldEl("council.reconsCooldownMs", { key: "sb-council-recons-cooldown-field", placeholder: "3600000", mono: true, size: "small", w: 130 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-recons-sim", title: "Reconsideration similarity min", description: "Topic similarity threshold (0-1) for new evidence to trigger reconsideration (default 0.78)." },
          fieldEl("council.reconsSimilarityMin", { key: "sb-council-recons-sim-field", placeholder: "0.78", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-retry-base", title: "Retry backoff base (ms)", description: "Base delay for deferred provider/system runs (exponential backoff)." },
          fieldEl("council.retryBaseMs", { key: "sb-council-retry-base-field", placeholder: "60000", mono: true, size: "small", w: 130 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-retry-max", title: "Retry backoff max (ms)", description: "Maximum delay between automatic retries for a deferred run." },
          fieldEl("council.retryMaxMs", { key: "sb-council-retry-max-field", placeholder: "1800000", mono: true, size: "small", w: 130 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-persist-alert", title: "Persistent alert after attempts", description: "Notify the owner once when a run/revision keeps deferring for this many attempts." },
          fieldEl("council.persistentAlertAfter", { key: "sb-council-persist-alert-field", placeholder: "3", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-circuit-threshold", title: "Circuit failure threshold", description: "Consecutive provider failures before the durable Council circuit opens." },
          fieldEl("council.circuitThreshold", { key: "sb-council-circuit-threshold-field", placeholder: "3", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-circuit-cooldown", title: "Circuit cooldown (ms)", description: "How long the circuit stays open before probing automatically." },
          fieldEl("council.circuitCooldownMs", { key: "sb-council-circuit-cooldown-field", placeholder: "900000", mono: true, size: "small", w: 130 })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-fallback-models", title: "Fallback models", description: "Comma-separated model ids tried when a Council seat/chairs model fails." },
          fieldEl("council.fallbackModels", { key: "sb-council-fallback-models-field", placeholder: "opencode-go/deepseek-v4.1-flash", mono: true, size: "small", w: 320 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-curation-autoactivate",
            title: "Auto-activate synthesis notes",
            description: "Terminal non-sensitive Council runs create active synthesis notes (council_verified, never independent evidence). Off keeps the legacy pending Summary queue.",
          },
          ui.switch({
            key: "sb-council-curation-autoactivate-switch",
            label: "Synthesis notes auto-active",
            checked: !!councilDraft.curationAutoActivate,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.curationAutoActivate = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-owner-polish",
            title: "Owner write polish",
            description: `Editorial-only async polish for non-sensitive owner writes (${fmtNum(cs.polishQueue?.queued || 0)} queued, ${fmtNum(cs.polishQueue?.applied || 0)} applied, ${fmtNum(cs.polishQueue?.suggested || 0)} suggestions). Sensitive writes never auto-polish.`,
          },
          ui.switch({
            key: "sb-council-owner-polish-switch",
            label: "Owner polish enabled",
            checked: !!councilDraft.ownerPolishEnabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.ownerPolishEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-curation-enabled",
            title: "Curated Council notes",
            description: "Create a structured Council decision/synthesis note from substantive Council runs (auto-active by default; never independent evidence).",
          },
          ui.switch({
            key: "sb-council-curation-enabled-switch",
            label: "Curated notes enabled",
            checked: !!councilDraft.curationEnabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.curationEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-curation-shadow",
            title: "Curate shadow runs",
            description: "When off, only non-shadow (auto) runs create curated notes.",
          },
          ui.switch({
            key: "sb-council-curation-shadow-switch",
            label: "Include shadow runs",
            checked: !!councilDraft.curationIncludeShadow,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.curationIncludeShadow = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-curation-min", title: "Curated note minimum confidence", description: "Minimum Chairman confidence (0-1) required before auto-creating a curated Council note." },
          fieldEl("council.curationMin", { key: "sb-council-curation-min-field", placeholder: "0.75", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-revision-enabled",
            title: "Council revision loop",
            description: "Send needs_changes drafts back to the original session via one-shot /btw generate, then auto re-review the revised draft.",
          },
          ui.switch({
            key: "sb-council-revision-enabled-switch",
            label: "Revision loop enabled",
            checked: !!councilDraft.revisionEnabled,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.revisionEnabled = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-revision-shadow",
            title: "Auto send-back in shadow mode",
            description: "When off, shadow-mode needs_changes runs record the recommendation and wait for a manual Send back for revision action.",
          },
          ui.switch({
            key: "sb-council-revision-shadow-switch",
            label: "Auto send in shadow",
            checked: !!councilDraft.revisionAutoShadow,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.revisionAutoShadow = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
        ui.settingsRow(
          { id: "sb-settings-council-revision-rounds", title: "Maximum revision rounds", description: "Maximum applied revision cycles per target (1-10); unresolved drafts are auto-rejected (restorable) instead of returning to the owner queue." },
          fieldEl("council.revisionMaxRounds", { key: "sb-council-revision-rounds-field", placeholder: "3", mono: true, size: "small", w: 110 })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-council-revision-fresh",
            title: "Automatic fresh revision",
            description: "When the source session is missing/unavailable, automatically use the isolated council-reviser session instead of returning to the owner.",
          },
          ui.switch({
            key: "sb-council-revision-fresh-switch",
            label: "Auto fresh revision",
            checked: councilDraft.revisionAutoFresh !== false,
            disabled: !!busyAction,
            onChange: view.Handler((ev: any) => {
              councilDraft.revisionAutoFresh = ev.checked === true;
              councilDirty = true;
              changed.Fire();
            }),
          })
        ),
      ];
      kids.push(ui.settingsList({ key: "sb-settings-council-list", title: "Council" }, councilRows));
      kids.push(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({
            key: "sb-council-save",
            text: "Save council",
            icon: "check",
            variant: "primary",
            size: "small",
            disabled: !!busyAction || !live,
            loading: busyAction === "Saving Council settings",
            onPress: view.Handler(() => saveCouncilSettings()),
          }),
          ui.button({
            key: "sb-council-reset",
            text: "Reset",
            icon: "reset",
            variant: "ghost",
            size: "small",
            disabled: !!busyAction,
            onPress: view.Handler(() => resetCouncilForm()),
          }),
          councilDirty ? badgeEl("unsaved changes", "warning") : null,
          badgeEl(`${fmtNum(cs.recent.autoApproved + cs.recent.autoRejected)} auto / ${fmtNum(cs.recent.escalated)} escalated`, "subtle"),
          cs.circuitOpen ? badgeEl("circuit open", "danger") : null,
        ].filter(Boolean))
      );
      kids.push(
        ui.text(
          "Stored in brain.json via council.config. Shadow mode never changes candidate status. Auto mode approves/rejects/revises/certifies memory, handoffs, wiki pages and ontology drafts autonomously; privacy default is off (all scopes/sensitivity eligible unless owner-routing rules or auto policy exclusions route a candidate to the owner). Provider/cost/circuit issues defer and retry automatically. Owner-verified and council-verified are distinct trust tags.",
          { size: 11, color: "text-weaker", w: "full", maxLines: 5 }
        )
      );
      const oe = ensure("ontology.schedule.status", () => rpcData("ontology.schedule.status", {}));
      if (oe.data) {
        const oc = isObj(oe.data.config) ? oe.data.config : {};
        kids.push(
          ui.settingsList({ key: "sb-settings-ontology-schedule-list", title: "Ontology schedule" }, [
            ui.settingsRow(
              {
                id: "sb-settings-ontology-schedule",
                title: "Scheduled ontology compile",
                description: `${oc.scheduledEnabled === false ? "disabled" : "enabled"} · every ${fmtNum(Number(oc.scheduleIntervalHours) || 24)}h · schema-change ${oc.scheduleOnSchemaChange === false ? "off" : "on"} · model ${String(oc.compileModel || "opencode-go/deepseek-v4.1-flash#max")}. Skips unchanged schemas; drafts feed Council auto-certification.`,
              },
              ui.button({
                key: "sb-settings-ontology-schedule-run",
                text: "Run now",
                icon: "bolt",
                variant: "outline",
                size: "small",
                disabled: !!busyAction || !live,
                onPress: view.Handler(async () => {
                  await runAction("Running ontology schedule", async () => {
                    const r = await rpc("ontology.schedule.run", {}, { timeout: 300 });
                    assertOk(r);
                    const j = isObj(r.json) ? r.json : {};
                    invalidatePrefix("ontology.");
                    invalidatePrefix("council.");
                    changed.Fire();
                    setNotice(`Ontology schedule: ${Number(j.compiled) || 0} compiled, ${Number(j.skipped) || 0} skipped, ${Number(j.errors) || 0} error(s)`);
                  });
                }),
              })
            ),
          ])
        );
      }
    } else if (ce.error) {
      kids.push(
        ui.settingsList({ key: "sb-settings-council-error", title: "Council" }, [
          ui.settingsRow(
            { id: "sb-settings-council-error-row", title: "Could not load Council settings", description: ce.error },
            ui.button({
              key: "sb-settings-council-retry",
              text: "Retry",
              icon: "refresh",
              size: "small",
              variant: "outline",
              onPress: view.Handler(() => retryKeys(["council.status"])),
            })
          ),
        ])
      );
    } else {
      kids.push(
        ui.settingsList({ key: "sb-settings-council-loading", title: "Council" }, [
          ui.settingsRow(
            { id: "sb-settings-council-loading-row", title: "Loading Council settings...", description: "Reading council.status from the Second Brain server." },
            ui.loader({ size: 16 })
          ),
        ])
      );
    }

    const pending = badge.pending;
    kids.push(
      ui.settingsList({ key: "sb-settings-workspace-list", title: "Workspace" }, [
        ui.settingsRow(
          {
            id: "sb-settings-open-panel",
            title: "Second Brain panel",
            description: "Open the native workspace (Overview, Memory, Review, Pages, Sources, Episodes, Graph, Sessions, Dreams, Audit, Grants, Notifications) beside the current session.",
          },
          ui.button({
            key: "sb-settings-open-panel-btn",
            text: "Open panel",
            icon: "window-analytics",
            variant: "outline",
            size: "small",
            onPress: view.Handler(() => openWorkspaceFromSettings()),
          })
        ),
        ui.settingsRow(
          {
            id: "sb-settings-pending-review",
            title: "Pending review",
            description:
              pending > 0
                ? `${plural(pending, "pending item")} waiting for owner approval.`
                : "No pending memory candidates or handoff proposals.",
          },
          pending > 0
            ? ui.button({
                key: "sb-settings-review-btn",
                text: `Review (${fmtNum(pending)})`,
                icon: "review",
                variant: "outline",
                size: "small",
                onPress: view.Handler(() => {
                  goTab("review");
                  openWorkspaceFromSettings();
                }),
              })
            : badgeEl("clear", "success")
        ),
      ])
    );

    return ui.col({ key: "sb-settings-page", w: "full", gap: 14 }, kids);
  }

  // -------------------------------------------------------------------------
  // Panel shell: header, banners, navigation rail / narrow chips, content
  // -------------------------------------------------------------------------

  function navCount(tabId: string): number {
    if (tabId === "review") return badge.pending;
    if (tabId === "council") return badge.councilPending;
    if (tabId === "ontology") return badge.ontologyPending;
    if (tabId === "notifications") return badge.unread;
    return 0;
  }

  function renderPanelHeader(view: any, L: any, live: boolean): any {
    const narrowHeader = L.width < 560;
    const kids: any[] = [
      ui.icon("brain", { key: "hdr-icon", size: 16, color: "icon-strong" }),
      ui.text("Second Brain", { key: "hdr-title", size: 14, weight: "semibold", color: "text-strong", noWrap: true, truncate: true }),
    ];
    if (!narrowHeader) {
      if (badge.unread > 0) kids.push(ui.badge({ key: "hdr-unread", text: `${fmtNum(badge.unread)} unread`, variant: "accent", icon: "notifications" }));
      if (badge.pending > 0) kids.push(ui.badge({ key: "hdr-pending", text: `${fmtNum(badge.pending)} pending`, variant: "warning", icon: "review" }));
      if (badge.councilPending > 0) kids.push(ui.badge({ key: "hdr-council-pending", text: `${fmtNum(badge.councilPending)} council notes`, variant: "accent", icon: "shield" }));
      if (badge.ontologyPending > 0) kids.push(ui.badge({ key: "hdr-ontology-pending", text: `${fmtNum(badge.ontologyPending)} ontology drafts`, variant: "accent", icon: "cube" }));
    }
    kids.push(ui.spacer());
    if (busyAction) {
      const busyKids: any[] = [ui.loader({ key: "hdr-busy-loader", size: 12 })];
      if (!narrowHeader) busyKids.push(ui.text(truncateText(busyAction, 22), { size: 11, color: "text-weaker", noWrap: true }));
      kids.push(ui.row({ key: "hdr-busy", gap: 5, align: "center" }, busyKids));
    }
    const liveKids: any[] = [dotEl(live ? "status-success" : "status-danger", 7)];
    if (!narrowHeader) liveKids.push(ui.text(live ? "Live" : "Offline", { size: 11, color: live ? "text-weaker" : "status-danger-strong", noWrap: true }));
    kids.push(ui.row({ key: "hdr-live", gap: 5, align: "center", help: live ? "Connected to the OpenCode server" : "Server offline — showing cached data" }, liveKids));
    kids.push(
      ui.iconButton({
        key: "hdr-refresh",
        icon: "refresh",
        label: "Refresh Second Brain",
        help: "Refresh data and unread counts",
        size: "small",
        variant: "ghost",
        disabled: !!busyAction,
        onPress: view.Handler(() => refreshAll()),
      }),
      ui.iconButton({
        key: "hdr-settings",
        icon: "settings-gear",
        label: "Dream settings",
        help: "Dream settings",
        size: "small",
        variant: "ghost",
        onPress: view.Handler(() => goTab("dreams")),
      })
    );
    return ui.row({ key: "sb-header", w: "full", h: 46, px: 12, gap: 8, align: "center", fill: "bg-base", shrink: false }, kids);
  }

  function renderRail(view: any, activeTab: string): any {
    const rows: any[] = [];
    for (const t of TABS) {
      const active = t.id === activeTab;
      const count = navCount(t.id);
      const kids: any[] = [
        ui.icon(t.icon, { size: 16, color: active ? "icon-strong" : "icon-weak" }),
        ui.text(t.label, { size: 13, weight: active ? "medium" : "regular", color: active ? "text-strong" : "text-base", grow: 1, truncate: true }),
      ];
      if (count > 0) {
        kids.push(ui.badge({ key: "nav-count-" + t.id, text: fmtNum(count), variant: t.id === "review" ? "warning" : "accent" }));
      }
      rows.push(
        ui.row(
          {
            key: "rail-" + t.id,
            w: "full",
            h: 30,
            px: 8,
            gap: 8,
            align: "center",
            radius: 6,
            fill: active ? "surface-selected" : undefined,
            hover: active ? undefined : "surface-hover",
            press: "surface-press",
            focusable: true,
            role: "button",
            label: count > 0 ? `${t.label}, ${fmtNum(count)} waiting` : t.label,
            onPress: view.Handler(() => goTab(t.id)),
          },
          kids
        )
      );
    }
    if (updateState.currentVersion) {
      rows.push(ui.box({ key: "rail-grow", w: "full", grow: 1, minH: 0, shrink: false }));
      rows.push(ui.divider({ key: "rail-divider" }));
      rows.push(
        ui.row(
          {
            key: "rail-version",
            w: "full",
            px: 8,
            py: 4,
            gap: 6,
            align: "center",
            radius: 6,
            label: `2nd Brain v${updateState.currentVersion}`,
            help: `Second Brain v${updateState.currentVersion} is running`,
          },
          [
            ui.icon("brain", { key: "rail-version-icon", size: 14, color: "icon-weak" }),
            ui.text(`2nd Brain v${updateState.currentVersion}`, {
              key: "rail-version-label",
              size: 11,
              color: "text-weak",
              grow: 1,
              truncate: true,
            }),
          ]
        )
      );
    }
    return ui.col({ key: "sb-rail", w: 164, shrink: false, h: "full", fill: "bg-weak", px: 8, py: 10, gap: 2 }, rows);
  }

  function renderNarrowNav(view: any, activeTab: string): any {
    const chips: any[] = [];
    for (const t of TABS) {
      const active = t.id === activeTab;
      const count = navCount(t.id);
      const kids: any[] = [
        ui.icon(t.icon, { size: 12, color: active ? "icon-strong" : "icon-weak" }),
        ui.text(t.label, { size: 12, weight: active ? "medium" : "regular", color: active ? "text-strong" : "text-base", noWrap: true }),
      ];
      if (count > 0) kids.push(ui.badge({ key: "chip-count-" + t.id, text: fmtNum(count), variant: t.id === "review" ? "warning" : "accent" }));
      chips.push(
        ui.row(
          {
            key: "chip-" + t.id,
            h: 26,
            px: 8,
            gap: 5,
            align: "center",
            radius: 13,
            fill: active ? "surface-selected" : "surface-1",
            border: "border-weak",
            hover: "surface-hover",
            press: "surface-press",
            focusable: true,
            role: "button",
            label: count > 0 ? `${t.label}, ${fmtNum(count)} waiting` : t.label,
            onPress: view.Handler(() => goTab(t.id)),
          },
          kids
        )
      );
    }
    return ui.col({ key: "sb-narrow-nav", w: "full", px: 10, py: 8, gap: 6, shrink: false }, [
      ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, chips),
      ui.divider(),
      ...(updateState.currentVersion
        ? [
            ui.row(
              { key: "sb-narrow-version", w: "full", px: 2, gap: 6, align: "center", help: `Second Brain v${updateState.currentVersion} is running` },
              [
                ui.icon("brain", { key: "sb-narrow-version-icon", size: 14, color: "icon-weak" }),
                ui.text(`2nd Brain v${updateState.currentVersion}`, { key: "sb-narrow-version-label", size: 11, color: "text-weak" }),
              ]
            ),
          ]
        : []),
    ]);
  }

  // -------------------------------------------------------------------------
  // Ontology view (sources, glossary, drafts, catalog, test queries, history)
  // -------------------------------------------------------------------------

  function loadOntologyOverview(): Promise<any> {
    return rpcData("ontology.overview", {});
  }

  function loadOntologyTermsData(): Promise<any> {
    return rpcData("ontology.terms.list", { limit: 300 }).then((r: any) => ({ terms: Array.isArray(r && r.terms) ? r.terms : [], total: Number(r && r.total) || 0 }));
  }

  function loadOntologyEntitiesData(): Promise<any> {
    return rpcData("ontology.entities.list", { limit: 500 }).then((r: any) => ({ entities: Array.isArray(r && r.entities) ? r.entities : [], total: Number(r && r.total) || 0 }));
  }

  function loadOntologyJoinsData(): Promise<any> {
    return rpcData("ontology.joins.list", { limit: 500 }).then((r: any) => ({ joins: Array.isArray(r && r.joins) ? r.joins : [], total: Number(r && r.total) || 0 }));
  }

  function loadOntologySqlData(): Promise<any> {
    return rpcData("ontology.sqlAttributes.list", {}).then((r: any) => ({ attributes: Array.isArray(r && r.attributes) ? r.attributes : [] }));
  }

  function loadOntologyDraftsData(): Promise<any> {
    return Promise.all([
      rpcData("ontology.terms.list", { status: "pending_review", limit: 300 }, { timeout: 20 }),
      rpcData("ontology.joins.list", { status: "pending_review", limit: 300 }, { timeout: 20 }),
      rpcData("ontology.sqlAttributes.list", { status: "pending_review" }, { timeout: 20 }),
    ]).then((parts: any[]) => ({
      terms: Array.isArray(parts[0] && parts[0].terms) ? parts[0].terms : [],
      joins: Array.isArray(parts[1] && parts[1].joins) ? parts[1].joins : [],
      attributes: Array.isArray(parts[2] && parts[2].attributes) ? parts[2].attributes : [],
    }));
  }

  function loadOntologyHistoryData(): Promise<any> {
    return rpcData("ontology.history.list", { limit: 60 }).then((r: any) => ({ queries: Array.isArray(r && r.queries) ? r.queries : [], total: Number(r && r.total) || 0 }));
  }

  function loadOntologyTermDetail(id: string): Promise<any> {
    return rpcData("ontology.term.get", { id }).then((r: any) => (r && r.term ? r.term : r));
  }

  function loadOntologyEntityDetail(id: string): Promise<any> {
    return rpcData("ontology.entity.get", { id }).then((r: any) => (r && r.entity ? r.entity : r));
  }

  function ontologySourceRows(): any[] {
    const e = cache["ontology.overview"];
    const ov = e && e.data ? e.data : null;
    return ov && Array.isArray(ov.sources) ? ov.sources : [];
  }

  function ontologyActiveSource(): string {
    const sources = ontologySourceRows();
    if (ontologySource && sources.some((s: any) => s && s.slug === ontologySource)) return ontologySource;
    return ontologySource || "";
  }

  function ontologyAfterChange(noticeText?: string): void {
    invalidatePrefix("ontology.");
    task.spawn(() => refreshBadge(true));
    changed.Fire();
    if (noticeText) setNotice(noticeText);
  }

  function ontologySelectTerm(id: string): void {
    ontologySelectedTermId = String(id || "");
    ontologySqlOpen = false;
    changed.Fire();
  }

  function ontologySelectEntity(id: string): void {
    ontologySelectedEntityId = String(id || "");
    changed.Fire();
  }

  function ontologyOpenNewTerm(): void {
    const active = ontologyActiveSource();
    const sources = ontologySourceRows();
    ontologyEditOpen = true;
    ontologyEditId = "";
    ontologyEditSource = active || (sources[0] && sources[0].slug) || "";
    ontologyEditKind = "entity";
    ontologyEditScope = defaultScope();
    ontologyEditSens = 2;
    setEditorText("onto.edit.name", "");
    setEditorText("onto.edit.slug", "");
    setEditorText("onto.edit.definition", "");
    setEditorText("onto.edit.aliases", "");
    setEditorText("onto.edit.columns", "");
    changed.Fire();
  }

  async function ontologyOpenEditTerm(id: string): Promise<void> {
    try {
      const raw: any = await rpcData("ontology.term.get", { id }, { timeout: 20 });
      const t = raw && raw.term ? raw.term : raw;
      ontologyEditOpen = true;
      ontologyEditId = t.id || id;
      ontologyEditSource = t.sourceSlug || "";
      ontologyEditKind = t.kind || "entity";
      ontologyEditScope = t.scopeSlug || defaultScope();
      ontologyEditSens = clampInt(t.sensitivity, 1, 4, 2);
      setEditorText("onto.edit.name", t.name || "");
      setEditorText("onto.edit.slug", t.slug || "");
      setEditorText("onto.edit.definition", t.definition || "");
      setEditorText("onto.edit.aliases", Array.isArray(t.aliases) ? t.aliases.join(", ") : "");
      setEditorText(
        "onto.edit.columns",
        (Array.isArray(t.columns) ? t.columns : []).map((c: any) => `${c.entity}.${c.column}:${c.role || "attribute"}`).join("\n")
      );
      ontologySelectedTermId = t.id || id;
      ontologySub = "glossary";
      changed.Fire();
    } catch (err) {
      setError(errText(err));
    }
  }

  async function ontologySaveTermFlow(): Promise<void> {
    const name = editorText("onto.edit.name").trim();
    if (!name) {
      setError("Term name is required.");
      return;
    }
    const rawCols = editorText("onto.edit.columns").split(/[\n,]+/).map((s: string) => s.trim()).filter(Boolean);
    const columns = rawCols.map((spec: string) => {
      const bits = spec.split(":");
      return { column: String(bits[0] || "").trim(), role: String(bits[1] || "attribute").trim() };
    }).filter((c: any) => c.column);
    const payload: any = {
      name,
      kind: ontologyEditKind,
      definition: editorText("onto.edit.definition"),
      aliases: parseAliasesText(editorText("onto.edit.aliases")),
      scope: ontologyEditScope,
      sensitivity: ontologyEditSens,
      columns,
    };
    if (ontologyEditId) payload.id = ontologyEditId;
    const slug = editorText("onto.edit.slug").trim();
    if (slug) payload.slug = slug;
    if (!ontologyEditId && ontologyEditSource) payload.source = ontologyEditSource;
    const editId = ontologyEditId;
    await runAction("Saving ontology term", async () => {
      const res = await rpc("ontology.term.save", payload, { timeout: 90 });
      assertOk(res);
      const saved = res.json && res.json.term ? res.json.term : res.json;
      ontologyEditOpen = false;
      ontologySelectedTermId = saved && saved.id ? saved.id : editId;
      ontologyAfterChange("Saved ontology term");
    });
  }

  async function ontologyReviewTermFlow(id: string, action: string): Promise<void> {
    const label = action === "certify" ? "Certifying term" : action === "reject" ? "Rejecting term" : "Deprecating term";
    await runAction(label, async () => {
      const res = await rpc("ontology.term." + action, { id }, { timeout: 90 });
      assertOk(res);
      ontologyAfterChange("Term " + action + "d");
    });
  }

  function ontologyOpenSqlForm(termId: string, attribute?: any): void {
    ontologySqlOpen = true;
    ontologySqlTermId = termId;
    setEditorText("onto.sql.name", attribute ? attribute.name || "" : "");
    setEditorText("onto.sql.slug", attribute ? attribute.slug || "" : "");
    setEditorText("onto.sql.description", attribute ? attribute.description || "" : "");
    setEditorText("onto.sql.expression", attribute ? attribute.sqlExpression || "" : "");
    setEditorText("onto.sql.returnType", attribute ? attribute.returnType || "" : "");
    changed.Fire();
  }

  async function ontologySaveSqlFlow(): Promise<void> {
    const name = editorText("onto.sql.name").trim();
    const expression = editorText("onto.sql.expression").trim();
    if (!name || !expression) {
      setError("Calculation name and SQL expression are required.");
      return;
    }
    await runAction("Saving SQL calculation", async () => {
      const res = await rpc(
        "ontology.sqlAttribute.save",
        {
          termId: ontologySqlTermId,
          name,
          slug: editorText("onto.sql.slug").trim() || undefined,
          description: editorText("onto.sql.description"),
          sqlExpression: expression,
          returnType: editorText("onto.sql.returnType"),
        },
        { timeout: 60 }
      );
      assertOk(res);
      ontologySqlOpen = false;
      ontologyAfterChange("Saved SQL calculation (pending certification)");
    });
  }

  async function ontologyReviewSqlFlow(id: string, action: string): Promise<void> {
    await runAction(action.charAt(0).toUpperCase() + action.slice(1) + " SQL calculation", async () => {
      const res = await rpc("ontology.sqlAttribute." + action, { id }, { timeout: 60 });
      assertOk(res);
      ontologyAfterChange("SQL calculation " + action + "d");
    });
  }

  async function ontologyReviewJoinFlow(id: string, action: string): Promise<void> {
    await runAction(action.charAt(0).toUpperCase() + action.slice(1) + " join", async () => {
      const res = await rpc("ontology.join." + action, { id }, { timeout: 60 });
      assertOk(res);
      ontologyAfterChange("Join " + action + "d");
    });
  }

  async function ontologyAddLinkFlow(): Promise<void> {
    const targetId = editorText("onto.link.target").trim();
    if (!ontologySelectedTermId || !targetId) {
      setError("A term and target memory id are required.");
      return;
    }
    await runAction("Linking ontology term to memory", async () => {
      const res = await rpc(
        "ontology.link.add",
        {
          ontologyKind: "term",
          ontologyId: ontologySelectedTermId,
          targetKind: ontologyLinkKind,
          targetId,
          relation: ontologyLinkRelation,
          note: editorText("onto.link.note"),
        },
        { timeout: 30 }
      );
      assertOk(res);
      setEditorText("onto.link.target", "");
      setEditorText("onto.link.note", "");
      ontologyAfterChange("Linked ontology term to memory");
    });
  }

  async function ontologyRemoveLinkFlow(id: string): Promise<void> {
    await runAction("Removing ontology link", async () => {
      const res = await rpc("ontology.link.remove", { id }, { timeout: 30 });
      assertOk(res);
      ontologyAfterChange("Removed ontology link");
    });
  }

  async function ontologyTestSourceFlow(slug: string): Promise<void> {
    await runAction("Testing source connection", async () => {
      const res = await rpc("ontology.source.test", { slug }, { timeout: 20 });
      assertOk(res);
      const j = typeof res.json === "object" && res.json ? res.json : {};
      if (!j.ok) throw new Error(String(j.error || "Connection failed"));
      setNotice(`Connected to ${j.database} as ${j.user} (read-only=${j.readOnlyConfirmed ? "yes" : "no"}, ${j.accessibleEntities} tables, ${j.latencyMs}ms)`);
    });
  }

  async function ontologyIntrospectFlow(slug: string): Promise<void> {
    await runAction("Introspecting source schema", async () => {
      const res = await rpc("ontology.introspect", { slug }, { timeout: 180 });
      assertOk(res);
      const j = res.json || {};
      ontologyAfterChange(`Introspected ${slug}: ${j.entities} entities, ${j.columns} columns, ${j.declaredJoins} declared joins`);
    });
  }

  async function ontologyProfileFlow(slug: string): Promise<void> {
    await runAction("Profiling source tables", async () => {
      const res = await rpc("ontology.profile", { slug }, { timeout: 240 });
      assertOk(res);
      const j = res.json || {};
      ontologyAfterChange(`Profiled ${slug}: ${j.tablesProfiled} tables, ${j.columnsProfiled} columns`);
    });
  }

  async function ontologyCompileFlow(slug: string): Promise<void> {
    await runAction("Compiling ontology drafts", async () => {
      const res = await rpc("ontology.compile.start", { slug }, { timeout: 330 });
      assertOk(res);
      ontologyLastCompile = res.json || {};
      ontologySub = "drafts";
      ontologyAfterChange("Ontology compile finished. Drafts await certification.");
    });
  }

  async function ontologyRunQueryFlow(): Promise<void> {
    const sqlText = editorText("onto.query.sql").trim();
    const terms = editorText("onto.query.terms").split(/[,\s]+/).map((s: string) => s.trim()).filter(Boolean);
    const source = ontologyActiveSource() || (ontologySourceRows()[0] && ontologySourceRows()[0].slug) || "";
    if (!source || !sqlText) {
      setError("Source and SQL are required.");
      return;
    }
    if (!terms.length) {
      setError("At least one certified grounding term is required.");
      return;
    }
    await runAction("Running ontology query", async () => {
      const res = await rpc("ontology.query", { source, sql: sqlText, terms, maxRows: 50 }, { timeout: 30 });
      if (!res || !res.ok) {
        ontologyQueryResult = null;
        ontologyQueryError = okError(res);
        invalidatePrefix("ontology.history");
        changed.Fire();
        throw new Error(ontologyQueryError);
      }
      ontologyQueryError = "";
      ontologyQueryResult = res.json || null;
      invalidatePrefix("ontology.history");
      changed.Fire();
      setNotice("Ontology query completed");
    });
  }

  function ontologyAddTermChip(slug: string): void {
    const current = editorText("onto.query.terms").split(/[,\s]+/).map((s: string) => s.trim()).filter(Boolean);
    if (current.indexOf(slug) < 0) current.push(slug);
    setEditorText("onto.query.terms", current.join(", "));
    changed.Fire();
  }

  function renderOntologyEditCard(view: any): any {
    const sources = ontologySourceRows();
    const sourceOptions = sources.map((s: any) => ({ value: String(s.slug), label: String(s.slug) }));
    const kids: any[] = [
      sectionHeader(ontologyEditId ? "Edit ontology term" : "New ontology term", [
        ui.text(ontologyEditId ? `id ${idShort(ontologyEditId)}` : "Saved as pending_review until certified", { size: 11, color: "text-weaker" }),
      ]),
      ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [
        fieldEl("onto.edit.name", { key: "onto-edit-name", placeholder: "Term name (required)", grow: 1, minW: 180, size: "small" }),
        fieldEl("onto.edit.slug", { key: "onto-edit-slug", placeholder: "slug (optional, derived from name)", w: 190, size: "small" }),
        ...(!ontologyEditId
          ? [
              ui.select({
                key: "onto-edit-source",
                value: ontologyEditSource,
                options: sourceOptions,
                w: 140,
                onChange: view.Handler((ev: any) => {
                  ontologyEditSource = ev.value || "";
                  changed.Fire();
                }),
              }),
            ]
          : []),
        ui.select({
          key: "onto-edit-kind",
          value: ontologyEditKind,
          options: ["entity", "dimension", "measure", "metric", "filter", "segment"].map((k) => ({ value: k, label: k })),
          w: 120,
          onChange: view.Handler((ev: any) => {
            ontologyEditKind = ev.value || "entity";
            changed.Fire();
          }),
        }),
      ]),
      ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [
        fieldEl("onto.edit.aliases", { key: "onto-edit-aliases", placeholder: "Aliases (comma-separated)", grow: 1, minW: 160, size: "small" }),
        ui.select({
          key: "onto-edit-scope",
          value: ontologyEditScope,
          options: scopeSelectOptions(),
          w: 116,
          onChange: view.Handler((ev: any) => {
            ontologyEditScope = ev.value || defaultScope();
            changed.Fire();
          }),
        }),
        ui.select({
          key: "onto-edit-sens",
          value: String(ontologyEditSens),
          options: [1, 2, 3, 4].map((n) => ({ value: String(n), label: `sens ${n}` })),
          w: 96,
          onChange: view.Handler((ev: any) => {
            ontologyEditSens = clampInt(ev.value, 1, 4, 2);
            changed.Fire();
          }),
        }),
      ]),
      fieldEl("onto.edit.definition", { key: "onto-edit-def", placeholder: "Business definition (what it means and how it is used)", multiline: true, minH: 64, w: "full" }),
      fieldEl("onto.edit.columns", {
        key: "onto-edit-cols",
        placeholder: "Certified column mappings, one per line: schema.table.column:role (role = key|dimension|measure|attribute|time)",
        multiline: true,
        minH: 80,
        w: "full",
      }),
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.button({ text: "Save term", icon: "check", variant: "primary", size: "small", disabled: !!busyAction, loading: busyAction === "Saving ontology term", onPress: view.Handler(() => ontologySaveTermFlow()) }),
        ui.button({ text: "Cancel", variant: "ghost", size: "small", onPress: view.Handler(() => { ontologyEditOpen = false; changed.Fire(); }) }),
        ui.text("Editing a certified term moves it back to pending_review until recertified.", { size: 11, color: "text-weaker", grow: 1 }),
      ]),
    ];
    return card(kids, { gap: 8 });
  }

  function renderOntologyTermDetail(view: any, termId: string): any {
    const e = ensure("ontology.term:" + termId, () => loadOntologyTermDetail(termId));
    if (!e.data && e.error) return card([ui.text("Couldn't load term: " + e.error, { size: 12, color: "status-danger-strong" })]);
    if (!e.data) return card([inlineLoading("Loading term…")]);
    const t = e.data;
    const kids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(t.name || t.slug, { size: 15, weight: "semibold", color: "text-strong", grow: 1, minW: 140, maxLines: 2 }),
        statusBadge(t.status),
        badgeEl(String(t.kind || "entity"), "subtle"),
        ui.text(`v${t.version} · ${t.sourceSlug} · ${t.scopeSlug} · sens ${t.sensitivity}`, { size: 11, color: "text-weaker" }),
      ]),
      ui.text(`${t.slug} · id ${t.id}`, { size: 11, color: "text-weaker", mono: true, truncate: true }),
    ];
    if (t.definition) kids.push(ui.text(t.definition, { size: 12, color: "text-base", maxLines: 5 }));
    if (Array.isArray(t.aliases) && t.aliases.length) kids.push(ui.text("Aliases: " + t.aliases.join(", "), { size: 11, color: "text-weak" }));
    const termRevBlock = renderTargetRevisionBlock(view, "ontology_term", t.id);
    if (termRevBlock) kids.push(termRevBlock);
    kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
      ui.button({ text: "Edit", icon: "edit", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyOpenEditTerm(t.id)) }),
      t.status !== "certified"
        ? ui.button({ text: "Certify", icon: "check", variant: "primary", size: "small", disabled: !!busyAction, loading: busyAction === "Certifying term", onPress: view.Handler(() => ontologyReviewTermFlow(t.id, "certify")) })
        : null,
      t.status !== "rejected" && t.status !== "deprecated"
        ? ui.button({ text: "Reject", icon: "xmark-small", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewTermFlow(t.id, "reject")) })
        : null,
      t.status !== "deprecated"
        ? ui.button({ text: "Deprecate", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewTermFlow(t.id, "deprecate")) })
        : null,
      ui.button({ text: "Add calculation", icon: "plus", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyOpenSqlForm(t.id)) }),
    ].filter(Boolean)));
    kids.push(sectionHeader("Column mappings", [badgeEl(String((t.columns || []).length), "subtle")]));
    if (!Array.isArray(t.columns) || !t.columns.length) {
      kids.push(ui.text("No column mappings. Edit the term to map certified columns.", { size: 12, color: "text-weaker" }));
    } else {
      for (const c of t.columns) {
        kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(`${c.entity}.${c.column}`, { size: 12, color: "text-strong", mono: true }),
          badgeEl(String(c.role || "attribute"), "neutral"),
          statusBadge(c.status),
          ui.text(`sens ${c.sensitivity}`, { size: 11, color: "text-weaker" }),
          ui.text(c.description || "", { size: 11, color: "text-weak", grow: 1, minW: 120, maxLines: 2 }),
        ]));
      }
    }
    kids.push(sectionHeader("SQL calculations", [badgeEl(String((t.sqlAttributes || []).length), "subtle")]));
    if (!Array.isArray(t.sqlAttributes) || !t.sqlAttributes.length) {
      kids.push(ui.text("No SQL calculations yet. Add one over the term's mapped columns.", { size: 12, color: "text-weaker" }));
    } else {
      for (const a of t.sqlAttributes) {
        kids.push(card([
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.text(a.name || a.slug, { size: 12, weight: "medium", color: "text-strong", grow: 1 }),
            statusBadge(a.status),
            ui.text(`v${a.version}`, { size: 11, color: "text-weaker" }),
          ]),
          ui.text(a.sqlExpression || "", { size: 12, color: "text-base", mono: true }),
          a.description ? ui.text(a.description, { size: 11, color: "text-weak", maxLines: 2 }) : null,
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            a.status !== "certified"
              ? ui.button({ text: "Certify", icon: "check", size: "small", variant: "outline", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewSqlFlow(a.id, "certify")) })
              : null,
            a.status !== "rejected" && a.status !== "deprecated"
              ? ui.button({ text: "Reject", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewSqlFlow(a.id, "reject")) })
              : null,
            a.status !== "deprecated"
              ? ui.button({ text: "Deprecate", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewSqlFlow(a.id, "deprecate")) })
              : null,
          ].filter(Boolean)),
        ], { gap: 4, pad: 8 }));
      }
    }
    if (ontologySqlOpen && ontologySqlTermId === t.id) {
      kids.push(card([
        sectionHeader("New SQL calculation", [ui.text("Postgres SELECT expression over this term's mapped columns", { size: 11, color: "text-weaker" })]),
        ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [
          fieldEl("onto.sql.name", { key: "onto-sql-name", placeholder: "Name (e.g. Total Trade Notional)", grow: 1, minW: 180, size: "small" }),
          fieldEl("onto.sql.slug", { key: "onto-sql-slug", placeholder: "slug (optional)", w: 180, size: "small" }),
          fieldEl("onto.sql.returnType", { key: "onto-sql-rt", placeholder: "return type", w: 120, size: "small" }),
        ]),
        fieldEl("onto.sql.expression", { key: "onto-sql-expr", placeholder: "SQL expression (no FROM or semicolon), e.g. sum(size * price)", multiline: true, minH: 56, w: "full" }),
        fieldEl("onto.sql.description", { key: "onto-sql-desc", placeholder: "Description (optional)", size: "small", w: "full" }),
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          ui.button({ text: "Save calculation", icon: "check", variant: "primary", size: "small", disabled: !!busyAction, loading: busyAction === "Saving SQL calculation", onPress: view.Handler(() => ontologySaveSqlFlow()) }),
          ui.button({ text: "Cancel", size: "small", variant: "ghost", onPress: view.Handler(() => { ontologySqlOpen = false; changed.Fire(); }) }),
          ui.text("Saved as pending_review until certified. Use (sum(...))::numeric with round(...) for double precision values.", { size: 11, color: "text-weaker", grow: 1 }),
        ]),
      ], { gap: 6, pad: 10 }));
    }
    kids.push(sectionHeader("Joins available to this term", [badgeEl(String((t.joins || []).length), "subtle")]));
    if (!Array.isArray(t.joins) || !t.joins.length) {
      kids.push(ui.text("No joins involving this term's entities yet.", { size: 12, color: "text-weaker" }));
    } else {
      for (const j of t.joins) {
        kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(`${j.leftEntity}(${(j.leftColumns || []).join(", ")}) -> ${j.rightEntity}(${(j.rightColumns || []).join(", ")})`, { size: 12, color: "text-base", mono: true, grow: 1, minW: 180 }),
          badgeEl(String(j.joinType || ""), "neutral"),
          statusBadge(j.status),
        ]));
      }
    }
    kids.push(sectionHeader("Linked memory", [badgeEl(String((t.links || []).length), "subtle")]));
    if (!Array.isArray(t.links) || !t.links.length) {
      kids.push(ui.text("No memory links. Link decisions, rationale or pitfalls to this term.", { size: 12, color: "text-weaker" }));
    } else {
      for (const l of t.links) {
        kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(`${l.targetKind}:${idShort(l.targetId)} ${l.title || ""}`, { size: 12, color: "text-base", grow: 1, minW: 140, maxLines: 1 }),
          badgeEl(String(l.relation || "rationale"), "neutral"),
          ui.iconButton({ icon: "trash", label: "Remove link", help: "Remove link", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyRemoveLinkFlow(l.id)) }),
        ]));
      }
    }
    kids.push(ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, [
      ui.select({
        key: "onto-link-kind",
        value: ontologyLinkKind,
        options: [{ value: "item", label: "memory item" }, { value: "page", label: "page" }],
        w: 128,
        onChange: view.Handler((ev: any) => { ontologyLinkKind = ev.value || "item"; changed.Fire(); }),
      }),
      ui.select({
        key: "onto-link-rel",
        value: ontologyLinkRelation,
        options: ["rationale", "decision", "pitfall", "example", "source", "wiki"].map((r) => ({ value: r, label: r })),
        w: 116,
        onChange: view.Handler((ev: any) => { ontologyLinkRelation = ev.value || "rationale"; changed.Fire(); }),
      }),
      fieldEl("onto.link.target", { key: "onto-link-target", placeholder: "item/page UUID", grow: 1, minW: 150, size: "small" }),
      fieldEl("onto.link.note", { key: "onto-link-note", placeholder: "note (optional)", grow: 1, minW: 130, size: "small" }),
      ui.button({ text: "Link memory", icon: "plus", size: "small", variant: "outline", disabled: !!busyAction, onPress: view.Handler(() => ontologyAddLinkFlow()) }),
    ]));
    return card(kids, { gap: 8 });
  }

  function renderOntologyGlossary(view: any, ov: any): any[] {
    const nodes: any[] = [];
    if (ontologyEditOpen) nodes.push(renderOntologyEditCard(view));
    if (ontologySelectedTermId) nodes.push(renderOntologyTermDetail(view, ontologySelectedTermId));
    const termsE = ensure("ontology.terms", loadOntologyTermsData);
    if (!termsE.data && termsE.error) {
      nodes.push(card([ui.text("Couldn't load ontology terms: " + termsE.error, { size: 12, color: "status-danger-strong" })]));
      return nodes;
    }
    if (!termsE.data) {
      nodes.push(card([inlineLoading("Loading ontology terms…")]));
      return nodes;
    }
    const source = ontologyActiveSource();
    const q = editorText("onto.q").trim().toLowerCase();
    const all = (termsE.data.terms || []).filter((t: any) => {
      if (source && t.sourceSlug !== source) return false;
      if (ontologyTermStatus && t.status !== ontologyTermStatus) return false;
      if (q) {
        const hay = `${t.name || ""} ${t.slug || ""} ${t.definition || ""} ${(t.aliases || []).join(" ")}`.toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    const shown = all.slice(0, 150);
    nodes.push(card([
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        fieldEl("onto.q", { key: "onto-q", placeholder: "Search terms…", grow: 1, minW: 160, size: "small" }),
        ui.select({
          key: "onto-status-filter",
          value: ontologyTermStatus,
          options: [
            { value: "", label: "All statuses" },
            { value: "pending_review", label: "pending review" },
            { value: "certified", label: "certified" },
            { value: "rejected", label: "rejected" },
            { value: "deprecated", label: "deprecated" },
          ],
          w: 150,
          onChange: view.Handler((ev: any) => { ontologyTermStatus = ev.value || ""; changed.Fire(); }),
        }),
        ui.text(`${all.length} of ${termsE.data.total || (termsE.data.terms || []).length} term(s)`, { size: 11, color: "text-weaker", grow: 1, minW: 90 }),
        ui.button({ text: "New term", icon: "plus", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyOpenNewTerm()) }),
      ]),
    ], { gap: 6, pad: 8 }));
    if (!shown.length) {
      nodes.push(card([ui.text("No ontology terms match. Compile drafts from a source or create a term manually.", { size: 12, color: "text-weaker" })]));
      return nodes;
    }
    const rows: any[] = [];
    for (const t of shown) {
      rows.push(ui.row({
        key: "onto-term-" + t.id,
        w: "full",
        px: 8,
        py: 6,
        gap: 6,
        align: "center",
        radius: 6,
        fill: ontologySelectedTermId === t.id ? "surface-selected" : undefined,
        hover: "surface-hover",
        press: "surface-press",
        focusable: true,
        role: "button",
        label: "Open ontology term " + (t.name || t.slug),
        onPress: view.Handler(() => ontologySelectTerm(t.id)),
      }, [
        ui.text(t.name || t.slug, { size: 12, weight: "medium", color: "text-strong", grow: 1, minW: 120, truncate: true }),
        badgeEl(String(t.kind || "entity"), "neutral"),
        statusBadge(t.status),
        ui.text(`${t.sourceSlug} · cols ${t.columnCount} · sql ${t.certifiedSqlAttributeCount}/${t.sqlAttributeCount}`, { size: 11, color: "text-weaker", noWrap: true }),
      ]));
    }
    nodes.push(card([sectionHeader("Glossary", [ui.text(shown.length < all.length ? `showing ${shown.length} of ${all.length}` : `${all.length} term(s)`, { size: 11, color: "text-weaker" })]), ...rows], { gap: 4, pad: 8 }));
    return nodes;
  }

  function ontologyDraftTermCard(view: any, t: any): any {
    return card([
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(`${t.name} (${t.slug})`, { size: 13, weight: "medium", color: "text-strong", grow: 1, minW: 140 }),
        badgeEl(String(t.kind || "entity"), "neutral"),
        ui.text(`${t.sourceSlug || ""} - cols ${t.columnCount}`, { size: 11, color: "text-weaker" }),
      ]),
      t.definition ? ui.text(t.definition, { size: 12, color: "text-base", maxLines: 3 }) : null,
      t.definition === "" ? ui.text("(no definition)", { size: 11, color: "text-weaker" }) : null,
      renderTargetRevisionBlock(view, "ontology_term", t.id),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({ text: "Certify", icon: "check", size: "small", variant: "primary", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewTermFlow(t.id, "certify")) }),
        ui.button({ text: "Edit", icon: "edit", size: "small", variant: "outline", disabled: !!busyAction, onPress: view.Handler(() => ontologyOpenEditTerm(t.id)) }),
        ui.button({ text: "Revise & re-review", icon: "edit", size: "small", variant: "outline", disabled: !!busyAction, loading: busyAction === "Queuing fresh revision", onPress: view.Handler(() => freshRevisionFlow("ontology_term", t.id, t.name || t.slug || "term")) }),
        ui.button({ text: "Reject", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewTermFlow(t.id, "reject")) }),
      ]),
    ], { gap: 5, pad: 9 });
  }

  function ontologyDraftJoinCard(view: any, j: any): any {
    return card([
      ui.text(`${j.leftEntity}(${(j.leftColumns || []).join(", ")}) -> ${j.rightEntity}(${(j.rightColumns || []).join(", ")})`, { size: 12, color: "text-strong", mono: true }),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        badgeEl(String(j.joinType || ""), "neutral"),
        badgeEl(String(j.origin || ""), "subtle"),
        ui.text(j.description || "", { size: 11, color: "text-weak", grow: 1, minW: 120 }),
        ui.button({ text: "Certify", icon: "check", size: "small", variant: "primary", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewJoinFlow(j.id, "certify")) }),
        ui.button({ text: "Revise & re-review", icon: "edit", size: "small", variant: "outline", disabled: !!busyAction, loading: busyAction === "Queuing fresh revision", onPress: view.Handler(() => freshRevisionFlow("ontology_join", j.id, `${j.leftEntity || "join"} -> ${j.rightEntity || ""}`)) }),
        ui.button({ text: "Reject", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewJoinFlow(j.id, "reject")) }),
      ]),
      renderTargetRevisionBlock(view, "ontology_join", j.id),
    ], { gap: 4, pad: 9 });
  }

  function ontologyDraftSqlCard(view: any, a: any): any {
    return card([
      ui.text(`${a.name} (${a.slug})`, { size: 12, weight: "medium", color: "text-strong" }),
      ui.text(String(a.sqlExpression || ""), { size: 12, color: "text-base", mono: true }),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(a.description || "", { size: 11, color: "text-weak", grow: 1, minW: 120 }),
        ui.button({ text: "Certify", icon: "check", size: "small", variant: "primary", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewSqlFlow(a.id, "certify")) }),
        ui.button({ text: "Revise & re-review", icon: "edit", size: "small", variant: "outline", disabled: !!busyAction, loading: busyAction === "Queuing fresh revision", onPress: view.Handler(() => freshRevisionFlow("ontology_sql_attribute", a.id, a.name || a.slug || "SQL calculation")) }),
        ui.button({ text: "Reject", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => ontologyReviewSqlFlow(a.id, "reject")) }),
      ]),
      renderTargetRevisionBlock(view, "ontology_sql_attribute", a.id),
    ], { gap: 4, pad: 9 });
  }

  function renderOntologyDrafts(view: any, ov: any): any[] {
    const e = ensure("ontology.drafts", loadOntologyDraftsData);
    if (!e.data && e.error) return [card([ui.text("Couldn't load ontology drafts: " + e.error, { size: 12, color: "status-danger-strong" })])];
    if (!e.data) return [card([inlineLoading("Loading ontology drafts.")])];
    const terms = e.data.terms || [];
    const joins = e.data.joins || [];
    const attrs = e.data.attributes || [];
    const total = terms.length + joins.length + attrs.length;
    const focus = ontologyDraftFocus && ontologyDraftFocus.id ? ontologyDraftFocus : null;
    const focusKind = focus ? String(focus.kind || "") : "";
    const focusId = focus ? String(focus.id) : "";
    let focusTerm: any = null;
    let focusJoin: any = null;
    let focusSql: any = null;
    if (focus) {
      if (focusKind === "ontology_term") focusTerm = terms.find((t: any) => String(t.id) === focusId) || null;
      else if (focusKind === "ontology_join") focusJoin = joins.find((j: any) => String(j.id) === focusId) || null;
      else if (focusKind === "ontology_sql_attribute") focusSql = attrs.find((a: any) => String(a.id) === focusId) || null;
    }
    const focusFound = Boolean(focusTerm || focusJoin || focusSql);
    if (!total && !focus) {
      return [card([ui.text("No ontology drafts waiting for review. Run Compile from a source or save a term manually.", { size: 12, color: "text-weaker" })])];
    }
    const nodes: any[] = [];
    if (focus) {
      const label = String(focus.label || "ontology draft");
      const pinned = focusTerm
        ? ontologyDraftTermCard(view, focusTerm)
        : focusJoin
          ? ontologyDraftJoinCard(view, focusJoin)
          : focusSql
            ? ontologyDraftSqlCard(view, focusSql)
            : null;
      const focusKids: any[] = [
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
          badgeEl("Draft linked to Council summary", "accent"),
          badgeEl(label, "neutral"),
          ui.text(
            focusFound
              ? `Pinned ${label} for certification/review.`
              : `The reviewed ${label} is no longer pending in Ontology > Drafts (it may already be certified, rejected or deprecated).`,
            { size: 11, color: "text-weak", grow: 1 },
          ),
          ui.button({
            text: "Back to drafts",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(() => {
              ontologyDraftFocus = null;
              changed.Fire();
            }),
          }),
        ]),
      ];
      if (pinned) focusKids.push(ui.col({ w: "full", gap: 4, pad: 4, radius: 8, fill: "bg-weak", border: "border-strong" }, [pinned]));
      nodes.push(ui.col({ w: "full", gap: 6 }, focusKids));
    }
    const isFocused = (kind: string, id: any) =>
      Boolean(focus && focusKind === kind && String(id) === focusId && (focusTerm || focusJoin || focusSql));
    const pendingTerms = terms.filter((t: any) => !isFocused("ontology_term", t.id));
    nodes.push(sectionHeader("Pending terms", [badgeEl(String(pendingTerms.length), pendingTerms.length ? "warning" : "subtle")]));
    if (!pendingTerms.length) nodes.push(card([ui.text("No pending terms.", { size: 12, color: "text-weaker" })]));
    else {
      const termGroups = new Map<string, any[]>();
      for (const t of pendingTerms.slice(0, 80)) {
        const key = String(t.sourceSlug || "source");
        if (!termGroups.has(key)) termGroups.set(key, []);
        termGroups.get(key)!.push(t);
      }
      for (const [sourceSlug, groupTerms] of termGroups.entries()) {
        const gkey = `terms:${sourceSlug}`;
        const open = ontologyDraftGroupsOpen[gkey] !== undefined ? !!ontologyDraftGroupsOpen[gkey] : groupTerms.length <= 4;
        nodes.push(
          card([
            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
              badgeEl("Ontology group", "accent"),
              ui.text(`${sourceSlug}: ${groupTerms.length} pending term${groupTerms.length === 1 ? "" : "s"}`, { size: 12, weight: "semibold", color: "text-strong", grow: 1, minW: 140 }),
              ui.button({ text: open ? "Hide" : "Show", icon: open ? "chevron-down" : "chevron-right", variant: "ghost", size: "small", onPress: view.Handler(() => { ontologyDraftGroupsOpen[gkey] = !open; changed.Fire(); }) }),
              ui.button({ text: "Certify all", icon: "check", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("certify", { termIds: groupTerms.map((t: any) => t.id) })) }),
              ui.button({ text: "Reject all", icon: "circle-x", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("reject", { termIds: groupTerms.map((t: any) => t.id) })) }),
            ]),
          ], { gap: 4, pad: 7 })
        );
        if (open) for (const t of groupTerms) nodes.push(ontologyDraftTermCard(view, t));
      }
    }
    const pendingJoins = joins.filter((j: any) => !isFocused("ontology_join", j.id));
    nodes.push(sectionHeader("Pending joins", [badgeEl(String(pendingJoins.length), pendingJoins.length ? "warning" : "subtle")]));
    if (!pendingJoins.length) nodes.push(card([ui.text("No pending joins.", { size: 12, color: "text-weaker" })]));
    else {
      const joinGroups = new Map<string, any[]>();
      for (const j of pendingJoins.slice(0, 80)) {
        const key = String(j.sourceSlug || "source");
        if (!joinGroups.has(key)) joinGroups.set(key, []);
        joinGroups.get(key)!.push(j);
      }
      for (const [sourceSlug, groupJoins] of joinGroups.entries()) {
        const gkey = `joins:${sourceSlug}`;
        const open = ontologyDraftGroupsOpen[gkey] !== undefined ? !!ontologyDraftGroupsOpen[gkey] : groupJoins.length <= 4;
        nodes.push(
          card([
            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
              badgeEl("Ontology group", "accent"),
              ui.text(`${sourceSlug}: ${groupJoins.length} pending join${groupJoins.length === 1 ? "" : "s"}`, { size: 12, weight: "semibold", color: "text-strong", grow: 1, minW: 140 }),
              ui.button({ text: open ? "Hide" : "Show", icon: open ? "chevron-down" : "chevron-right", variant: "ghost", size: "small", onPress: view.Handler(() => { ontologyDraftGroupsOpen[gkey] = !open; changed.Fire(); }) }),
              ui.button({ text: "Certify all", icon: "check", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("certify", { joinIds: groupJoins.map((j: any) => j.id) })) }),
              ui.button({ text: "Reject all", icon: "circle-x", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("reject", { joinIds: groupJoins.map((j: any) => j.id) })) }),
            ]),
          ], { gap: 4, pad: 7 })
        );
        if (open) for (const j of groupJoins) nodes.push(ontologyDraftJoinCard(view, j));
      }
    }
    const pendingSql = attrs.filter((a: any) => !isFocused("ontology_sql_attribute", a.id));
    nodes.push(sectionHeader("Pending SQL calculations", [badgeEl(String(pendingSql.length), pendingSql.length ? "warning" : "subtle")]));
    if (!pendingSql.length) nodes.push(card([ui.text("No pending SQL calculations.", { size: 12, color: "text-weaker" })]));
    else {
      if (pendingSql.length > 1) {
        nodes.push(
          card([
            ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
              badgeEl("Ontology group", "accent"),
              ui.text(`${pendingSql.length} pending SQL calculations`, { size: 12, weight: "semibold", color: "text-strong", grow: 1 }),
              ui.button({ text: "Certify all", icon: "check", variant: "outline", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("certify", { attributeIds: pendingSql.map((a: any) => a.id) })) }),
              ui.button({ text: "Reject all", icon: "circle-x", variant: "ghost", size: "small", disabled: !!busyAction, onPress: view.Handler(() => ontologyBulkFlow("reject", { attributeIds: pendingSql.map((a: any) => a.id) })) }),
            ]),
          ], { gap: 4, pad: 7 })
        );
      }
      for (const a of pendingSql.slice(0, 80)) nodes.push(ontologyDraftSqlCard(view, a));
    }
    return nodes;
  }
  function renderOntologyEntityDetail(view: any, id: string): any {
    const e = ensure("ontology.entity:" + id, () => loadOntologyEntityDetail(id));
    if (!e.data && e.error) return card([ui.text("Couldn't load entity: " + e.error, { size: 12, color: "status-danger-strong" })]);
    if (!e.data) return card([inlineLoading("Loading entity…")]);
    const ent = e.data;
    const kids: any[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(String(ent.qualifiedName || ent.tableName || id), { size: 14, weight: "semibold", color: "text-strong", grow: 1 }),
        badgeEl(String(ent.entityType || "table"), "neutral"),
        statusBadge(ent.status),
        ui.text(`rows ~${fmtNum(ent.rowEstimate || 0)} · ${ent.sourceSlug || ""}`, { size: 11, color: "text-weaker" }),
      ]),
    ];
    if (ent.description) kids.push(ui.text(ent.description, { size: 12, color: "text-base", maxLines: 3 }));
    const cols = Array.isArray(ent.columns) ? ent.columns : [];
    kids.push(sectionHeader("Columns", [badgeEl(String(cols.length), "subtle")]));
    for (const c of cols) {
      const prof = c.profile && typeof c.profile === "object" ? c.profile : null;
      const stats = prof ? `nulls ${prof.nullFraction === null || prof.nullFraction === undefined ? "?" : Math.round(Number(prof.nullFraction) * 100) + "%"} · distinct ${prof.distinctCount ?? "?"}` : "";
      kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(`${c.columnName}`, { size: 12, color: "text-strong", mono: true }),
        ui.text(c.dataType || "", { size: 11, color: "text-weaker", mono: true }),
        c.isPrimaryKey ? badgeEl("PK", "accent") : null,
        c.isForeignKey ? badgeEl("FK", "subtle") : null,
        badgeEl(`sens ${c.sensitivity}`, Number(c.sensitivity) >= 3 ? "warning" : "subtle"),
        ui.text([c.description || "", stats].filter(Boolean).join(" · "), { size: 11, color: "text-weak", grow: 1, minW: 140, maxLines: 2 }),
      ].filter(Boolean)));
    }
    const terms = Array.isArray(ent.terms) ? ent.terms : [];
    kids.push(sectionHeader("Mapped terms", [badgeEl(String(terms.length), "subtle")]));
    if (!terms.length) kids.push(ui.text("No certified terms map this entity yet.", { size: 12, color: "text-weaker" }));
    for (const t of terms) {
      kids.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(`${t.name} (${t.slug})`, { size: 12, color: "text-base", grow: 1 }),
        badgeEl(String(t.kind || ""), "neutral"),
        statusBadge(t.status),
        ui.button({ text: "Open", size: "small", variant: "ghost", onPress: view.Handler(() => { ontologySub = "glossary"; ontologySelectTerm(t.id); }) }),
      ]));
    }
    return card(kids, { gap: 6 });
  }

  function renderOntologyCatalog(view: any, ov: any): any[] {
    const nodes: any[] = [];
    if (ontologySelectedEntityId) nodes.push(renderOntologyEntityDetail(view, ontologySelectedEntityId));
    const e = ensure("ontology.entities", loadOntologyEntitiesData);
    if (!e.data && e.error) return [card([ui.text("Couldn't load catalog entities: " + e.error, { size: 12, color: "status-danger-strong" })])];
    if (!e.data) return [card([inlineLoading("Loading catalog…")])];
    const source = ontologyActiveSource();
    const entities = (e.data.entities || []).filter((x: any) => !source || x.sourceSlug === source);
    if (!entities.length) return [card([ui.text("No catalog entities. Run Introspect on a source.", { size: 12, color: "text-weaker" })])];
    const rows: any[] = [];
    for (const ent of entities.slice(0, 150)) {
      rows.push(ui.row({
        key: "onto-ent-" + ent.id,
        w: "full",
        px: 8,
        py: 5,
        gap: 6,
        align: "center",
        radius: 6,
        fill: ontologySelectedEntityId === ent.id ? "surface-selected" : undefined,
        hover: "surface-hover",
        press: "surface-press",
        focusable: true,
        role: "button",
        label: "Open catalog entity " + ent.qualifiedName,
        onPress: view.Handler(() => ontologySelectEntity(ent.id)),
      }, [
        ui.text(String(ent.qualifiedName || ent.tableName), { size: 12, color: "text-strong", mono: true, grow: 1, minW: 140, truncate: true }),
        badgeEl(String(ent.entityType || "table"), "neutral"),
        statusBadge(ent.status),
        ui.text(`cols ${ent.columnCount ?? 0} · terms ${ent.certifiedTermCount ?? 0}${ent.rowEstimate !== null && ent.rowEstimate !== undefined ? ` · ~${fmtNum(ent.rowEstimate)} rows` : ""}`, { size: 11, color: "text-weaker", noWrap: true }),
      ]));
    }
    nodes.push(card([sectionHeader("Catalog", [ui.text(`${entities.length} entit(ies)`, { size: 11, color: "text-weaker" })]), ...rows], { gap: 4, pad: 8 }));
    return nodes;
  }

  function renderOntologySources(view: any, ov: any): any[] {
    const sources = ontologySourceRows();
    if (!sources.length) return [card([ui.text("No ontology sources configured. Add one with: brain ontology source add <slug> --connection-ref REF --name NAME --schemas public", { size: 12, color: "text-weaker" })])];
    const nodes: any[] = [];
    for (const s of sources) {
      nodes.push(card([
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(`${s.slug} - ${s.name}`, { size: 13, weight: "semibold", color: "text-strong", grow: 1, minW: 140 }),
          statusBadge(s.status),
          badgeEl(s.hasConnection ? "connected" : "no connection", s.hasConnection ? "success" : "warning"),
          ui.text(`scope ${s.scopeSlug} · sens ${s.sensitivity} · schemas ${(s.allowedSchemas || []).join(", ")}`, { size: 11, color: "text-weaker" }),
        ]),
        s.description ? ui.text(s.description, { size: 12, color: "text-weak", maxLines: 2 }) : null,
        ui.text(`${s.entityCount ?? 0} entities · ${s.columnCount ?? 0} columns · ${s.certifiedTermCount ?? 0}/${s.termCount ?? 0} certified terms · ${s.pendingCount ?? 0} pending`, { size: 11, color: "text-weaker" }),
        ui.text(`introspected ${s.lastIntrospectedAt ? fmtRel(s.lastIntrospectedAt) : "never"} · profiled ${s.lastProfiledAt ? fmtRel(s.lastProfiledAt) : "never"} · compiled ${s.lastCompiledAt ? fmtRel(s.lastCompiledAt) : "never"}`, { size: 11, color: "text-weaker" }),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.button({ text: "Test", icon: "check", size: "small", variant: "outline", disabled: !!busyAction, onPress: view.Handler(() => ontologyTestSourceFlow(s.slug)) }),
          ui.button({ text: "Introspect", icon: "refresh", size: "small", variant: "outline", disabled: !!busyAction, loading: busyAction === "Introspecting source schema", onPress: view.Handler(() => ontologyIntrospectFlow(s.slug)) }),
          ui.button({ text: "Profile", icon: "window-analytics", size: "small", variant: "outline", disabled: !!busyAction, loading: busyAction === "Profiling source tables", onPress: view.Handler(() => ontologyProfileFlow(s.slug)) }),
          ui.button({ text: "Compile drafts", icon: "bolt", size: "small", variant: "primary", disabled: !!busyAction || !s.hasConnection, loading: busyAction === "Compiling ontology drafts", onPress: view.Handler(() => ontologyCompileFlow(s.slug)) }),
        ]),
      ], { gap: 5 }));
    }
    return nodes;
  }

  function renderOntologyTest(view: any, ov: any): any[] {
    const sources = ontologySourceRows().filter((s: any) => s && s.status === "active");
    const active = ontologyActiveSource() || (sources[0] && sources[0].slug) || "";
    const nodes: any[] = [];
    const termsE = ensure("ontology.terms", loadOntologyTermsData);
    const certified = (termsE.data && termsE.data.terms ? termsE.data.terms : []).filter((t: any) => t.status === "certified" && (!active || t.sourceSlug === active));
    const chips: any[] = [];
    for (const t of certified.slice(0, 14)) {
      chips.push(ui.button({ key: "onto-chip-" + t.id, text: String(t.slug), size: "small", variant: "ghost", onPress: view.Handler(() => ontologyAddTermChip(String(t.slug))) }));
    }
    nodes.push(card([
      sectionHeader("Test ontology query", [ui.text(`source: ${active || "(none selected)"}`, { size: 11, color: "text-weaker" })]),
      ui.text("Certified terms (click to add):", { size: 11, color: "text-weak" }),
      chips.length ? ui.row({ w: "full", gap: 4, wrap: true, align: "center" }, chips) : ui.text("No certified terms yet for this source.", { size: 11, color: "text-weaker" }),
      fieldEl("onto.query.terms", { key: "onto-q-terms", placeholder: "Grounding terms (comma-separated slugs or ids)", size: "small", w: "full" }),
      fieldEl("onto.query.sql", { key: "onto-q-sql", placeholder: "SELECT ... (read-only; tables/columns limited to grounding terms + certified joins)", multiline: true, minH: 76, w: "full" }),
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
        ui.button({ text: "Run query", icon: "code", variant: "primary", size: "small", disabled: !!busyAction || !active, loading: busyAction === "Running ontology query", onPress: view.Handler(() => ontologyRunQueryFlow()) }),
        ui.text("Queries run through the same guard agents use (read-only, row cap, audit).", { size: 11, color: "text-weaker", grow: 1 }),
      ]),
    ], { gap: 6 }));
    if (ontologyQueryError) nodes.push(card([ui.text("Query error: " + ontologyQueryError, { size: 12, color: "status-danger-strong", maxLines: 4 })]));
    if (ontologyQueryResult) {
      const r = ontologyQueryResult;
      const lines: string[] = [];
      lines.push(`Source: ${r.source || active} · rows ${r.rowCount ?? 0}${r.truncated ? " (truncated)" : ""} · ${r.durationMs ?? "?"}ms`);
      lines.push(`SQL: ${r.sql || ""}`);
      lines.push(`Terms: ${(Array.isArray(r.terms) ? r.terms : []).map((t: any) => `${t.slug}@${t.version}`).join(", ")}`);
      const cols = Array.isArray(r.columns) ? r.columns : [];
      if (cols.length) lines.push(cols.join(" | "));
      const rows = Array.isArray(r.rows) ? r.rows : [];
      for (const row of rows.slice(0, 60)) {
        lines.push(cols.map((c: string) => {
          const v = row ? row[c] : "";
          return v === null || v === undefined ? "NULL" : typeof v === "object" ? JSON.stringify(v) : String(v);
        }).join(" | "));
      }
      if (rows.length > 60) lines.push(`... ${rows.length - 60} more row(s)`);
      const resLineNodes: any[] = lines.slice(0, 45).map((line, idx) => ui.text(line || " ", { key: "onto-res-" + idx, size: 11, color: "text-base", mono: true, maxLines: 1, truncate: true }));
      if (lines.length > 45) resLineNodes.push(ui.text(`... ${lines.length - 45} more line(s)`, { size: 11, color: "text-weaker" }));
      nodes.push(card([sectionHeader("Query result", [badgeEl(r.truncated ? "truncated" : "ok", r.truncated ? "warning" : "success")]), ui.col({ w: "full", gap: 1 }, resLineNodes)], { gap: 4 }));
    }
    const histE = ensure("ontology.history", loadOntologyHistoryData);
    nodes.push(sectionHeader("Recent query history", [badgeEl(String(histE.data ? histE.data.total : 0), "subtle")]));
    if (!histE.data && histE.error) nodes.push(card([ui.text("Couldn't load history: " + histE.error, { size: 12, color: "status-danger-strong" })]));
    else if (!histE.data) nodes.push(card([inlineLoading("Loading query history…")]));
    else if (!histE.data.queries.length) nodes.push(card([ui.text("No ontology queries logged yet.", { size: 12, color: "text-weaker" })]));
    else {
      for (const q of histE.data.queries.slice(0, 30)) {
        nodes.push(ui.row({ w: "full", px: 8, py: 5, gap: 6, align: "center", radius: 6, fill: "surface-1", border: "border-weak", wrap: true }, [
          statusBadge(q.status),
          badgeEl(String(q.sourceSlug || ""), "subtle"),
          ui.text(String(q.agentId || ""), { size: 11, color: "text-weaker", noWrap: true }),
          ui.text(String(q.sql || "").replace(/\s+/g, " "), { size: 11, color: "text-weak", mono: true, grow: 1, minW: 160, maxLines: 1, truncate: true }),
          ui.text(q.rowCount !== null && q.rowCount !== undefined ? `${q.rowCount} row(s)` : "", { size: 11, color: "text-weaker", noWrap: true }),
          ui.text(q.durationMs !== null && q.durationMs !== undefined ? `${q.durationMs}ms` : "", { size: 11, color: "text-weaker", noWrap: true }),
        ]));
      }
    }
    return nodes;
  }

  function renderOntology(view: any, L: any): any {
    const e = ensure("ontology.overview", loadOntologyOverview);
    if (!e.data && e.error) return errorState(view, e.error, ["ontology.overview"], "Couldn't load the ontology");
    if (!e.data) return loadingState("Loading ontology…");
    const ov = e.data;
    const totals = isObj(ov.totals) ? ov.totals : {};
    const sources = ontologySourceRows();
    const active = ontologyActiveSource();
    const kids: any[] = [];
    if (e.error) kids.push(staleBanner(view, e.error, ["ontology.overview"]));
    if (e.loading) kids.push(inlineLoading("Refreshing ontology…"));
    kids.push(statGrid([
      statCard("Sources", sources.length, `${sources.filter((s: any) => s.hasConnection).length} connected`),
      statCard("Certified terms", Number(totals.certified_terms || 0), `${Number(totals.terms || 0)} total · ${Number(totals.pending_terms || 0)} pending`, { color: "text-strong" }),
      statCard("Pending review", Number(ov.pendingReview || 0), `${Number(totals.pending_joins || 0)} joins · ${Number(totals.pending_sql_attributes || 0)} calcs`),
      statCard("Catalog", Number(totals.entities || 0), `${Number(totals.columns || 0)} columns · ${Number(totals.certified_joins || 0)} certified joins`),
    ], L.contentW));
    kids.push(ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
      ui.select({
        key: "onto-source-select",
        value: active,
        options: [{ value: "", label: "All sources" }, ...sources.map((s: any) => ({ value: String(s.slug), label: String(s.slug) }))],
        w: 170,
        onChange: view.Handler((ev: any) => {
          ontologySource = ev.value || "";
          ontologySelectedTermId = "";
          ontologySelectedEntityId = "";
          changed.Fire();
        }),
      }),
      ui.segmented({
        key: "onto-sub",
        showLabels: true,
        items: [
          { id: "glossary", label: "Glossary" },
          { id: "drafts", label: "Drafts" },
          { id: "catalog", label: "Catalog" },
          { id: "sources", label: "Sources" },
          { id: "test", label: "Test" },
        ],
        value: ontologySub,
        onChange: view.Handler((ev: any) => {
          ontologySub = ev.value || "glossary";
          ontologyDraftFocus = null;
          changed.Fire();
        }),
      }),
      ui.spacer(),
      ui.button({ text: "Compile", icon: "bolt", size: "small", variant: "outline", disabled: !!busyAction || !active, loading: busyAction === "Compiling ontology drafts", onPress: view.Handler(() => ontologyCompileFlow(active)) }),
      ui.iconButton({ icon: "refresh", label: "Refresh ontology", help: "Refresh ontology data", size: "small", variant: "ghost", disabled: !!busyAction, onPress: view.Handler(() => { invalidatePrefix("ontology."); changed.Fire(); }) }),
    ]));
    if (ontologyLastCompile) {
      const created = isObj(ontologyLastCompile.created) ? ontologyLastCompile.created : {};
      kids.push(ui.text(`Last compile: ${created.terms ?? 0} term(s), ${created.sqlAttributes ?? 0} calculation(s), ${created.joins ?? 0} join(s), ${created.columnDescriptions ?? 0} description(s); ${ontologyLastCompile.skipped ?? 0} skipped.`, { size: 11, color: "text-weaker" }));
    }
    if (ontologySub === "drafts") kids.push(...renderOntologyDrafts(view, ov));
    else if (ontologySub === "catalog") kids.push(...renderOntologyCatalog(view, ov));
    else if (ontologySub === "sources") kids.push(...renderOntologySources(view, ov));
    else if (ontologySub === "test") kids.push(...renderOntologyTest(view, ov));
    else kids.push(...renderOntologyGlossary(view, ov));
    return ui.col({ key: "onto-scroll-" + ontologyScrollNonce, w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 10, pb: 16 }, kids);
  }

  function renderTab(view: any, tab: string, L: any): any {
    switch (tab) {
      case "overview":
        return renderOverview(view, L);
      case "memory":
        return renderMemory(view, L);
      case "review":
        return renderReview(view, L);
      case "council":
        return renderCouncil(view, L);
      case "pages":
        return renderPages(view, L);
      case "sources":
        return renderSources(view, L);
      case "episodes":
        return renderEpisodes(view, L);
      case "graph":
        return renderGraph(view, L);
      case "ontology":
        return renderOntology(view, L);
      case "sessions":
        return renderSessions(view, L);
      case "dreams":
        return renderDreams(view, L);
      case "audit":
        return renderAudit(view, L);
      case "grants":
        return renderGrants(view, L);
      case "notifications":
        return renderNotifications(view, L);
      default:
        return renderOverview(view, L);
    }
  }

  function renderPanel(view: any, props: any, live: boolean, activeTab: string): any {
    // Shared metadata for scope selectors (falls back to static scope names when unavailable).
    ensure("meta", loadMeta);

    const width = Number(props.width) || 760;
    const height = Number(props.height) || 600;
    const narrow = width < 680 || props.compact === true;
    const contentW = Math.max(240, narrow ? width - 24 : width - 164 - 1 - 24);
    const L = {
      width,
      height,
      narrow,
      contentW,
      live,
      active: !!props.active,
      compact: !!props.compact,
      sessionId: props.sessionId || "",
      directory: props.directory || "",
    };

    const rootKids: any[] = [];
    rootKids.push(renderPanelHeader(view, L, live));
    rootKids.push(ui.divider({ key: "hdr-divider" }));

    if (!live) {
      rootKids.push(
        ui.row({ key: "offline-banner", w: "full", px: 12, py: 6, gap: 8, align: "center", fill: "status-warning-bg", shrink: false }, [
          ui.icon("warning", { size: 14, color: "status-warning" }),
          ui.text("Server offline — cached data is shown where available; reloading resumes when the connection returns.", {
            size: 12,
            color: "text-weak",
            grow: 1,
            maxLines: 2,
          }),
        ])
      );
    }
    if (actionError) rootKids.push(bannerRow(view, "danger", actionError));
    else if (actionNotice) rootKids.push(bannerRow(view, "success", actionNotice));

    const bodyHost = ui.col({ key: "sb-body-host", w: "full", grow: 1, minW: 0, minH: 0, fill: "bg-base" }, [
      renderTab(view, activeTab, L),
    ]);

    if (narrow) {
      rootKids.push(
        ui.col({ key: "sb-body-narrow", w: "full", grow: 1, minH: 0 }, [
          renderNarrowNav(view, activeTab),
          bodyHost,
        ])
      );
    } else {
      rootKids.push(
        ui.row({ key: "sb-body-wide", w: "full", grow: 1, minH: 0, align: "stretch" }, [
          renderRail(view, activeTab),
          ui.box({ key: "rail-sep", w: 1, h: "full", fill: "border-weak", shrink: false }),
          bodyHost,
        ])
      );
    }

    return ui.col({ key: "sb-root", w: "full", h: "full", fill: "bg-base" }, rootKids);
  }

  // -------------------------------------------------------------------------
  // Contributions: sidebar entry (Second Brain + blue unread dot) and panel
  // -------------------------------------------------------------------------

  ctx.AddSlot({
    id: "second-brain-nav",
    at: "sidebar.section",
    order: 1000,
    render: (view: any, props: any) => {
      if (props && props.server) sidebarServer = String(props.server);
      const live = Server.IsLive();
      let routedId = "";
      try {
        const routed = Sessions.Routed();
        if (routed && routed.id) routedId = String(routed.id);
      } catch (err) {
        routedId = "";
      }
      let panelState = "closed";
      if (routedId) {
        try {
          panelState = String(Layout.PanelState(PANEL_ID, routedId) || "closed");
        } catch (err) {
          panelState = "closed";
        }
      }
      const active = routedId !== "" && (panelState === "visible" || panelState === "selected");
      const hintText = hint;
      const version = `sb-nav:${badgeChanged.Version()}:${live ? 1 : 0}:${routedId}:${active ? 1 : 0}:${hintText}`;
      return view.Memo("sb-nav", version, () => {
        const unread = badge.unread;
        const rowKids: any[] = [
          ui.icon("brain", { key: "nav-icon", size: 16, color: active ? "icon-strong" : "icon-weak", hoverGroupColor: "text-strong" }),
          ui.text("Second Brain", {
            key: "nav-label",
            size: 13,
            weight: "medium",
            color: active ? "text-strong" : "text-muted",
            hoverGroupColor: "text-strong",
            grow: 1,
            truncate: true,
          }),
        ];
        if (unread > 0) {
          rowKids.push(
            ui.col(
              {
                key: "nav-unread",
                w: 20,
                h: 20,
                center: true,
                shrink: false,
                help: `${plural(unread, "unread notification")}`,
              },
              [ui.box({ w: 8, h: 8, radius: 4, fill: "status-info" })]
            )
          );
        }
        const row = ui.row(
          {
            key: "sb-nav-row",
            w: "full",
            h: 28,
            px: 8,
            gap: 8,
            align: "center",
            radius: 6,
            fill: active ? "surface-selected" : undefined,
            hover: "surface-hover",
            press: "surface-press",
            hoverGroup: true,
            focusable: true,
            role: "button",
            label: unread > 0 ? `Second Brain, ${plural(unread, "unread notification")}` : "Second Brain",
            onPress: view.Handler(() => sidebarClick()),
          },
          rowKids
        );
        if (!hintText) return row;
        return ui.col({ key: "sb-nav-wrap", w: "full", gap: 4 }, [
          row,
          ui.col({ key: "sb-nav-hint", w: "full", px: 8, py: 5, radius: 6, fill: "status-warning-bg" }, [
            ui.text(hintText, { size: 11, color: "text-weak" }),
          ]),
        ]);
      });
    },
  });

  ctx.AddSlot({
    id: "second-brain-update",
    at: "sidebar.footer",
    order: 1000,
    render: (view: any, _props: any) => {
      const version = [
        "sb-update-footer",
        badgeChanged.Version(),
        updateState.updating ? 1 : 0,
        updateState.updated ? 1 : 0,
        updateState.updateAvailable ? 1 : 0,
        updateState.canUpdate ? 1 : 0,
        updateState.installKind || "",
        updateState.latestVersion || "",
        updateState.installedVersion || "",
        updateState.currentVersion || "",
        updateState.reason || "",
      ].join(":");
      return view.Memo("sb-update-footer", version, () => {
        const mode = updateState.updating
          ? "updating"
          : updateState.updated
            ? "updated"
            : updateState.updateAvailable
              ? "available"
              : "";
        if (!mode) return null;
        const interactive = mode === "available" || mode === "updated";
        let icon = "arrow-up";
        let iconColor = "icon-weak";
        let textColor = "text-interactive";
        let text = "";
        let help = "";
        if (mode === "updating") {
          text = `Updating Second Brain${updateState.latestVersion ? ` to v${updateState.latestVersion}` : ""}...`;
          help = "Updating Second Brain. OpenCode will need a restart when the update completes.";
          textColor = "text-muted";
        } else if (mode === "updated") {
          icon = "check";
          iconColor = "status-success";
          textColor = "text-strong";
          text = "Restart OpenCode to finish update";
          help = `Second Brain v${updateState.installedVersion || updateState.latestVersion} is installed. Fully quit and reopen OpenCode Desktop to load it.`;
        } else {
          text = "2nd Brain - Update Available";
          help = updateState.canUpdate
            ? `Update Second Brain to v${updateState.latestVersion} (installed: v${updateState.currentVersion || "?"})`
            : updateState.reason || "Second Brain update needs manual steps.";
        }
        const kids: any[] = [];
        if (mode === "updating") {
          kids.push(ui.loader({ key: "sb-update-loader", size: 12 }));
        } else {
          kids.push(
            ui.icon(icon, {
              key: "sb-update-icon",
              size: 15,
              color: iconColor,
              hoverGroupColor: "text-strong",
            })
          );
        }
        kids.push(
          ui.text(text, {
            key: "sb-update-label",
            size: 12,
            weight: "medium",
            color: textColor,
            hoverGroupColor: "text-strong",
            grow: 1,
            truncate: true,
          })
        );
        if (mode === "available") {
          kids.push(
            ui.col({ key: "sb-update-dot", w: 18, h: 18, center: true, shrink: false }, [
              ui.box({ w: 7, h: 7, radius: 4, fill: "status-info" }),
            ])
          );
        }
        const rowProps: any = {
          key: "sb-update-row",
          w: "full",
          h: 28,
          px: 8,
          gap: 8,
          align: "center",
          radius: 6,
          hover: interactive ? "surface-hover" : undefined,
          press: interactive ? "surface-press" : undefined,
          hoverGroup: interactive,
          focusable: interactive,
          role: interactive ? "button" : undefined,
          label: help || text,
          help,
          onPress: interactive ? view.Handler(() => handleUpdatePress()) : undefined,
        };
        return ui.row(rowProps, kids);
      });
    },
  });

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Second Brain",
    description: "Memory, review, dreams and analytics",
    icon: "brain",
    width: 760,
    wide: true,
    launcher: true,
    render: (view: any, props: any) => {
      const live = Server.IsLive();
      let activeTab = "overview";
      try {
        activeTab = String(tabStore.Get() || "overview");
      } catch (err) {
        activeTab = "overview";
      }
      if (TAB_IDS.indexOf(activeTab) < 0) activeTab = "overview";
      let themeId = "";
      try {
        const th = Theme.Current();
        themeId = th && th.id ? String(th.id) : "";
      } catch (err) {
        themeId = "";
      }
      const version = [
        "sb-workspace",
        props.sessionId || "",
        props.width,
        props.height,
        props.active ? 1 : 0,
        props.compact ? 1 : 0,
        live ? 1 : 0,
        activeTab,
        tabStore.Version(),
        themeId,
        changed.Version(),
        badgeChanged.Version(),
      ].join(":");
      return view.Memo("sb-workspace", version, () => renderPanel(view, props, live, activeTab));
    },
  });

  // Settings › Second Brain: compact native page for dream controls and a workspace shortcut.
  ctx.AddSettingsPage({
    id: "second-brain",
    title: "Second Brain",
    description: "Dreaming, review, Council and notifications",
    icon: "brain",
    entries: [
      { id: "sb-settings-enabled", title: "Automatic dreams", description: "Queue dreams for eligible idle sessions", keywords: "second brain dream dreaming automatic idle enable" },
      { id: "sb-settings-idle", title: "Dream idle delay", description: "Minutes of inactivity before a dream is scheduled", keywords: "second brain dream idle delay minutes" },
      { id: "sb-settings-model", title: "Dream model", description: "Model and variant used by the dreamer", keywords: "second brain dream model variant" },
      { id: "sb-settings-embeddings-provider", title: "Embeddings provider", description: "OpenCode Go Qwen3, custom OpenAI-compatible or local embeddings", keywords: "second brain models embeddings provider qwen custom openai local opencode go" },
      { id: "sb-settings-embeddings-model", title: "Embeddings model", description: "Embedding model used for memory and ontology search", keywords: "second brain embeddings model qwen3-embedding-8b" },
      { id: "sb-settings-decisions-provider", title: "Decisions provider", description: "OpenCode Go Jev 1.16 or local Jev-Style 2B", keywords: "second brain decisions provider jev system one local" },
      { id: "sb-settings-decisions-model", title: "Decisions model", description: "System One decision model used by the decisions layer", keywords: "second brain decisions model jev-1.16 jev-style" },
      { id: "sb-settings-council-enabled", title: "Autonomy Review Council", description: "Enable or disable automatic Council review", keywords: "second brain council autonomy review enabled shadow auto" },
      { id: "sb-settings-council-mode", title: "Council mode", description: "Shadow recommendations or auto approve/reject policy", keywords: "second brain council mode shadow auto policy" },
      { id: "sb-settings-council-triage", title: "Council System 1 triage", description: "Jev risk and owner-escalation triage before reviewers", keywords: "second brain council triage jev system one" },
      { id: "sb-settings-council-auto-categories", title: "Council auto categories", description: "Candidate categories eligible for auto actions", keywords: "second brain council auto categories memory handoff" },
      { id: "sb-settings-council-chairman", title: "Council seat models", description: "Models for the four reviewers and Chairman", keywords: "second brain council seat models deepseek chairman evidence skeptic domain privacy" },
      { id: "sb-settings-council-approve-min", title: "Council auto thresholds", description: "Approve/reject confidence, sensitivity cap and hourly auto cap", keywords: "second brain council thresholds confidence sensitivity cap" },
      { id: "sb-settings-council-curation-enabled", title: "Council curated notes", description: "Owner-reviewable decision notes from Council runs", keywords: "second brain council curation notes feedback pending review" },
      { id: "sb-settings-council-curation-min", title: "Council curation confidence", description: "Minimum confidence for curated Council notes", keywords: "second brain council curation confidence" },
      { id: "sb-settings-council-revision-enabled", title: "Council revision loop", description: "Send needs_changes drafts back via /btw and auto re-review", keywords: "second brain council revision btw send back loop" },
      { id: "sb-settings-council-revision-rounds", title: "Council revision rounds", description: "Maximum revision rounds per target", keywords: "second brain council revision rounds max" },
      { id: "sb-settings-retention", title: "Notification retention", description: "Days to keep read or dismissed notifications", keywords: "second brain notification retention cleanup" },
      { id: "sb-settings-open-panel", title: "Open Second Brain panel", description: "Open the workspace in the current session", keywords: "second brain workspace memory review dreams analytics panel" },
      { id: "sb-settings-pending-review", title: "Pending review", description: "Open the owner review queue", keywords: "second brain review pending approve reject" },
    ],
    render: (view: any, props: any) => {
      // Reactive host reads happen before view.Memo and are part of its version.
      const live = Server.IsLive();
      let themeId = "";
      try {
        const th = Theme.Current();
        themeId = th && th.id ? String(th.id) : "";
      } catch (err) {
        themeId = "";
      }
      const target = props && props.target ? String(props.target) : "";
      const version = [
        "sb-settings",
        live ? 1 : 0,
        themeId,
        changed.Version(),
        badgeChanged.Version(),
        target,
        actionError || "",
        actionNotice || "",
        busyAction || "",
        dreamsDirty ? 1 : 0,
        modelsDirty ? 1 : 0,
        councilDirty ? 1 : 0,
      ].join(":");
      return view.Memo("sb-settings-page", version, () =>
        renderSettingsPage(view, { live, actionError, actionNotice, target })
      );
    },
  });

  // -------------------------------------------------------------------------
  // Host events + background poll (25 s; unread dot / pending counts / dreams)
  // -------------------------------------------------------------------------

  try {
    Server.Connected.Connect((connected: boolean) => {
      const liveNow = typeof connected === "boolean" ? connected : Server.IsLive();
      badge.live = liveNow && Server.IsLive();
      badge.connected = liveNow;
      if (liveNow) {
        invalidateAll();
        changed.Fire();
        task.spawn(() => refreshBadge(true));
        task.spawn(() => refreshUpdate(false));
      } else {
        publishBadge(true);
        changed.Fire();
      }
    });
  } catch (err) {
    /* ignore */
  }

  try {
    Sessions.RoutedChanged.Connect(() => {
      clearHint();
      publishBadge(true);
    });
  } catch (err) {
    /* ignore */
  }

  try {
    ctx.Disposing.Connect(() => {
      stopped = true;
      try {
        if (pollHandle) task.cancel(pollHandle);
      } catch (err) {
        /* ignore */
      }
    });
  } catch (err) {
    /* ignore */
  }

  try {
    pollHandle = task.spawn(pollLoop);
  } catch (err) {
    pollHandle = null;
  }
});

