#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { readdirSync } from "node:fs";
import { stdin as input, stdout as output } from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPool, closePool } from "./core/db.ts";
import {
  loadConfig,
  updateCouncilConfig,
  updateDreamsConfig,
  updateModelsConfig,
  type CouncilConfigPatch,
  type CouncilMode,
  type CouncilSeatKey,
  type DreamsConfigPatch,
  type EmbeddingsProvider,
  type ModelsConfigPatch,
  updateTelemetryConfig,
  type TelemetryConfigPatch,
} from "./core/config.ts";
import { BrainError, errorMessage } from "./core/errors.ts";
import { migrate, schemaVersion } from "./core/migrate.ts";
import { seedDefaults } from "./core/seed.ts";
import {
  canReadItem,
  describeAccess,
  findScope,
  listScopes,
  loadAccess,
  OWNER_AGENT_ID,
  requireScope,
} from "./core/policy.ts";
import {
  approvePageDraft,
  approvePendingEpisode,
  approvePendingItem,
  contextBundle,
  editPageDraft,
  getBrainObject,
  getPageDraftById,
  getStats,
  listPendingEpisodes,
  listPendingPageDrafts,
  listPendingReview,
  listRecentAudit,
  recordAudit,
  rejectPageDraft,
  rejectPendingEpisode,
  rejectPendingItem,
  rememberItem,
  retractItem,
  reviseItem,
  saveEpisode,
  savePage,
  saveSource,
  exportVault,
  recentBrain,
  searchBrain,
  checkAnswerability,
  graphExplore,
  graphFindPath,
  setVerified,
  type ItemKind,
} from "./core/memory.ts";
import { getOwnerPolishRequest, listOwnerPolishRequests } from "./core/owner-polish.ts";
import { sweepOntologySchedule } from "./core/ontology-schedule.ts";
import { buildGraphProjection, getGraphStatus } from "./core/graph.ts";
import { exploreOntologyFromNode, resolveOntologyGraphSeed } from "./core/ontology-graph.ts";
import {
  formatTelemetrySummary,
  getTelemetrySummary,
  listTelemetrySources,
  syncTelemetry,
} from "./core/telemetry.ts";
import {
  formatMemoryImpact,
  getMemoryImpact,
  getSessionMemoryHelp,
  recordInsightFeedback,
  runInsightsMaintenance,
  scoreSessionMemoryHelp,
} from "./core/insights.ts";
import {
  cancelDream,
  formatDreamRunSummary,
  formatDreamsStatus,
  getDreamsStatus,
  runDreamsNow,
} from "./core/dreams.ts";
import { runEval, runEvalLift, type EvalCase } from "./core/eval.ts";
import {
  addOntologyLink,
  addOntologySource,
  describeOntologyObject,
  getOntologyEntityDetail,
  getOntologyOverview,
  getOntologyTermDetail,
  listOntologyCompileRuns,
  listOntologyEntities,
  listOntologyJoins,
  listOntologyLinks,
  listOntologyQueries,
  listOntologySources,
  listOntologyTerms,
  loadOntologyConfig,
  loadOntologySource,
  removeOntologyLink,
  removeOntologySource,
  resolveOntologyTerm,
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
import { formatOntologyQueryResult, runOntologyQuery } from "./core/ontology-sql.ts";
import {
  formatOntologyDescribe,
  formatOntologySearch,
} from "./core/format.ts";
import { embedPending, embedTexts, checkEmbeddingHealth } from "./core/embed.ts";
import { testDecisionProvider } from "./core/decisions.ts";
import { getModelsStatus, reembedAllModelEmbeddings } from "./core/models.ts";
import {
  cancelCouncilRun,
  councilConfigInfo,
  curateCouncilRun,
  getCouncilRunDetail,
  getCouncilStatus,
  listCouncilRuns,
  listDreamCouncilTargets,
  listPendingCouncilTargets,
  listRunsMissingCuration,
  resetCouncilCircuit,
  restoreCouncilRun,
  retryCouncilRun,
  retryDeferredCouncilRuns,
  runCouncilTargetNow,
  sweepCouncilRuns,
  type CouncilRunDetail,
  type RunCouncilTargetOptions,
} from "./core/council.ts";
import { buildCouncilPolicySnapshot, councilPolicyVersion } from "./core/council-policy.ts";
import { getCouncilCalibration } from "./core/council-feedback.ts";
import {
  cancelRevisionRequest,
  getRevisionShow,
  listRevisionRequests,
  requestFreshRevisionForTarget,
  requestRevisionForCompletedRun,
  type RevisionTargetKind,
} from "./core/council-revisions.ts";
import {
  backfillModelCalls,
  defaultModelCallRetentionDays,
  pruneModelCalls,
  queryModelCalls,
} from "./core/model-calls.ts";
import {
  describeOpenCodeGoCredential,
  embeddingOverrideConfig,
  sanitizeProviderError,
} from "./core/model-providers.ts";
import { setupBrain, uninstallBrain, type SetupOptions } from "./core/setup.ts";
import {
  createBackup,
  readBackupManifest,
  restoreBackup,
  restoreBackupConfig,
} from "./core/backup.ts";
import { readJsonFile, resolveAppPaths } from "./core/app-paths.ts";
import {
  formatAnswerability,
  formatContext,
  formatEpisode,
  formatGetResult,
  formatGraphExplore,
  formatGraphPath,
  formatItem,
  formatPage,
  formatRecent,
  formatSearchHits,
} from "./core/format.ts";
import { normalizeAliases, redactSecrets, summarizeText } from "./core/text.ts";

interface Parsed {
  pos: string[];
  flags: Map<string, string | boolean>;
}

function parse(argv: string[]): Parsed {
  const pos: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const name = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags.set(name, next);
          i += 1;
        } else {
          flags.set(name, true);
        }
      }
    } else {
      pos.push(arg);
    }
  }
  return { pos, flags };
}

function str(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name);
  return typeof value === "string" ? value : undefined;
}

function bool(flags: Map<string, string | boolean>, name: string): boolean {
  const value = flags.get(name);
  return value === true || value === "true" || value === "1";
}

