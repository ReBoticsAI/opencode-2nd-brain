import { Plugin } from "@opencode/plugin";
import { getPool, closePool } from "./core/db.ts";
import { BrainError, errorMessage } from "./core/errors.ts";
import { loadAccess } from "./core/policy.ts";
import { augmentInitPrompt, buildSecondBrainInitPrompt } from "./core/init.ts";
import {
  cancelQueuedDreams,
  enqueueIdleDream,
  startDreamScheduler,
} from "./core/dreams.ts";
import { startCouncilScheduler } from "./core/council.ts";
import { startOntologyScheduler } from "./core/ontology-schedule.ts";
import { startTelemetryScheduler } from "./core/telemetry-schedule.ts";
import { DEFAULT_TELEMETRY_CONFIG, loadConfig } from "./core/config.ts";
import { resolveTelemetrySourceId } from "./core/telemetry.ts";
import {
  recordToolRetrieval,
  runInsightsMaintenance,
  scoreSessionMemoryHelp,
} from "./core/insights.ts";
import type { CouncilSessionMessenger } from "./core/council-revisions.ts";
import { BrainRpc } from "./rpc.ts";
import { createBrainRpcHandlers } from "./rpc-handlers.ts";
import {
  buildBriefing,
  contextBundle,
  getBrainObject,
  graphExplore,
  graphFindPath,
  linkItems,
  rememberItem,
  retractItem,
  reviseItem,
  saveEpisode,
  savePage,
  recentBrain,
  searchBrain,
  checkAnswerability,
  type ItemKind,
} from "./core/memory.ts";
import {
  formatAnswerability,
  formatContext,
  formatEpisode,
  formatGetResult,
  formatGraphExplore,
  formatGraphPath,
  formatItem,
  formatOntologyDescribe,
  formatOntologySearch,
  formatOntologySources,
  formatPage,
  formatRecent,
  formatSearchHits,
} from "./core/format.ts";
import {
  describeOntologyObject,
  listOntologySourcesForAgent,
  searchOntology,
} from "./core/ontology.ts";
import { formatOntologyQueryResult, runOntologyQuery } from "./core/ontology-sql.ts";

let lastHookWarning = 0;
// In-process active-turn tracker: `/btw` revision and owner polish dispatchers
// defer generation while a source session is mid-turn.
const activeSessions = new Set<string>();

// OpenCode loads server plugins once per location/workspace in the same process.
// Keep background schedulers process-global (started once, ref-counted so cleanup
// only stops them when the last instance goes away) and disabled entirely inside
// short-lived headless `opencode run` children spawned by the brain itself.
const BACKGROUND_DISABLED = process.env.BRAIN_DISABLE_BACKGROUND_SCHEDULERS === "1";
const BACKGROUND_RUNTIME_KEY = "__secondBrainBackgroundRuntime";
interface BackgroundRuntime {
  refs: number;
  telemetryScheduler: ReturnType<typeof startTelemetryScheduler>;
  stop: () => Promise<void>;
}
function getBackgroundRuntime(): BackgroundRuntime | null {
  const value = (globalThis as Record<string, unknown>)[BACKGROUND_RUNTIME_KEY];
  return value ? (value as BackgroundRuntime) : null;
}
function setBackgroundRuntime(runtime: BackgroundRuntime | null): void {
  if (runtime) (globalThis as Record<string, unknown>)[BACKGROUND_RUNTIME_KEY] = runtime;
  else delete (globalThis as Record<string, unknown>)[BACKGROUND_RUNTIME_KEY];
}

function warnHook(error: unknown): void {
  const now = Date.now();
  if (now - lastHookWarning < 60_000) return;
  lastHookWarning = now;
  console.error(`[brain] hook warning: ${errorMessage(error)}`);
}

function toolError(error: unknown): string {
  if (error instanceof BrainError) {
    if (error.code === "not_found") return "Not found.";
    if (error.code === "forbidden") return "Not permitted.";
    return `Error: ${error.message}`;
  }
  console.error(`[brain] tool error: ${errorMessage(error)}`);
  return "Error: memory operation failed.";
}

interface ToolContextLike {
  agent: string;
  sessionID: string;
}

async function withAccess<T>(
  context: ToolContextLike,
  fn: (pool: ReturnType<typeof getPool>, access: Awaited<ReturnType<typeof loadAccess>>) => Promise<T>,
): Promise<T> {
  const pool = getPool();
  const access = await loadAccess(pool, String(context.agent ?? ""));
  return fn(pool, access);
}