function int(flags: Map<string, string | boolean>, name: string): number | undefined {
  const raw = str(flags, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new BrainError("invalid", `--${name} must be a number.`);
  return value;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function csvList(flags: Map<string, string | boolean>, name: string): string[] | undefined {
  if (!flags.has(name)) return undefined;
  const raw = str(flags, name) ?? "";
  return raw.split(",").map((value) => value.trim()).filter(Boolean);
}

function requireSchema(version: number): void {
  if (version < 1) {
    throw new BrainError("config", "Database is not initialized. Run: brain init");
  }
}

function usage(): void {
  console.log(`brain - personal second brain & scoped agent memory

Usage: brain <command> [options]

Setup / health
  setup [--yes] [--dry-run] [--gui auto|on|off] [--restore <backup-dir>] [--force]
        [--opencode-dir <dir>] [--data-dir <dir>] [--pg-port N]
        [--council-model M] [--dreams-model M] [--ontology-model M]
        [--embedding-provider opencode-go|custom|local] [--embedding-model M]
        [--embedding-url URL] [--embedding-api-key-env NAME] [--embedding-api-key KEY]
        [--triage yes|no]
                              One-command install: Docker DB, config, plugin, skills, agents
  upgrade [--yes]             Upgrade managed app files and run migrations (keeps settings)
  uninstall [--yes]           Remove plugin/skills/agents/AGENTS block (keeps data & backups)
  backup create [--output DIR] [--include-config]
  backup list                 List local backup bundles
  backup restore <dir> [--force] [--restore-config]
  backup verify <dir>         Verify backup checksums and manifest
  restore <dir>               Alias for backup restore
  init                        Apply migrations and seed default scopes/agents/grants
  migrate                     Apply pending migrations
  status                      Show counts and embedding health
  doctor                      Check config, DB, pgvector, pgGraph, embeddings and decisions
  models status [--json]      Show embeddings/decisions/dreams providers, state and health
  models test embeddings|decisions [--provider opencode-go|custom|local] [--model M]
  models config --embeddings-provider opencode-go|custom|local --embeddings-model M ...
  models reembed --confirm    Full re-embed of memory chunks + ontology docs (active provider)
  council status [--json]     Autonomy Review Council config, queue, seats and circuit state
  council config [...]        Update council enabled/mode/seats/auto policy in brain.json
  council run (--item ID | --episode ID | --dream-run ID | --term ID | --join ID | --pending [--limit N]) [--mode shadow|auto] [--force] [--json]
  council list [--status S] [--final-action A] [--source K] [--limit N] [--json]
  council show <runId> [--json] | retry <runId> | cancel <runId> | restore <runId> | sweep [--once]
  council revisions [--status S] [--target-kind K] [--target-id ID] [--limit N] [--json]
  council revision show <id> [--json] | cancel <id> | request <runId> | fresh <targetKind> <targetId>
  council calibration [--days N] [--json] | curate <runId> | curate --missing [--limit N]
  embed [--all|--reembed-all] [--limit N] [--batch-size N]
  onboard                     Interactive seed of owner profile + projects

Access control
  scopes list
  scopes add <slug> <name> [--sensitivity 1-4] [--exportable]
  agents list
  agents register <id> [--name <name>] [--kind agent|service]
  grants list [--agent <id>]
  grants grant <agent> <scope> [--read] [--write] [--review] [--max-sensitivity 1-4]
  grants revoke <agent> <scope>

Memory
  remember --kind <kind> --title <title> --scope <scope> [--body <text>] [--alias a,b] [--sensitivity N]
  search <query> [--scope <slug>] [--kind <kind>] [--limit N] [--json]
  get <id|slug> [--json]
  context <topic> [--depth 1|2] [--limit N] [--json]
  graph status [--json]               pgGraph projection/sync status
  graph rebuild                       Rebuild pgGraph projection from items/edges
  graph explore <id> [--depth 1-5] [--edge-types a,b] [--limit N] [--no-ontology] [--json]
  graph path <from> <to> [--max-depth N] [--edge-types a,b] [--no-ontology] [--json]
  revise <id> [--title <title>] [--body <text>] [--alias a,b] [--reason <text>]
  retract <id> [--reason <text>]
  verify <id|slug> [--by owner]       Owner certification (verified=true)
  unverify <id|slug>
  answerable <question> [--agent <id>] [--json]
  handoff --summary <text> --scope <scope> [--title <title>]
  recent [--scope <slug>] [--kind <kind>] [--days N] [--limit N] [--json]
  source-add --title <title> --scope <scope> (--file <path> | --body <text>) [--uri <uri>] [--kind <kind>] [--sensitivity N]
  page-save --title <title> --scope <scope> [--slug <slug>] [--alias a,b] [--file <path>] [--body <text>]
  export [--out <dir>] [--scope <slug>]   Export compiled pages for exportable scopes to Markdown vault
  eval <cases.jsonl> [--json]         Retrieval/answerability/leak eval harness
  eval-lift <cases.jsonl> [--runs N] [--case id] [--json]
                                      LLM answer A/B lift vs memoryless baseline

Sessions, telemetry & dreams
  telemetry sync [--db <path>] [--force] [--source-id ID] [--json]
                                      Aggregate local OpenCode session telemetry into Postgres
  telemetry summary [--days N] [--project <dir>] [--agent <id>] [--source-id ID] [--json]
                                      Show session/model/agent analytics from Postgres
  telemetry impact [--days N] [--agent <id>] [--project <dir>] [--source-id ID] [--json]
                                      Memory Help Score, judge coverage, missed opportunities, tuning signals
  telemetry session <sessionId> [--json]
                                      Per-turn memory help outcomes, signals, judge verdict, owner feedback
  telemetry feedback <sessionId> <helped|not_helped> [--turn <turnId>] [--note <text>] [--json]
                                      Record owner feedback for calibrating the score
  telemetry rescore [--session <id>] [--db <path>] [--limit N] [--json]
                                      Recompute deterministic scores + run pending judge/missed maintenance
  telemetry miss [--session <id>] [--days N] [--json]
                                      Show missed-opportunity flags and candidate matches
  telemetry sources [--json]          List telemetry sync sources and last status
  telemetry config [--auto-sync true|false] [--sync-interval-ms N] [--retention-days N]
                   [--judge-enabled true|false] [--judge-model M] [--judge-mode all|ambiguous]
                   [--judge-max-calls-per-day N] [--judge-max-sensitivity 1-4]
                   [--missed-semantic true|false] [--missed-min-similarity 0.3-0.95] [--json]
                                      Read/update telemetry, judge and retention settings in brain.json
  dreams status [--json]              Show dream config, queue, running/recent runs
  dreams run [--session <id>] [--limit N] [--days N] [--all] [--archived] [--full] [--dry-run] [--json]
             [--db <path>] [--model <provider/model#variant>] [--agent <id>] [--timeout N]
                                      Run dreams for missed memories + handoff checks;
                                      --full mines the whole session history in chronological segments;
                                      proposals are queued as pending_review
  dreams cancel <id>                  Cancel a queued (not yet running) dream
  dreams config [--enabled true|false] [--idle-ms N] [--model <model#variant>] [--agent <id>]
                [--concurrency 1] [--retention-days N] [--timeout N] [--poll-ms N]
                                      Read/update dream settings in brain.json
  ontology ...               Governed ontology layer: sources, introspect, profile, compile,
                             terms/certify, SQL attributes, joins, test queries, history
  sessions mine|status                Deprecated aliases for 'dreams run' and 'dreams status'

Review
  review list [--scope <slug>] [--json]
  review show <id>                    Full pending item/handoff/page draft (+ old version if it supersedes one)
  review approve <id>
  review reject <id> [--reason <text>]
  review approve-all [--scope <slug>] [--yes]
  review reject-all [--scope <slug>] [--reason <text>] [--yes]
  polish [list|show <id>] [--target-kind K] [--target-id ID] [--status S] [--json]   Owner polish status/diff
  review interactive [--scope <slug>]  Walk the queue with approve/reject/skip/quit

Maintenance
  embed [--all] [--limit N] [--batch-size N]
  lint
  audit [--agent <id>] [--limit N]`);
}

async function cmdInit(): Promise<void> {
  const pool = getPool();
  const migrations = await migrate(pool);
  const applied = migrations.filter((m) => m.applied);
  const seed = await seedDefaults(pool);
  console.log(`Migrations: ${applied.length} applied (${migrations.length} total)`);
  for (const migration of applied) console.log(`  + ${migration.version} ${migration.name}`);
  console.log(
    `Seed: scopes +${seed.scopesInserted}, agents +${seed.agentsInserted}, grants +${seed.grantsInserted}`,
  );
}

async function cmdMigrate(): Promise<void> {
  const pool = getPool();
  const migrations = await migrate(pool);
  const applied = migrations.filter((m) => m.applied);
  console.log(applied.length === 0 ? "Already up to date." : `Applied: ${applied.map((m) => m.name).join(", ")}`);
}

async function cmdStatus(): Promise<void> {
  const pool = getPool();
  const version = await schemaVersion(pool);
  if (version < 1) {
    console.log(`Database not initialized (schema version ${version}). Run: brain init`);
    return;
  }
  const stats = await getStats(pool);
  console.log("Second Brain status");
  console.log(`  app version    : ${packageVersion()}`);
  console.log(`  schema version : ${version}`);
  for (const [key, value] of Object.entries(stats)) {
    console.log(`  ${key.padEnd(15)}: ${value}`);
  }
  const health = await checkEmbeddingHealth();
  console.log(`  embeddings     : ${health.ok ? health.detail : `unavailable (${health.detail})`}`);
  try {
    const cs = await getCouncilStatus(pool, loadConfig());
    console.log(`  council        : ${cs.enabled ? cs.mode : "disabled"} (${cs.queue.queued} queued, ${cs.queue.running} running, ${cs.queue.retryWait} deferred/retry)`);
  } catch {
    // ignore
  }
  try {
    const calls = await queryModelCalls(pool, { days: 1, limit: 1 });
    console.log(`  model calls 24h: ${calls.totals.calls} call(s), est $${calls.totals.costUsd.toFixed(4)}`);
  } catch {
    // ignore
  }
}

async function cmdDoctor(): Promise<number> {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  let config;
  try {
    config = loadConfig();
    checks.push({ name: "config", ok: true, detail: config.configPath });
  } catch (error) {
    checks.push({ name: "config", ok: false, detail: errorMessage(error) });
    for (const check of checks) console.log(`${check.ok ? "OK  " : "FAIL"} ${check.name}: ${check.detail}`);
    return 1;
  }

  const maskedDb = config.databaseUrl.replace(/:\/\/([^:]+):([^@]+)@/, "://$1:***@");
  checks.push({ name: "database-url", ok: true, detail: maskedDb });

  let pool;
  try {
    pool = getPool();
    const version = await schemaVersion(pool);
    checks.push({
      name: "schema",
      ok: version >= 19,
      detail: version >= 19 ? `version ${version}` : version >= 1 ? `version ${version} (expected 19; run: brain migrate)` : "not initialized (run: brain init)",
    });
    const ext = await pool.query<{ extname: string; extversion: string }>(
      "SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_trgm') ORDER BY extname",
    );
    const names = ext.rows.map((row) => `${row.extname}@${row.extversion}`).join(", ");
    checks.push({
      name: "extensions",
      ok: ext.rows.some((row) => row.extname === "vector") && ext.rows.some((row) => row.extname === "pg_trgm"),
      detail: names || "missing vector/pg_trgm",
    });
    const rls = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname IN ('items', 'pages', 'episodes', 'sources', 'chunks', 'edges', 'item_revisions', 'audit_log',
                          'telemetry_sync_runs', 'telemetry_sessions', 'telemetry_usage', 'telemetry_tools', 'mining_scans',
                          'dream_runs', 'brain_notifications',
                          'ontology_sources', 'ontology_entities', 'ontology_columns', 'ontology_joins', 'ontology_terms',
                          'ontology_term_columns', 'ontology_sql_attributes', 'ontology_versions', 'ontology_links',
                          'ontology_search_docs', 'ontology_queries', 'ontology_compile_runs', 'embedding_state',
                          'council_runs', 'council_reviews', 'model_calls', 'council_decision_events',
                          'council_revision_requests', 'page_drafts', 'owner_polish_requests',
                          'ontology_graph_nodes', 'ontology_graph_edges',
                          'ontology_graph_item_links', 'ontology_graph_page_links',
                          'council_runtime_state', 'council_reconsiderations',
                          'telemetry_sources', 'memory_retrieval_events', 'memory_help_scores', 'memory_insight_feedback')
        ORDER BY relname`,
    );
    const rlsEnabled = rls.rows.filter((row) => row.relrowsecurity).length;
    const role = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_roles WHERE rolname IN ('brain_reader', 'brain_graph_reader') AND NOT rolsuper AND NOT rolbypassrls",
    );
    const roleCount = Number(role.rows[0]?.count ?? 0);
    checks.push({
      name: "rls",
      ok: rlsEnabled === 45 && roleCount === 2,
      detail: `${rlsEnabled}/45 tables protected; brain_reader=${roleCount >= 1 ? "yes" : "no"}; graph_reader=${roleCount >= 2 ? "yes" : "no"}`,
    });
    try {
      const graph = await getGraphStatus(pool);
      const graphOk =
        Boolean(graph.extensionVersion) &&
        graph.schemaStatus === "current" &&
        graph.registeredTables.length > 0 &&
        graph.registeredEdges.length > 0;
      checks.push({
        name: "pggraph",
        ok: graphOk,
        detail: graph.extensionVersion
          ? `graph@${graph.extensionVersion}; ${graph.nodeCount} nodes / ${graph.edgeCount} directed edges; schema=${graph.schemaStatus}; sync=${graph.syncMode}/${graph.syncStatus}; pending=${graph.pendingSyncRows}`
          : "extension missing",
      });
    } catch (error) {
      checks.push({ name: "pggraph", ok: false, detail: errorMessage(error) });
    }
    const stats = await getStats(pool);
    checks.push({
      name: "pending-review",
      ok: true,
      detail: `${stats.pendingReview} item(s) awaiting review`,
    });
    checks.push({
      name: "vectors",
      ok: true,
      detail: `${stats.embeddedChunks}/${stats.chunks} chunks embedded`,
    });
    try {
      const onto = await getOntologyOverview(pool);
      checks.push({
        name: "ontology",
        ok: true,
        detail: `${onto.sources.length} source(s); ${onto.totals.certified_terms ?? 0} certified term(s); ${onto.pendingReview} pending review; ${onto.totals.queries ?? 0} logged query(ies)`,
      });
    } catch (error) {
      checks.push({ name: "ontology", ok: false, detail: errorMessage(error) });
    }
  } catch (error) {
    checks.push({ name: "database", ok: false, detail: errorMessage(error) });
  }

  const health = await checkEmbeddingHealth(config);
  checks.push({ name: "embeddings", ok: health.ok, detail: health.detail });
  try {
    const models = await getModelsStatus(pool!, config);
    const e = models.embeddings;
    const stateOk =
      e.matches.memory_chunks &&
      e.matches.ontology_docs &&
      e.pending.memoryChunks === 0 &&
      e.pending.ontologyDocs === 0;
    checks.push({
      name: "embedding-state",
      ok: stateOk,
      detail: `${e.provider}/${e.model} (${e.dim} dims); memory ${e.matches.memory_chunks ? "match" : "stale"} (${e.pending.memoryChunks} pending); ontology ${e.matches.ontology_docs ? "match" : "stale"} (${e.pending.ontologyDocs} pending)`,
    });
    const dec = await testDecisionProvider(config, {
      timeoutMs: 15_000,
      db: pool!,
      telemetry: { feature: "doctor", operation: "decision_test", actor: "doctor" },
    });
    checks.push({
      name: "decisions",
      ok: dec.ok,
      detail: dec.ok ? `${dec.provider}/${dec.model} ok in ${dec.latencyMs}ms` : `${dec.provider}/${dec.model} failed: ${dec.error}`,
    });
  } catch (error) {
    checks.push({ name: "models", ok: false, detail: errorMessage(error) });
  }
  try {
    const cs = await getCouncilStatus(pool!, config);
    const queue = `${cs.queue.queued} queued, ${cs.queue.running} running, ${cs.queue.retryWait} deferred/retry, ${cs.queue.failed} failed`;
    const totals = `auto ${cs.recent.autoApproved + cs.recent.autoRejected}, owner-routed ${cs.recent.escalated}, shadow ${cs.recent.shadowRecorded}`;
    checks.push({
      name: "council",
      ok: cs.enabled ? cs.agentFilesOk : true,
      detail: cs.enabled
        ? `${cs.mode}; ${queue}; ${totals}; owner-routing rules ${cs.ownerRouting?.rules?.length ?? 0}; reconsiderations ${cs.reconsiderations?.watching ?? 0} watching; agents ${cs.agentFilesOk ? "ok" : `missing ${cs.missingAgentFiles.join(", ")}`}${cs.circuitOpen ? `; circuit open until ${cs.circuitOpenUntil}` : ""}`
        : `disabled (modules ready; mode ${cs.mode}; ${queue}; agents ${cs.agentFilesOk ? "installed" : `missing ${cs.missingAgentFiles.length}`})`,
    });
  } catch (error) {
    checks.push({ name: "council", ok: false, detail: errorMessage(error) });
  }
  try {
    const tc = config.telemetry;
    const sources = await listTelemetrySources(pool!);
    const latest = sources[0];
    const checked = latest?.last_checked_at ? new Date(String(latest.last_checked_at)).getTime() : 0;
    const stale = Boolean(tc.enabled && tc.autoSync && checked > 0 && Date.now() - checked > Math.max(tc.syncIntervalMs * 2, 300_000));
    const sourceError = latest?.last_error ? String(latest.last_error) : "";
    checks.push({
      name: "telemetry",
      ok: !stale && !sourceError,
      detail: `auto-sync ${tc.autoSync ? "on" : "off"} every ${Math.round(tc.syncIntervalMs / 60000)}m; retention ${tc.retentionDays === 0 ? "forever" : tc.retentionDays + "d"}; judge ${tc.judge.enabled ? `${tc.judge.model} (${tc.judge.mode})` : "off"}; sources ${sources.length}${latest ? `; last checked ${formatWhen(latest.last_checked_at)}${sourceError ? `; error ${sourceError.slice(0, 120)}` : ""}` : "; none synced yet"}${stale ? "; stale (>2x interval)" : ""}`,
    });
  } catch (error) {
    checks.push({ name: "telemetry", ok: false, detail: errorMessage(error) });
  }
  try {
    const calls = await queryModelCalls(pool!, { days: 1, limit: 1 });
    checks.push({
      name: "model-calls",
      ok: true,
      detail: `24h: ${calls.totals.calls} call(s), ${calls.totals.errors} error(s), ${calls.totals.inputTokens}/${calls.totals.outputTokens} tokens, est $${calls.totals.costUsd.toFixed(4)}${calls.totals.unknownCostCalls ? `; ${calls.totals.unknownCostCalls} unknown-pricing` : ""} (pricing as of ${calls.pricingAsOf})`,
    });
  } catch (error) {
    checks.push({ name: "model-calls", ok: false, detail: errorMessage(error) });
  }

  for (const check of checks) {
    console.log(`${check.ok ? "OK  " : "FAIL"} ${check.name}: ${check.detail}`);
  }
  return checks.every((check) => check.ok) ? 0 : 1;
}

async function cmdScopes(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "list";
  if (sub === "list") {
    const scopes = await listScopes(pool);
    for (const scope of scopes) {
      console.log(
        `${scope.slug.padEnd(12)} sens=${scope.defaultSensitivity} export=${scope.exportable ? "yes" : "no "}  ${scope.name} — ${scope.description}`,
      );
    }
    return;
  }
  if (sub === "add") {
    const slug = parsed.pos[2];
    const name = parsed.pos[3];
    if (!slug || !name) throw new BrainError("invalid", "Usage: brain scopes add <slug> <name> [--sensitivity N] [--exportable]");
    const sensitivity = int(parsed.flags, "sensitivity") ?? 2;
    if (!Number.isInteger(sensitivity) || sensitivity < 1 || sensitivity > 4) {
      throw new BrainError("invalid", "--sensitivity must be an integer 1-4.");
    }
    await pool.query(
      `INSERT INTO scopes (slug, name, description, default_sensitivity, exportable)
       VALUES ($1, $2, $3, $4, $5)`,
      [slug, name, str(parsed.flags, "description") ?? "", sensitivity, bool(parsed.flags, "exportable")],
    );
    console.log(`Scope added: ${slug}`);
    return;
  }
  throw new BrainError("invalid", `Unknown scopes subcommand: ${sub}`);
}

async function cmdAgents(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "list";
  if (sub === "list") {
    const result = await pool.query<{ id: string; name: string; kind: string; notes: string }>(
      "SELECT id, name, kind, notes FROM agents ORDER BY id",
    );
    for (const row of result.rows) {
      console.log(`${row.id.padEnd(14)} ${row.kind.padEnd(7)} ${row.name} — ${row.notes}`);
    }
    return;
  }
  if (sub === "register") {
    const id = parsed.pos[2];
    if (!id) throw new BrainError("invalid", "Usage: brain agents register <id> [--name <name>] [--kind agent|service]");
    const name = str(parsed.flags, "name") ?? id;
    const kind = str(parsed.flags, "kind") ?? "agent";
    if (!["agent", "service"].includes(kind)) throw new BrainError("invalid", "--kind must be agent or service.");
    await pool.query(
      `INSERT INTO agents (id, name, kind, notes)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, notes = EXCLUDED.notes`,
      [id, name, kind, str(parsed.flags, "notes") ?? ""],
    );
    console.log(`Agent registered: ${id}`);
    return;
  }
  throw new BrainError("invalid", `Unknown agents subcommand: ${sub}`);
}

async function cmdGrants(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "list";
  if (sub === "list") {
    const agent = str(parsed.flags, "agent");
    const params: unknown[] = [];
    let where = "";
    if (agent) {
      params.push(agent);
      where = "WHERE g.agent_id = $1";
    }
    const result = await pool.query<{
      agent_id: string;
      scope: string;
      can_read: boolean;
      can_write: boolean;
      require_review: boolean;
      max_sensitivity: number;
    }>(
      `SELECT g.agent_id, s.slug AS scope, g.can_read, g.can_write, g.require_review, g.max_sensitivity
         FROM grants g JOIN scopes s ON s.id = g.scope_id
         ${where}
        ORDER BY g.agent_id, s.slug`,
      params,
    );
    if (result.rows.length === 0) {
      console.log("(no grants)");
      return;
    }
    for (const row of result.rows) {
      const bits = [row.can_read ? "read" : "", row.can_write ? "write" : ""].filter(Boolean).join("+");
      console.log(
        `${row.agent_id.padEnd(12)} ${row.scope.padEnd(12)} ${bits.padEnd(11)} maxSens=${row.max_sensitivity}${row.require_review ? " review-required" : ""}`,
      );
    }
    return;
  }
  if (sub === "grant") {
    const agent = parsed.pos[2];
    const scopeSlug = parsed.pos[3];
    if (!agent || !scopeSlug) {
      throw new BrainError("invalid", "Usage: brain grants grant <agent> <scope> [--read] [--write] [--review] [--max-sensitivity N]");
    }
    const agentRow = await pool.query("SELECT 1 FROM agents WHERE id = $1", [agent]);
    if (agentRow.rows.length === 0) {
      throw new BrainError("invalid", `Unknown agent '${agent}'. Register it first with: brain agents register ${agent}`);
    }
    const scope = await requireScope(pool, scopeSlug);
    const readFlag = bool(parsed.flags, "read");
    const writeFlag = bool(parsed.flags, "write");
    const requireReview = bool(parsed.flags, "review");
    const canRead = readFlag || (!readFlag && !writeFlag) || writeFlag;
    const canWrite = writeFlag;
    const maxSensitivity = int(parsed.flags, "max-sensitivity") ?? scope.defaultSensitivity;
    if (!Number.isInteger(maxSensitivity) || maxSensitivity < 1 || maxSensitivity > 4) {
      throw new BrainError("invalid", "--max-sensitivity must be an integer 1-4.");
    }
    await pool.query(
      `INSERT INTO grants (agent_id, scope_id, can_read, can_write, require_review, max_sensitivity)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (agent_id, scope_id) DO UPDATE
         SET can_read = EXCLUDED.can_read, can_write = EXCLUDED.can_write,
             require_review = EXCLUDED.require_review, max_sensitivity = EXCLUDED.max_sensitivity,
             updated_at = now()`,
      [agent, scope.id, canRead, canWrite, requireReview, maxSensitivity],
    );
    await recordAudit(pool, {
      agentId: OWNER_AGENT_ID,
      action: "grant_set",
      scopeSlug,
      allowed: true,
      detail: { targetAgent: agent, canRead, canWrite, requireReview, maxSensitivity },
    });
    console.log(`Granted ${agent} on ${scopeSlug}: read=${canRead} write=${canWrite} review=${requireReview} maxSens=${maxSensitivity}`);
    return;
  }
  if (sub === "revoke") {
    const agent = parsed.pos[2];
    const scopeSlug = parsed.pos[3];
    if (!agent || !scopeSlug) throw new BrainError("invalid", "Usage: brain grants revoke <agent> <scope>");
    const scope = await requireScope(pool, scopeSlug);
    const result = await pool.query("DELETE FROM grants WHERE agent_id = $1 AND scope_id = $2", [agent, scope.id]);
    await recordAudit(pool, {
      agentId: OWNER_AGENT_ID,
      action: "grant_revoke",
      scopeSlug,
      allowed: true,
      detail: { targetAgent: agent },
    });
    console.log(result.rowCount ? `Revoked ${agent} on ${scopeSlug}` : "No matching grant.");
    return;
  }
  if (sub === "show") {
    const agent = parsed.pos[2];
    if (!agent) throw new BrainError("invalid", "Usage: brain grants show <agent>");
    const access = await loadAccess(pool, agent);
    console.log(`${agent}: ${describeAccess(access)}`);
    return;
  }
  throw new BrainError("invalid", `Unknown grants subcommand: ${sub}`);
}

interface PendingReviewView {
  items: Awaited<ReturnType<typeof listPendingReview>>;
  episodes: Awaited<ReturnType<typeof listPendingEpisodes>>;
  pages: Awaited<ReturnType<typeof listPendingPageDrafts>>;
}

async function pendingReviewView(pool: ReturnType<typeof getPool>, scope?: string): Promise<PendingReviewView> {
  const items = (await listPendingReview(pool)).filter((item) => !scope || item.scopeSlug === scope);
  const episodes = (await listPendingEpisodes(pool)).filter((episode) => !scope || episode.scopeSlug === scope);
  const pages = (await listPendingPageDrafts(pool, 200)).filter((draft) => !scope || draft.scopeSlug === scope);
  return { items, episodes, pages };
}

async function formatReviewDetail(pool: ReturnType<typeof getPool>, kind: "item" | "episode" | "page", id: string): Promise<string> {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  if (kind === "page") {
    const draft = await getPageDraftById(pool, id);
    if (!draft) throw new BrainError("not_found", "Not found.");
    const lines = [
      `# Page draft: ${draft.title}`,
      `id: ${draft.id} | slug: ${draft.slug} | scope: ${draft.scopeSlug} | sensitivity: ${draft.sensitivity} | status: ${draft.status}`,
      `origin: ${draft.origin} | created by: ${draft.createdBy} | base version: ${draft.baseVersion}${draft.pageId ? ` | live page: ${draft.pageId}` : " | new page"}`,
      "",
      draft.body,
    ];
    if (draft.pageId) {
      try {
        const live = await getBrainObject(pool, owner, draft.pageId);
        if (live.type === "page") {
          lines.push("", "--- Live page (stays visible until approval) ---", live.page.body);
        }
      } catch {
        // live page may be unavailable
      }
    }
    return lines.join("\n");
  }
  if (kind === "item") {
    const got = await getBrainObject(pool, owner, id);
    if (got.type !== "item") throw new BrainError("not_found", "Not found.");
    const lines = [formatItem(got.item, got.edges)];
    const supersedesId =
      typeof got.item.metadata?.supersedesId === "string" ? got.item.metadata.supersedesId : null;
    if (supersedesId) {
      try {
        const old = await getBrainObject(pool, owner, supersedesId);
        if (old.type === "item") {
          lines.push(
            "",
            "--- Supersedes existing item ---",
            formatItem(old.item, []),
          );
        }
      } catch {
        // old item may be gone
      }
    }
    return lines.join("\n");
  }
  const result = await pool.query<{
    id: string;
    session_id: string | null;
    agent_id: string | null;
    directory: string | null;
    title: string;
    summary: string;
    scope_slug: string;
    sensitivity: number;
    ended_at: unknown;
  }>(
    `SELECT e.id, e.session_id, e.agent_id, e.directory, e.title, e.summary, s.slug AS scope_slug,
            e.sensitivity, e.ended_at
       FROM episodes e JOIN scopes s ON s.id = e.scope_id WHERE e.id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) throw new BrainError("not_found", "Not found.");
  return formatEpisode({
    id: row.id,
    sessionId: row.session_id,
    agentId: row.agent_id,
    directory: row.directory,
    title: row.title,
    summary: row.summary,
    scopeId: "",
    scopeSlug: row.scope_slug,
    sensitivity: Number(row.sensitivity),
    endedAt: row.ended_at instanceof Date ? row.ended_at.toISOString() : String(row.ended_at),
  });
}

async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

async function cmdReview(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "list";
  const scope = str(parsed.flags, "scope");

  const approveOne = async (id: string): Promise<void> => {
    const item = await pool.query("SELECT status FROM items WHERE id = $1", [id]);
    if (item.rows[0]) {
      const approved = await approvePendingItem(pool, id);
      console.log(`Approved item ${approved.id}: ${approved.title}`);
      return;
    }
    const episode = await pool.query("SELECT status FROM episodes WHERE id = $1", [id]);
    if (episode.rows[0]) {
      await approvePendingEpisode(pool, id);
      console.log(`Approved handoff ${id}`);
      return;
    }
    if (UUID_RE_CLI.test(id) && (await getPageDraftById(pool, id))) {
      const approved = await approvePageDraft(pool, id, "owner");
      console.log(`Approved page draft ${approved.draft.id}: ${approved.page.title} (live page ${approved.page.id})`);
      return;
    }
    throw new BrainError("not_found", "Not found.");
  };
  const rejectOne = async (id: string, reason: string): Promise<void> => {
    const item = await pool.query("SELECT status FROM items WHERE id = $1", [id]);
    if (item.rows[0]) {
      const rejected = await rejectPendingItem(pool, id, reason);
      console.log(`Rejected item ${rejected.id}: ${rejected.title}`);
      return;
    }
    const episode = await pool.query("SELECT status FROM episodes WHERE id = $1", [id]);
    if (episode.rows[0]) {
      await rejectPendingEpisode(pool, id, reason);
      console.log(`Rejected handoff ${id}`);
      return;
    }
    if (UUID_RE_CLI.test(id) && (await getPageDraftById(pool, id))) {
      const rejected = await rejectPageDraft(pool, id, reason, "owner");
      console.log(`Rejected page draft ${rejected.id}: ${rejected.title} (live page untouched)`);
      return;
    }
    throw new BrainError("not_found", "Not found.");
  };

  if (sub === "list") {
    const { items, episodes, pages } = await pendingReviewView(pool, scope);
    if (bool(parsed.flags, "json")) {
      printJson({ items, episodes, pages });
      return;
    }
    if (items.length === 0 && episodes.length === 0 && pages.length === 0) {
      console.log(scope ? `Review queue is empty for scope ${scope}.` : "Review queue is empty.");
      return;
    }
    if (items.length > 0) {
      console.log(`Pending items (${items.length}):`);
      for (const item of items) {
        const supersedes =
          typeof item.metadata?.supersedesId === "string" ? ` [revises ${item.metadata.supersedesId.slice(0, 8)}]` : "";
        console.log(
          `  item    ${item.id}  [${item.kind}]${supersedes} ${item.title} (scope ${item.scopeSlug}, sens ${item.sensitivity}, by ${item.createdBy}, ${item.recordedAt.slice(0, 16).replace("T", " ")}) — ${summarizeText(item.body || item.title, 140)}`,
        );
      }
    }
    if (episodes.length > 0) {
      console.log(`Pending handoffs (${episodes.length}):`);
      for (const episode of episodes) {
        console.log(
          `  handoff ${episode.id}  ${episode.title} (scope ${episode.scopeSlug}, by ${episode.agentId}, ${episode.endedAt.slice(0, 16).replace("T", " ")}) — ${summarizeText(episode.summary, 140)}`,
        );
      }
    }
    if (pages.length > 0) {
      console.log(`Pending page drafts (${pages.length}):`);
      for (const draft of pages) {
        console.log(
          `  page    ${draft.id}  ${draft.title} (slug ${draft.slug}, scope ${draft.scopeSlug}, sens ${draft.sensitivity}, origin ${draft.origin}${draft.pageId ? `, updates ${draft.pageId.slice(0, 8)}` : ", new page"}) — ${summarizeText(draft.body, 140)}`,
        );
      }
    }
    console.log("Use: brain review show <id> | approve <id> | reject <id> [--reason ..] | interactive");
    return;
  }

  if (sub === "show") {
    const id = parsed.pos[2];
    if (!id) throw new BrainError("invalid", "Usage: brain review show <id>");
    const item = await pool.query("SELECT status FROM items WHERE id = $1", [id]).catch(() => ({ rows: [] }));
    if (item.rows[0]) {
      console.log(await formatReviewDetail(pool, "item", id));
      return;
    }
    const episode = await pool.query("SELECT status FROM episodes WHERE id = $1", [id]).catch(() => ({ rows: [] }));
    if (episode.rows[0]) {
      console.log(await formatReviewDetail(pool, "episode", id));
      return;
    }
    if (UUID_RE_CLI.test(id) && (await getPageDraftById(pool, id))) {
      console.log(await formatReviewDetail(pool, "page", id));
      return;
    }
    throw new BrainError("not_found", "Not found.");
  }

  if (sub === "approve" || sub === "reject") {
    const id = parsed.pos[2];
    if (!id) throw new BrainError("invalid", `Usage: brain review ${sub} <id> [--reason <text>]`);
    if (sub === "approve") await approveOne(id);
    else await rejectOne(id, str(parsed.flags, "reason") ?? "rejected");
    return;
  }

  if (sub === "approve-all" || sub === "reject-all") {
    const { items, episodes, pages } = await pendingReviewView(pool, scope);
    if (items.length === 0 && episodes.length === 0 && pages.length === 0) {
      console.log("Review queue is empty.");
      return;
    }
    if (!bool(parsed.flags, "yes")) {
      const ok = await askYesNo(
        `${sub === "approve-all" ? "Approve" : "Reject"} ${items.length} item(s), ${episodes.length} handoff(s), and ${pages.length} page draft(s)${scope ? ` in scope ${scope}` : ""}?`,
      );
      if (!ok) {
        console.log("Cancelled.");
        return;
      }
    }
    let done = 0;
    for (const item of items) {
      if (sub === "approve-all") await approveOne(item.id);
      else await rejectOne(item.id, str(parsed.flags, "reason") ?? "rejected (bulk)");
      done += 1;
    }
    for (const episode of episodes) {
      if (sub === "approve-all") await approveOne(episode.id);
      else await rejectOne(episode.id, str(parsed.flags, "reason") ?? "rejected (bulk)");
      done += 1;
    }
    for (const page of pages) {
      if (sub === "approve-all") await approveOne(page.id);
      else await rejectOne(page.id, str(parsed.flags, "reason") ?? "rejected (bulk)");
      done += 1;
    }
    console.log(`Processed ${done} pending item(s).`);
    return;
  }

  if (sub === "interactive") {
    const { items, episodes, pages } = await pendingReviewView(pool, scope);
    if (items.length === 0 && episodes.length === 0 && pages.length === 0) {
      console.log("Review queue is empty.");
      return;
    }
    const rl = createInterface({ input, output });
    try {
      const targets: Array<{ kind: "item" | "episode" | "page"; id: string }> = [
        ...items.map((item) => ({ kind: "item" as const, id: item.id })),
        ...episodes.map((episode) => ({ kind: "episode" as const, id: episode.id })),
        ...pages.map((page) => ({ kind: "page" as const, id: page.id })),
      ];
      let index = 0;
      for (const target of targets) {
        index += 1;
        console.log(`\n===== [${index}/${targets.length}] ${target.kind} ${target.id} =====\n`);
        console.log(await formatReviewDetail(pool, target.kind, target.id));
        console.log("");
        const answer = (await rl.question("[a]pprove / [r]eject / [s]kip / [q]uit: ")).trim().toLowerCase();
        if (answer === "q" || answer === "quit") break;
        if (answer === "a" || answer === "approve") {
          await approveOne(target.id);
        } else if (answer === "r" || answer === "reject") {
          const reason = (await rl.question("Rejection reason [rejected]: ")).trim() || "rejected";
          await rejectOne(target.id, reason);
        } else {
          console.log("Skipped.");
        }
      }
    } finally {
      rl.close();
    }
    return;
  }

  throw new BrainError("invalid", `Unknown review subcommand: ${sub}`);
}

async function cmdRemember(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const kind = str(parsed.flags, "kind");
  const title = str(parsed.flags, "title");
  const scope = str(parsed.flags, "scope");
  if (!kind || !title || !scope) {
    throw new BrainError("invalid", "Usage: brain remember --kind <kind> --title <title> --scope <scope> [--body <text>]");
  }
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const result = await rememberItem(pool, access, {
    kind: kind as ItemKind,
    title,
    body: str(parsed.flags, "body") ?? "",
    scope,
    summary: str(parsed.flags, "summary"),
    sensitivity: int(parsed.flags, "sensitivity"),
    confidence: int(parsed.flags, "confidence"),
    importance: int(parsed.flags, "importance"),
    aliases: normalizeAliases(csvList(parsed.flags, "alias") ?? []),
  });
  if (bool(parsed.flags, "json")) {
    printJson(result);
    return;
  }
  console.log(formatItem(result.item, []));
  if (!result.embedded && result.chunks > 0) {
    console.log("\n(note: embedding pending; run `brain embed`)");
  }
}

async function cmdSearch(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const query = parsed.pos.slice(1).join(" ").trim();
  if (!query) throw new BrainError("invalid", "Usage: brain search <query> [--scope <slug>] [--kind <kind>] [--limit N]");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const scopeFlag = str(parsed.flags, "scope");
  const kindFlag = str(parsed.flags, "kind");
  const hits = await searchBrain(pool, access, {
    query,
    scopes: scopeFlag ? [scopeFlag] : undefined,
    kinds: kindFlag ? [kindFlag] : undefined,
    limit: int(parsed.flags, "limit"),
  });
  if (bool(parsed.flags, "json")) {
    printJson(hits);
  } else {
    console.log(formatSearchHits(hits, query));
  }
}

async function cmdGet(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const id = parsed.pos[1];
  if (!id) throw new BrainError("invalid", "Usage: brain get <id|slug>");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const result = await getBrainObject(pool, access, id);
  if (bool(parsed.flags, "json")) {
    printJson(result);
  } else {
    console.log(formatGetResult(result));
  }
}

async function cmdContext(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const topic = parsed.pos.slice(1).join(" ").trim();
  if (!topic) throw new BrainError("invalid", "Usage: brain context <topic> [--depth 1|2] [--limit N]");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const bundle = await contextBundle(pool, access, topic, {
    depth: int(parsed.flags, "depth"),
    limit: int(parsed.flags, "limit"),
  });
  if (bool(parsed.flags, "json")) {
    printJson(bundle);
  } else {
    console.log(formatContext(bundle));
  }
}

async function cmdGraph(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "status";
  if (sub === "status") {
    const status = await getGraphStatus(pool);
    if (bool(parsed.flags, "json")) {
      printJson(status);
      return;
    }
    if (!status.extensionVersion) {
      console.log("pgGraph: extension is not installed.");
      return;
    }
    console.log("pgGraph status");
    console.log(`  extension     : graph@${status.extensionVersion}`);
    console.log(`  schema        : ${status.schemaStatus}`);
    console.log(`  nodes / edges : ${status.nodeCount} / ${status.edgeCount} (directed)`);
    console.log(`  projection    : ${status.projectionMode}${status.readOnly ? " (read-only)" : ""}`);
    console.log(
      `  sync          : ${status.syncMode} / ${status.syncStatus} | pending rows: ${status.pendingSyncRows}`,
    );
    console.log(
      `  registered    : tables=[${status.registeredTables.join(", ") || "none"}] edges=[${status.registeredEdges.map((edge) => `${edge.label}:${edge.fromTable}->${edge.toTable}`).join(", ") || "none"}]`,
    );
    const pc = status.projectionCounts;
    if (pc) {
      console.log(
        `  ontology proj : nodes=${pc.ontologyNodes} edges=${pc.ontologyEdges} itemLinks=${pc.itemLinks} pageLinks=${pc.pageLinks}`,
      );
    }
    return;
  }
  if (sub === "rebuild") {
    const result = await buildGraphProjection(pool);
    console.log(
      `pgGraph rebuilt: ${result.nodesLoaded} node(s), ${result.edgesLoaded} directed edge(s) in ${result.buildTimeMs.toFixed(1)} ms`,
    );
    return;
  }
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  if (sub === "explore" || sub === "neighbors") {
    const id = parsed.pos[2];
    if (!id) {
      throw new BrainError(
        "invalid",
        "Usage: brain graph explore <id> [--depth 1-5] [--edge-types a,b] [--limit N] [--no-ontology] [--json]",
      );
    }
    const result = await graphExplore(pool, access, {
      fromId: id,
      depth: int(parsed.flags, "depth"),
      edgeTypes: csvList(parsed.flags, "edge-types"),
      limit: int(parsed.flags, "limit"),
      includeOntology: !bool(parsed.flags, "no-ontology"),
    });
    if (bool(parsed.flags, "json")) printJson(result);
    else console.log(formatGraphExplore(result));
    return;
  }
  if (sub === "path") {
    const fromId = parsed.pos[2];
    const toId = parsed.pos[3];
    if (!fromId || !toId) {
      throw new BrainError(
        "invalid",
        "Usage: brain graph path <from> <to> [--max-depth N] [--edge-types a,b] [--no-ontology] [--json]",
      );
    }
    const result = await graphFindPath(pool, access, {
      fromId,
      toId,
      maxDepth: int(parsed.flags, "max-depth"),
      edgeTypes: csvList(parsed.flags, "edge-types"),
      includeOntology: !bool(parsed.flags, "no-ontology"),
    });
    if (bool(parsed.flags, "json")) printJson(result);
    else console.log(formatGraphPath(result));
    return;
  }
  throw new BrainError("invalid", `Unknown graph subcommand: ${sub}. Use graph status|rebuild|explore|path.`);
}

async function cmdRevise(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const id = parsed.pos[1];
  if (!id) throw new BrainError("invalid", "Usage: brain revise <id> [--title ...] [--body ...] [--reason ...]");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const result = await reviseItem(pool, access, {
    id,
    title: str(parsed.flags, "title"),
    body: str(parsed.flags, "body"),
    summary: str(parsed.flags, "summary"),
    reason: str(parsed.flags, "reason"),
    importance: int(parsed.flags, "importance"),
    confidence: int(parsed.flags, "confidence"),
    aliases: csvList(parsed.flags, "alias"),
  });
  console.log(`Revised. New id: ${result.item.id} (supersedes ${result.supersededId})`);
  console.log(formatItem(result.item, []));
}

async function cmdRetract(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const id = parsed.pos[1];
  if (!id) throw new BrainError("invalid", "Usage: brain retract <id> [--reason ...]");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const item = await retractItem(pool, access, id, str(parsed.flags, "reason") ?? "retracted");
  console.log(`Retracted ${item.id}: ${item.title}`);
}

async function cmdHandoff(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const summary = str(parsed.flags, "summary");
  const scope = str(parsed.flags, "scope");
  if (!summary || !scope) throw new BrainError("invalid", "Usage: brain handoff --summary <text> --scope <scope> [--title <title>]");
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const episode = await saveEpisode(pool, access, {
    title: str(parsed.flags, "title"),
    summary,
    scope,
  });
  if (bool(parsed.flags, "json")) printJson(episode);
  else console.log(formatEpisode(episode));
}

function defaultVaultDir(): string {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return join(repoRoot, "vault");
}

async function cmdRecent(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const scopeFlag = str(parsed.flags, "scope");
  const kindFlag = str(parsed.flags, "kind");
  const entries = await recentBrain(pool, access, {
    scopes: scopeFlag ? [scopeFlag] : undefined,
    kinds: kindFlag ? [kindFlag] : undefined,
    days: int(parsed.flags, "days"),
    limit: int(parsed.flags, "limit"),
  });
  if (bool(parsed.flags, "json")) printJson(entries);
  else console.log(formatRecent(entries));
}

async function cmdSourceAdd(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const title = str(parsed.flags, "title");
  const scope = str(parsed.flags, "scope");
  const file = str(parsed.flags, "file");
  let body = str(parsed.flags, "body") ?? "";
  if (file) {
    const { readFileSync } = await import("node:fs");
    body = readFileSync(file, "utf8");
  }
  if (!title || !scope || !body.trim()) {
    throw new BrainError("invalid", "Usage: brain source-add --title <title> --scope <scope> (--file <path> | --body <text>) [--uri <uri>] [--kind <kind>] [--sensitivity N]");
  }
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const result = await saveSource(pool, access, {
    title,
    text: body,
    scope,
    kind: str(parsed.flags, "kind"),
    uri: str(parsed.flags, "uri") ?? (file ? file : undefined),
    sensitivity: int(parsed.flags, "sensitivity"),
  });
  if (bool(parsed.flags, "json")) {
    printJson(result);
    return;
  }
  console.log(
    `Saved source ${result.source.id} (${result.source.title}) in ${result.source.scopeSlug}: ${result.chunks} chunk(s), embedded=${result.embedded}`,
  );
}

async function cmdExport(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const outDir = str(parsed.flags, "out") || defaultVaultDir();
  const scopeFlag = str(parsed.flags, "scope");
  const result = await exportVault(pool, {
    outDir: resolve(outDir),
    scopes: scopeFlag ? [scopeFlag] : undefined,
  });
  if (bool(parsed.flags, "json")) {
    printJson(result);
    return;
  }
  console.log(
    `Exported ${result.pages} page(s) from scopes [${result.scopes.join(", ") || "none"}] to ${result.outDir}`,
  );
  if (result.skippedRestricted > 0) {
    console.log(`Skipped ${result.skippedRestricted} non-exportable/sensitive page(s).`);
  }
  for (const file of result.files) console.log(`  ${file}`);
}

async function cmdVerify(parsed: Parsed, verified: boolean): Promise<void> {
  const pool = getPool();
  const target = parsed.pos[1];
  if (!target) {
    throw new BrainError("invalid", `Usage: brain ${verified ? "verify" : "unverify"} <id|slug> [--by <who>]`);
  }
  const result = await setVerified(pool, target, verified, str(parsed.flags, "by") ?? OWNER_AGENT_ID);
  console.log(
    `${result.verified ? "Verified" : "Unverified"} ${result.type} ${result.id} (${result.title})${result.verifiedBy ? ` by ${result.verifiedBy} at ${result.verifiedAt ?? "?"}` : ""}`,
  );
}

async function cmdAnswerable(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const question = parsed.pos.slice(1).join(" ").trim();
  if (!question) {
    throw new BrainError("invalid", "Usage: brain answerable <question> [--agent <id>] [--json]");
  }
  const agent = str(parsed.flags, "agent") ?? OWNER_AGENT_ID;
  const access = await loadAccess(pool, agent);
  const result = await checkAnswerability(pool, access, question);
  if (bool(parsed.flags, "json")) {
    printJson({ agent, ...result });
  } else {
    console.log(`Agent: ${agent}`);
    console.log(formatAnswerability(result));
  }
}

async function loadEvalCases(file: string): Promise<EvalCase[]> {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(file, "utf8");
  const cases: EvalCase[] = [];
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    try {
      const parsedLine = JSON.parse(line) as EvalCase;
      cases.push(parsedLine);
    } catch (error) {
      throw new BrainError("invalid", `Invalid JSON on line ${index + 1} of ${file}: ${(error as Error).message}`);
    }
  }
  return cases;
}

async function cmdEval(parsed: Parsed): Promise<number> {
  const pool = getPool();
  const file = parsed.pos[1];
  if (!file) throw new BrainError("invalid", "Usage: brain eval <cases.jsonl> [--json]");
  const cases = await loadEvalCases(file);
  const summary = await runEval(pool, cases);
  if (bool(parsed.flags, "json")) {
    printJson(summary);
  } else {
    for (const result of summary.results) {
      console.log(
        `${result.pass ? "PASS" : "FAIL"} ${result.id} [agent=${result.agent}] answerable=${result.answerable} coverage=${result.coverage.toFixed(2)}`,
      );
      console.log(`     Q: ${result.question}`);
      if (!result.pass) {
        for (const reason of result.reasons) console.log(`     - ${reason}`);
        if (result.top[0]) console.log(`     top: ${result.top[0].title} (${result.top[0].scope})`);
      }
    }
    console.log(`Eval: ${summary.passed}/${summary.total} passed, ${summary.failed} failed`);
  }
  return summary.failed === 0 ? 0 : 1;
}

async function cmdEvalLift(parsed: Parsed): Promise<number> {
  const file = parsed.pos[1];
  if (!file) {
    throw new BrainError(
      "invalid",
      "Usage: brain eval-lift <cases.jsonl> [--runs N] [--memory-agent build] [--baseline-agent baseline] [--case id] [--json]",
    );
  }
  const cases = await loadEvalCases(file);
  const timeoutSeconds = int(parsed.flags, "timeout");
  const summary = await runEvalLift(cases, {
    runs: int(parsed.flags, "runs"),
    memoryAgent: str(parsed.flags, "memory-agent"),
    baselineAgent: str(parsed.flags, "baseline-agent"),
    caseId: str(parsed.flags, "case"),
    timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined,
  });
  if (bool(parsed.flags, "json")) {
    printJson(summary);
  } else {
    console.log(
      `Answer lift (${summary.total} case(s) x ${summary.runs} run(s)) | memory agent: ${summary.memoryAgent} | baseline: ${summary.baselineAgent}`,
    );
    for (const result of summary.results) {
      const memoryPass = result.memory.filter((run) => run.pass).length;
      const baselinePass = result.baseline.filter((run) => run.pass).length;
      console.log(
        `  ${result.id}: with-memory ${memoryPass}/${result.memory.length} (${(result.memoryAccuracy * 100).toFixed(0)}%) | baseline ${baselinePass}/${result.baseline.length} (${(result.baselineAccuracy * 100).toFixed(0)}%) | lift ${(result.lift * 100).toFixed(0)}pp`,
      );
      for (const [label, runs] of [["memory", result.memory], ["baseline", result.baseline]] as const) {
        for (const run of runs) {
          if (!run.pass) {
            console.log(`    ${label} FAIL: ${(run.error ?? run.reasons.join("; ")) || "grading failed"} | answer: ${run.answer.slice(0, 160).replace(/\s+/g, " ")}`);
          }
        }
      }
    }
    console.log(
      `WITH memory   : ${summary.memory.correct}/${summary.memory.total} (${(summary.memory.accuracy * 100).toFixed(1)}%) | tokens in=${summary.memory.tokens.input} out=${summary.memory.tokens.output} | cost $${summary.memory.cost.toFixed(4)}`,
    );
    console.log(
      `WITHOUT memory: ${summary.baseline.correct}/${summary.baseline.total} (${(summary.baseline.accuracy * 100).toFixed(1)}%) | tokens in=${summary.baseline.tokens.input} out=${summary.baseline.tokens.output} | cost $${summary.baseline.cost.toFixed(4)}`,
    );
    console.log(`Lift          : ${(summary.lift * 100).toFixed(1)} percentage points`);
  }
  const errors = summary.results.some((result) =>
    [...result.memory, ...result.baseline].some((run) => run.error),
  );
  return errors ? 1 : 0;
}

async function cmdPageSave(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const title = str(parsed.flags, "title");
  const scope = str(parsed.flags, "scope");
  if (!title || !scope) throw new BrainError("invalid", "Usage: brain page-save --title <title> --scope <scope> [--slug <slug>] [--file <path>] [--body <text>]");
  const file = str(parsed.flags, "file");
  let body = str(parsed.flags, "body") ?? "";
  if (file) {
    const { readFileSync } = await import("node:fs");
    body = readFileSync(file, "utf8");
  }
  const access = await loadAccess(pool, OWNER_AGENT_ID);
  const page = await savePage(pool, access, {
    slug: str(parsed.flags, "slug"),
    title,
    body,
    scope,
    aliases: csvList(parsed.flags, "alias"),
  });
  console.log(`Saved page ${page.slug} (${page.id}) version ${page.version}`);
}

function parseModelProviderFlag(value: string | undefined): "opencode-go" | "local" | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "opencode-go" || v === "opencode_go" || v === "go") return "opencode-go";
  if (v === "local") return "local";
  throw new BrainError("invalid", "--provider must be opencode-go or local.");
}

function parseEmbeddingsProviderFlag(value: string | undefined): EmbeddingsProvider | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "opencode-go" || v === "opencode_go" || v === "go") return "opencode-go";
  if (v === "local") return "local";
  if (v === "custom" || v === "openai" || v === "openai-compatible" || v === "generic") return "custom";
  throw new BrainError("invalid", "--provider must be opencode-go, custom or local.");
}

async function cmdModels(parsed: Parsed): Promise<number> {
  const sub = parsed.pos[1] || "status";
  const flags = parsed.flags;
  const pool = getPool();
  const json = bool(flags, "json");
  if (sub === "status") {
    const status = await getModelsStatus(pool, loadConfig());
    if (json) {
      printJson(status);
      return 0;
    }
    const e = status.embeddings;
    const d = status.decisions;
    console.log(`embeddings: ${e.provider} / ${e.model} (${e.dim} dims) | memory state ${e.matches.memory_chunks ? "match" : "stale"} (${e.state.memory_chunks ? `${e.state.memory_chunks.provider}/${e.state.memory_chunks.model}` : "none"}); ontology state ${e.matches.ontology_docs ? "match" : "stale"}; pending chunks ${e.pending.memoryChunks}; pending ontology docs ${e.pending.ontologyDocs}`);
    console.log(`  local endpoint: ${e.localUrl} (${e.localModel})`);
    console.log(`  go endpoint:    ${e.goUrl} (${e.goModel})`);
    console.log(`  custom endpoint: ${e.customUrl || "(not configured)"} (${e.customModel || "(no model)"}) | api key ${e.apiKeyConfigured ? "configured" : "not set"}`);
    console.log(`decisions: ${d.provider} / ${d.model} | go credential ${d.credential.available ? `available (${d.credential.source})` : `unavailable (${d.credential.error ?? "unknown"})`}`);
    console.log(`  local endpoint: ${d.localUrl} (${d.localModel})`);
    console.log(`  go endpoint:    ${d.goUrl} (${d.goModel})`);
    console.log(`dreams: opencode-go / ${status.dreams.model} (agent ${status.dreams.agent}; local not supported)`);
    return 0;
  }
  if (sub === "test") {
    const role = (parsed.pos[2] || str(flags, "role") || "").trim().toLowerCase();
    const providerRaw = str(flags, "provider");
    const provider = parseModelProviderFlag(providerRaw);
    const embeddingsProvider = parseEmbeddingsProviderFlag(providerRaw);
    const model = str(flags, "model");
    if (role === "embeddings") {
      const config = loadConfig();
      const emb = embeddingOverrideConfig(config.embeddings, embeddingsProvider, model);
      const testConfig = { ...config, embeddings: emb };
      const started = Date.now();
      try {
        const vectors = await embedTexts(["health check"], testConfig, 15_000, {
          db: pool,
          telemetry: { feature: "models_test", operation: "embedding_test", actor: OWNER_AGENT_ID },
        });
        const detail = { ok: true, role, provider: emb.provider, model: emb.model, dim: vectors[0]?.length ?? 0, latencyMs: Date.now() - started };
        if (json) printJson(detail);
        else console.log(`OK embeddings ${emb.provider}/${emb.model}: ${detail.dim} dims in ${detail.latencyMs}ms`);
        return 0;
      } catch (error) {
        const detail = { ok: false, role, provider: emb.provider, model: emb.model, latencyMs: Date.now() - started, error: sanitizeProviderError(error) };
        if (json) printJson(detail);
        else console.log(`FAIL embeddings ${emb.provider}/${emb.model}: ${detail.error}`);
        return 1;
      }
    }
    if (role === "decisions") {
      const result = await testDecisionProvider(loadConfig(), {
        provider,
        model,
        timeoutMs: 30_000,
        db: pool,
        telemetry: { feature: "models_test", operation: "decision_test", actor: OWNER_AGENT_ID },
      });
      if (json) printJson({ role, ...result });
      else if (result.ok) console.log(`OK decisions ${result.provider}/${result.model}: ${JSON.stringify(result.answers)} (${result.latencyMs}ms)`);
      else console.log(`FAIL decisions ${result.provider}/${result.model}: ${result.error}`);
      return result.ok ? 0 : 1;
    }
    throw new BrainError("invalid", "Usage: brain models test embeddings|decisions [--provider opencode-go|custom|local] [--model M]");
  }
  if (sub === "config") {
    const patch: ModelsConfigPatch = {};
    const map: Array<[string, keyof ModelsConfigPatch]> = [
      ["embeddings-provider", "embeddingsProvider"],
      ["embeddings-model", "embeddingsModel"],
      ["embeddings-local-url", "embeddingsLocalUrl"],
      ["embeddings-local-model", "embeddingsLocalModel"],
      ["embeddings-go-url", "embeddingsGoUrl"],
      ["embeddings-go-model", "embeddingsGoModel"],
      ["embeddings-custom-url", "embeddingsCustomUrl"],
      ["embeddings-custom-model", "embeddingsCustomModel"],
      ["embeddings-custom-api-key-env", "embeddingsCustomApiKeyEnv"],
      ["embeddings-custom-api-key", "embeddingsCustomApiKey"],
      ["decisions-provider", "decisionsProvider"],
      ["decisions-model", "decisionsModel"],
      ["decisions-local-url", "decisionsLocalUrl"],
      ["decisions-local-model", "decisionsLocalModel"],
      ["decisions-go-url", "decisionsGoUrl"],
      ["decisions-go-model", "decisionsGoModel"],
    ];
    for (const [flag, key] of map) {
      if (flags.has(flag)) {
        (patch as Record<string, unknown>)[key] = str(flags, flag);
      }
    }
    if (flags.has("embeddings-custom-headers")) {
      try {
        const parsed = JSON.parse(str(flags, "embeddings-custom-headers") ?? "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("headers must be a JSON object");
        patch.embeddingsCustomHeaders = parsed;
      } catch (error) {
        throw new BrainError("invalid", `--embeddings-custom-headers must be a JSON object: ${errorMessage(error)}`);
      }
    }
    if (Object.keys(patch).length === 0) {
      throw new BrainError("invalid", "Usage: brain models config --embeddings-provider opencode-go|custom|local --embeddings-model M [--decisions-provider ...] [--reembed]");
    }
    const result = await updateModelsConfig(patch);
    if (json) printJson(result);
    else {
      console.log(`embeddings: ${result.embeddings.provider} / ${result.embeddings.model} (${result.embeddings.dim} dims)`);
      console.log(`decisions: ${result.decisions.provider} / ${result.decisions.model}`);
      if (result.envOverrides.length) console.log(`  environment overrides active: ${result.envOverrides.join(", ")}`);
      if (result.embeddingsChanged) console.log("Embeddings provider/model changed: run `brain embed --reembed-all` (or pass --reembed) to re-index vectors.");
    }
    if (result.embeddingsChanged && bool(flags, "reembed")) {
      const reembed = await reembedAllModelEmbeddings(pool, loadConfig());
      if (json) printJson(reembed);
      else console.log(`Re-embed: memory ${reembed.chunks.embedded} chunk(s), ontology ${reembed.ontology.embedded} doc(s), ${reembed.ok ? "ok" : `INCOMPLETE: ${reembed.error ?? "unknown error"}`}`);
      if (!reembed.ok) return 1;
    }
    return 0;
  }
  if (sub === "reembed") {
    if (!bool(flags, "confirm")) throw new BrainError("invalid", "Use --confirm to re-embed all memory chunks and ontology docs.");
    const result = await reembedAllModelEmbeddings(pool, loadConfig());
    if (json) printJson(result);
    else console.log(`Re-embed: memory ${result.chunks.embedded} chunk(s) (${result.chunks.remaining} remaining), ontology ${result.ontology.embedded} doc(s) (${result.ontology.remaining} remaining), ${result.ok ? "ok" : `INCOMPLETE: ${result.error ?? "unknown error"}`}; ${result.durationMs}ms`);
    return result.ok ? 0 : 1;
  }
  throw new BrainError("invalid", "Usage: brain models status|test|config|reembed");
}

function parseCouncilSeatKey(raw: string): CouncilSeatKey | undefined {
  const key = raw.trim().toLowerCase().replace(/[^a-z]/g, "");
  if (key === "evidenceauditor") return "evidenceAuditor";
  if (key === "skepticarchivist") return "skepticArchivist";
  if (key === "domaindata") return "domainData";
  if (key === "privacyscope") return "privacyScope";
  if (key === "chairman") return "chairman";
  return undefined;
}

function explicitBoolFlag(flags: Map<string, string | boolean>, name: string): boolean | undefined {
  if (!flags.has(name)) return undefined;
  const raw = flags.get(name);
  if (raw === true) return true;
  const v = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new BrainError("invalid", `--${name} must be true or false.`);
}

function numberFlag(flags: Map<string, string | boolean>, name: string): number | undefined {
  if (!flags.has(name)) return undefined;
  const raw = str(flags, name);
  if (raw === undefined) throw new BrainError("invalid", `--${name} requires a number.`);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new BrainError("invalid", `--${name} must be a number.`);
  return n;
}

function printCouncilRunDetail(detail: CouncilRunDetail): void {
  const r = detail.run;
  console.log(
    `Council run ${r.id}: ${r.status} | ${r.mode} | verdict ${r.verdict ?? "-"} | final ${r.finalAction}` +
      (r.finalReason ? ` (${r.finalReason})` : ""),
  );
  console.log(
    `  target ${r.targetKind}:${r.targetId} | sensitivity ${r.sensitivity ?? "-"} | source ${r.sourceKind}` +
      (r.parentId ? ` | parent ${r.parentKind}:${r.parentId}` : ""),
  );
  if (r.error) console.log(`  error: ${r.error}`);
  if (r.durationMs !== null) console.log(`  duration ${r.durationMs}ms | est. cost $${Number(r.cost ?? 0).toFixed(6)}`);
  if (r.curationItemId) console.log(`  curated note: ${r.curationItemId} (${r.curationItemStatus ?? "unknown"})`);
  if (r.revisionRound > 0 || r.revisionRequestId || r.revisionRequestStatus) {
    console.log(
      `  revision: round ${r.revisionRound || 1}${r.revisionRequestId ? ` | request ${r.revisionRequestId}` : ""}${r.revisionRequestStatus ? ` (${r.revisionRequestStatus})` : ""}${r.revisionOfRunId ? ` | previous run ${r.revisionOfRunId}` : ""}`,
    );
  }
  for (const v of detail.reviews) {
    console.log(
      `  ${v.seat.padEnd(18)} ${v.status} ${v.verdict ?? "-"} conf=${v.confidence ?? "-"} ${v.model}` +
        (v.summary ? ` — ${v.summary.slice(0, 200)}` : ""),
    );
    if (v.error) console.log(`    error: ${v.error}`);
  }
}

async function cmdCouncil(parsed: Parsed): Promise<number> {
  const sub = parsed.pos[1] || "status";
  const flags = parsed.flags;
  const json = bool(flags, "json");
  const pool = getPool();
  const auditManualRun = async (detail: CouncilRunDetail): Promise<void> => {
    await recordAudit(pool, {
      agentId: OWNER_AGENT_ID,
      action: "council_manual_run",
      scopeSlug: null,
      allowed: detail.run.status !== "failed",
      detail: {
        runId: detail.run.id,
        targetKind: detail.run.targetKind,
        targetId: detail.run.targetId,
        mode: detail.run.mode,
        status: detail.run.status,
        finalAction: detail.run.finalAction,
      },
    });
  };

  if (sub === "status") {
    const status = await getCouncilStatus(pool, loadConfig());
    if (json) {
      printJson(status);
      return 0;
    }
    console.log(
      `Council: ${status.enabled ? "enabled" : "disabled"} | mode ${status.mode} | triage ${status.triageEnabled ? "on" : "off"} | queue ${status.queue.queued} queued / ${status.queue.running} running / ${status.queue.retryWait} deferred-retry / ${status.queue.failed} failed`,
    );
    console.log(
      `  seats: ${Object.entries(status.seats)
        .map(([key, value]) => `${key}=${value}`)
        .join(", ")}`,
    );
    console.log(
      `  auto: categories=${status.auto.categories.join(",") || "none"} scopes=${status.auto.allowedScopes.length ? status.auto.allowedScopes.join(",") : "all"} maxSensitivity=${status.auto.maxSensitivity} approve=${status.auto.approveMinConfidence} reject=${status.auto.rejectMinConfidence} reviewers=${status.auto.minReviewerAccepts}/${status.auto.maxReviewerRejects} triageGating=${status.auto.triageGating} maxPerHour=${status.auto.maxAutoPerHour} maxDailyCost=${status.auto.maxDailyCostUsd}`,
    );
    console.log(
      `  curation: ${status.curation.enabled ? "on" : "off"} autoActivate=${status.curation.autoActivate} minConfidence=${status.curation.minConfidence} includeShadow=${status.curation.includeShadow} categories=${status.curation.categories.join(",") || "none"}`,
    );
    console.log(
      `  revision: ${status.revision.enabled ? "on" : "off"} maxRounds=${status.revision.maxRounds} autoFresh=${status.revision.autoFreshRevision !== false} autoSendInShadow=${status.revision.autoSendInShadow} timeoutMs=${status.revision.replyTimeoutMs} maxPerHour=${status.revision.maxPerHour} categories=${status.revision.categories.join(",") || "none"} | queue q=${status.revisionQueue.queued} r=${status.revisionQueue.running} errors=${status.revisionQueue.errors} applied=${status.revisionQueue.applied}`,
    );
    console.log(
      `  owner polish: ${status.ownerPolish?.enabled ? "on" : "off"} editorialOnly=${status.ownerPolish?.editorialOnly ?? true} | queue q=${status.polishQueue?.queued ?? 0} r=${status.polishQueue?.running ?? 0} applied=${status.polishQueue?.applied ?? 0} suggested=${status.polishQueue?.suggested ?? 0} failed=${status.polishQueue?.failed ?? 0}`,
    );
    console.log(
      `  autonomy: owner-routing rules=${status.ownerRouting?.enabled === false ? "disabled" : "on"}[${(status.ownerRouting?.rules ?? []).length}] notify=${status.ownerRouting?.notify !== false} | reconsiderations watching=${status.reconsiderations?.watching ?? 0} queued=${status.reconsiderations?.queued ?? 0} approved=${status.reconsiderations?.approved ?? 0} stopped=${status.reconsiderations?.stopped ?? 0}`,
    );
    console.log(
      `  resilience: retryBaseMs=${status.resilience?.retryBaseMs} retryMaxMs=${status.resilience?.retryMaxMs} circuitThreshold=${status.resilience?.circuitFailureThreshold} circuitCooldownMs=${status.resilience?.circuitCooldownMs} persistentAlertAfter=${status.resilience?.persistentAlertAfterAttempts} fallback=${(status.resilience?.fallbackModels ?? []).join(",") || "none"} | reconsideration enabled=${status.reconsideration?.enabled !== false} max=${status.reconsideration?.maxReconsiderations} cooldownMs=${status.reconsideration?.cooldownMs} similarityMin=${status.reconsideration?.similarityMin}`,
    );
    console.log(
      `  totals: auto-approved ${status.recent.autoApproved}, auto-rejected ${status.recent.autoRejected}, owner-routed ${status.recent.escalated}, shadow ${status.recent.shadowRecorded}, sent-back ${status.recent.sentBack}`,
    );
    console.log(
      `  agent files: ${status.agentFilesOk ? "ok" : `missing ${status.missingAgentFiles.join(", ")}`} | circuit: ${status.circuitOpen ? `open until ${status.circuitOpenUntil}` : "closed"}`,
    );
    return 0;
  }

  if (sub === "config") {
    const patch: CouncilConfigPatch = {};
    const enabled = explicitBoolFlag(flags, "enabled");
    if (enabled !== undefined) patch.enabled = enabled;
    if (flags.has("mode")) {
      const mode = str(flags, "mode");
      if (mode !== "shadow" && mode !== "auto") throw new BrainError("invalid", "--mode must be shadow or auto.");
      patch.mode = mode as CouncilMode;
    }
    const triageEnabled = explicitBoolFlag(flags, "triage-enabled");
    if (triageEnabled !== undefined) patch.triageEnabled = triageEnabled;
    const allSeats = str(flags, "all-seats") ?? str(flags, "model");
    if (allSeats) {
      patch.seats = {
        evidenceAuditor: allSeats,
        skepticArchivist: allSeats,
        domainData: allSeats,
        privacyScope: allSeats,
        chairman: allSeats,
      };
    }
    const seatArg = str(flags, "seat") ?? str(flags, "seats");
    if (seatArg) {
      const seats = { ...(patch.seats ?? {}) };
      for (const pair of seatArg.split(",")) {
        const idx = pair.indexOf("=");
        if (idx <= 0) throw new BrainError("invalid", "--seat must use seat=model pairs separated by commas.");
        const key = parseCouncilSeatKey(pair.slice(0, idx));
        const value = pair.slice(idx + 1).trim();
        if (!key) throw new BrainError("invalid", `Unknown council seat: ${pair.slice(0, idx)}`);
        if (!value) throw new BrainError("invalid", `Missing model for council seat ${key}.`);
        seats[key] = value;
      }
      patch.seats = seats;
    }
    const auto: NonNullable<CouncilConfigPatch["auto"]> = {};
    if (flags.has("auto-categories")) {
      auto.categories = (csvList(flags, "auto-categories") ?? []) as any;
    }
    const maxSensitivity = int(flags, "max-sensitivity");
    if (maxSensitivity !== undefined) auto.maxSensitivity = maxSensitivity;
    if (flags.has("auto-scopes")) auto.allowedScopes = csvList(flags, "auto-scopes") ?? [];
    const maxDailyCost = numberFlag(flags, "max-daily-cost-usd");
    if (maxDailyCost !== undefined) auto.maxDailyCostUsd = maxDailyCost;
    const approveMin = numberFlag(flags, "approve-min-confidence");
    if (approveMin !== undefined) auto.approveMinConfidence = approveMin;
    const rejectMin = numberFlag(flags, "reject-min-confidence");
    if (rejectMin !== undefined) auto.rejectMinConfidence = rejectMin;
    const maxAuto = int(flags, "max-auto-per-hour");
    if (maxAuto !== undefined) auto.maxAutoPerHour = maxAuto;
    const needsOwnerMax = numberFlag(flags, "needs-owner-max");
    if (needsOwnerMax !== undefined) auto.needsOwnerMax = needsOwnerMax;
    const autoEligibleMin = numberFlag(flags, "auto-eligible-min");
    if (autoEligibleMin !== undefined) auto.autoEligibleMin = autoEligibleMin;
    const minAccepts = int(flags, "min-reviewer-accepts");
    if (minAccepts !== undefined) auto.minReviewerAccepts = minAccepts;
    const maxRejects = int(flags, "max-reviewer-rejects");
    if (maxRejects !== undefined) auto.maxReviewerRejects = maxRejects;
    const triageGating = explicitBoolFlag(flags, "triage-gating");
    if (triageGating !== undefined) auto.triageGating = triageGating;
    if (Object.keys(auto).length > 0) patch.auto = auto;
    const curation: NonNullable<CouncilConfigPatch["curation"]> = {};
    const curationEnabled = explicitBoolFlag(flags, "curation-enabled");
    if (curationEnabled !== undefined) curation.enabled = curationEnabled;
    const curationMin = numberFlag(flags, "curation-min-confidence");
    if (curationMin !== undefined) curation.minConfidence = curationMin;
    const curationShadow = explicitBoolFlag(flags, "curation-include-shadow");
    if (curationShadow !== undefined) curation.includeShadow = curationShadow;
    const curationAutoActivate = explicitBoolFlag(flags, "curation-auto-activate");
    if (curationAutoActivate !== undefined) curation.autoActivate = curationAutoActivate;
    if (flags.has("curation-categories")) {
      curation.categories = (csvList(flags, "curation-categories") ?? []) as any;
    }
    if (Object.keys(curation).length > 0) patch.curation = curation;
    const ownerPolish: NonNullable<CouncilConfigPatch["ownerPolish"]> = {};
    const ownerPolishEnabled = explicitBoolFlag(flags, "owner-polish-enabled");
    if (ownerPolishEnabled !== undefined) ownerPolish.enabled = ownerPolishEnabled;
    if (Object.keys(ownerPolish).length > 0) patch.ownerPolish = ownerPolish;
    const revision: NonNullable<CouncilConfigPatch["revision"]> = {};
    const revisionEnabled = explicitBoolFlag(flags, "revision-enabled");
    if (revisionEnabled !== undefined) revision.enabled = revisionEnabled;
    const revisionMaxRounds = int(flags, "revision-max-rounds");
    if (revisionMaxRounds !== undefined) revision.maxRounds = revisionMaxRounds;
    const revisionShadow = explicitBoolFlag(flags, "revision-auto-send-in-shadow");
    if (revisionShadow !== undefined) revision.autoSendInShadow = revisionShadow;
    const revisionTimeout = int(flags, "revision-timeout-ms");
    if (revisionTimeout !== undefined) revision.replyTimeoutMs = revisionTimeout;
    const revisionPerHour = int(flags, "revision-max-per-hour");
    if (revisionPerHour !== undefined) revision.maxPerHour = revisionPerHour;
    if (flags.has("revision-categories")) {
      revision.categories = (csvList(flags, "revision-categories") ?? []) as any;
    }
    const revisionAutoFresh = explicitBoolFlag(flags, "revision-auto-fresh");
    if (revisionAutoFresh !== undefined) revision.autoFreshRevision = revisionAutoFresh;
    if (Object.keys(revision).length > 0) patch.revision = revision;
    const ownerRouting: NonNullable<CouncilConfigPatch["ownerRouting"]> = {};
    const routingEnabled = explicitBoolFlag(flags, "owner-routing-enabled");
    if (routingEnabled !== undefined) ownerRouting.enabled = routingEnabled;
    const routingNotify = explicitBoolFlag(flags, "owner-routing-notify");
    if (routingNotify !== undefined) ownerRouting.notify = routingNotify;
    if (flags.has("owner-routing-rules")) {
      const rawRules = str(flags, "owner-routing-rules") ?? "[]";
      try {
        ownerRouting.rules = JSON.parse(rawRules);
      } catch (error) {
        throw new BrainError("invalid", `--owner-routing-rules must be valid JSON: ${errorMessage(error)}`);
      }
    }
    if (Object.keys(ownerRouting).length > 0) patch.ownerRouting = ownerRouting;
    const resilience: NonNullable<CouncilConfigPatch["resilience"]> = {};
    const retryBase = int(flags, "retry-base-ms");
    if (retryBase !== undefined) resilience.retryBaseMs = retryBase;
    const retryMax = int(flags, "retry-max-ms");
    if (retryMax !== undefined) resilience.retryMaxMs = retryMax;
    const persistAfter = int(flags, "persistent-alert-after-attempts");
    if (persistAfter !== undefined) resilience.persistentAlertAfterAttempts = persistAfter;
    const circuitThreshold = int(flags, "circuit-failure-threshold");
    if (circuitThreshold !== undefined) resilience.circuitFailureThreshold = circuitThreshold;
    const circuitCooldown = int(flags, "circuit-cooldown-ms");
    if (circuitCooldown !== undefined) resilience.circuitCooldownMs = circuitCooldown;
    if (flags.has("fallback-models")) resilience.fallbackModels = csvList(flags, "fallback-models") ?? [];
    if (Object.keys(resilience).length > 0) patch.resilience = resilience;
    const reconsideration: NonNullable<CouncilConfigPatch["reconsideration"]> = {};
    const reconsEnabled = explicitBoolFlag(flags, "reconsideration-enabled");
    if (reconsEnabled !== undefined) reconsideration.enabled = reconsEnabled;
    const reconsMax = int(flags, "reconsideration-max");
    if (reconsMax !== undefined) reconsideration.maxReconsiderations = reconsMax;
    const reconsCooldown = int(flags, "reconsideration-cooldown-ms");
    if (reconsCooldown !== undefined) reconsideration.cooldownMs = reconsCooldown;
    const reconsSim = numberFlag(flags, "reconsideration-similarity-min");
    if (reconsSim !== undefined) reconsideration.similarityMin = reconsSim;
    if (Object.keys(reconsideration).length > 0) patch.reconsideration = reconsideration;
    const maxConcurrency = int(flags, "max-concurrency");
    if (maxConcurrency !== undefined) patch.maxConcurrency = maxConcurrency;
    const seatTimeout = int(flags, "seat-timeout-ms");
    if (seatTimeout !== undefined) patch.seatTimeoutMs = seatTimeout;
    const runTimeout = int(flags, "run-timeout-ms");
    if (runTimeout !== undefined) patch.runTimeoutMs = runTimeout;
    const evidenceMax = int(flags, "evidence-max-chars");
    if (evidenceMax !== undefined) patch.evidenceMaxChars = evidenceMax;
    const sweepMs = int(flags, "sweep-ms");
    if (sweepMs !== undefined) patch.sweepMs = sweepMs;

    if (Object.keys(patch).length === 0) {
      const info = councilConfigInfo(loadConfig());
      if (json) printJson(info);
      else {
        const cfg = info.council;
        console.log(
          `Council: ${cfg.enabled ? "enabled" : "disabled"} | mode ${cfg.mode} | triage ${cfg.triageEnabled ? "on" : "off"} | policy ${info.policyVersion}`,
        );
        console.log(
          `  seats: ${Object.entries(cfg.seats)
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")}`,
        );
        console.log(
          `  auto: categories=${cfg.auto.categories.join(",") || "none"} scopes=${cfg.auto.allowedScopes.length ? cfg.auto.allowedScopes.join(",") : "all"} maxSensitivity=${cfg.auto.maxSensitivity} approve=${cfg.auto.approveMinConfidence} reject=${cfg.auto.rejectMinConfidence} reviewers=${cfg.auto.minReviewerAccepts}/${cfg.auto.maxReviewerRejects} triageGating=${cfg.auto.triageGating} maxPerHour=${cfg.auto.maxAutoPerHour} maxDailyCost=${cfg.auto.maxDailyCostUsd} needsOwnerMax=${cfg.auto.needsOwnerMax} autoEligibleMin=${cfg.auto.autoEligibleMin}`,
        );
        console.log(
          `  curation: ${cfg.curation.enabled ? "on" : "off"} autoActivate=${cfg.curation.autoActivate} minConfidence=${cfg.curation.minConfidence} includeShadow=${cfg.curation.includeShadow} categories=${cfg.curation.categories.join(",") || "none"}`,
        );
        console.log(
          `  revision: ${cfg.revision.enabled ? "on" : "off"} maxRounds=${cfg.revision.maxRounds} autoFresh=${cfg.revision.autoFreshRevision !== false} autoSendInShadow=${cfg.revision.autoSendInShadow} timeoutMs=${cfg.revision.replyTimeoutMs} maxPerHour=${cfg.revision.maxPerHour} categories=${cfg.revision.categories.join(",") || "none"}`,
        );
        console.log(
          `  ownerPolish: ${cfg.ownerPolish.enabled ? "on" : "off"} editorialOnly=${cfg.ownerPolish.editorialOnly}`,
        );
        console.log(
          `  ownerRouting: ${cfg.ownerRouting.enabled ? "on" : "off"} notify=${cfg.ownerRouting.notify} rules=${JSON.stringify(cfg.ownerRouting.rules)}`,
        );
        console.log(
          `  resilience: retryBaseMs=${cfg.resilience.retryBaseMs} retryMaxMs=${cfg.resilience.retryMaxMs} circuitThreshold=${cfg.resilience.circuitFailureThreshold} circuitCooldownMs=${cfg.resilience.circuitCooldownMs} persistentAlertAfter=${cfg.resilience.persistentAlertAfterAttempts} fallback=${cfg.resilience.fallbackModels.join(",") || "none"}`,
        );
        console.log(
          `  reconsideration: ${cfg.reconsideration.enabled ? "on" : "off"} max=${cfg.reconsideration.maxReconsiderations} cooldownMs=${cfg.reconsideration.cooldownMs} similarityMin=${cfg.reconsideration.similarityMin}`,
        );
        console.log(
          `  engine: maxConcurrency=${cfg.maxConcurrency} sweepMs=${cfg.sweepMs} seatTimeoutMs=${cfg.seatTimeoutMs} runTimeoutMs=${cfg.runTimeoutMs} evidenceMaxChars=${cfg.evidenceMaxChars} | config ${info.configPath}`,
        );
      }
      return 0;
    }
    const updated = updateCouncilConfig(patch);
    const policyVersion = councilPolicyVersion(buildCouncilPolicySnapshot(updated.council));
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
    if (json) printJson({ ...updated, policyVersion });
    else {
      const cfg = updated.council;
      console.log(
        `Council: ${cfg.enabled ? "enabled" : "disabled"} | mode ${cfg.mode} | triage ${cfg.triageEnabled ? "on" : "off"} | policy ${policyVersion}`,
      );
      console.log(
        `  seats: ${Object.entries(cfg.seats)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")}`,
      );
      console.log(
        `  auto: categories=${cfg.auto.categories.join(",") || "none"} scopes=${cfg.auto.allowedScopes.length ? cfg.auto.allowedScopes.join(",") : "all"} maxSensitivity=${cfg.auto.maxSensitivity} approve=${cfg.auto.approveMinConfidence} reject=${cfg.auto.rejectMinConfidence} maxPerHour=${cfg.auto.maxAutoPerHour} maxDailyCost=${cfg.auto.maxDailyCostUsd}`,
      );
      console.log(
        `  curation: ${cfg.curation.enabled ? "on" : "off"} autoActivate=${cfg.curation.autoActivate} minConfidence=${cfg.curation.minConfidence} includeShadow=${cfg.curation.includeShadow} categories=${cfg.curation.categories.join(",") || "none"}`,
      );
      console.log(
        `  revision: ${cfg.revision.enabled ? "on" : "off"} maxRounds=${cfg.revision.maxRounds} autoFresh=${cfg.revision.autoFreshRevision !== false} autoSendInShadow=${cfg.revision.autoSendInShadow} timeoutMs=${cfg.revision.replyTimeoutMs} maxPerHour=${cfg.revision.maxPerHour} categories=${cfg.revision.categories.join(",") || "none"}`,
      );
      console.log(
        `  ownerPolish: ${cfg.ownerPolish.enabled ? "on" : "off"} editorialOnly=${cfg.ownerPolish.editorialOnly}`,
      );
      console.log(
        `  ownerRouting: ${cfg.ownerRouting.enabled ? "on" : "off"} notify=${cfg.ownerRouting.notify} rules=${cfg.ownerRouting.rules.length}`,
      );
      console.log(
        `  resilience: circuitThreshold=${cfg.resilience.circuitFailureThreshold} cooldownMs=${cfg.resilience.circuitCooldownMs} fallback=${cfg.resilience.fallbackModels.join(",") || "none"} | reconsideration ${cfg.reconsideration.enabled ? "on" : "off"} max=${cfg.reconsideration.maxReconsiderations}`,
      );
      if (updated.envOverrides.length > 0) {
        console.log(`  environment overrides active: ${updated.envOverrides.join(", ")}`);
      }
    }
    return 0;
  }

  if (sub === "run") {
    const modeRaw = str(flags, "mode");
    if (modeRaw && modeRaw !== "shadow" && modeRaw !== "auto") {
      throw new BrainError("invalid", "--mode must be shadow or auto.");
    }
    const base: Pick<RunCouncilTargetOptions, "brainConfig" | "mode" | "force"> = {
      brainConfig: loadConfig(),
      mode: modeRaw as CouncilMode | undefined,
      force: bool(flags, "force"),
    };
    const itemId = str(flags, "item");
    const episodeId = str(flags, "episode");
    const dreamRunId = str(flags, "dream-run");
    const termId = str(flags, "term");
    const joinId = str(flags, "join");
    if (itemId) {
      const detail = await runCouncilTargetNow(pool, { ...base, targetKind: "item", targetId: itemId, sourceKind: "manual_item" });
      await auditManualRun(detail);
      if (json) printJson(detail);
      else printCouncilRunDetail(detail);
      return detail.run.status === "failed" ? 1 : 0;
    }
    if (termId) {
      const detail = await runCouncilTargetNow(pool, { ...base, targetKind: "ontology_term", targetId: termId, sourceKind: "ontology_term" });
      await auditManualRun(detail);
      if (json) printJson(detail);
      else printCouncilRunDetail(detail);
      return detail.run.status === "failed" ? 1 : 0;
    }
    if (joinId) {
      const detail = await runCouncilTargetNow(pool, { ...base, targetKind: "ontology_join", targetId: joinId, sourceKind: "ontology_join" });
      await auditManualRun(detail);
      if (json) printJson(detail);
      else printCouncilRunDetail(detail);
      return detail.run.status === "failed" ? 1 : 0;
    }
    if (episodeId) {
      const detail = await runCouncilTargetNow(pool, { ...base, targetKind: "episode", targetId: episodeId, sourceKind: "manual_episode" });
      await auditManualRun(detail);
      if (json) printJson(detail);
      else printCouncilRunDetail(detail);
      return detail.run.status === "failed" ? 1 : 0;
    }
    if (dreamRunId) {
      const targets = await listDreamCouncilTargets(pool, dreamRunId);
      if (targets.length === 0) {
        if (json) printJson({ runs: [], note: "no pending targets for dream run" });
        else console.log("No pending targets for that dream run.");
        return 0;
      }
      const results: CouncilRunDetail[] = [];
      let failed = false;
      for (const target of targets) {
        const detail = await runCouncilTargetNow(pool, {
          ...base,
          targetKind: target.targetKind,
          targetId: target.targetId,
          sourceKind: target.targetKind === "item" ? "dream_item" : "dream_handoff",
          parentKind: "dream_run",
          parentId: dreamRunId,
        });
        results.push(detail);
        await auditManualRun(detail);
        if (detail.run.status === "failed") failed = true;
      }
      if (json) printJson({ runs: results });
      else for (const detail of results) printCouncilRunDetail(detail);
      return failed ? 1 : 0;
    }
    if (flags.has("pending")) {
      const targets = await listPendingCouncilTargets(pool, int(flags, "limit") ?? 10);
      if (targets.length === 0) {
        if (json) printJson({ runs: [] });
        else console.log("No pending review candidates.");
        return 0;
      }
      const results: Array<{ targetKind: string; targetId: string; ok: boolean; detail?: CouncilRunDetail; error?: string }> = [];
      let failed = false;
      for (const target of targets) {
        try {
          const detail = await runCouncilTargetNow(pool, {
            ...base,
            targetKind: target.targetKind,
            targetId: target.targetId,
            sourceKind: target.targetKind === "item" ? "manual_item" : "manual_episode",
          });
          results.push({ targetKind: target.targetKind, targetId: target.targetId, ok: detail.run.status !== "failed", detail });
          await auditManualRun(detail);
          if (detail.run.status === "failed") failed = true;
        } catch (error) {
          failed = true;
          results.push({
            targetKind: target.targetKind,
            targetId: target.targetId,
            ok: false,
            error: sanitizeProviderError(error),
          });
          if (!json) console.log(`FAILED ${target.targetKind}:${target.targetId}: ${sanitizeProviderError(error)}`);
        }
      }
      if (json) printJson({ results });
      else for (const r of results) if (r.detail) printCouncilRunDetail(r.detail);
      return failed ? 1 : 0;
    }
    throw new BrainError(
      "invalid",
      "Usage: brain council run (--item ID | --episode ID | --dream-run ID | --term ID | --join ID | --pending [--limit N]) [--mode shadow|auto] [--force] [--json]",
    );
  }

  if (sub === "list") {
    const result = await listCouncilRuns(pool, {
      status: str(flags, "status"),
      finalAction: str(flags, "final-action"),
      sourceKind: str(flags, "source"),
      limit: int(flags, "limit"),
      offset: int(flags, "offset"),
    });
    if (json) {
      printJson(result);
      return 0;
    }
    for (const run of result.runs) {
      console.log(
        `${run.createdAt.slice(0, 19).replace("T", " ")} ${run.id.slice(0, 8)} ${run.status.padEnd(9)} ${run.mode.padEnd(6)} ${String(run.verdict ?? "-").padEnd(12)} ${run.finalAction.padEnd(14)} ${run.targetKind}:${run.targetId.slice(0, 8)}${run.chairmanSummary ? ` — ${run.chairmanSummary.slice(0, 120)}` : ""}`,
      );
    }
    console.log(`${result.runs.length} shown, ${result.total} total`);
    return 0;
  }

  if (sub === "show") {
    const id = parsed.pos[2] || str(flags, "id");
    if (!id) throw new BrainError("invalid", "Usage: brain council show <runId>");
    const detail = await getCouncilRunDetail(pool, id);
    if (json) printJson(detail);
    else printCouncilRunDetail(detail);
    return 0;
  }

  if (sub === "retry") {
    const id = parsed.pos[2] || str(flags, "id");
    if (!id) throw new BrainError("invalid", "Usage: brain council retry <runId>");
    const run = await retryCouncilRun(pool, id);
    await recordAudit(pool, { agentId: OWNER_AGENT_ID, action: "council_retry", allowed: true, detail: { runId: id } });
    if (json) printJson({ run });
    else console.log(`Council run ${id} requeued (status ${run.status}, attempts ${run.attempts}).`);
    return 0;
  }

  if (sub === "cancel") {
    const id = parsed.pos[2] || str(flags, "id");
    if (!id) throw new BrainError("invalid", "Usage: brain council cancel <runId>");
    const run = await cancelCouncilRun(pool, id);
    await recordAudit(pool, { agentId: OWNER_AGENT_ID, action: "council_cancel", allowed: true, detail: { runId: id } });
    if (json) printJson({ run });
    else console.log(`Council run ${id} cancelled.`);
    return 0;
  }

  if (sub === "restore") {
    const id = parsed.pos[2] || str(flags, "id") || str(flags, "run");
    if (!id) throw new BrainError("invalid", "Usage: brain council restore <runId>");
    const result = await restoreCouncilRun(pool, id, "owner");
    if (json) printJson(result);
    else console.log(`Restored ${result.restored.kind}:${result.restored.id} to ${result.restored.status}.`);
    return 0;
  }

  if (sub === "reset-circuit") {
    resetCouncilCircuit(pool);
    try {
      await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'");
    } catch {
      // pre-migration table may be absent
    }
    await recordAudit(pool, { agentId: OWNER_AGENT_ID, action: "council_reset_circuit", allowed: true, detail: {} });
    if (json) printJson({ ok: true, circuitOpen: false });
    else console.log("Council circuit reset (closed); deferred runs are eligible on the next sweep.");
    return 0;
  }

  if (sub === "retry-deferred") {
    const result = await retryDeferredCouncilRuns(pool, { all: bool(flags, "all") });
    await recordAudit(pool, {
      agentId: OWNER_AGENT_ID,
      action: "council_retry_deferred",
      allowed: true,
      detail: { all: bool(flags, "all"), ...result },
    });
    if (json) printJson(result);
    else console.log(`Requeued ${result.runs} deferred Council run(s) and ${result.revisions} queued revision(s).`);
    return 0;
  }

  if (sub === "exceptions") {
    const [items, episodes, pages, notifications] = await Promise.all([
      listPendingReview(pool),
      listPendingEpisodes(pool),
      listPendingPageDrafts(pool),
      pool.query<any>("SELECT id, kind, title, body, created_at, deep_link FROM brain_notifications WHERE read_at IS NULL AND kind IN ('review_pending','system') ORDER BY created_at DESC LIMIT 50"),
    ]);
    const payload = {
      pendingReview: { items: items.length, episodes: episodes.length, pageDrafts: pages.length },
      notifications: notifications.rows,
    };
    if (json) printJson(payload);
    else {
      console.log(`Owner exceptions: ${items.length} pending item(s), ${episodes.length} episode(s), ${pages.length} page draft(s), ${notifications.rows.length} unread exception/system notification(s)`);
      for (const n of notifications.rows) console.log(`  ${String(n.created_at).slice(0, 19).replace("T", " ")} [${n.kind}] ${n.title}`);
    }
    return 0;
  }

  if (sub === "sweep") {
    const result = await sweepCouncilRuns(pool, { brainConfig: loadConfig() });
    if (json) printJson(result);
    else {
      console.log(`Council sweep: processed ${result.processed}, recovered ${result.recovered}`);
      for (const detail of result.results) printCouncilRunDetail(detail);
    }
    return 0;
  }

  if (sub === "calibration") {
    const days = int(flags, "days") ?? 30;
    const data = await getCouncilCalibration(pool, days);
    if (json) {
      printJson(data);
      return 0;
    }
    const t = data.totals;
    console.log(
      `Council calibration (last ${data.days} day(s)): ${t.events} decision event(s) | followed ${t.followed}, overridden ${t.overridden}, resolved escalation ${t.resolvedEscalation}, no recommendation ${t.noRecommendation}`,
    );
    console.log(
      `  follow rate: ${t.followRate === null ? "n/a" : `${Math.round(t.followRate * 1000) / 10}%`}`,
    );
    for (const row of data.byRecommendation) {
      console.log(`  ${row.recommendation.padEnd(14)} ${row.alignment.padEnd(20)} ${row.count}`);
    }
    for (const ev of data.recent.slice(0, 10)) {
      console.log(
        `  ${ev.createdAt.slice(0, 19).replace("T", " ")} ${ev.actor}/${ev.action} ${ev.targetKind}:${ev.targetId.slice(0, 8)} rec=${ev.recommendation ?? "-"} align=${ev.alignment}${ev.councilRunId ? ` run=${ev.councilRunId.slice(0, 8)}` : ""}`,
      );
    }
    return 0;
  }

  if (sub === "curate") {
    const auditCurate = async (
      runId: string,
      res: { created: boolean; item: { id: string; status: string } | null; skippedReason?: string },
    ) => {
      await recordAudit(pool, {
        agentId: OWNER_AGENT_ID,
        action: "council_curate",
        allowed: Boolean(res.item),
        detail: {
          runId,
          created: res.created,
          itemId: res.item?.id ?? null,
          skippedReason: res.skippedReason ?? null,
        },
      });
    };
    if (flags.has("missing")) {
      const runs = await listRunsMissingCuration(pool, int(flags, "limit") ?? 20);
      const results: Array<Record<string, unknown>> = [];
      for (const run of runs) {
        try {
          const res = await curateCouncilRun(pool, run.id, { force: true });
          await auditCurate(run.id, res);
          results.push({
            runId: run.id,
            created: res.created,
            item: res.item,
            ...(res.skippedReason ? { skippedReason: res.skippedReason } : {}),
          });
        } catch (error) {
          results.push({ runId: run.id, created: false, item: null, error: sanitizeProviderError(error) });
        }
      }
      if (json) printJson({ results });
      else if (results.length === 0) console.log("No uncurated completed runs.");
      else {
        for (const r of results) {
          const item = r.item as { id: string; status: string } | null;
          console.log(
            `${String(r.runId).slice(0, 8)} ${
              item
                ? `${r.created ? "created" : "exists"} ${item.id.slice(0, 8)} (${item.status})`
                : String(r.skippedReason || r.error || "skipped")
            }`,
          );
        }
      }
      return 0;
    }
    const id = parsed.pos[2] || str(flags, "id") || str(flags, "run");
    if (!id) throw new BrainError("invalid", "Usage: brain council curate <runId> | --missing [--limit N]");
    const res = await curateCouncilRun(pool, id, { force: true });
    await auditCurate(id, res);
    if (json) printJson(res);
    else if (res.item) {
      console.log(`Curated ${id}: ${res.created ? "created" : "existing"} item ${res.item.id} (${res.item.status})`);
    } else {
      console.log(`Not curated: ${res.skippedReason ?? "skipped"}`);
    }
    return 0;
  }

  if (sub === "revisions") {
    const revisions = await listRevisionRequests(pool, {
      status: str(flags, "status"),
      targetKind: str(flags, "target-kind"),
      targetId: str(flags, "target-id"),
      councilRunId: str(flags, "run"),
      limit: int(flags, "limit") ?? 50,
    });
    if (json) {
      printJson({ revisions, total: revisions.length });
      return 0;
    }
    if (revisions.length === 0) console.log("No revision requests.");
    for (const r of revisions) {
      const targetTitle = typeof (r.baseSnapshot as any)?.title === "string" ? (r.baseSnapshot as any).title : "";
      console.log(
        `${r.createdAt.slice(0, 19).replace("T", " ")} ${r.id.slice(0, 8)} r${r.round} ${r.status.padEnd(16)} ${r.targetKind}:${r.targetId.slice(0, 8)}${targetTitle ? ` - ${targetTitle.slice(0, 80)}` : ""}${r.error ? ` | ${r.error.slice(0, 100)}` : ""}`,
      );
    }
    console.log(`${revisions.length} revision request(s)`);
    return 0;
  }

  if (sub === "revision") {
    const action = parsed.pos[2] || "";
    if (action === "request") {
      const runId = parsed.pos[3] || str(flags, "run") || str(flags, "id");
      if (!runId) throw new BrainError("invalid", "Usage: brain council revision request <runId>");
      const request = await requestRevisionForCompletedRun(pool, runId);
      await recordAudit(pool, {
        agentId: OWNER_AGENT_ID,
        action: "council_revision_request",
        allowed: true,
        detail: { requestId: request.id, runId, targetKind: request.targetKind, targetId: request.targetId, round: request.round, mode: "btw" },
      });
      if (json) printJson({ request });
      else console.log(`Revision request ${request.id} queued for ${request.targetKind}:${request.targetId.slice(0, 8)} (round ${request.round}).`);
      return 0;
    }
    if (action === "fresh") {
      const allowedKinds: RevisionTargetKind[] = ["item", "episode", "ontology_term", "ontology_sql_attribute", "ontology_join", "wiki_page"];
      const kindRaw = parsed.pos[3] || str(flags, "target-kind") || str(flags, "kind");
      const targetId = parsed.pos[4] || str(flags, "target-id") || str(flags, "id");
      if (!kindRaw || !targetId || !allowedKinds.includes(kindRaw as RevisionTargetKind)) {
        throw new BrainError("invalid", "Usage: brain council revision fresh <item|episode|ontology_term|ontology_sql_attribute|ontology_join|wiki_page> <targetId>");
      }
      const request = await requestFreshRevisionForTarget(pool, {
        targetKind: kindRaw as RevisionTargetKind,
        targetId,
        runId: str(flags, "run"),
      });
      await recordAudit(pool, {
        agentId: OWNER_AGENT_ID,
        action: "council_revision_request",
        allowed: true,
        detail: { requestId: request.id, runId: request.councilRunId, targetKind: request.targetKind, targetId: request.targetId, round: request.round, mode: "fresh" },
      });
      if (json) printJson({ request });
      else console.log(`Fresh revision request ${request.id} queued for ${request.targetKind}:${request.targetId.slice(0, 8)} (round ${request.round}).`);
      return 0;
    }
    const id = parsed.pos[3] || str(flags, "id");
    if (!id) {
      throw new BrainError("invalid", "Usage: brain council revision show|cancel <id> | request <runId> | fresh <targetKind> <targetId>");
    }
    if (action === "cancel") {
      const request = await cancelRevisionRequest(pool, id, "cancelled by owner");
      if (json) printJson({ request });
      else console.log(`Revision request ${request.id} cancelled.`);
      return 0;
    }
    if (action === "show" || action === "") {
      const detail = await getRevisionShow(pool, id);
      if (json) {
        printJson(detail);
        return 0;
      }
      const req = detail.request as any;
      console.log(
        `Revision ${req.id}: ${req.status} | round ${req.round} | ${req.targetKind}:${req.targetId}`,
      );
      if (req.councilRunId) console.log(`  run: ${req.councilRunId} | previous: ${req.revisionOfRunId ?? req.councilRunId}`);
      if (req.sourceSessionId) console.log(`  source session: ${req.sourceSessionId}${req.sourceDirectory ? ` (${req.sourceDirectory})` : ""}`);
      if (req.error) console.log(`  error: ${req.error}`);
      if (req.startedAt) console.log(`  started: ${req.startedAt}`);
      if (req.repliedAt) console.log(`  replied: ${req.repliedAt} | cost $${Number(req.generateCostUsd ?? 0).toFixed(6)} | model ${req.generateModel ?? "-"}`);
      if (req.diff) {
        console.log(`  diff: ${String((req.diff as any).summary ?? "")}`);
        const fields = (req.diff as any).fields ?? {};
        for (const key of Object.keys(fields)) {
          const f = fields[key] ?? {};
          console.log(`    ${key}:`);
          console.log(`      before: ${String(f.before ?? "").replace(/\s+/g, " ").slice(0, 240)}`);
          console.log(`      after : ${String(f.after ?? "").replace(/\s+/g, " ").slice(0, 240)}`);
        }
      }
      return 0;
    }
    throw new BrainError("invalid", "Usage: brain council revision show|cancel <id> | request <runId>");
  }

  throw new BrainError(
    "invalid",
    "Usage: brain council status|config|run|list|show|retry|cancel|restore|sweep|calibration|curate|revisions|revision|reset-circuit|retry-deferred|exceptions",
  );
}

async function cmdEmbed(parsed: Parsed): Promise<void> {
  const pool = getPool();
  if (bool(parsed.flags, "reembed-all")) {
    const result = await reembedAllModelEmbeddings(pool, loadConfig());
    console.log(`Re-embed: memory ${result.chunks.embedded} chunk(s), ontology ${result.ontology.embedded} doc(s), ${result.ok ? "ok" : `INCOMPLETE: ${result.error ?? "unknown error"}`}`);
    if (!result.ok) throw new BrainError("unavailable", result.error ?? "Re-embed incomplete");
    return;
  }
  const reembedAll = bool(parsed.flags, "all");
  const result = await embedPending(pool, {
    reembedAll,
    limit: int(parsed.flags, "limit"),
    batchSize: int(parsed.flags, "batch-size"),
  });
  console.log(`Embedded ${result.embedded} chunk(s) in ${result.batches} batch(es) using ${result.provider}/${result.model}; remaining unembedded: ${result.remaining}`);
}

async function cmdLint(): Promise<void> {
  const pool = getPool();
  const missingChunks = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM items i
      WHERE i.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.owner_type = 'item' AND c.owner_id = i.id)`,
  );
  const orphanChunks = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM chunks c
      WHERE (c.owner_type = 'item' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.id = c.owner_id AND i.status = 'active'))
         OR (c.owner_type = 'page' AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.id = c.owner_id AND p.status = 'active'))
         OR (c.owner_type = 'episode' AND NOT EXISTS (SELECT 1 FROM episodes e WHERE e.id = c.owner_id AND e.status = 'active'))`,
  );
  const conflicts = await pool.query<{ id: string; from_title: string; to_title: string; note: string }>(
    `SELECT e.id, fi.title AS from_title, ti.title AS to_title, e.note
       FROM edges e JOIN items fi ON fi.id = e.from_id JOIN items ti ON ti.id = e.to_id
      WHERE e.status = 'active' AND e.type = 'contradicts' AND fi.status = 'active' AND ti.status = 'active'`,
  );
  const pending = await pool.query<{ count: string }>(
    "SELECT ((SELECT count(*) FROM items WHERE status = 'pending_review') + (SELECT count(*) FROM episodes WHERE status = 'pending_review'))::text AS count",
  );
  const unverified = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM items WHERE status = 'active' AND kind IN ('observation', 'mental_model') AND NOT verified`,
  );
  console.log(`active items without chunks : ${missingChunks.rows[0].count}`);
  console.log(`orphan/retired chunks       : ${orphanChunks.rows[0].count}`);
  console.log(`open contradiction edges    : ${conflicts.rows.length}`);
  for (const row of conflicts.rows.slice(0, 10)) {
    console.log(`  - ${row.from_title} ↔ ${row.to_title}${row.note ? ` — ${row.note}` : ""}`);
  }
  console.log(`pending review              : ${pending.rows[0].count}`);
  console.log(`unverified observations     : ${unverified.rows[0].count}`);
}

async function cmdPolish(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "list";
  const json = bool(parsed.flags, "json");
  if (sub === "show") {
    const id = parsed.pos[2];
    if (!id) throw new BrainError("invalid", "Usage: brain polish show <requestId>");
    const request = await getOwnerPolishRequest(pool, id);
    if (!request) throw new BrainError("not_found", "Polish request not found.");
    if (json) printJson(request);
    else {
      console.log(`Polish ${request.id} | ${request.status} | ${request.targetKind}:${request.targetId} | mode ${request.mode ?? "-"} | model ${request.model ?? "-"}`);
      if (request.changeSummary) console.log(`  summary: ${request.changeSummary}`);
      if (request.error) console.log(`  error: ${request.error}`);
      if (request.suggestions.length) {
        console.log("  suggestions:");
        for (const s of request.suggestions) console.log(`    - ${s}`);
      }
      if (request.diff && typeof request.diff === "object") {
        console.log(`  diff: ${JSON.stringify(request.diff).slice(0, 2000)}`);
      }
    }
    return;
  }
  const requests = await listOwnerPolishRequests(pool, {
    targetKind: str(parsed.flags, "target-kind"),
    targetId: str(parsed.flags, "target-id"),
    status: str(parsed.flags, "status"),
    limit: int(parsed.flags, "limit") ?? 30,
  });
  if (json) {
    printJson({ requests });
    return;
  }
  if (requests.length === 0) {
    console.log("(no polish requests)");
    return;
  }
  for (const r of requests) {
    console.log(
      `${r.createdAt.slice(0, 19).replace("T", " ")} ${r.id} ${r.status.padEnd(9)} ${r.targetKind}:${r.targetId.slice(0, 8)} ${r.mode ?? "-"}${r.changeSummary ? ` — ${r.changeSummary.slice(0, 120)}` : ""}${r.error ? ` error=${r.error.slice(0, 100)}` : ""}`,
    );
  }
}

async function cmdAudit(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const entries = await listRecentAudit(pool, {
    limit: int(parsed.flags, "limit") ?? 30,
    agentId: str(parsed.flags, "agent"),
  });
  if (entries.length === 0) {
    console.log("(no audit entries)");
    return;
  }
  for (const entry of entries) {
    console.log(
      `${entry.at.slice(0, 19).replace("T", " ")}  ${(entry.agentId ?? "-").padEnd(10)} ${entry.allowed ? "allow" : "DENY "} ${entry.action.padEnd(14)} ${entry.scopeSlug ?? "-"}${entry.query ? ` q="${entry.query.slice(0, 60)}"` : ""}${entry.itemId ? ` item=${entry.itemId.slice(0, 8)}` : ""}${entry.sessionId ? ` sess=${entry.sessionId.slice(0, 10)}` : ""}`,
    );
  }
}

async function cmdTelemetry(parsed: Parsed): Promise<void> {
  const pool = getPool();
  const sub = parsed.pos[1] || "summary";
  if (sub === "sync") {
    const summary = await syncTelemetry(pool, {
      opencodeDbPath: str(parsed.flags, "db"),
      sourceId: str(parsed.flags, "source-id"),
      trigger: "manual",
      force: bool(parsed.flags, "force"),
    });
    if (bool(parsed.flags, "json")) printJson(summary);
    else console.log(formatTelemetrySummary(summary));
    return;
  }
  if (sub === "sources") {
    const sources = await listTelemetrySources(pool);
    if (bool(parsed.flags, "json")) printJson({ sources });
    else if (sources.length === 0) console.log("No telemetry sources synced yet.");
    else {
      for (const s of sources) {
        console.log(
          `${String(s.source_id).padEnd(28)} last_synced=${formatWhen(s.last_synced_at)} last_checked=${formatWhen(s.last_checked_at)} sessions? bytes=${s.last_source_bytes ?? 0}${s.last_error ? ` error=${String(s.last_error).slice(0, 80)}` : ""}`,
        );
      }
    }
    return;
  }
  if (sub === "impact") {
    const report = await getMemoryImpact(pool, {
      days: int(parsed.flags, "days"),
      agent: str(parsed.flags, "agent"),
      project: str(parsed.flags, "project"),
      sourceId: str(parsed.flags, "source-id"),
    });
    if (bool(parsed.flags, "json")) printJson(report);
    else console.log(formatMemoryImpact(report));
    return;
  }
  if (sub === "session") {
    const sessionId = parsed.pos[2] || str(parsed.flags, "session");
    if (!sessionId) throw new BrainError("invalid", "Usage: brain telemetry session <sessionId> [--json]");
    const data = await getSessionMemoryHelp(pool, sessionId);
    if (bool(parsed.flags, "json")) {
      printJson(data);
      return;
    }
    console.log(`Session ${sessionId}: ${data.scores.length} score(s)`);
    for (const sc of data.scores) {
      console.log(
        `  ${sc.outcome} score=${sc.score} conf=${sc.confidence} heuristic=${sc.heuristicOutcome}/${sc.heuristicScore} judge=${sc.judgeStatus}${sc.judgeUsage ? `/${sc.judgeUsage}:${sc.judgeHelpfulness}` : ""} turn=${sc.turnId ?? "-"} agent=${sc.agent || "-"}`,
      );
      if (sc.judgeReason) console.log(`    judge reason: ${sc.judgeReason}`);
      const cited = Array.isArray(sc.signals?.citedRefs) ? sc.signals.citedRefs.length : 0;
      const overlap = Array.isArray(sc.signals?.overlapTerms) ? sc.signals.overlapTerms : [];
      const follow = Array.isArray(sc.signals?.followupTools) ? sc.signals.followupTools.length : 0;
      console.log(`    signals: cited=${cited} overlap=${overlap.length}${overlap.length ? `(${overlap.slice(0, 5).join(",")})` : ""} followup=${follow}${sc.feedback?.length ? ` feedback=${sc.feedback[sc.feedback.length - 1].verdict}` : ""}`);
      if (Array.isArray(sc.signals?.candidateRefs) && sc.signals.candidateRefs.length > 0) {
        console.log(`    missed candidates: ${sc.signals.candidateRefs.slice(0, 3).map((r: any) => r.title || r.id).join("; ")}`);
      }
    }
    if (data.feedback?.length) {
      console.log("Owner feedback:");
      for (const f of data.feedback.slice(0, 10)) {
        console.log(`  ${formatWhen(f.created_at)} ${f.verdict}${f.note ? ` — ${f.note}` : ""}`);
      }
    }
    return;
  }
  if (sub === "feedback") {
    const sessionId = parsed.pos[2] || str(parsed.flags, "session");
    const verdict = parsed.pos[3] || str(parsed.flags, "verdict");
    if (!sessionId || !verdict) {
      throw new BrainError("invalid", "Usage: brain telemetry feedback <sessionId> <helped|not_helped> [--turn id] [--note text]");
    }
    const feedback = await recordInsightFeedback(pool, {
      sessionId,
      verdict,
      turnId: str(parsed.flags, "turn") ?? null,
      note: str(parsed.flags, "note"),
      actor: OWNER_AGENT_ID,
    });
    if (bool(parsed.flags, "json")) printJson({ feedback });
    else console.log(`Recorded ${String(feedback.verdict)} feedback for ${sessionId}`);
    return;
  }
  if (sub === "rescore") {
    const sessionId = parsed.pos[2] || str(parsed.flags, "session");
    if (sessionId) {
      const result = await scoreSessionMemoryHelp(pool, sessionId, {
        sourceId: str(parsed.flags, "source-id"),
        dbPath: str(parsed.flags, "db"),
      });
      if (bool(parsed.flags, "json")) printJson(result);
      else console.log(`Rescored ${result.sessionId}: ${result.turns} turn(s), ${result.pendingJudge} pending judge`);
      return;
    }
    const result = await runInsightsMaintenance(pool, {
      dbPath: str(parsed.flags, "db"),
      scoreLimit: int(parsed.flags, "limit"),
    });
    if (bool(parsed.flags, "json")) printJson(result);
    else {
      console.log(
        `Maintenance: scored ${result.scoredSessions} session(s); judge ok=${result.judge.ok} errors=${result.judge.errors} skipped=${result.judge.skipped}${result.judge.capReached ? " (daily cap reached)" : ""}; missed evaluated=${result.missed.evaluated} flagged=${result.missed.flagged}`,
      );
    }
    return;
  }
  if (sub === "miss") {
    const sessionId = parsed.pos[2] || str(parsed.flags, "session");
    if (sessionId) {
      const data = await getSessionMemoryHelp(pool, sessionId);
      const rows = data.scores.filter((sc: any) => sc.outcome === "missed_opportunity" || sc.outcome === "no_retrieval" || sc.heuristicOutcome === "missed_opportunity");
      if (bool(parsed.flags, "json")) printJson({ sessionId, rows });
      else if (rows.length === 0) console.log(`No missed-opportunity flags for ${sessionId}.`);
      else for (const sc of rows) console.log(`  ${sc.outcome} turn=${sc.turnId} prompt=${String(sc.signals?.promptExcerpt ?? "").slice(0, 120)} candidates=${(sc.signals?.candidateRefs ?? []).slice(0, 3).map((r: any) => r.title || r.id).join("; ")}`);
      return;
    }
    const report = await getMemoryImpact(pool, { days: int(parsed.flags, "days"), agent: str(parsed.flags, "agent"), project: str(parsed.flags, "project") });
    if (bool(parsed.flags, "json")) printJson({ missedOpportunity: report.missedOpportunity, recent: report.recentSessions.filter((s: any) => s.outcome === "missed_opportunity") });
    else {
      console.log(`Missed opportunities: ${report.missedOpportunity.sessions} session(s) in last ${report.filters.days} day(s) (${report.missedOpportunity.rate === null ? "n/a" : Math.round(report.missedOpportunity.rate * 100) + "% of active sessions"})`);
      for (const s of report.recentSessions.filter((r: any) => r.outcome === "missed_opportunity").slice(0, 10)) {
        console.log(`  ${s.sessionId} [${s.agent}] prompt=${String(s.signals?.promptExcerpt ?? "").slice(0, 120)} candidates=${(s.signals?.candidateRefs ?? []).slice(0, 3).map((r: any) => r.title || r.id).join("; ")}`);
      }
    }
    return;
  }
  if (sub === "config") {
    const flags = parsed.flags;
    const boolOpt = (name: string): boolean | undefined => {
      if (!flags.has(name)) return undefined;
      const raw = flags.get(name);
      if (raw === true) return true;
      const v = String(raw).trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(v)) return true;
      if (["false", "0", "no", "off"].includes(v)) return false;
      throw new BrainError("invalid", `--${name} must be true or false.`);
    };
    const patch: TelemetryConfigPatch = {};
    const judge: NonNullable<TelemetryConfigPatch["judge"]> = {};
    const missed: NonNullable<TelemetryConfigPatch["missedOpportunity"]> = {};
    if (flags.has("enabled")) patch.enabled = boolOpt("enabled");
    if (flags.has("auto-sync")) patch.autoSync = boolOpt("auto-sync");
    if (flags.has("sync-on-startup")) patch.syncOnStartup = boolOpt("sync-on-startup");
    if (flags.has("sync-interval-ms")) patch.syncIntervalMs = int(flags, "sync-interval-ms");
    if (flags.has("idle-sync-delay-ms")) patch.idleSyncDelayMs = int(flags, "idle-sync-delay-ms");
    if (flags.has("min-idle-gap-ms")) patch.minIdleSyncGapMs = int(flags, "min-idle-gap-ms");
    if (flags.has("source-id")) patch.sourceId = str(flags, "source-id") ?? "";
    if (flags.has("retention-days")) patch.retentionDays = int(flags, "retention-days");
    if (flags.has("judge-enabled")) judge.enabled = boolOpt("judge-enabled");
    if (flags.has("judge-model")) judge.model = str(flags, "judge-model");
    if (flags.has("judge-agent")) judge.agent = str(flags, "judge-agent");
    if (flags.has("judge-mode")) judge.mode = (str(flags, "judge-mode") as "all" | "ambiguous");
    if (flags.has("judge-timeout-ms")) judge.timeoutMs = int(flags, "judge-timeout-ms");
    if (flags.has("judge-max-calls-per-day")) judge.maxCallsPerDay = int(flags, "judge-max-calls-per-day");
    if (flags.has("judge-max-sensitivity")) judge.maxSensitivity = int(flags, "judge-max-sensitivity");
    if (flags.has("judge-exclude-scopes")) judge.excludeScopes = csvList(flags, "judge-exclude-scopes") ?? [];
    if (flags.has("missed-semantic")) missed.semantic = boolOpt("missed-semantic");
    if (flags.has("missed-min-similarity")) {
      const raw = str(flags, "missed-min-similarity");
      const n = Number(raw);
      if (raw === undefined || !Number.isFinite(n)) throw new BrainError("invalid", "--missed-min-similarity must be a number.");
      missed.minSimilarity = n;
    }
    if (Object.keys(judge).length > 0) patch.judge = judge;
    if (Object.keys(missed).length > 0) patch.missedOpportunity = missed;
    if (Object.keys(patch).length === 0) {
      const cfg = loadConfig().telemetry;
      if (bool(flags, "json")) printJson(cfg);
      else console.log(JSON.stringify(cfg, null, 2));
      return;
    }
    const updated = updateTelemetryConfig(patch, loadConfig().configPath);
    if (bool(flags, "json")) printJson(updated);
    else {
      console.log("Telemetry configuration updated:");
      console.log(`  auto-sync=${updated.autoSync} startup=${updated.syncOnStartup} intervalMs=${updated.syncIntervalMs} idleDelayMs=${updated.idleSyncDelayMs} retentionDays=${updated.retentionDays === 0 ? "forever" : updated.retentionDays}`);
      console.log(`  judge enabled=${updated.judge.enabled} model=${updated.judge.model} mode=${updated.judge.mode} maxCallsPerDay=${updated.judge.maxCallsPerDay} maxSensitivity=${updated.judge.maxSensitivity} excludeScopes=${updated.judge.excludeScopes.join(",") || "(none)"}`);
      console.log(`  missed-opportunity semantic=${updated.missedOpportunity.semantic} minSimilarity=${updated.missedOpportunity.minSimilarity}`);
      if (updated.envOverrides.length > 0) console.log(`  environment overrides active: ${updated.envOverrides.join(", ")}`);
    }
    return;
  }
  if (sub === "summary") {
    const data = await getTelemetrySummary(pool, {
      days: int(parsed.flags, "days"),
      project: str(parsed.flags, "project"),
      agent: str(parsed.flags, "agent"),
      sourceId: str(parsed.flags, "source-id"),
    });
    if (bool(parsed.flags, "json")) {
      printJson(data);
      return;
    }
    const view = data as unknown as {
      filters: { days: number; project: string; agent: string };
      lastSync: { synced_at: string | Date; source_db: string; sessions: number; top_level_sessions: number; subagent_sessions: number } | null;
      stats: {
        topLevelSessions: number;
        subagentSessions: number;
        prompts: number;
        steps: number;
        toolCalls: number;
        toolSuccessRate: number;
        tokensInput: number;
        tokensOutput: number;
        tokensReasoning: number;
        tokensCacheRead: number;
        tokensCacheWrite: number;
        cost: number;
        activeDays: number;
      };
      byAgent: Array<{
        agent: string;
        top_level_sessions: number;
        subagent_sessions: number;
        steps: number;
        tokens_input: number;
        tokens_output: number;
        tokens_cache_read: number;
        cost: number;
      }>;
      byModel: Array<{
        model_id: string;
        model_provider: string;
        model_variant: string;
        steps: number;
        tokens_input: number;
        tokens_output: number;
        tokens_cache_read: number;
        cost: number;
      }>;
      tools: Array<{ tool: string; calls: number; success_rate: number; avg_ms: number }>;
    };
    const filters = [
      view.filters.project ? `project=${view.filters.project}` : null,
      view.filters.agent ? `agent=${view.filters.agent}` : null,
    ].filter(Boolean);
    console.log(
      `Telemetry summary (last ${view.filters.days} day(s)${filters.length ? `, ${filters.join(", ")}` : ""})`,
    );
    if (!view.lastSync) {
      console.log("  no sync yet — run: brain telemetry sync");
    } else {
      const at = new Date(view.lastSync.synced_at).toISOString().replace("T", " ").slice(0, 19);
      console.log(
        `  last sync: ${at} UTC | ${view.lastSync.sessions} sessions (${view.lastSync.top_level_sessions} top-level, ${view.lastSync.subagent_sessions} subagents)`,
      );
    }
    try {
      const tc = loadConfig().telemetry;
      console.log(
        `  telemetry: auto-sync=${tc.autoSync ? "on" : "off"} every ${Math.round(tc.syncIntervalMs / 60000)}m; retention=${tc.retentionDays === 0 ? "forever" : tc.retentionDays + "d"}; judge=${tc.judge.enabled ? `${tc.judge.model} (${tc.judge.mode})` : "off"}`,
      );
    } catch {
      // config summary optional
    }
    const s = view.stats;
    console.log(
      `  sessions: ${s.topLevelSessions} top-level + ${s.subagentSessions} subagents | prompts ${s.prompts} | steps ${s.steps} | active days ${s.activeDays}`,
    );
    console.log(
      `  tokens: in=${s.tokensInput} out=${s.tokensOutput} reasoning=${s.tokensReasoning} cacheRead=${s.tokensCacheRead} cacheWrite=${s.tokensCacheWrite} | cost=$${s.cost.toFixed(4)}`,
    );
    console.log(
      `  tools: ${s.toolCalls} calls | ${s.toolSuccessRate.toFixed(1)}% success`,
    );
    console.log("Agents:");
    for (const row of view.byAgent.slice(0, 12)) {
      console.log(
        `  ${row.agent.padEnd(12)} sessions=${row.top_level_sessions}+${row.subagent_sessions} steps=${row.steps} in=${Math.round(row.tokens_input)} out=${Math.round(row.tokens_output)} cacheR=${Math.round(row.tokens_cache_read)}`,
      );
    }
    console.log("Models:");
    for (const row of view.byModel.slice(0, 10)) {
      const label = `${row.model_provider ? `${row.model_provider}/` : ""}${row.model_id || "(unknown)"}${row.model_variant ? `#${row.model_variant}` : ""}`;
      console.log(
        `  ${label.padEnd(40)} steps=${row.steps} in=${Math.round(row.tokens_input)} out=${Math.round(row.tokens_output)} cacheR=${Math.round(row.tokens_cache_read)}`,
      );
    }
    console.log("Tools:");
    for (const row of view.tools.slice(0, 10)) {
      console.log(
        `  ${row.tool.padEnd(14)} calls=${row.calls} success=${row.success_rate.toFixed(1)}% avg=${row.avg_ms}ms`,
      );
    }
    return;
  }
  if (sub === "calls") {
    const action = parsed.pos[2] || "";
    const json = bool(parsed.flags, "json");
    if (action === "prune") {
      const days = int(parsed.flags, "days") ?? defaultModelCallRetentionDays();
      const removed = await pruneModelCalls(pool, days);
      if (json) printJson({ retentionDays: days, removed });
      else console.log(`Pruned ${removed} model call(s) older than ${days} days.`);
      return;
    }
    const groupRaw = str(parsed.flags, "group-by") ?? "feature";
    if (groupRaw !== "feature" && groupRaw !== "model" && groupRaw !== "provider") {
      throw new BrainError("invalid", "--group-by must be feature, model or provider.");
    }
    const result = await queryModelCalls(pool, {
      days: int(parsed.flags, "days"),
      feature: str(parsed.flags, "feature"),
      provider: str(parsed.flags, "provider"),
      model: str(parsed.flags, "model"),
      councilRunId: str(parsed.flags, "run") ?? str(parsed.flags, "council-run"),
      groupBy: groupRaw,
      limit: int(parsed.flags, "limit"),
    });
    if (json) {
      printJson(result);
      return;
    }
    const t = result.totals;
    console.log(`Model calls (last ${result.days} day(s); estimated pricing as of ${result.pricingAsOf})`);
    console.log(
      `  calls=${t.calls} errors=${t.errors} input=${t.inputTokens} output=${t.outputTokens} cacheRead=${t.cacheReadTokens} cacheWrite=${t.cacheWriteTokens} avg=${t.avgLatencyMs}ms`,
    );
    console.log(
      `  estimated cost=$${t.costUsd.toFixed(6)} (estimated=${t.estimatedCostCalls}, reported=${t.reportedCostCalls}, free=${t.freeCalls}, unknown=${t.unknownCostCalls})`,
    );
    console.log(`By ${result.groupBy}:`);
    for (const group of result.groups) {
      console.log(
        `  ${group.key.padEnd(28)} calls=${group.calls} errors=${group.errors} in=${group.inputTokens} out=${group.outputTokens} est=$${group.costUsd.toFixed(6)} avg=${group.avgLatencyMs}ms`,
      );
    }
    if (result.recent.length > 0) {
      console.log("Recent:");
      for (const call of result.recent.slice(0, 10)) {
        console.log(
          `  ${call.createdAt.slice(0, 19).replace("T", " ")} ${call.feature}/${call.operation} ${call.provider}/${call.model} ${call.status} in=${call.inputTokens ?? "-"} out=${call.outputTokens ?? "-"} est=$${call.costUsd.toFixed(6)} ${call.latencyMs}ms${call.councilRunId ? ` run=${call.councilRunId.slice(0, 8)}` : ""}`,
        );
      }
    }
    return;
  }
  if (sub === "backfill") {
    const res = await backfillModelCalls(pool);
    if (bool(parsed.flags, "json")) printJson(res);
    else console.log(`Backfilled ${res.inserted} model call(s) across ${res.runsUpdated} Council run(s).`);
    return;
  }
  throw new BrainError(
    "invalid",
    "Unknown telemetry subcommand: " + sub + ". Use telemetry sync|summary|impact|session|feedback|rescore|miss|sources|config|calls|backfill.",
  );
}

function formatWhen(value: unknown): string {
  if (!value) return "?";
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace("T", " ").slice(0, 19);
}

function optionalBoolFlag(flags: Map<string, string | boolean>, name: string): boolean | undefined {
  if (!flags.has(name)) return undefined;
  const raw = flags.get(name);
  if (raw === true) return true;
  const value = String(raw ?? "").trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw new BrainError("invalid", `--${name} must be true or false.`);
}

async function cmdOntology(parsed: Parsed): Promise<number> {
  const sub = parsed.pos[1];
  const rest = parsed.pos.slice(2);
  const flags = parsed.flags;
  const pool = getPool();
  const json = bool(flags, "json");
  if (!sub || sub === "help") {
    console.log(`Ontology commands:
  ontology source add <slug> --connection-ref REF --name NAME [--schemas a,b] [--scope work] [--sensitivity 2]
  ontology source list|test <slug>|show <slug>|update <slug> [...]|remove <slug>
  ontology introspect <slug>
  ontology profile <slug> [--tables a,b] [--samples] [--max-tables N]
  ontology compile <slug> [--force] [--dry-run] [--entity id]
  ontology entities <slug> [--json]
  ontology terms [--source slug] [--status STATUS] [--kind KIND] [--query TEXT]
  ontology term show <id|slug> [--source slug]
  ontology term save --source <slug> --name NAME --slug SLUG [--kind KIND] [--definition TEXT] [--aliases a,b] [--columns schema.table.column[:role],...]
  ontology certify|reject|deprecate <term-id|slug> [--source slug]
  ontology sql save --term ID --name NAME --expression SQL_EXPR [--slug SLUG] [--description TEXT]
  ontology sql certify|reject|deprecate <sql-attribute-id>
  ontology join list [--source slug] [--status STATUS] | certify|reject|deprecate <join-id>
  ontology query <slug> --sql "SELECT ..." --terms id1,id2 [--max-rows 100] [--json]
  ontology graph <term|id> [--source slug] [--depth 1-4] [--limit N] [--json]
  ontology search <query> [--source slug] [--include-drafts]
  ontology history [--source slug] [--status STATUS]
  ontology link add --ontology-kind term --ontology-id ID --target-kind item --target-id ID [--relation rationale] [--note TEXT]
  ontology link list --ontology-kind term --ontology-id ID | remove <link-id>
  ontology compile-runs [--source slug]
  ontology schedule [--json] | schedule --run [--force] [--force-compile]`);
    return 0;
  }

  if (sub === "schedule") {
    if (bool(flags, "run")) {
      const result = await sweepOntologySchedule(pool, {
        force: bool(flags, "force"),
        forceCompile: bool(flags, "force-compile"),
      });
      if (json) printJson(result);
      else {
        console.log(`Ontology schedule: checked ${result.checked}, compiled ${result.compiled}, skipped ${result.skipped}, errors ${result.errors}${result.locked ? " (locked)" : ""}`);
        for (const r of result.results) {
          console.log(`  ${r.slug}: ${r.action}${r.schemaChanged ? " (schema changed)" : ""}${r.compileRunId ? ` run=${r.compileRunId}` : ""}${r.warnings?.length ? ` warnings=${r.warnings.length}` : ""}${r.error ? ` error=${r.error}` : ""}`);
        }
      }
      return 0;
    }
    const cfg = loadOntologyConfig();
    const sources = await listOntologySources(pool);
    if (json) {
      printJson({ config: cfg, sources: sources.map((s) => ({ slug: s.slug, status: s.status, schemaFingerprint: s.schemaFingerprint, lastScheduledCompileAt: s.lastScheduledCompileAt, lastScheduledCheckAt: s.lastScheduledCheckAt, lastCompiledAt: s.lastCompiledAt, lastProfiledAt: s.lastProfiledAt })) });
      return 0;
    }
    console.log(`Ontology schedule: ${cfg.scheduledEnabled ? "enabled" : "disabled"} | interval ${cfg.scheduleIntervalHours}h | schemaChange ${cfg.scheduleOnSchemaChange ? "on" : "off"} | model ${cfg.compileModel}`);
    for (const s of sources) {
      if (s.status !== "active") continue;
      console.log(`  ${s.slug}: last scheduled compile ${s.lastScheduledCompileAt ?? "never"} | last check ${s.lastScheduledCheckAt ?? "never"} | fingerprint ${s.schemaFingerprint ? s.schemaFingerprint.slice(0, 12) : "none"} | last compiled ${s.lastCompiledAt ?? "never"}`);
    }
    return 0;
  }
  const ownerAccess = await loadAccess(pool, OWNER_AGENT_ID);
  const resolveTermId = async (ref: string | undefined): Promise<string> => {
    if (!ref) throw new BrainError("invalid", "Term id or slug is required.");
    if (UUID_RE_CLI.test(ref)) return ref;
    const source = str(flags, "source");
    const params: unknown[] = [ref];
    let sql = `SELECT t.id FROM ontology_terms t JOIN ontology_sources s ON s.id = t.source_id
                WHERE (lower(t.slug) = lower($1) OR lower(t.name) = lower($1))`;
    if (source) {
      params.push(source);
      sql += ` AND (s.slug = $2 OR s.id::text = $2)`;
    }
    sql += " ORDER BY (lower(t.slug) = lower($1)) DESC LIMIT 2";
    const rows = await pool.query<{ id: string }>(sql, params);
    if (!rows.rows[0]) throw new BrainError("not_found", `Ontology term not found: ${ref}`);
    if (rows.rows.length > 1) throw new BrainError("invalid", `Multiple terms match ${ref}; pass --source.`);
    return rows.rows[0].id;
  };

  if (sub === "source") {
    const action = rest[0];
    const slug = rest[1];
    if (action === "add") {
      if (!slug) throw new BrainError("invalid", "Usage: brain ontology source add <slug> --connection-ref REF");
      const ref = str(flags, "connection-ref") || str(flags, "connectionRef") || `BRAIN_ONTOLOGY_SOURCE_${slug.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
      const source = await addOntologySource(pool, {
        slug,
        name: str(flags, "name") || slug,
        description: str(flags, "description") || "",
        connectionRef: ref,
        allowedSchemas: csvList(flags, "schemas") || ["public"],
        scopeSlug: str(flags, "scope") || "work",
        sensitivity: int(flags, "sensitivity") ?? 2,
      });
      if (json) printJson(source);
      else console.log(`Added ontology source ${source.slug} (${source.name}); connection ref ${source.connectionRef}; connected=${source.hasConnection ? "yes" : "no"}`);
      return 0;
    }
    if (action === "list") {
      const sources = await listOntologySources(pool);
      if (json) { printJson(sources); return 0; }
      if (sources.length === 0) { console.log("No ontology sources configured."); return 0; }
      for (const s of sources) {
        console.log(`${s.slug} | ${s.name} | ${s.status} | scope ${s.scopeSlug} | schemas ${s.allowedSchemas.join(",")} | entities ${s.entityCount ?? 0} | certified terms ${s.certifiedTermCount ?? 0} | pending ${s.pendingCount ?? 0} | connected ${s.hasConnection ? "yes" : "no"}${s.lastIntrospectedAt ? ` | introspected ${s.lastIntrospectedAt}` : ""}`);
      }
      return 0;
    }
    if (action === "show") {
      if (!slug) throw new BrainError("invalid", "Usage: brain ontology source show <slug>");
      printJson(await loadOntologySource(pool, slug));
      return 0;
    }
    if (action === "test") {
      if (!slug) throw new BrainError("invalid", "Usage: brain ontology source test <slug>");
      const result = await testOntologySource(pool, slug);
      if (json) printJson(result);
      else if (result.ok) console.log(`OK ${result.source}: ${result.database} (${result.user}), read-only=${result.readOnlyConfirmed}, entities=${result.accessibleEntities}, ${result.latencyMs}ms`);
      else console.log(`FAIL ${result.source}: ${result.error}`);
      return result.ok ? 0 : 1;
    }
    if (action === "update") {
      if (!slug) throw new BrainError("invalid", "Usage: brain ontology source update <slug> [--name ...] [--schemas ...] [--scope ...] [--sensitivity N] [--status active|disabled]");
      const patch: Record<string, unknown> = {};
      if (flags.has("name")) patch.name = str(flags, "name");
      if (flags.has("description")) patch.description = str(flags, "description") ?? "";
      if (flags.has("schemas")) patch.allowedSchemas = csvList(flags, "schemas") ?? [];
      if (flags.has("scope")) patch.scopeSlug = str(flags, "scope");
      if (flags.has("sensitivity")) patch.sensitivity = int(flags, "sensitivity");
      if (flags.has("status")) patch.status = str(flags, "status");
      const source = await updateOntologySource(pool, slug, patch);
      if (json) printJson(source); else console.log(`Updated ${source.slug}`);
      return 0;
    }
    if (action === "remove") {
      if (!slug) throw new BrainError("invalid", "Usage: brain ontology source remove <slug>");
      const result = await removeOntologySource(pool, slug);
      console.log(`Removed ontology source ${result.slug}.`);
      return 0;
    }
    throw new BrainError("invalid", "Unknown ontology source subcommand. Use add|list|show|test|update|remove.");
  }

  if (sub === "introspect") {
    const slug = rest[0];
    if (!slug) throw new BrainError("invalid", "Usage: brain ontology introspect <slug>");
    const summary = await introspectOntologySource(pool, slug);
    if (json) printJson(summary);
    else console.log(`Introspected ${summary.source}: ${summary.entities} entities, ${summary.columns} columns, ${summary.declaredJoins} declared FK joins, ${summary.staleEntities} stale${summary.warnings.length ? `; warnings: ${summary.warnings.join(" | ")}` : ""}`);
    return 0;
  }

  if (sub === "profile") {
    const slug = rest[0];
    if (!slug) throw new BrainError("invalid", "Usage: brain ontology profile <slug> [--tables a,b] [--samples]");
    const summary = await profileOntologySource(pool, slug, {
      tables: csvList(flags, "tables"),
      sampleValues: bool(flags, "samples") ? true : undefined,
      maxTables: int(flags, "max-tables"),
    });
    if (json) printJson(summary);
    else {
      console.log(`Profiled ${summary.source}: ${summary.tablesProfiled} table(s), ${summary.columnsProfiled} column(s), ${summary.sampledRows} sampled row(s)`);
      for (const s of summary.skipped) console.log(`  skipped ${s.table}: ${s.reason}`);
      for (const w of summary.warnings) console.log(`  warning: ${w}`);
    }
    return 0;
  }

  if (sub === "compile") {
    const slug = rest[0];
    if (!slug) throw new BrainError("invalid", "Usage: brain ontology compile <slug> [--force] [--dry-run]");
    const summary = await compileOntologySource(pool, slug, {
      force: bool(flags, "force"),
      dryRun: bool(flags, "dry-run"),
      entityIds: str(flags, "entity") ? String(str(flags, "entity")).split(",").map((s) => s.trim()).filter(Boolean) : undefined,
      trigger: "cli",
      actor: OWNER_AGENT_ID,
      model: str(flags, "model"),
    });
    if (json) printJson(summary);
    else {
      console.log(`Compile ${summary.source}: ${JSON.stringify(summary.created)}; skipped ${summary.skipped}`);
      if (summary.run) console.log(`Run: ${JSON.stringify(summary.run).slice(0, 600)}`);
      for (const w of summary.warnings) console.log(`  warning: ${w}`);
    }
    return 0;
  }

  if (sub === "compile-runs") {
    const result = await listOntologyCompileRuns(pool, { source: str(flags, "source") });
    if (json) printJson(result);
    else for (const r of result.runs) console.log(`${String(r.id)} | ${String(r.sourceSlug)} | ${String(r.status)} | entities ${String(r.entitiesProcessed)}/${String(r.entitiesTotal)} | candidates ${String(r.candidatesCreated)} | ${String(r.createdAt)}${r.error ? ` | ${String(r.error)}` : ""}`);
    return 0;
  }

  if (sub === "entities") {
    const slug = rest[0] ?? str(flags, "source");
    const result = await listOntologyEntities(pool, { source: slug, status: str(flags, "status"), query: str(flags, "query") });
    if (json) printJson(result);
    else for (const e of result.entities) console.log(`${String(e.qualifiedName)} (${String(e.entityType)}) | ${String(e.status)} | cols ${String(e.columnCount ?? "")} | rows ~${String(e.rowEstimate ?? "?")}${e.description ? ` | ${String(e.description)}` : ""}`);
    return 0;
  }

  if (sub === "terms") {
    const result = await listOntologyTerms(pool, {
      source: str(flags, "source"),
      status: str(flags, "status"),
      kind: str(flags, "kind"),
      query: str(flags, "query"),
      limit: int(flags, "limit"),
    });
    if (json) printJson(result);
    else for (const t of result.terms) console.log(`${String(t.id)} | ${String(t.slug)} | ${String(t.name)} [${String(t.kind)}] | ${String(t.status)} v${String(t.version)} | ${String(t.sourceSlug)} | cols ${String(t.columnCount)} sql ${String(t.certifiedSqlAttributeCount)}/${String(t.sqlAttributeCount)}`);
    return 0;
  }

  if (sub === "term") {
    const action = rest[0];
    if (action === "show") {
      const ref = rest[1];
      if (!ref) throw new BrainError("invalid", "Usage: brain ontology term show <id|slug>");
      const term = UUID_RE_CLI.test(ref)
        ? await getOntologyTermDetail(pool, ownerAccess, ref, { includeDrafts: true })
        : await resolveOntologyTerm(pool, ownerAccess, { term: ref, source: str(flags, "source") }, { includeDrafts: true });
      if (json) printJson(term);
      else console.log(formatOntologyDescribe({ objectKind: "term", ...term }));
      return 0;
    }
    if (action === "save") {
      const columnsRaw = csvList(flags, "columns");
      const columns = columnsRaw?.map((spec) => {
        const [ref, role] = spec.split(":");
        return { column: ref.trim(), role: role?.trim() || "attribute" };
      });
      const term = await saveOntologyTerm(pool, {
        id: str(flags, "id"),
        source: str(flags, "source"),
        slug: str(flags, "slug"),
        name: str(flags, "name") ?? "",
        aliases: csvList(flags, "aliases"),
        kind: str(flags, "kind"),
        definition: str(flags, "definition"),
        scopeSlug: str(flags, "scope"),
        sensitivity: int(flags, "sensitivity"),
        columns,
      });
      if (json) printJson(term);
      else console.log(`Saved term ${term.slug} (${term.id}) status=${term.status} version=${term.version} columns=${term.columns.length}`);
      return 0;
    }
    throw new BrainError("invalid", "Usage: brain ontology term show <id|slug> | term save ...");
  }

  if (sub === "certify" || sub === "reject" || sub === "deprecate") {
    const id = await resolveTermId(rest[0]);
    const term = await reviewOntologyTerm(pool, id, sub, OWNER_AGENT_ID, str(flags, "reason") ?? "");
    if (json) printJson(term);
    else console.log(`${sub}d term ${term.slug} (${term.id}); status=${term.status} version=${term.version}`);
    return 0;
  }

  if (sub === "sql") {
    const action = rest[0];
    if (action === "save") {
      const termId = await resolveTermId(str(flags, "term"));
      const attribute = await saveOntologySqlAttribute(pool, {
        id: str(flags, "id"),
        termId,
        name: str(flags, "name") ?? "",
        slug: str(flags, "slug"),
        description: str(flags, "description"),
        sqlExpression: str(flags, "expression") ?? str(flags, "sql-expression") ?? "",
        returnType: str(flags, "return-type"),
      });
      if (json) printJson(attribute);
      else console.log(`Saved SQL attribute ${String(attribute.slug)} (${String(attribute.id)}) status=${String(attribute.status)}`);
      return 0;
    }
    if (action === "certify" || action === "reject" || action === "deprecate") {
      const id = rest[1];
      if (!id) throw new BrainError("invalid", `Usage: brain ontology sql ${action} <sql-attribute-id>`);
      const attribute = await reviewOntologySqlAttribute(pool, id, action);
      if (json) printJson(attribute);
      else console.log(`${action}d SQL attribute ${String(attribute.slug)} status=${String(attribute.status)}`);
      return 0;
    }
    throw new BrainError("invalid", "Usage: brain ontology sql save ... | sql certify|reject|deprecate <id>");
  }

  if (sub === "join") {
    const action = rest[0];
    if (action === "list" || !action) {
      const result = await listOntologyJoins(pool, { source: str(flags, "source"), status: str(flags, "status") });
      if (json) printJson(result);
      else for (const j of result.joins) console.log(`${String(j.id)} | ${String(j.leftEntity)}(${(j.leftColumns as string[]).join(",")}) -> ${String(j.rightEntity)}(${(j.rightColumns as string[]).join(",")}) | ${String(j.joinType)} | ${String(j.origin)} | ${String(j.status)}`);
      return 0;
    }
    if (action === "save") {
      const sourceSlug = str(flags, "source");
      if (!sourceSlug) throw new BrainError("invalid", "--source is required.");
      const source = await loadOntologySource(pool, sourceSlug);
      const entityList = await pool.query<any>("SELECT id, schema_name, table_name FROM ontology_entities WHERE source_id = $1", [source.id]);
      const findEntityId = (ref: string) => {
        const r = entityList.rows.find((e) => `${e.schema_name}.${e.table_name}` === ref || e.id === ref || e.table_name === ref);
        if (!r) throw new BrainError("invalid", `Unknown entity: ${ref}`);
        return r.id as string;
      };
      const leftRef = str(flags, "left-entity") ?? "";
      const rightRef = str(flags, "right-entity") ?? "";
      const join = await saveOntologyJoin(pool, {
        sourceId: source.id,
        leftEntityId: findEntityId(leftRef),
        leftColumns: csvList(flags, "left-columns") ?? [],
        rightEntityId: findEntityId(rightRef),
        rightColumns: csvList(flags, "right-columns") ?? [],
        joinType: str(flags, "join-type"),
        description: str(flags, "description"),
        isDefault: bool(flags, "default"),
      });
      if (json) printJson(join); else console.log(`Saved join ${String(join.id)} status=${String(join.status)}`);
      return 0;
    }
    if (action === "certify" || action === "reject" || action === "deprecate") {
      const id = rest[1];
      if (!id) throw new BrainError("invalid", `Usage: brain ontology join ${action} <join-id>`);
      const join = await reviewOntologyJoin(pool, id, action);
      if (json) printJson(join); else console.log(`${action}d join ${String(join.id)} status=${String(join.status)}`);
      return 0;
    }
    throw new BrainError("invalid", "Unknown ontology join subcommand.");
  }

  if (sub === "query") {
    const slug = rest[0];
    const sqlText = str(flags, "sql");
    if (!slug || !sqlText) throw new BrainError("invalid", 'Usage: brain ontology query <slug> --sql "SELECT ..." --terms id1,id2');
    const terms = csvList(flags, "terms") ?? [];
    const result = await runOntologyQuery(pool, ownerAccess, {
      source: slug,
      sql: sqlText,
      terms,
      maxRows: int(flags, "max-rows"),
      question: str(flags, "question"),
      agentId: OWNER_AGENT_ID,
      sessionId: "cli-ontology-query",
    });
    if (json) printJson(result);
    else console.log(formatOntologyQueryResult(result));
    return 0;
  }

  if (sub === "graph") {
    const ref = rest[0] ?? str(flags, "id") ?? str(flags, "term");
    if (!ref) throw new BrainError("invalid", "Usage: brain ontology graph <term|id> [--source slug] [--depth 1-4] [--limit N] [--json]");
    const seed = await resolveOntologyGraphSeed(pool, ownerAccess, {
      id: ref,
      term: ref,
      source: str(flags, "source"),
    });
    if (!seed) throw new BrainError("not_found", "Certified ontology object not found.");
    const depth = Math.min(Math.max(int(flags, "depth") ?? 2, 1), 4);
    const limit = Math.min(Math.max(int(flags, "limit") ?? 24, 1), 80);
    const result = await exploreOntologyFromNode(pool, ownerAccess, seed, {
      maxDepth: depth,
      maxRows: limit * 4,
      maxOntologyNodes: limit,
      maxMemoryNodes: Math.min(limit, 24),
    });
    if (json) {
      printJson({ depth, ...result });
    } else {
      console.log(`Ontology graph: ${result.seed?.name ?? seed} (${seed}) depth ${depth}`);
      if (result.nodes.length) {
        console.log("Related certified ontology:");
        for (const node of result.nodes) {
          const version = node.version !== null ? `@v${node.version}` : "";
          console.log(`- [${node.nodeKind}] ${node.name} (${node.slug}${version}, ${node.sourceSlug}, depth ${node.depth ?? 1})${node.definition ? `: ${node.definition.slice(0, 140)}` : ""}`);
        }
      }
      if (result.items.length || result.pages.length) {
        console.log("Linked active memory:");
        for (const item of result.items) console.log(`- [${item.kind}] ${item.title} (${item.id.slice(0, 8)}, ${item.scopeSlug}, depth ${item.depth ?? 2})`);
        for (const page of result.pages) console.log(`- [page] ${page.title} (page:${page.slug ?? page.id.slice(0, 8)}, ${page.scopeSlug}, depth ${page.depth ?? 2})`);
      }
      if (!result.nodes.length && !result.items.length && !result.pages.length) {
        console.log("No related certified ontology or linked memory within this depth.");
      }
    }
    return 0;
  }

  if (sub === "search") {
    const query = rest[0] ?? "";
    const result = await searchOntology(pool, ownerAccess, {
      query,
      source: str(flags, "source"),
      kinds: csvList(flags, "kinds"),
      limit: int(flags, "limit"),
      includeDrafts: !flags.has("certified-only"),
    });
    if (json) printJson(result); else console.log(formatOntologySearch(result));
    return 0;
  }

  if (sub === "history") {
    const result = await listOntologyQueries(pool, { source: str(flags, "source"), status: str(flags, "status"), limit: int(flags, "limit") });
    if (json) printJson(result);
    else for (const q of result.queries) console.log(`${String(q.id)} | ${String(q.createdAt)} | ${String(q.sourceSlug)} | ${String(q.agentId)} | ${String(q.status)} | rows ${String(q.rowCount ?? "-")} | ${String(q.durationMs ?? "-")}ms | ${String(q.sql).slice(0, 160)}`);
    return 0;
  }

  if (sub === "link") {
    const action = rest[0];
    if (action === "add") {
      const link = await addOntologyLink(pool, {
        ontologyKind: str(flags, "ontology-kind") ?? "",
        ontologyId: str(flags, "ontology-id") ?? "",
        targetKind: str(flags, "target-kind") ?? "",
        targetId: str(flags, "target-id") ?? "",
        relation: str(flags, "relation"),
        note: str(flags, "note"),
      });
      if (json) printJson(link); else console.log(`Added ontology link ${String((link as any).id)}`);
      return 0;
    }
    if (action === "list") {
      const links = await listOntologyLinks(pool, { ontologyKind: str(flags, "ontology-kind") ?? "", ontologyId: str(flags, "ontology-id") ?? "" });
      if (json) printJson(links); else for (const l of links) console.log(`${String(l.id)} | ${String(l.ontologyKind)}:${String(l.ontologyId)} -> ${String(l.targetKind)}:${String(l.targetId)} (${String(l.relation)}) ${String(l.title)}${l.note ? ` - ${String(l.note)}` : ""}`);
      return 0;
    }
    if (action === "remove") {
      const id = rest[1];
      if (!id) throw new BrainError("invalid", "Usage: brain ontology link remove <link-id>");
      await removeOntologyLink(pool, id);
      console.log(`Removed ontology link ${id}.`);
      return 0;
    }
    throw new BrainError("invalid", "Usage: brain ontology link add|list|remove");
  }

  throw new BrainError("invalid", `Unknown ontology command: ${sub}`);
}