export default Plugin.define({
  id: "brain",
  async setup(ctx) {
    let telemetryConfig = DEFAULT_TELEMETRY_CONFIG;
    try {
      telemetryConfig = loadConfig().telemetry;
    } catch {
      // config missing/invalid will surface through getPool when tools run
    }
    const insightSourceId = resolveTelemetrySourceId(telemetryConfig.sourceId);
    const trackRetrieval = (
      tool: string,
      query: string,
      context: any,
      startedAt: number,
      value?: unknown,
      error?: unknown,
    ): void => {
      try {
        void recordToolRetrieval(getPool(), {
          tool,
          query,
          context,
          startedAt,
          value,
          error,
          sourceId: insightSourceId,
        });
      } catch {
        // insights are best-effort and never affect tool execution
      }
    };
    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "brain",
        description:
          "Scoped personal second brain: memory, graph, governed ontology definitions and guarded read-only live SQL.",
      });

      editor.add({
        name: "search",
        description:
          "Search the second brain across scopes this agent may read. Hybrid lexical + semantic + graph retrieval. Returns compact snippets with item ids. Use before asking the user to repeat known context.",
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "What to search for." },
            scopes: {
              type: "array",
              items: { type: "string" },
              description: "Optional scope slugs to narrow the search (cannot widen access).",
            },
            kinds: {
              type: "array",
              items: { type: "string" },
              description:
                "Optional item kinds: fact, preference, person, project, decision, lesson, research, observation, event, task, mental_model, note.",
            },
            limit: { type: "integer", minimum: 1, maximum: 25 },
          },
          required: ["query"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const hits = await withAccess(context, (pool, access) =>
              searchBrain(pool, access, input, String(context.sessionID)),
            );
            trackRetrieval("search", String(input?.query ?? ""), context, startedAt, hits);
            return { content: formatSearchHits(hits, input.query) };
          } catch (error) {
            trackRetrieval("search", String(input?.query ?? ""), context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "get",
        description:
          "Read a full memory item or compiled page by id, page slug (or page:<slug>). Returns body plus related edges.",
        input: {
          type: "object",
          properties: {
            id: { type: "string", description: "Item UUID, page UUID, or page slug." },
          },
          required: ["id"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const result = await withAccess(context, (pool, access) =>
              getBrainObject(pool, access, input.id, String(context.sessionID)),
            );
            trackRetrieval("get", String(input?.id ?? ""), context, startedAt, result);
            return { content: formatGetResult(result) };
          } catch (error) {
            trackRetrieval("get", String(input?.id ?? ""), context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "context",
        description:
          "Get a graph-aware context bundle for a topic: matching memories, related items, decisions, lessons, observations, open tasks, pages and known conflicts. Start here when beginning work on a project or person.",
        input: {
          type: "object",
          properties: {
            topic: { type: "string", description: "Topic, project, person or question keyword." },
            depth: { type: "integer", minimum: 1, maximum: 2 },
            limit: { type: "integer", minimum: 1, maximum: 15 },
          },
          required: ["topic"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const bundle = await withAccess(context, (pool, access) =>
              contextBundle(pool, access, input.topic, input, String(context.sessionID)),
            );
            trackRetrieval("context", String(input?.topic ?? ""), context, startedAt, bundle);
            return { content: formatContext(bundle) };
          } catch (error) {
            trackRetrieval("context", String(input?.topic ?? ""), context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "graph",
        description:
          "Explore the combined memory + certified ontology graph with pgGraph: traverse linked memories, certified ontology definitions and linked pages up to N hops from an item/node, or pass `to` to find the shortest path. Ontology is included by default; pass includeOntology=false for memory-only traversal. Only active/readable items, pages and certified/active ontology are traversed.",
        input: {
          type: "object",
          properties: {
            from: { type: "string", description: "Starting node: item UUID, or item:/page:/term:/sql_attribute:/join: prefix + UUID." },
            to: { type: "string", description: "Optional target node ref. When set, returns the shortest path from -> to instead of a neighborhood." },
            depth: { type: "integer", minimum: 1, maximum: 5, description: "Maximum hops for neighborhood traversal (default 2)." },
            edgeTypes: {
              type: "array",
              items: { type: "string" },
              description: "Optional edge type filter (memory edge types and/or ontology_* labels).",
            },
            limit: { type: "integer", minimum: 1, maximum: 25, description: "Maximum related memory items to return (default 12)." },
            includeOntology: { type: "boolean", description: "Include certified ontology neighbors/path edges (default true)." },
          },
          required: ["from"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          const query = String(input?.from ?? "") + (input?.to ? ` -> ${String(input.to)}` : "");
          try {
            const pool = getPool();
            const access = await loadAccess(pool, String(context.agent ?? ""));
            const sessionId = String(context.sessionID);
            const includeOntology = input.includeOntology !== false;
            if (input.to) {
              const result = await graphFindPath(
                pool,
                access,
                {
                  fromId: input.from,
                  toId: input.to,
                  maxDepth: input.depth,
                  edgeTypes: input.edgeTypes,
                  includeOntology,
                },
                sessionId,
              );
              trackRetrieval("graph_path", query, context, startedAt, result);
              return { content: formatGraphPath(result) };
            }
            const result = await graphExplore(
              pool,
              access,
              {
                fromId: input.from,
                depth: input.depth,
                edgeTypes: input.edgeTypes,
                limit: input.limit,
                includeOntology,
              },
              sessionId,
            );
            trackRetrieval("graph_explore", query, context, startedAt, result);
            return { content: formatGraphExplore(result) };
          } catch (error) {
            trackRetrieval("graph", query, context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "answerable",
        description:
          "Check whether the second brain has enough coverage, in this agent's readable scopes, to answer a question. Use before answering factual questions about remembered concepts/metrics; if answerable is false, tell the user memory lacks coverage instead of guessing. Reports term coverage, semantic similarity, missing terms and top hits.",
        input: {
          type: "object",
          properties: {
            question: { type: "string", description: "The question the user is asking." },
          },
          required: ["question"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const result = await withAccess(context, (pool, access) =>
              checkAnswerability(pool, access, input.question, String(context.sessionID)),
            );
            trackRetrieval("answerable", String(input?.question ?? ""), context, startedAt, result);
            return { content: formatAnswerability(result) };
          } catch (error) {
            trackRetrieval("answerable", String(input?.question ?? ""), context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "remember",
        description:
          "Save a durable memory (fact, preference, person, project, decision, lesson, research, observation, event, task, mental_model, note). Requires write access to the target scope. Secrets are redacted. In full-auto, new writes briefly become pending_review and queue for autonomous Council review (no owner action needed unless owner-routed). Optional aliases improve recall for alternate names/spellings.",
        input: {
          type: "object",
          properties: {
            kind: { type: "string" },
            title: { type: "string" },
            body: { type: "string" },
            summary: { type: "string" },
            scope: { type: "string", description: "Target scope slug." },
            sensitivity: { type: "integer", minimum: 1, maximum: 4 },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            importance: { type: "integer", minimum: 1, maximum: 5 },
            attributes: { type: "object" },
            aliases: {
              type: "array",
              items: { type: "string" },
              description: "Alternate names, synonyms or spellings for recall.",
            },
            links: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  toId: { type: "string" },
                  type: { type: "string" },
                  note: { type: "string" },
                },
                required: ["toId"],
                additionalProperties: false,
              },
            },
          },
          required: ["kind", "title", "scope"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const result = await withAccess(context, (pool, access) =>
              rememberItem(
                pool,
                access,
                { ...input, kind: input.kind as ItemKind },
                String(context.sessionID),
              ),
            );
            const notes: string[] = [];
            if (result.autoCouncil) {
              notes.push(`Status: pending_review (queued for autonomous Council review${result.councilRunId ? `, run ${result.councilRunId.slice(0, 8)}` : ""}).`);
            } else if (result.reviewRequired) {
              notes.push("Status: pending_review (owner review; routed by owner-routing rule or policy exclusion; no automatic Council review).");
            } else if (result.ownerPolishQueued) {
              notes.push("Editorial polish queued.");
            }
            if (!result.embedded && result.chunks > 0) notes.push("Embedding queued.");
            return {
              content: `${formatItem(result.item, [])}${notes.length ? `\n\n${notes.join(" ")}` : ""}`,
            };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "revise",
        description:
          "Supersede an existing memory item with a corrected version, preserving history. Requires read and write access to its scope. In full-auto, revisions become pending drafts auto-reviewed by autonomous Council (old item stays active until approval); owner-routing rules may route to the owner.",
        input: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            body: { type: "string" },
            summary: { type: "string" },
            sensitivity: { type: "integer", minimum: 1, maximum: 4 },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            importance: { type: "integer", minimum: 1, maximum: 5 },
            attributes: { type: "object" },
            aliases: {
              type: "array",
              items: { type: "string" },
              description: "Replacement aliases/synonyms; omit to keep existing aliases.",
            },
            reason: { type: "string" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const result = await withAccess(context, (pool, access) =>
              reviseItem(pool, access, input, String(context.sessionID)),
            );
            const notes: string[] = [];
            if (result.autoCouncil) {
              notes.push(`Status: pending_review (queued for autonomous Council review${result.councilRunId ? `, run ${result.councilRunId.slice(0, 8)}` : ""}; old item stays active until approval).`);
            } else if (result.reviewRequired) {
              notes.push("Status: pending_review (owner review; routed by owner-routing rule or policy exclusion; old item stays active until approval).");
            } else if (result.ownerPolishQueued) {
              notes.push("Editorial polish queued.");
            }
            return {
              content: `Revised ${result.supersededId} → ${result.item.id}\n${formatItem(result.item, [])}${notes.length ? `\n\n${notes.join(" ")}` : ""}`,
            };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "retract",
        description:
          "Retract a memory that is wrong or no longer valid. In full-auto, an agent retraction of active memory records an owner-confirmation request instead of retracting immediately. Otherwise the item stays in history with status retracted and no longer appears in search.",
        input: {
          type: "object",
          properties: {
            id: { type: "string" },
            reason: { type: "string" },
          },
          required: ["id"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const item = await withAccess(context, (pool, access) =>
              retractItem(pool, access, input.id, input.reason, String(context.sessionID)),
            );
            const req = (item.metadata as Record<string, unknown> | undefined)?.retractionRequest;
            if (req) return { content: `Retraction requested for ${item.id}: ${item.title} (active memory remains until the owner confirms).` };
            return { content: `Retracted ${item.id}: ${item.title}` };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "link",
        description:
          "Create a typed relationship between two readable/writable memory items. Types include relates_to, part_of, depends_on, supports, contradicts, derived_from, mentions, about.",
        input: {
          type: "object",
          properties: {
            fromId: { type: "string" },
            toId: { type: "string" },
            type: { type: "string" },
            note: { type: "string" },
          },
          required: ["fromId", "toId"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const edge = await withAccess(context, (pool, access) =>
              linkItems(pool, access, input, String(context.sessionID)),
            );
            return {
              content: `Linked: ${edge.fromTitle} -[${edge.type}]-> ${edge.toTitle} (${edge.id})`,
            };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "handoff",
        description:
          "Save a concise session/work handoff (what was done, decisions, open threads, next steps) for future sessions. Stored as an episode in the target scope; in full-auto new handoffs queue briefly for autonomous Council review.",
        input: {
          type: "object",
          properties: {
            title: { type: "string" },
            summary: { type: "string" },
            scope: { type: "string" },
          },
          required: ["summary", "scope"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const episode = await withAccess(context, (pool, access) =>
              saveEpisode(
                pool,
                access,
                { ...input, sessionId: String(context.sessionID) },
                String(context.sessionID),
              ),
            );
            const epNotes: string[] = [];
            if ((episode as { autoCouncil?: boolean }).autoCouncil) epNotes.push(`Status: pending_review (queued for autonomous Council review${episode.councilRunId ? `, run ${episode.councilRunId.slice(0, 8)}` : ""}).`);
            else if ((episode as any).status === "pending_review") epNotes.push("Status: pending_review (owner review; routed by owner-routing rule or policy exclusion).");
            else if ((episode as { ownerPolishQueued?: boolean }).ownerPolishQueued) epNotes.push("Editorial polish queued.");
            return { content: `${formatEpisode(episode)}${epNotes.length ? `\n\n${epNotes.join(" ")}` : ""}` };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "recent",
        description:
          "List recent active memories, handoffs and compiled pages in scopes this agent may read. Useful at the start of consolidation or review workflows.",
        input: {
          type: "object",
          properties: {
            scopes: { type: "array", items: { type: "string" } },
            kinds: { type: "array", items: { type: "string" } },
            types: { type: "array", items: { type: "string", enum: ["item", "episode", "page"] } },
            days: { type: "integer", minimum: 1, maximum: 3650 },
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const entries = await withAccess(context, (pool, access) =>
              recentBrain(
                pool,
                access,
                {
                  scopes: input.scopes,
                  kinds: input.kinds,
                  ownerTypes: input.types,
                  days: input.days,
                  limit: input.limit,
                },
                String(context.sessionID),
              ),
            );
            trackRetrieval("recent", "", context, startedAt, entries);
            return { content: formatRecent(entries) };
          } catch (error) {
            trackRetrieval("recent", "", context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "page",
        description:
          "Create or update a compiled Markdown wiki page in a scope you can write. Use exportable scopes (work/research) for shareable knowledge; link related pages with [[wikilinks]] and cite source/item ids. In full-auto, agent pages become pending drafts auto-reviewed by autonomous Council (live page unchanged until approval); owner-routing rules may route to the owner.",
        input: {
          type: "object",
          properties: {
            slug: { type: "string", description: "URL/file-safe page slug; derived from title if omitted." },
            title: { type: "string" },
            body: { type: "string", description: "Markdown page body." },
            scope: { type: "string" },
            sensitivity: { type: "integer", minimum: 1, maximum: 4 },
            compiledFrom: {
              type: "array",
              items: { type: "string" },
              description: "Optional list of item/source ids or references this page draws from.",
            },
            aliases: {
              type: "array",
              items: { type: "string" },
              description: "Alternate page names/synonyms for recall.",
            },
          },
          required: ["title", "body", "scope"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          try {
            const page = await withAccess(context, (pool, access) =>
              savePage(
                pool,
                access,
                {
                  slug: input.slug,
                  title: input.title,
                  body: input.body,
                  scope: input.scope,
                  sensitivity: input.sensitivity,
                  compiledFrom: input.compiledFrom ?? [],
                  aliases: input.aliases,
                },
                String(context.sessionID),
              ),
            );
            const pageNotes: string[] = [];
            if (page.pendingDraft) {
              pageNotes.push(
                `Status: pending_review draft${page.councilRunId ? ` (queued for autonomous Council review, run ${page.councilRunId.slice(0, 8)})` : " (owner review; routed by owner-routing rule or policy exclusion; no automatic Council review)"}; live page is unchanged until approval.`,
              );
            } else if (page.ownerPolishQueued) {
              pageNotes.push("Editorial polish queued.");
            }
            return {
              content: `Saved page ${page.slug} in ${page.scopeSlug} (id ${page.id}, version ${page.version}).\n\n${formatPage(page)}${pageNotes.length ? `\n\n${pageNotes.join(" ")}` : ""}`,
            };
          } catch (error) {
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "ontology_sources",
        description:
          "List read-only relational sources whose ontology has certified terms in this agent's readable scopes. Use alongside ontology_search/describe/query for governed definitions and live relational questions.",
        input: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (_input: any, context) => {
          const startedAt = Date.now();
          try {
            const sources = await withAccess(context, (pool, access) =>
              listOntologySourcesForAgent(pool, access),
            );
            trackRetrieval("ontology_sources", "", context, startedAt, sources);
            return { content: formatOntologySources(sources) };
          } catch (error) {
            trackRetrieval("ontology_sources", "", context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "ontology_search",
        description:
          "Search the governed ontology for certified business terms, column mappings, SQL calculations and certified joins in readable scopes. Use before answering questions about authoritative definitions or live relational metrics. Returns term ids/versions and expressions; drafts are never returned to agents.",
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "Business concept, metric name, term or question keywords." },
            source: { type: "string", description: "Optional ontology source slug." },
            kinds: {
              type: "array",
              items: {
                type: "string",
                enum: ["term", "dimension", "measure", "metric", "filter", "segment", "sql_attribute", "entity", "column"],
              },
              description: "Optional filter on term/doc kinds.",
            },
            limit: { type: "integer", minimum: 1, maximum: 20 },
          },
          required: ["query"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          try {
            const result = await withAccess(context, (pool, access) =>
              searchOntology(pool, access, {
                query: input.query,
                source: input.source,
                kinds: input.kinds,
                limit: input.limit,
                includeDrafts: false,
              }),
            );
            trackRetrieval("ontology_search", String(input?.query ?? ""), context, startedAt, result);
            return { content: formatOntologySearch(result) };
          } catch (error) {
            trackRetrieval("ontology_search", String(input?.query ?? ""), context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "ontology_describe",
        description:
          "Get a certified ontology term (or entity or SQL attribute) by id, term slug, or term name: definition, mapped columns, certified SQL expressions and certified joins. Use after ontology_search before writing SQL or answering definition questions.",
        input: {
          type: "object",
          properties: {
            id: { type: "string", description: "Term, SQL attribute or entity UUID." },
            term: { type: "string", description: "Term slug or name (certified terms only)." },
            source: { type: "string", description: "Optional source slug when resolving a term by name." },
          },
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          const query = String(input?.term ?? input?.id ?? "");
          try {
            if (!input.id && !input.term) {
              return { content: "Error: provide id or term." };
            }
            const result = await withAccess(context, (pool, access) =>
              describeOntologyObject(pool, access, { id: input.id, term: input.term, source: input.source }, { includeDrafts: false }),
            );
            trackRetrieval("ontology_describe", query, context, startedAt, result);
            return { content: formatOntologyDescribe(result) };
          } catch (error) {
            trackRetrieval("ontology_describe", query, context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });

      editor.add({
        name: "ontology_query",
        description:
          "Execute a read-only PostgreSQL SELECT/WITH query against a certified ontology source. Requires the certified term ids/slugs that ground the query; tables and columns are restricted to those terms plus certified joins. Returns rows, the executed SQL, term versions, row count and truncation flag. On validation errors, fix the named columns/terms using ontology_search/describe instead of bypassing.",
        input: {
          type: "object",
          properties: {
            source: { type: "string", description: "Ontology source slug." },
            sql: { type: "string", description: "Single read-only SELECT or WITH ... SELECT statement." },
            terms: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              description: "Certified term ids or slugs grounding this query.",
            },
            maxRows: { type: "integer", minimum: 1, maximum: 200 },
          },
          required: ["source", "sql", "terms"],
          additionalProperties: false,
        },
        options: { namespace: "brain", codemode: true },
        execute: async (input: any, context) => {
          const startedAt = Date.now();
          const query = String(input?.sql ?? "").slice(0, 500);
          try {
            const result = await withAccess(context, (pool, access) =>
              runOntologyQuery(pool, access, {
                source: input.source,
                sql: input.sql,
                terms: input.terms,
                maxRows: input.maxRows,
                sessionId: String(context.sessionID ?? ""),
              }),
            );
            trackRetrieval("ontology_query", query, context, startedAt, result);
            return { content: formatOntologyQueryResult(result) };
          } catch (error) {
            trackRetrieval("ontology_query", query, context, startedAt, undefined, error);
            return { content: toolError(error) };
          }
        },
      });
    });

    // Slash commands that submit focused prompts to the current session.
    await ctx.command.transform((editor) => {
      const submit = async (
        sessionID: any,
        prompt: any,
        delivery: any,
        text: string,
      ): Promise<void> => {
        await ctx.session.prompt({ ...prompt, sessionID, text, delivery });
      };
      const argsOf = (prompt: any): string => {
        const text = typeof prompt?.text === "string" ? prompt.text.trim() : "";
        return text;
      };

      editor.add({
        name: "remember",
        description: "Save something to the second brain",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            args
              ? `Use tools.brain.remember to save the following as durable memory: ${args}\n\nChoose the most appropriate kind and scope from your accessible scopes; add aliases for alternate names/spellings if useful. Store knowledge, decisions, tried outcomes and pointers, not copies of app data or code. If the scope is ambiguous, ask the user first. Never store secrets.`
              : "Ask the user what they want to remember, then save it with tools.brain.remember using the most appropriate kind and scope.",
          );
        },
      });

      editor.add({
        name: "recall",
        description: "Search the second brain for relevant memories",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            args
              ? `Recall what the second brain knows about: ${args}. In Code Mode use tools.brain.context for graph-aware context, tools.brain.search for specific facts, and tools.brain.graph for links or paths; if nothing matches, retry simpler keywords or tools.brain.recent before saying memory lacks coverage. Before answering, call tools.brain.answerable; if it says insufficient coverage, say memory lacks that coverage. Cite item ids, prefer verified items, and note any conflicts or stale information. If the question is about authoritative business definitions, certified calculations or live relational metrics, also use tools.brain.ontology_sources / ontology_search / ontology_describe / ontology_query (ontology skill) and report SQL and term versions; if no certified term matches, say so instead of guessing.`
              : "Search the second brain for the most relevant recent context using tools.brain.recent and tools.brain.context, call tools.brain.answerable if coverage is unclear, then summarize what matters and cite item ids. If the question concerns governed definitions or live relational data, also use the ontology tools.",
          );
        },
      });

      editor.add({
        name: "ontology",
        description: "Ask the governed ontology (certified definitions + live data)",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            args
              ? `Answer this using the Second Brain governed ontology: ${args}\n\nFollow the ontology skill. Start with tools.brain.ontology_sources / ontology_search and ontology_describe for certified terms, column mappings, SQL calculations and joins. If no certified term matches, say the concept is not certified; do not guess or bypass. For a live-data question, call tools.brain.ontology_query with the certified term ids/slugs that ground the SQL; report the executed SQL and term versions with the answer, and note any truncation. If you save a durable learning, use tools.brain.remember with an ontology term id/version pointer, not raw rows.`
              : "Ask the user what business definition or live metric question they want answered with the governed ontology. Then follow the ontology skill: use tools.brain.ontology_sources / ontology_search / ontology_describe for certified terms, call tools.brain.ontology_query only with certified grounding terms for read-only live SQL, refuse when no certified term matches, and report SQL plus term versions with any data answer.",
          );
        },
      });

      editor.add({
        name: "handoff",
        description: "Save a session/work handoff to the second brain",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          const scope = /^[a-z0-9_-]+$/i.test(args) ? args : "work";
          await submit(
            sessionID,
            prompt,
            delivery,
            `Create a concise handoff for this session and save it with tools.brain.handoff using scope "${scope}". Include what was done, decisions made, open threads and the next step, with pointers to details rather than copies of data or code. Keep it under 150 words.`,
          );
        },
      });

      editor.add({
        name: "compile",
        description: "Compile/update second-brain wiki pages for a topic",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            `Follow the wiki-compile skill. Compile or update interlinked Markdown wiki pages from second-brain memory${args ? ` about: ${args}` : " for recent work/research"}. In Code Mode gather evidence with tools.brain.context, tools.brain.search, tools.brain.graph and tools.brain.recent (sources included); when the topic involves governed business definitions, calculations or live metrics, check certified terms with tools.brain.ontology_sources / ontology_search / ontology_describe and cite the term id/version, without editing ontology rows. Then create or update pages with tools.brain.page in an exportable scope (work or research). Pages hold distilled learnings, decisions and pointers, not copies of app data or code. Cite source/item ids, use [[wikilinks]], and flag contradictions instead of hiding them.`,
          );
        },
      });

      editor.add({
        name: "lint",
        description: "Lint second-brain memory and wiki pages for contradictions/staleness",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            `Follow the wiki-lint skill. Review second-brain memory${args ? ` about: ${args}` : " and recent pages"} for contradictions, stale claims, missing cross-references and unsupported statements. In Code Mode use tools.brain.recent, tools.brain.context, tools.brain.get, tools.brain.graph and tools.brain.search within your accessible scopes. When a claim concerns a governed business definition, certified calculation or live metric, verify it against tools.brain.ontology_sources / ontology_search / ontology_describe and flag contradictions with the certified term id/version; never edit, certify or deprecate ontology rows from lint. Link conflicts with tools.brain.link(type="contradicts"), propose revise/retract fixes, and ask before applying destructive changes.`,
          );
        },
      });

      editor.add({
        name: "consolidate",
        description: "Consolidate recent memories into observations/lessons/mental models",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(
            sessionID,
            prompt,
            delivery,
            `Follow the brain-consolidate skill. Consolidate recent memories${args ? ` about: ${args}` : ""} in scopes you can read: in Code Mode inspect tools.brain.recent (items + handoffs), read relevant items with tools.brain.get, create or update evidence-backed observations/lessons/decisions/mental models with tools.brain.remember/tools.brain.revise, link evidence edges with tools.brain.link (derived_from), and flag contradictions. Ontology terms and calculations are governed definitions, not memories: do not copy them into items; if a consolidated learning references one, cite the ontology term id/version (verify with tools.brain.ontology_search / ontology_describe) and never edit or certify ontology rows. Store distilled learnings and pointers, not copies of data or code. Do not fabricate or duplicate; writes briefly queue for autonomous Council review (no owner approval needed unless an owner-routing rule routes them).`,
          );
        },
      });

      editor.add({
        name: "second-brain-init",
        description: "Wire this project into Second Brain (AGENTS.md section + project memory)",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = argsOf(prompt);
          await submit(sessionID, prompt, delivery, buildSecondBrainInitPrompt(args));
        },
      });
    });

    // Make OpenCode's built-in `/init` (guided AGENTS.md setup) Second Brain-aware:
    // append project wiring + memory seeding instructions to its prompt.
    // Every admitted prompt also cancels any queued (not yet running) idle dream
    // for that session: work resumed, so the stale idle pass must not run.
    await ctx.session.hook("prompt", async (event) => {
      try {
        const sessionID = String(event.sessionID ?? "");
        if (sessionID) {
          activeSessions.add(sessionID);
          await cancelQueuedDreams(getPool(), sessionID);
        }
      } catch (error) {
        warnHook(error);
      }
      const text = event.prompt?.text;
      if (typeof text !== "string") return;
      const augmented = augmentInitPrompt(text);
      if (augmented !== text) event.prompt.text = augmented;
    });

    // Server RPC consumed by the OpenCode Desktop GUI plugin (server-rpc capability).
    // The GUI never opens Postgres or opencode.db; every read/write goes through
    // these owner-level handlers with validation and audit.
    const rpcRegistration = await ctx.rpc.register(BrainRpc, createBrainRpcHandlers());

    // Dreams: when an eligible top-level session finishes model work and has no
    // background work, queue a dream after the configured idle delay (10 min by
    // default so the provider prompt cache has expired). Timers live in the
    // durable Postgres queue; the scheduler owns dispatch, catch-up and retries.
    let telemetryScheduler: ReturnType<typeof startTelemetryScheduler> | null = null;
    const idleHook = await ctx.session.hook("experimental.idle", async (event) => {
      if (BACKGROUND_DISABLED) return;
      try {
        const sessionID = String(event.sessionID ?? "");
        if (sessionID) activeSessions.delete(sessionID);
        if (Array.isArray(event.background) && event.background.length > 0) return;
        if (!sessionID) return;
        await enqueueIdleDream(getPool(), sessionID);
        telemetryScheduler?.requestIdleSync();
        const scoreTimer = setTimeout(() => {
          void scoreSessionMemoryHelp(getPool(), sessionID, { sourceId: insightSourceId }).catch(() => undefined);
        }, 4_000);
        scoreTimer.unref?.();
      } catch (error) {
        warnHook(error);
      }
    });

    const councilMessenger: CouncilSessionMessenger = {
      async getSession(sessionId) {
        try {
          const session = await ctx.session.get({ sessionID: sessionId });
          if (!session) return null;
          const modelRef = session.model as
            | { providerID?: string; id?: string; variant?: string }
            | undefined;
          return {
            id: String(session.id),
            directory: session.location?.directory ?? null,
            title: session.title ?? null,
            archived: Boolean(session.time?.archived),
            agent: session.agent ?? null,
            provider: modelRef?.providerID ?? null,
            model: modelRef?.providerID && modelRef?.id
              ? `${modelRef.providerID}/${modelRef.id}${modelRef.variant && modelRef.variant !== "default" ? `#${modelRef.variant}` : ""}`
              : null,
            busy: activeSessions.has(sessionId),
          };
        } catch {
          return null;
        }
      },
      async generate(input) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`timeout after ${input.timeoutMs}ms`)), input.timeoutMs);
            if (timer && typeof (timer as any).unref === "function") (timer as any).unref();
          });
          const res = await Promise.race([
            ctx.session.generate({ sessionID: input.sessionId, prompt: input.prompt }),
            timeout,
          ]);
          const tokens = res?.tokens && typeof res.tokens === "object"
            ? (res.tokens as unknown as Record<string, unknown>)
            : {};
          const cost = Number((res as { cost?: unknown } | null)?.cost ?? 0);
          return {
            text: String(res?.text ?? ""),
            tokens,
            cost: Number.isFinite(cost) ? cost : 0,
          };
        } finally {
          if (timer) clearTimeout(timer);
        }
      },
    };

    let backgroundRuntime: BackgroundRuntime | null = null;
    let poolCleanupOwned = BACKGROUND_DISABLED;
    let cleanedUp = false;
    if (!BACKGROUND_DISABLED) {
      let runtime = getBackgroundRuntime();
      if (!runtime) {
        const pool = getPool();
        const stopDreamScheduler = startDreamScheduler(pool);
        const stopCouncilScheduler = startCouncilScheduler(pool, { messenger: councilMessenger });
        const stopOntologyScheduler = startOntologyScheduler(pool);
        const sharedTelemetryScheduler = startTelemetryScheduler(pool, {
          config: telemetryConfig,
          sourceId: insightSourceId,
          onTick: async () => {
            await runInsightsMaintenance(pool, { telemetryConfig, sourceId: insightSourceId });
          },
        });
        runtime = {
          refs: 0,
          telemetryScheduler: sharedTelemetryScheduler,
          stop: async () => {
            await sharedTelemetryScheduler.stop().catch(() => undefined);
            await stopDreamScheduler().catch(() => undefined);
            await stopCouncilScheduler().catch(() => undefined);
            await stopOntologyScheduler().catch(() => undefined);
          },
        };
        setBackgroundRuntime(runtime);
      }
      runtime.refs += 1;
      backgroundRuntime = runtime;
      telemetryScheduler = runtime.telemetryScheduler;
    }

    // Inject a compact, scope-filtered briefing into each model request for granted agents.
    await ctx.session.hook("context", async (event) => {
      try {
        const agentId = String(event.agent ?? "");
        if (!agentId) return;
        const alreadyInjected = event.system?.some(
          (part: { metadata?: Record<string, unknown> }) =>
            part?.metadata?.source === "second-brain",
        );
        if (alreadyInjected) return;
        const pool = getPool();
        const access = await loadAccess(pool, agentId);
        const briefing = await buildBriefing(pool, access);
        if (!briefing) return;
        event.system.push({
          type: "text",
          text: briefing,
          metadata: { source: "second-brain" },
        });
      } catch (error) {
        warnHook(error);
      }
    });

    // Preserve Second Brain context across compaction summaries and checkpoint
    // a dream/capture before long-session context is compacted.
    await ctx.session.hook("compaction", async (event) => {
      try {
        const sessionID = String(event.sessionID ?? "");
        if (sessionID) {
          await enqueueIdleDream(getPool(), sessionID, { source: "compaction" }).catch((error) => {
            warnHook(error);
          });
        }
        const agentId = String(event.agent ?? "");
        if (!agentId) return;
        const alreadyInjected = event.system?.some(
          (part: { metadata?: Record<string, unknown> }) =>
            part?.metadata?.source === "second-brain-compaction",
        );
        if (alreadyInjected) return;
        const pool = getPool();
        const access = await loadAccess(pool, agentId);
        if (!access.grants.some((grant) => grant.canRead)) return;
        event.system.push({
          type: "text",
          text: "<second-brain-compaction>When summarizing this conversation for compaction, preserve: the user's goal and constraints; decisions and their rationale; open tasks and next steps; files/commands touched; any Second Brain item ids cited; unresolved contradictions or questions. Do not invent memory contents.</second-brain-compaction>",
          metadata: { source: "second-brain-compaction" },
        });
      } catch (error) {
        warnHook(error);
      }
    });

    return async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (backgroundRuntime) {
        const runtime = backgroundRuntime;
        backgroundRuntime = null;
        runtime.refs = Math.max(0, runtime.refs - 1);
        if (runtime.refs === 0) {
          if (getBackgroundRuntime() === runtime) setBackgroundRuntime(null);
          await runtime.stop();
          poolCleanupOwned = true;
        }
      }
      await idleHook.dispose().catch(() => undefined);
      await rpcRegistration.dispose().catch(() => undefined);
      // One plugin instance disposing must not end the shared pool used by the
      // remaining locations/schedulers; only the last process-level owner closes it.
      if (poolCleanupOwned) await closePool().catch(() => undefined);
    };
  },
});