const UUID_RE_CLI = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function cmdDreams(parsed: Parsed): Promise<number> {
  const sub = parsed.pos[1] || "status";
  if (sub === "status") {
    const data = await getDreamsStatus(getPool());
    if (bool(parsed.flags, "json")) printJson(data);
    else console.log(formatDreamsStatus(data));
    return 0;
  }
  if (sub === "run") {
    const timeoutSeconds = int(parsed.flags, "timeout");
    const summary = await runDreamsNow(getPool(), {
      opencodeDbPath: str(parsed.flags, "db"),
      sessionId: str(parsed.flags, "session"),
      limit: int(parsed.flags, "limit"),
      days: int(parsed.flags, "days"),
      all: bool(parsed.flags, "all"),
      archived: bool(parsed.flags, "archived"),
      full: bool(parsed.flags, "full"),
      dryRun: bool(parsed.flags, "dry-run"),
      model: str(parsed.flags, "model"),
      agent: str(parsed.flags, "agent") ?? str(parsed.flags, "dreamer-agent"),
      timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined,
    });
    if (bool(parsed.flags, "json")) printJson(summary);
    else console.log(formatDreamRunSummary(summary));
    return summary.errors > 0 ? 1 : 0;
  }
  if (sub === "cancel") {
    const id = parsed.pos[2] || str(parsed.flags, "id");
    if (!id) throw new BrainError("invalid", "Usage: brain dreams cancel <id>");
    const run = await cancelDream(getPool(), id);
    if (bool(parsed.flags, "json")) printJson(run);
    else console.log(`Cancelled dream ${run.id} (${run.sessionId}).`);
    return 0;
  }
  if (sub === "config") {
    const patch: DreamsConfigPatch = {};
    const enabled = optionalBoolFlag(parsed.flags, "enabled");
    if (enabled !== undefined) patch.enabled = enabled;
    if (parsed.flags.has("idle-ms")) patch.idleMs = int(parsed.flags, "idle-ms");
    if (parsed.flags.has("model")) patch.model = str(parsed.flags, "model");
    if (parsed.flags.has("agent")) patch.agent = str(parsed.flags, "agent");
    if (parsed.flags.has("concurrency")) patch.concurrency = int(parsed.flags, "concurrency");
    if (parsed.flags.has("retention-days")) patch.retentionDays = int(parsed.flags, "retention-days");
    if (parsed.flags.has("timeout")) patch.timeoutMs = int(parsed.flags, "timeout");
    if (parsed.flags.has("poll-ms")) patch.pollMs = int(parsed.flags, "poll-ms");

    let effective: Record<string, unknown>;
    if (Object.keys(patch).length === 0) {
      const loaded = loadConfig();
      effective = { ...loaded.dreams, configPath: loaded.configPath, envOverrides: [] };
    } else {
      effective = updateDreamsConfig(patch) as unknown as Record<string, unknown>;
    }
    if (bool(parsed.flags, "json")) {
      printJson(effective);
      return 0;
    }
    const configPath = String(effective.configPath ?? "");
    console.log(`Dreams config: ${configPath}`);
    console.log(
      `  enabled=${String(effective.enabled)} idleMs=${String(effective.idleMs)} model=${String(effective.model)} agent=${String(effective.agent)}`,
    );
    console.log(
      `  concurrency=${String(effective.concurrency)} retentionDays=${String(effective.retentionDays)} timeoutMs=${String(effective.timeoutMs)} pollMs=${String(effective.pollMs)}`,
    );
    const overrides = Array.isArray(effective.envOverrides) ? (effective.envOverrides as string[]) : [];
    if (overrides.length > 0) {
      console.log(`  env overrides active (take precedence over file): ${overrides.join(", ")}`);
    }
    return 0;
  }
  throw new BrainError("invalid", `Unknown dreams subcommand: ${sub}. Use dreams status|run|cancel|config.`);
}

async function cmdSessions(parsed: Parsed): Promise<number> {
  const sub = parsed.pos[1] || "status";
  if (sub === "mine") {
    console.error("Deprecated: `brain sessions mine` is now `brain dreams run`.");
    return await cmdDreams({ pos: ["dreams", "run", ...parsed.pos.slice(2)], flags: parsed.flags });
  }
  if (sub === "status") {
    console.error("Deprecated: `brain sessions status` is now `brain dreams status`.");
    return await cmdDreams({ pos: ["dreams", "status"], flags: parsed.flags });
  }
  throw new BrainError(
    "invalid",
    "Unknown sessions subcommand. Use `brain dreams status|run` (sessions mine|status are deprecated aliases).",
  );
}

async function cmdOnboard(): Promise<void> {
  const pool = getPool();
  const rl = createInterface({ input, output });
  try {
    console.log("Second Brain onboarding. Answers become memory items you can edit/retract later.\n");
    const name = (await rl.question("What should the assistant call you? ")).trim();
    const role = (await rl.question("What do you do / what is your main work focus? ")).trim();
    const timezone = (await rl.question("Timezone or location? ")).trim();
    const style = (await rl.question("How should agents communicate with you? (e.g. direct, concise, no fluff) ")).trim();
    const projectsRaw = (await rl.question("Current top projects (comma separated, optional)? ")).trim();
    const personalRaw = (await rl.question("Anything personal an assistant should know? (optional, stored in personal scope) ")).trim();

    const access = await loadAccess(pool, OWNER_AGENT_ID);
    const profileLines = [
      name ? `Preferred name: ${name}` : "",
      role ? `Role/focus: ${role}` : "",
      timezone ? `Timezone/location: ${timezone}` : "",
    ].filter(Boolean);
    if (profileLines.length > 0) {
      const result = await rememberItem(pool, access, {
        kind: "mental_model",
        title: "Owner profile",
        body: profileLines.join("\n"),
        scope: "core",
        importance: 5,
        confidence: 0.95,
        attributes: { question: "Who is the owner and what should an assistant know about them?" },
      });
      console.log(`Saved Owner profile (${result.item.id.slice(0, 8)})`);
    }
    if (style) {
      const result = await rememberItem(pool, access, {
        kind: "preference",
        title: "Communication style",
        body: style,
        scope: "core",
        importance: 4,
        confidence: 0.9,
      });
      console.log(`Saved Communication style (${result.item.id.slice(0, 8)})`);
    }
    if (projectsRaw) {
      for (const project of projectsRaw.split(",").map((value) => value.trim()).filter(Boolean)) {
        const result = await rememberItem(pool, access, {
          kind: "project",
          title: project,
          body: `Active project: ${project}`,
          scope: "work",
          importance: 4,
        });
        console.log(`Saved project ${project} (${result.item.id.slice(0, 8)})`);
      }
    }
    if (personalRaw) {
      const result = await rememberItem(pool, access, {
        kind: "fact",
        title: "Personal context",
        body: personalRaw,
        scope: "personal",
        importance: 3,
        sensitivity: 3,
      });
      console.log(`Saved personal context (${result.item.id.slice(0, 8)})`);
    }
    console.log("\nOnboarding complete.");
  } finally {
    rl.close();
  }
}

function packageVersion(): string {
  const pkg = readJsonFile<{ version?: string }>(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"));
  return pkg?.version || "0.0.0";
}

function parseTriState(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (/^(1|true|yes|on)$/i.test(value.trim())) return true;
  if (/^(0|false|no|off)$/i.test(value.trim())) return false;
  throw new BrainError("invalid", "Expected yes/no for boolean flag.");
}

async function cmdSetup(parsed: Parsed): Promise<number> {
  const flags = parsed.flags;
  const upgrade = bool(flags, "upgrade");
  const dryRun = bool(flags, "dry-run");
  const nonInteractive = bool(flags, "yes") || bool(flags, "non-interactive") || upgrade || !process.stdin.isTTY;
  const guiRaw = (str(flags, "gui") || "auto").toLowerCase();
  const gui = guiRaw === "on" || guiRaw === "off" ? guiRaw : "auto";
  const embeddingProviderRaw = str(flags, "embedding-provider") ?? str(flags, "embeddings-provider");
  const embeddingProvider = parseEmbeddingsProviderFlag(embeddingProviderRaw);
  const decisionsProvider = parseModelProviderFlag(str(flags, "decisions-provider"));
  const triage = parseTriState(str(flags, "triage"));
  const restore = str(flags, "restore");
  const options: SetupOptions = {
    dryRun,
    yes: bool(flags, "yes") || upgrade,
    nonInteractive,
    force: bool(flags, "force"),
    upgrade,
    gui,
    opencodeDir: str(flags, "opencode-dir"),
    dataDir: str(flags, "data-dir"),
    configPath: str(flags, "config"),
    packageRoot: str(flags, "package-root"),
    projectName: str(flags, "project-name"),
    pgPort: int(flags, "pg-port"),
    skipDeps: bool(flags, "no-deps") || bool(flags, "skip-deps"),
    skipDocker: bool(flags, "no-docker") || bool(flags, "skip-docker"),
    verifyModels: !(bool(flags, "no-verify") || bool(flags, "skip-verify")),
    restore,
    restoreForce: bool(flags, "restore-force"),
    councilModel: str(flags, "council-model"),
    dreamsModel: str(flags, "dreams-model"),
    ontologyModel: str(flags, "ontology-model"),
    embeddingProvider,
    embeddingModel: str(flags, "embedding-model"),
    embeddingUrl: str(flags, "embedding-url"),
    embeddingApiKeyEnv: str(flags, "embedding-api-key-env"),
    embeddingApiKey: str(flags, "embedding-api-key"),
    decisionsProvider,
    decisionsModel: str(flags, "decisions-model"),
    triage,
  };
  let rl: ReturnType<typeof createInterface> | null = null;
  if (!nonInteractive) {
    rl = createInterface({ input, output });
    options.prompt = async (question: string, defaultValue = "") => {
      const suffix = defaultValue ? ` [${defaultValue}]` : "";
      const answer = (await rl!.question(`${question}${suffix}: `)).trim();
      return answer || defaultValue;
    };
  }
  try {
    if (bool(flags, "json")) {
      const result = await setupBrain({ ...options, log: () => undefined });
      printJson(result);
      return 0;
    }
    const result = await setupBrain(options);
    console.log("");
    console.log(result.dryRun ? "Setup dry-run plan" : upgrade ? "Upgrade complete" : "Setup complete");
    console.log(`  data dir:        ${result.paths.dataDir}`);
    console.log(`  opencode dir:    ${result.paths.opencodeDir}`);
    console.log(`  config:          ${result.paths.configPath}`);
    console.log(`  database:        ${result.databaseUrlMasked}`);
    console.log(`  council model:   ${result.councilModel}`);
    console.log(`  dreams model:    ${result.dreamsModel}`);
    console.log(`  ontology model:  ${result.ontologyModel}`);
    console.log(`  embeddings:      ${result.embeddingsProvider}/${result.embeddingsModel}`);
    console.log(`  System 1 triage: ${result.triageEnabled ? "enabled (OpenCode Go Jev)" : "disabled"}`);
    console.log(`  Desktop GUI:     ${result.guiEnabled ? "enabled" : "disabled (TUI/CLI core still installed)"}`);
    console.log("  Council privacy default: OFF - all scopes and sensitivity levels (up to 4) may be sent to your configured model provider unless you add owner-routing rules or narrow council.auto.allowedScopes. Secrets are redacted before model calls.");
    console.log("  Memory judge: enabled by default on scored retrieval turns using opencode-go/deepseek-v4.1-flash (default effort) with bounded/redacted excerpts. Configure or disable with: brain telemetry config --judge-enabled false ...");
    if (result.warnings.length) {
      console.log("Warnings:");
      for (const warning of result.warnings) console.log(`  - ${warning}`);
    }
    if (!result.dryRun) {
      console.log("");
      console.log("Next steps:");
      console.log("  1. Restart or reload OpenCode (and reload the Desktop plugin if the GUI was enabled).");
      console.log("  2. Run: brain doctor");
      console.log("  3. Restore an existing brain: brain setup --restore <backup-dir>");
    }
    return 0;
  } finally {
    rl?.close();
  }
}

async function cmdUninstall(parsed: Parsed): Promise<number> {
  const flags = parsed.flags;
  const yes = bool(flags, "yes");
  if (!yes) {
    if (!process.stdin.isTTY) {
      throw new BrainError("invalid", "brain uninstall removes OpenCode wiring. Re-run with --yes to confirm.");
    }
    const rl = createInterface({ input, output });
    try {
      const answer = (await rl.question("Remove Second Brain plugin/skills/agent templates and AGENTS.md block? Data and backups are kept. [y/N]: ")).trim();
      if (!/^y/i.test(answer)) {
        console.log("Cancelled.");
        return 1;
      }
    } finally {
      rl.close();
    }
  }
  const result = await uninstallBrain({
    opencodeDir: str(flags, "opencode-dir"),
    dataDir: str(flags, "data-dir"),
    configPath: str(flags, "config"),
  });
  console.log(`Uninstall complete: ${result.removedPlugins} plugin path(s) removed, ${result.removedAgents.length} agent template(s) removed.`);
  return 0;
}

function backupAppRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function cmdBackup(parsed: Parsed): Promise<number> {
  const flags = parsed.flags;
  const sub = parsed.pos[1] || "create";
  const dataDir = str(flags, "data-dir");
  const projectName = str(flags, "project-name");
  const asJson = bool(flags, "json");
  if (sub === "create") {
    const includeConfig = bool(flags, "include-config") || bool(flags, "config");
    const result = await createBackup({
      dataDir,
      projectName,
      outputDir: str(flags, "output") ?? str(flags, "out"),
      includeConfig,
      opencodeDir: str(flags, "opencode-dir"),
      configPath: str(flags, "config-path") ?? str(flags, "config"),
      appRoot: backupAppRoot(),
      appVersion: packageVersion(),
    });
    if (asJson) {
      printJson(result);
      return 0;
    }
    console.log(`Backup created: ${result.bundleDir}`);
    console.log(`  schema version: ${result.manifest.schemaVersion}`);
    console.log(`  dump:           ${result.manifest.dumpFile} (${result.manifest.dumpBytes} bytes)`);
    console.log(`  sha256:         ${result.manifest.dumpSha256}`);
    console.log(`  config:         ${result.manifest.configIncluded ? "included (contains secrets; store securely)" : "not included (use --include-config to include)"}`);
    console.log("Copy the bundle directory off-machine for disaster recovery.");
    return 0;
  }
  if (sub === "list") {
    const paths = resolveAppPaths({ dataDir, env: process.env });
    const backupsDir = join(paths.dataDir, "backups");
    let names: string[] = [];
    try {
      names = readdirSync(backupsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^brain-backup-/.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
    } catch {
      names = [];
    }
    if (asJson) {
      printJson(names.map((name) => ({ bundleDir: join(backupsDir, name), manifest: readJsonFile(join(backupsDir, name, "manifest.json")) })));
      return 0;
    }
    if (names.length === 0) {
      console.log(`No backup bundles found in ${backupsDir}.`);
      return 0;
    }
    for (const name of names) {
      const manifest = readJsonFile<{ createdAt?: string; schemaVersion?: number; dumpBytes?: number; configIncluded?: boolean }>(join(backupsDir, name, "manifest.json"));
      console.log(`${name}  schema=${manifest?.schemaVersion ?? "?"}  bytes=${manifest?.dumpBytes ?? "?"}  config=${manifest?.configIncluded ? "yes" : "no"}`);
    }
    return 0;
  }
  if (sub === "verify") {
    const bundle = parsed.pos[2] || str(flags, "bundle");
    if (!bundle) throw new BrainError("invalid", "Usage: brain backup verify <backup-dir>");
    const manifest = readBackupManifest(bundle);
    if (asJson) printJson(manifest);
    else console.log(`Backup OK: ${resolve(bundle)} (schema ${manifest.schemaVersion}, ${Object.keys(manifest.files).length} file(s))`);
    return 0;
  }
  if (sub === "restore") {
    const bundle = parsed.pos[2] || str(flags, "bundle");
    if (!bundle) throw new BrainError("invalid", "Usage: brain backup restore <backup-dir> [--force] [--restore-config]");
    const result = await restoreBackup(bundle, {
      dataDir,
      projectName,
      force: bool(flags, "force"),
      appRoot: backupAppRoot(),
      env: process.env,
    });
    const paths = resolveAppPaths({ dataDir, opencodeDir: str(flags, "opencode-dir"), configPath: str(flags, "config-path"), env: process.env });
    let restoredConfigFiles = 0;
    if (bool(flags, "restore-config") || bool(flags, "config-files")) {
      restoredConfigFiles = restoreBackupConfig(bundle, paths.opencodeDir, paths.configPath);
    }
    if (asJson) {
      printJson({ ...result, restoredConfigFiles });
      return 0;
    }
    console.log(`Restore complete: ${result.bundleDir}`);
    console.log(`  schema version: ${result.schemaVersion}`);
    console.log(`  verified files: ${result.restoredFiles}`);
    if (result.preRestoreBackupDir) console.log(`  pre-restore safety backup: ${result.preRestoreBackupDir}`);
    if (restoredConfigFiles > 0) console.log(`  config files restored: ${restoredConfigFiles} (previous files kept as *.pre-restore)`);
    console.log("Restart or reload OpenCode, then run: brain doctor");
    return 0;
  }
  throw new BrainError("invalid", "Usage: brain backup create|list|restore|verify ...");
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const parsed = parse(argv);
  const command = parsed.pos[0];
  if (!command || command === "help" || command === "--help" || command === "-h") {
    usage();
    return 0;
  }

  if (command === "setup") {
    return await cmdSetup(parsed);
  }
  if (command === "upgrade") {
    parsed.flags.set("upgrade", true);
    return await cmdSetup(parsed);
  }
  if (command === "uninstall") {
    return await cmdUninstall(parsed);
  }
  if (command === "backup") {
    return await cmdBackup(parsed);
  }
  if (command === "restore") {
    parsed.pos.splice(1, 0, "restore");
    return await cmdBackup(parsed);
  }
  if (command === "init") {
    await cmdInit();
    return 0;
  }
  if (command === "migrate") {
    await cmdMigrate();
    return 0;
  }
  if (command === "doctor") {
    return await cmdDoctor();
  }
  if (command === "status") {
    await cmdStatus();
    return 0;
  }
  if (command === "onboard") {
    await cmdOnboard();
    return 0;
  }
  if (command === "scopes") {
    await cmdScopes(parsed);
    return 0;
  }
  if (command === "agents") {
    await cmdAgents(parsed);
    return 0;
  }
  if (command === "grants") {
    await cmdGrants(parsed);
    return 0;
  }
  if (command === "review") {
    await cmdReview(parsed);
    return 0;
  }
  if (command === "remember") {
    await cmdRemember(parsed);
    return 0;
  }
  if (command === "search") {
    await cmdSearch(parsed);
    return 0;
  }
  if (command === "get") {
    await cmdGet(parsed);
    return 0;
  }
  if (command === "context") {
    await cmdContext(parsed);
    return 0;
  }
  if (command === "graph") {
    await cmdGraph(parsed);
    return 0;
  }
  if (command === "revise") {
    await cmdRevise(parsed);
    return 0;
  }
  if (command === "retract") {
    await cmdRetract(parsed);
    return 0;
  }
  if (command === "handoff") {
    await cmdHandoff(parsed);
    return 0;
  }
  if (command === "recent") {
    await cmdRecent(parsed);
    return 0;
  }
  if (command === "source-add") {
    await cmdSourceAdd(parsed);
    return 0;
  }
  if (command === "export") {
    await cmdExport(parsed);
    return 0;
  }
  if (command === "verify") {
    await cmdVerify(parsed, true);
    return 0;
  }
  if (command === "unverify") {
    await cmdVerify(parsed, false);
    return 0;
  }
  if (command === "answerable") {
    await cmdAnswerable(parsed);
    return 0;
  }
  if (command === "eval") {
    return await cmdEval(parsed);
  }
  if (command === "eval-lift") {
    return await cmdEvalLift(parsed);
  }
  if (command === "telemetry") {
    await cmdTelemetry(parsed);
    return 0;
  }
  if (command === "dreams") {
    return await cmdDreams(parsed);
  }
  if (command === "ontology") {
    return await cmdOntology(parsed);
  }
  if (command === "sessions") {
    return await cmdSessions(parsed);
  }
  if (command === "page-save") {
    await cmdPageSave(parsed);
    return 0;
  }
  if (command === "embed") {
    await cmdEmbed(parsed);
    return 0;
  }
  if (command === "models") {
    return await cmdModels(parsed);
  }
  if (command === "council") {
    return await cmdCouncil(parsed);
  }
  if (command === "polish") {
    await cmdPolish(parsed);
    return 0;
  }
  if (command === "lint") {
    await cmdLint();
    return 0;
  }
  if (command === "audit") {
    await cmdAudit(parsed);
    return 0;
  }
  throw new BrainError("invalid", `Unknown command: ${command}. Run: brain help`);
}

main()
  .then(async (code) => {
    await closePool();
    process.exit(code);
  })
  .catch(async (error) => {
    if (error instanceof BrainError) {
      console.error(`Error: ${error.message}`);
    } else {
      console.error(`Error: ${errorMessage(error)}`);
    }
    await closePool().catch(() => undefined);
    process.exit(1);
  });
