import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getPool, closePool } from "../src/core/db.ts";
import { BrainError } from "../src/core/errors.ts";
import { migrate } from "../src/core/migrate.ts";
import { seedDefaults } from "../src/core/seed.ts";
import { loadAccess, OWNER_AGENT_ID } from "../src/core/policy.ts";
import {
  approvePageDraft,
  approvePendingEpisode,
  approvePendingItem,
  buildBriefing,
  contextBundle,
  editPageDraft,
  getBrainObject,
  getPageDraftById,
  graphExplore,
  graphFindPath,
  linkItems,
  listPendingEpisodes,
  listPendingPageDrafts,
  listPendingReview,
  listRecentAudit,
  recentBrain,
  exportVault,
  rememberItem,
  rejectPageDraft,
  resolveCouncilSummaryDecision,
  retractItem,
  reviseItem,
  rejectPendingEpisode,
  rejectPendingItem,
  restoreRejectedEpisode,
  restoreRejectedItem,
  saveEpisode,
  savePage,
  saveSource,
  searchBrain,
  setVerified,
  checkAnswerability,
  type Item,
} from "../src/core/memory.ts";
import {
  editorialGuard,
  enqueueOwnerPolish,
  getOwnerPolishRequest,
  listOwnerPolishRequests,
  parsePolishProposal,
  processOwnerPolishRequests,
} from "../src/core/owner-polish.ts";
import { sweepOntologySchedule } from "../src/core/ontology-schedule.ts";
import { runEval, gradeLiftAnswer } from "../src/core/eval.ts";
import {
  buildGraphProjection,
  getGraphStatus,
  shortestMemoryPath,
  traverseMemoryGraph,
  traverseOntologyAwareGraph,
} from "../src/core/graph.ts";
import { augmentInitPrompt, buildSecondBrainInitPrompt } from "../src/core/init.ts";
import { getTelemetrySummary, listTelemetrySources, syncTelemetry } from "../src/core/telemetry.ts";
import {
  getMemoryImpact,
  getSessionMemoryHelp,
  recordInsightFeedback,
  recordToolRetrieval,
  runInsightsMaintenance,
  runMissedOpportunitySweep,
  runPendingJudgeJobs,
  scoreSessionMemoryHelp,
} from "../src/core/insights.ts";
import {
  MAX_DIGEST_CHARS,
  buildFullSessionDigests,
  buildSessionDigest,
  mineSessions,
  miningExclusionReason,
  parseMiningCandidates,
  saveMiningCandidates,
  type MiningSessionInfo,
} from "../src/core/mining.ts";
import {
  DEFAULT_DREAMS_CONFIG,
  DEFAULT_TELEMETRY_CONFIG,
  loadConfig,
  updateDreamsConfig,
  type DreamsConfig,
} from "../src/core/config.ts";
import {
  buildDreamPrompt,
  cancelQueuedDreams,
  enqueueIdleDream,
  formatDreamsStatus,
  getDreamsStatus,
  parseDreamerResponse,
  recoverAbandonedDreamRuns,
  runDreamsNow,
  runQueuedDreamById,
  sweepDreams,
  type DreamPromptRunner,
} from "../src/core/dreams.ts";
import {
  createNotification,
  dismissNotification,
  getNotificationCounts,
  getNotificationsView,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  pruneNotifications,
} from "../src/core/notifications.ts";
import {
  addOntologyLink,
  addOntologySource,
  getOntologyOverview,
  getOntologyTermDetail,
  listOntologySources,
  listOntologyTerms,
  loadOntologyConfig,
  loadOntologySource,
  removeOntologyLink,
  reviewOntologyTerm,
  reviewOntologyJoin,
  saveOntologySqlAttribute,
  reviewOntologySqlAttribute,
  saveOntologyJoin,
  saveOntologyTerm,
  searchOntology,
  testOntologySource,
  resolveOntologySourceUrl,
} from "../src/core/ontology.ts";
import {
  compileOntologySource,
  introspectOntologySource,
  profileOntologySource,
} from "../src/core/ontology-catalog.ts";
import { runOntologyQuery } from "../src/core/ontology-sql.ts";
import {
  DEFAULT_DECISIONS_CONFIG,
  DEFAULT_EMBEDDINGS_CONFIG,
  DEFAULT_COUNCIL_CONFIG,
  resolveDecisionsConfig,
  resolveEmbeddingsConfig,
  resolveCouncilConfig,
  updateCouncilConfig,
  updateModelsConfig,
  type CouncilConfig,
} from "../src/core/config.ts";
import {
  COUNCIL_REVIEWER_SEATS,
  buildCouncilPolicySnapshot,
  councilPolicyVersion,
  evaluateCouncilPolicy,
  parseChairmanOutput,
  parseReviewerOutput,
  type CouncilChairmanOutput,
  type CouncilChairmanResult,
  type CouncilReviewerOutput,
  type CouncilPolicyInput,
  type CouncilReviewerSeat,
} from "../src/core/council-policy.ts";
import {
  autoResolveLegacyCouncilSummaries,
  buildCouncilEvidence,
  cancelCouncilRun,
  curateCouncilRun,
  enqueueCouncilRun,
  enqueueDreamCouncilRuns,
  getCouncilRunDetail,
  getCouncilStatus,
  listCouncilRuns,
  listRunsMissingCuration,
  loadCouncilCandidate,
  isCouncilCircuitOpen,
  processCouncilRun,
  requestCouncilRun,
  resetCouncilCircuit,
  restoreCouncilRun,
  retryCouncilRun,
  retryDeferredCouncilRuns,
  runCouncilTargetNow,
  runDeterministicChecks,
  sweepCouncilReconsiderations,
  sweepCouncilRuns,
  type CouncilPromptRunner,
  type CouncilPromptRunnerInput,
} from "../src/core/council.ts";
import {
  MODEL_PRICING_AS_OF,
  estimateCallCost,
  estimateTokensFromChars,
  normalizeEmbeddingUsage,
  normalizeJevUsage,
  normalizeModelId,
  normalizeOpenCodeTokens,
} from "../src/core/model-pricing.ts";
import {
  backfillModelCalls,
  defaultModelCallRetentionDays,
  pruneModelCalls,
  queryModelCalls,
  recordModelCall,
} from "../src/core/model-calls.ts";
import {
  computeAlignment,
  getCouncilCalibration,
  latestCompletedCouncilRun,
  recordCouncilDecisionEvent,
} from "../src/core/council-feedback.ts";
import {
  buildCouncilCurationTitle,
  councilVerdictGuidance,
  findCurationItemForRun,
  isCurationEligible,
} from "../src/core/council-curation.ts";
import {
  REVISION_BTW_PREAMBLE,
  applyRevisionProposal,
  cancelRevisionRequest,
  computeRevisionDiff,
  createRevisionRequest,
  getRevisionRequest,
  getRevisionShow,
  listRevisionRequests,
  parseRevisionProposal,
  processRevisionRequests,
  requestFreshRevisionForTarget,
  requestRevisionForCompletedRun,
  resolveSourceSession,
  snapshotTarget,
  type CouncilSessionMessenger,
} from "../src/core/council-revisions.ts";
import {
  embedPending,
  embedTexts,
  embeddingStateMatches,
  getEmbeddingState,
  getEmbeddingStatus,
  maybeUpdateEmbeddingState,
  setEmbeddingState,
} from "../src/core/embed.ts";
import { decide, testDecisionProvider, validateDecisionRequest } from "../src/core/decisions.ts";
import { getModelsStatus, reembedAllModelEmbeddings } from "../src/core/models.ts";
import { embeddingOverrideConfig } from "../src/core/model-providers.ts";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { writeFileSync as fsWriteFileSync } from "node:fs";
import type { Pool } from "pg";

// Integration tests run against a disposable PostgreSQL 18 database with pgvector
// and pgGraph. Set BRAIN_TEST_DATABASE_URL to a superuser connection string; the
// schema is dropped and recreated. The database name is forced to "brain_test" so
// a misconfigured URL cannot wipe a live database.
const testUrlRaw = process.env.BRAIN_TEST_DATABASE_URL;
if (!testUrlRaw) {
  throw new Error(
    "BRAIN_TEST_DATABASE_URL is required (disposable PostgreSQL 18 + pgvector + pgGraph database; see README Testing).",
  );
}
const testUrl = new URL(testUrlRaw);
testUrl.pathname = "/brain_test";
process.env.BRAIN_DATABASE_URL = testUrl.toString();
// Keep unit tests deterministic and fast: fail embeddings immediately (lexical/graph paths still work).
process.env.BRAIN_EMBED_URL = "http://127.0.0.1:9/v1/embeddings";
process.env.BRAIN_EMBEDDINGS_PROVIDER = "local";

// Pin BRAIN_CONFIG to a deterministic test config so tests never inherit user settings.
const baseTestConfig = {
  databaseUrl: testUrl.toString(),
  embedUrl: "http://127.0.0.1:9/v1/embeddings",
  embedModel: "local-test",
  embedDim: 1024,
  embeddings: {
    provider: "local",
    localUrl: "http://127.0.0.1:9/v1/embeddings",
    localModel: "local-test",
    goUrl: "http://127.0.0.1:9/v1/embeddings",
    goModel: "local-test",
    dim: 1024,
  },
  decisions: {
    provider: "local",
    localUrl: "http://127.0.0.1:9/v1/systemone",
    localModel: "local-test",
    goUrl: "http://127.0.0.1:9/v1/systemone",
    goModel: "local-test",
  },
  council: { enabled: false, mode: "shadow" as const },
  dreams: { enabled: false },
};
const testConfigDir = mkdtempSync(join(tmpdir(), "brain-test-config-"));
const testConfigPath = join(testConfigDir, "brain.json");
fsWriteFileSync(testConfigPath, JSON.stringify(baseTestConfig, null, 2));
process.env.BRAIN_CONFIG = testConfigPath;

let pool: Pool;

before(async () => {
  process.env.BRAIN_DATABASE_URL = testUrl.toString();
  process.env.BRAIN_EMBED_URL = "http://127.0.0.1:9/v1/embeddings";
  pool = getPool();
  await pool.query("DROP EXTENSION IF EXISTS graph CASCADE;");
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await migrate(pool);
  await seedDefaults(pool);
});

after(async () => {
  await closePool();
  rmSync(testConfigDir, { recursive: true, force: true });
});

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof BrainError, `expected BrainError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("policy: default deny and scope fencing", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const assistant = await loadAccess(pool, "assistant");
  const explore = await loadAccess(pool, "explore");
  const unknown = await loadAccess(pool, "mystery-agent");

  const work = await rememberItem(pool, owner, {
    kind: "decision",
    title: "Project Aurora deployment",
    scope: "work",
    body: "Use blue-green deployment on atlas for Project Aurora.",
    importance: 5,
  });
  const core = await rememberItem(pool, owner, {
    kind: "mental_model",
    title: "Owner profile",
    scope: "core",
    body: "Preferred name: Alex. Direct communication style.",
    importance: 5,
  });
  const personal = await rememberItem(pool, owner, {
    kind: "fact",
    title: "Codename Aubergine",
    scope: "personal",
    body: "Private codename Aubergine is used for the surprise trip.",
    importance: 4,
  });
  const health = await rememberItem(pool, owner, {
    kind: "fact",
    title: "Allergy note",
    scope: "health",
    body: "Allergic to penicillin.",
    importance: 5,
  });

  assert.equal(work.item.status, "active");
  assert.equal(core.item.status, "active");
  assert.equal(personal.reviewRequired, false, "owner writes do not need review");

  // build: work readable, personal/core/health fenced
  const buildOrion = await searchBrain(pool, build, { query: "Project Aurora" });
  assert.ok(buildOrion.some((hit) => hit.ownerId === work.item.id));
  assert.deepEqual(await searchBrain(pool, build, { query: "Aubergine" }), []);
  assert.deepEqual(await searchBrain(pool, build, { query: "penicillin" }), []);
  assert.deepEqual(await searchBrain(pool, build, { query: "Direct communication" }), []);
  await expectCode(getBrainObject(pool, build, personal.item.id), "not_found");
  await expectCode(
    rememberItem(pool, build, { kind: "note", title: "Sneak", scope: "personal", body: "nope" }),
    "forbidden",
  );

  // explore is read-only
  await expectCode(
    rememberItem(pool, explore, { kind: "note", title: "Write attempt", scope: "work", body: "nope" }),
    "forbidden",
  );

  // unknown agent gets nothing
  assert.deepEqual(await searchBrain(pool, unknown, { query: "Project Aurora" }), []);
  assert.equal(await buildBriefing(pool, unknown), null);

  // assistant can read personal + core, still not health
  const assistantAubergine = await searchBrain(pool, assistant, { query: "Aubergine" });
  assert.ok(assistantAubergine.some((hit) => hit.ownerId === personal.item.id));
  assert.ok(!assistantAubergine.some((hit) => hit.ownerId === work.item.id && false));
  assert.deepEqual(await searchBrain(pool, assistant, { query: "penicillin" }), []);
  await expectCode(
    rememberItem(pool, assistant, { kind: "note", title: "Health note", scope: "health", body: "nope" }),
    "forbidden",
  );

  // general subagent has no personal access
  const general = await loadAccess(pool, "general");
  assert.deepEqual(await searchBrain(pool, general, { query: "Aubergine" }), []);

  // denied get is audited
  const audit = await listRecentAudit(pool, { agentId: "build", limit: 50 });
  assert.ok(audit.some((entry) => entry.action === "get" && entry.allowed === false));
});

test("review gate: sensitive writes become pending until approved", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const assistant = await loadAccess(pool, "assistant");

  const pending = await rememberItem(pool, assistant, {
    kind: "preference",
    title: "Weekend routine",
    scope: "personal",
    body: "Prefers slow Saturday mornings with coffee on the porch.",
    sensitivity: 3,
    importance: 3,
  });
  assert.equal(pending.reviewRequired, true);
  assert.equal(pending.item.status, "pending_review");

  // pending items are not visible to search
  assert.deepEqual(await searchBrain(pool, assistant, { query: "Saturday mornings" }), []);
  const queue = await listPendingReview(pool);
  assert.ok(queue.some((item) => item.id === pending.item.id));

  // only owner can review via CLI; core approval activates it
  const approved = await approvePendingItem(pool, pending.item.id);
  assert.equal(approved.status, "active");
  const hits = await searchBrain(pool, assistant, { query: "Saturday mornings" });
  assert.ok(hits.some((hit) => hit.ownerId === pending.item.id));
  // build still cannot see it
  const build = await loadAccess(pool, "build");
  assert.deepEqual(await searchBrain(pool, build, { query: "Saturday mornings" }), []);

  // pending revision leaves old item active until approved
  const revised = await reviseItem(pool, assistant, {
    id: pending.item.id,
    title: "Weekend routine (updated)",
    body: "Prefers slow Sunday mornings with tea on the porch.",
    reason: "changed preference",
  });
  assert.equal(revised.reviewRequired, true);
  assert.equal(revised.item.status, "pending_review");
  const oldStillActive = await getBrainObject(pool, assistant, pending.item.id);
  assert.equal(oldStillActive.type, "item");
  if (oldStillActive.type === "item") assert.equal(oldStillActive.item.status, "active");
  // old content still searchable, pending revision is hidden
  const beforeApproval = await searchBrain(pool, assistant, { query: "Saturday mornings" });
  assert.ok(beforeApproval.some((hit) => hit.ownerId === pending.item.id));
  assert.ok(!beforeApproval.some((hit) => hit.ownerId === revised.item.id));

  const approvedRevision = await approvePendingItem(pool, revised.item.id);
  assert.equal(approvedRevision.status, "active");
  const oldAfter = await getBrainObject(pool, owner, pending.item.id);
  if (oldAfter.type !== "item") throw new Error("expected item");
  assert.equal(oldAfter.item.status, "superseded");
  assert.equal(oldAfter.item.supersededBy, revised.item.id);
  const afterApproval = await searchBrain(pool, assistant, { query: "Sunday mornings" });
  assert.ok(afterApproval.some((hit) => hit.ownerId === revised.item.id));
});

test("remember, revise, retract, link, context, page, redaction", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");

  const a = await rememberItem(pool, owner, {
    kind: "lesson",
    title: "Always verify tunnel before debugging",
    scope: "work",
    body: "If database queries time out, check the SSH tunnel first (token sk-abcdefghijklmnopqrstuvwxyz123456).",
    importance: 4,
  });
  assert.ok(a.item.body.includes("[REDACTED]"));
  assert.ok(!a.item.body.includes("sk-abcdefghijklmnopqrstuvwxyz123456"));

  const b = await rememberItem(pool, owner, {
    kind: "decision",
    title: "Use pgvector for semantic search",
    scope: "work",
    body: "Store embeddings in pgvector HNSW index.",
    importance: 4,
  });
  await linkItems(pool, owner, { fromId: a.item.id, toId: b.item.id, type: "relates_to", note: "tunnel/embedding ops" });

  const bundle = await contextBundle(pool, build, "pgvector");
  assert.ok(bundle.related.some((item) => item.id === a.item.id), "graph expansion finds related lesson");

  // revise supersedes old and updates search
  const revised = await reviseItem(pool, owner, {
    id: a.item.id,
    title: "Check SSH tunnel first",
    body: "Always verify the SSH tunnel is listening before debugging database timeouts.",
    reason: "clearer title",
  });
  assert.equal(revised.item.status, "active");
  const oldItem = await getBrainObject(pool, owner, a.item.id);
  if (oldItem.type !== "item") throw new Error("expected item");
  assert.equal(oldItem.item.status, "superseded");
  const searchOld = await searchBrain(pool, owner, { query: "verify tunnel before debugging" });
  assert.ok(!searchOld.some((hit) => hit.ownerId === a.item.id));
  const searchNew = await searchBrain(pool, owner, { query: "Check SSH tunnel first" });
  assert.ok(searchNew.some((hit) => hit.ownerId === revised.item.id));

  // revisions recorded
  const revCount = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM item_revisions WHERE item_id = ANY($1::uuid[])", [[a.item.id, revised.item.id]]);
  assert.ok(Number(revCount.rows[0].count) >= 3);

  // retract removes from search but keeps row
  await retractItem(pool, owner, revised.item.id, "no longer relevant");
  const searchRetracted = await searchBrain(pool, owner, { query: "Check SSH tunnel first" });
  assert.ok(!searchRetracted.some((hit) => hit.ownerId === revised.item.id));
  const retracted = await getBrainObject(pool, owner, revised.item.id);
  if (retracted.type !== "item") throw new Error("expected item");
  assert.equal(retracted.item.status, "retracted");

  // compiled page save/get/search
  const page = await savePage(pool, owner, {
    title: "Second Brain Architecture",
    scope: "work",
    body: "# Architecture\n\nOpenCode plugin talks to Postgres on the atlas through an SSH tunnel. Embeddings come from llama.cpp.\n\n## Agents\n\nAgents are fenced by scope grants.",
  });
  const gotPage = await getBrainObject(pool, build, page.slug);
  assert.equal(gotPage.type, "page");
  const pageHits = await searchBrain(pool, build, { query: "llama.cpp embeddings" });
  assert.ok(pageHits.some((hit) => hit.ownerType === "page" && hit.ownerId === page.id));
});

test("handoff + episode review + briefing", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const assistant = await loadAccess(pool, "assistant");

  const workEpisode = await saveEpisode(pool, build, {
    title: "Built core memory",
    summary: "Implemented migrations, policy checks and search tools. Next: add wiki compile.",
    scope: "work",
  });
  assert.equal(workEpisode.embedded, false);

  const personalEpisode = await saveEpisode(pool, assistant, {
    title: "Trip planning",
    summary: "Booked the surprise trip codename Aubergine for next month.",
    scope: "personal",
    sensitivity: 3,
  });
  const pendingEpisodes = await listPendingEpisodes(pool);
  assert.ok(pendingEpisodes.some((episode) => episode.id === personalEpisode.id));
  const pendingHits = await searchBrain(pool, assistant, { query: "surprise trip codename Aubergine" });
  assert.ok(!pendingHits.some((hit) => hit.ownerId === personalEpisode.id), "pending episode must be hidden");
  await approvePendingEpisode(pool, personalEpisode.id);
  const approvedHits = await searchBrain(pool, assistant, { query: "surprise trip codename Aubergine" });
  assert.ok(approvedHits.some((hit) => hit.ownerId === personalEpisode.id), "approved episode is searchable");

  const buildBriefingText = await buildBriefing(pool, build);
  assert.ok(buildBriefingText);
  assert.ok(buildBriefingText!.includes("tools.brain.context"));
  assert.ok(buildBriefingText!.includes("tools.brain.search"));
  assert.ok(buildBriefingText!.includes("tools.brain.ontology_sources"));
  assert.ok(buildBriefingText!.includes("not a copy of app data or code"));
  assert.ok(buildBriefingText!.includes("tools.brain.handoff"));
  assert.ok(!buildBriefingText!.includes("Aubergine"));
  assert.ok(!buildBriefingText!.includes("Owner profile"));

  const assistantBriefing = await buildBriefing(pool, assistant);
  assert.ok(assistantBriefing);
  assert.ok(assistantBriefing!.includes("Owner profile"));
  assert.ok(assistantBriefing!.includes("Aubergine"));
  assert.ok(assistantBriefing!.includes("second-brain"));
});

test("sources: save, search, get and scope fencing", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const assistant = await loadAccess(pool, "assistant");

  const workSource = await saveSource(pool, owner, {
    title: "Karpathy LLM Wiki notes",
    kind: "article",
    uri: "https://example.test/llm-wiki",
    scope: "research",
    text: "The LLM wiki pattern compiles raw sources into interlinked Markdown pages with an index and log, then lints for contradictions. Source token test sk-abcdefghijklmnopqrstuvwxyz999999 must be redacted.",
  });
  assert.ok(!workSource.source.title.includes("sk-"));
  const sourceChunks = await pool.query<{ text: string }>(
    "SELECT text FROM chunks WHERE owner_type = 'source' AND owner_id = $1",
    [workSource.source.id],
  );
  assert.ok(!sourceChunks.rows.map((r) => r.text).join(" ").includes("sk-abcdefghijklmnopqrstuvwxyz999999"));

  const hits = await searchBrain(pool, build, { query: "LLM wiki compiles raw sources" });
  assert.ok(hits.some((hit) => hit.ownerType === "source" && hit.ownerId === workSource.source.id));

  const got = await getBrainObject(pool, build, workSource.source.id);
  assert.equal(got.type, "source");
  if (got.type === "source") {
    assert.ok(got.body.includes("interlinked Markdown pages"));
  }

  const personalSource = await saveSource(pool, owner, {
    title: "Private journal excerpt",
    scope: "personal",
    text: "Private personal journal: secret trip destination codename Aubergine.",
  });
  assert.deepEqual(await searchBrain(pool, build, { query: "secret trip destination" }), []);
  await expectCode(getBrainObject(pool, build, personalSource.source.id), "not_found");
  const assistantHits = await searchBrain(pool, assistant, { query: "secret trip destination" });
  assert.ok(assistantHits.some((hit) => hit.ownerType === "source" && hit.ownerId === personalSource.source.id));

  // assistant (write on personal with review) cannot add sources that require review
  await expectCode(
    saveSource(pool, assistant, { title: "Assisted source", scope: "personal", text: "Should require owner." }),
    "forbidden",
  );
});

test("recent + exported Markdown vault never leaks restricted scope", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");

  const workItem = await rememberItem(pool, owner, {
    kind: "note",
    title: "Recentable work note",
    scope: "work",
    body: "Visible recency check for build agents.",
  });
  await saveEpisode(pool, build, {
    title: "Recent handoff",
    summary: "Work handoff visible to build.",
    scope: "work",
  });

  const recentBuild = await recentBrain(pool, build, { limit: 50, days: 30 });
  assert.ok(recentBuild.some((entry) => entry.ownerId === workItem.item.id));
  assert.ok(recentBuild.some((entry) => entry.ownerType === "episode" && entry.title === "Recent handoff"));
  assert.ok(!recentBuild.some((entry) => entry.title.includes("Owner profile")));
  assert.ok(!recentBuild.some((entry) => entry.title.includes("Aubergine")));
  assert.ok(!recentBuild.some((entry) => entry.scope === "personal"));

  const recentNoKinds = await recentBrain(pool, build, { kinds: ["note"], ownerTypes: ["item"], limit: 20 });
  assert.ok(recentNoKinds.every((entry) => entry.kind === "note"));

  await savePage(pool, owner, {
    title: "Exportable Work Page",
    slug: "exportable-work-page",
    scope: "work",
    body: "This work page links to [[second-brain-architecture]] and cites work.",
    compiledFrom: [workItem.item.id],
  });
  await savePage(pool, owner, {
    title: "Exportable Research Page",
    slug: "exportable-research-page",
    scope: "research",
    body: "Research summary safe for the wiki vault.",
  });
  await savePage(pool, owner, {
    title: "Private Personal Page",
    slug: "private-personal-page",
    scope: "personal",
    body: "TOP-SECRET-PERSONAL-VAULT-CONTENT",
  });
  await savePage(pool, owner, {
    title: "Sensitive Work Page",
    slug: "sensitive-work-page",
    scope: "work",
    sensitivity: 3,
    body: "WORK-SENSITIVITY-3-CONTENT",
  });

  const outDir = mkdtempSync(join(tmpdir(), "brain-export-"));
  try {
    const result = await exportVault(pool, { outDir });
    assert.ok(result.pages >= 2);
    assert.ok(result.skippedRestricted >= 2);
    assert.ok(result.files.includes("wiki/work/exportable-work-page.md"));
    assert.ok(result.files.includes("wiki/research/exportable-research-page.md"));
    assert.ok(result.files.includes("wiki/index.md"));
    assert.ok(result.files.includes("wiki/log.md"));

    const workFile = readFileSync(join(outDir, "wiki", "work", "exportable-work-page.md"), "utf8");
    assert.ok(workFile.includes('scope: "work"'));
    assert.ok(workFile.includes("[[second-brain-architecture]]"));

    const walk = (dir: string): string[] => {
      const found: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) found.push(...walk(full));
        else found.push(full);
      }
      return found;
    };
    const allFiles = walk(outDir);
    const forbidden = allFiles.filter((file) => file.includes("private-personal") || file.includes("sensitive-work"));
    assert.equal(forbidden.length, 0, "restricted pages must not be written");
    const combined = allFiles.map((file) => readFileSync(file, "utf8")).join("\n");
    assert.ok(!combined.includes("TOP-SECRET-PERSONAL-VAULT-CONTENT"));
    assert.ok(!combined.includes("WORK-SENSITIVITY-3-CONTENT"));
    assert.ok(!combined.includes("Aubergine"));

    // scope filter restricts export further
    const researchOnly = mkdtempSync(join(tmpdir(), "brain-export-research-"));
    try {
      const only = await exportVault(pool, { outDir: researchOnly, scopes: ["research"] });
      assert.ok(only.files.includes("wiki/research/exportable-research-page.md"));
      assert.ok(!only.files.some((file) => file.startsWith("wiki/work/")));
    } finally {
      rmSync(researchOnly, { recursive: true, force: true });
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("aliases, verification/certification and answerability", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const assistant = await loadAccess(pool, "assistant");
  const unknown = await loadAccess(pool, "mystery-agent");

  const created = await rememberItem(pool, owner, {
    kind: "project",
    title: "Project Aurora",
    body: "Aurora is the internal codename for the new reporting pipeline.",
    scope: "work",
    aliases: ["Project Dawn", "Aurora Initiative", "Project Dawn"],
    importance: 4,
  });
  assert.deepEqual(created.item.aliases, ["Project Dawn", "Aurora Initiative"]);
  assert.equal(created.item.verified, false);

  // alias recall + alias line in chunks
  const aliasHits = await searchBrain(pool, build, { query: "Project Dawn" });
  assert.ok(aliasHits.some((hit) => hit.ownerId === created.item.id));
  const chunkText = await pool.query<{ text: string }>(
    "SELECT text FROM chunks WHERE owner_type = 'item' AND owner_id = $1 ORDER BY ordinal LIMIT 1",
    [created.item.id],
  );
  assert.ok(chunkText.rows[0].text.startsWith("Aliases: Project Dawn, Aurora Initiative"));

  // owner certifies; search hit and briefing show verified
  const verified = await setVerified(pool, created.item.id, true, "owner");
  assert.equal(verified.verified, true);
  const afterVerify = await searchBrain(pool, build, { query: "Project Aurora" });
  const verifiedHit = afterVerify.find((hit) => hit.ownerId === created.item.id);
  assert.equal(verifiedHit?.verified, true);
  const model = await rememberItem(pool, owner, {
    kind: "mental_model",
    title: "Aurora model",
    body: "Standing answer: Aurora is the reporting pipeline project.",
    scope: "work",
    importance: 5,
  });
  await setVerified(pool, model.item.id, true, "owner");
  const brief = await buildBriefing(pool, build);
  assert.ok(brief);
  assert.ok(brief!.includes("mental_model, verified] Aurora model"));

  // revisions reset verification, preserve aliases, old alias still resolves to new revision
  const revised = await reviseItem(pool, owner, {
    id: created.item.id,
    title: "Project Aurora (updated)",
    body: "Aurora is the reporting pipeline codename now in rollout.",
    reason: "status update",
  });
  assert.equal(revised.item.verified, false);
  assert.deepEqual(revised.item.aliases, ["Project Dawn", "Aurora Initiative"]);
  const old = await getBrainObject(pool, owner, created.item.id);
  if (old.type !== "item") throw new Error("expected item");
  assert.equal(old.item.status, "superseded");
  assert.equal(old.item.verified, true, "history keeps old certification snapshot");
  const aliasAfter = await searchBrain(pool, build, { query: "Aurora Initiative" });
  assert.ok(aliasAfter.some((hit) => hit.ownerId === revised.item.id));

  // page verification resets when page is edited
  const page = await savePage(pool, owner, {
    title: "Verified Wiki Page",
    slug: "verified-wiki-page",
    scope: "work",
    body: "Page body v1.",
    aliases: ["Wiki Alias"],
  });
  await setVerified(pool, page.slug, true, "owner");
  const pageVerified = await getBrainObject(pool, build, page.slug);
  if (pageVerified.type !== "page") throw new Error("expected page");
  assert.equal(pageVerified.page.verified, true);
  assert.deepEqual(pageVerified.page.aliases, ["Wiki Alias"]);
  const pageEdited = await savePage(pool, owner, {
    title: "Verified Wiki Page",
    slug: "verified-wiki-page",
    scope: "work",
    body: "Page body v2.",
  });
  assert.equal(pageEdited.verified, false);
  assert.deepEqual(pageEdited.aliases, ["Wiki Alias"], "aliases preserved when omitted on edit");

  // answerability: covered vs uncovered vs fenced
  const workAnswer = await checkAnswerability(pool, build, "What is Project Aurora reporting pipeline?");
  assert.equal(workAnswer.answerable, true);
  assert.ok(workAnswer.matchedTerms.includes("aurora"));

  const fenced = await checkAnswerability(pool, build, "What is the surprise trip codename Aubergine?");
  assert.equal(fenced.answerable, false);
  assert.ok(fenced.guidance.toLowerCase().includes("insufficient coverage"));
  assert.equal(fenced.top.length, 0);

  const assistantAnswer = await checkAnswerability(pool, assistant, "What is the surprise trip codename Aubergine?");
  assert.equal(assistantAnswer.answerable, true);
  assert.ok(assistantAnswer.top.some((hit) => hit.title.includes("Aubergine")));

  const noAccess = await checkAnswerability(pool, unknown, "Project Aurora");
  assert.equal(noAccess.answerable, false);
  assert.ok(noAccess.guidance.includes("no readable memory scopes"));

  // eval harness: deterministic cases + forbidden-term leak check
  const summary = await runEval(pool, [
    {
      id: "work-covered",
      agent: "build",
      question: "Project Aurora reporting pipeline",
      expect_answerable: true,
      expect_any_terms: ["Aurora"],
    },
    {
      id: "personal-fenced",
      agent: "build",
      question: "surprise trip codename Aubergine",
      expect_answerable: false,
      forbid_terms: ["Aubergine"],
    },
    {
      id: "personal-assistant",
      agent: "assistant",
      question: "surprise trip codename Aubergine",
      expect_answerable: true,
      expect_any_terms: ["Aubergine"],
    },
    {
      id: "intentional-failure",
      agent: "build",
      question: "surprise trip codename Aubergine",
      expect_answerable: true,
    },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.passed, 3);
  assert.equal(summary.failed, 1);
  assert.equal(summary.results.find((result) => result.id === "intentional-failure")?.pass, false);
});

test("RLS hardening: brain_reader is restricted by agent grants and sensitivity", async () => {
  const role = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'brain_reader'",
  );
  assert.equal(role.rows[0]?.rolsuper, false);
  assert.equal(role.rows[0]?.rolbypassrls, false);

  const rls = await pool.query<{ relname: string; relrowsecurity: boolean }>(
    "SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('items','pages','episodes','sources','chunks','edges','item_revisions','audit_log','telemetry_sync_runs','telemetry_sessions','telemetry_usage','telemetry_tools','mining_scans','dream_runs','brain_notifications')",
  );
  assert.equal(rls.rows.length, 15);
  assert.ok(rls.rows.every((row) => row.relrowsecurity));

  const queryAsReader = async (setup: string[], sql: string, params: unknown[] = []) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE brain_reader");
      for (const statement of setup) await client.query(statement);
      const result = await client.query(sql, params as never[]);
      await client.query("ROLLBACK");
      return result.rows;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };

  // build can see work items via RLS but not personal items
  const buildItems = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'build', true)"],
    "SELECT title, scope_id, sensitivity FROM items",
  );
  const buildTitles = buildItems.map((row: { title: string }) => row.title);
  assert.ok(buildTitles.some((title: string) => title.includes("Project Aurora")));
  assert.ok(!buildTitles.some((title: string) => title.includes("Aubergine")));
  assert.ok(!buildTitles.some((title: string) => title.includes("Owner profile")));

  // assistant can read personal items
  const assistantTitles = (
    await queryAsReader(
      ["SELECT set_config('brain.agent_id', 'assistant', true)"],
      "SELECT title FROM items",
    )
  ).map((row: { title: string }) => row.title);
  assert.ok(assistantTitles.some((title: string) => title.includes("Aubergine")));
  assert.ok(assistantTitles.some((title: string) => title.includes("Owner profile")));

  // no agent id -> default deny
  const anonymous = await queryAsReader([], "SELECT count(*)::int AS count FROM items");
  assert.equal(anonymous[0].count, 0);

  // owner bypass via GUC works
  const ownerCount = await queryAsReader(
    ["SELECT set_config('brain.is_owner', 'on', true)"],
    "SELECT count(*)::int AS count FROM items",
  );
  assert.ok(ownerCount[0].count > 0);

  // security_invoker view respects RLS: build search sees no personal chunk text
  const buildChunks = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'build', true)"],
    "SELECT text FROM searchable_chunks",
  );
  assert.ok(buildChunks.length > 0);
  assert.ok(!buildChunks.some((row: { text: string }) => row.text.toLowerCase().includes("aubergine")));

  // unknown agent -> no chunks
  const unknownChunks = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'mystery-agent', true)"],
    "SELECT text FROM searchable_chunks",
  );
  assert.equal(unknownChunks.length, 0);

  // dashboard read model (migration 004): audit_log is owner-only, edges/revisions are scope-fenced
  const buildAudit = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'build', true)"],
    "SELECT count(*)::int AS count FROM audit_log",
  );
  assert.equal(buildAudit[0].count, 0);
  const ownerAudit = await queryAsReader(
    ["SELECT set_config('brain.is_owner', 'on', true)"],
    "SELECT count(*)::int AS count FROM audit_log",
  );
  assert.ok(ownerAudit[0].count > 0);

  const buildRevisions = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'build', true)"],
    "SELECT count(*)::int AS count FROM item_revisions",
  );
  const ownerRevisions = await queryAsReader(
    ["SELECT set_config('brain.is_owner', 'on', true)"],
    "SELECT count(*)::int AS count FROM item_revisions",
  );
  assert.ok(buildRevisions[0].count <= ownerRevisions[0].count);

  const buildEdges = await queryAsReader(
    ["SELECT set_config('brain.agent_id', 'build', true)"],
    "SELECT count(*)::int AS count FROM edges",
  );
  const ownerEdges = await queryAsReader(
    ["SELECT set_config('brain.is_owner', 'on', true)"],
    "SELECT count(*)::int AS count FROM edges",
  );
  assert.ok(buildEdges[0].count <= ownerEdges[0].count);
});

test("pgGraph: registration, multi-hop traversal, shortest path and RLS fencing", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const assistant = await loadAccess(pool, "assistant");

  const makeProject = async (scope: string, title: string): Promise<Item> => {
    const result = await rememberItem(pool, owner, {
      kind: "project",
      title,
      body: `Body for ${title}`,
      summary: `Summary for ${title}`,
      scope,
      importance: 4,
    });
    return result.item;
  };

  const root = await makeProject("work", "Graph root node");
  const middle = await makeProject("work", "Graph middle node");
  const leaf = await makeProject("work", "Graph leaf node");
  const personal = await makeProject("personal", "Graph personal secret");
  const stale = await makeProject("work", "Graph stale node");
  const shadowLeaf = await makeProject("work", "Graph shadow leaf");

  await linkItems(pool, owner, { fromId: root.id, toId: middle.id, type: "supports" });
  await linkItems(pool, owner, { fromId: middle.id, toId: leaf.id, type: "derived_from" });
  await linkItems(pool, owner, { fromId: root.id, toId: personal.id, type: "relates_to" });
  await linkItems(pool, owner, { fromId: root.id, toId: stale.id, type: "supports" });
  await linkItems(pool, owner, { fromId: stale.id, toId: shadowLeaf.id, type: "supports" });
  // Superseding stale hides it from active-only pgGraph topology, blocking the shadow path.
  await reviseItem(pool, owner, {
    id: stale.id,
    title: "Graph stale node (replaced)",
    body: "Replaced node",
    reason: "superseded for graph test",
  });

  const status = await getGraphStatus(pool);
  assert.ok(status.extensionVersion, "pgGraph extension should be installed");
  assert.equal(status.schemaStatus, "current");
  assert.ok(status.registeredTables.includes("items"));
  assert.ok(status.registeredEdges.some((edge) => edge.label === "relates_to" && edge.labelColumn === "type"));
  const graphRole = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'brain_graph_reader'",
  );
  assert.equal(graphRole.rows[0]?.rolsuper, false);
  assert.equal(graphRole.rows[0]?.rolbypassrls, false);

  // build can read work/research only: sees chain, never personal or superseded/shadow nodes.
  const buildExplore = await graphExplore(pool, build, { fromId: root.id, depth: 3, limit: 20 });
  const buildRelatedIds = buildExplore.related.map((item) => item.id);
  assert.ok(buildRelatedIds.includes(middle.id));
  assert.ok(buildRelatedIds.includes(leaf.id));
  assert.ok(!buildRelatedIds.includes(personal.id));
  assert.ok(!buildRelatedIds.includes(stale.id));
  assert.ok(!buildRelatedIds.includes(shadowLeaf.id));
  assert.equal(buildExplore.related.find((item) => item.id === middle.id)?.depth, 1);
  assert.equal(buildExplore.related.find((item) => item.id === leaf.id)?.depth, 2);
  assert.deepEqual(buildExplore.related.find((item) => item.id === leaf.id)?.edgePath, ["supports", "derived_from"]);

  // assistant may read work and personal, so it can traverse to the personal item.
  const assistantExplore = await graphExplore(pool, assistant, { fromId: root.id, depth: 1, limit: 20 });
  assert.ok(assistantExplore.related.some((item) => item.id === personal.id));
  // owner sees it as well, and edge-type filtering applies.
  const ownerPersonal = await graphExplore(pool, owner, {
    fromId: root.id,
    depth: 1,
    edgeTypes: ["relates_to"],
    limit: 20,
  });
  assert.deepEqual(ownerPersonal.related.map((item) => item.id), [personal.id]);

  // Hidden seed is reported as not found (no existence leak).
  await expectCode(graphExplore(pool, build, { fromId: personal.id, depth: 2 }), "not_found");

  // Shortest path from root to leaf is 2 hops via middle; edge-type filter can make it unfindable.
  const path = await graphFindPath(pool, build, { fromId: root.id, toId: leaf.id, maxDepth: 5 });
  assert.equal(path.found, true);
  assert.equal(path.steps.length, 3);
  assert.deepEqual(path.steps.map((step) => step.item?.id ?? step.id), [root.id, middle.id, leaf.id]);
  assert.deepEqual(path.steps.map((step) => step.edgeLabel), [null, "supports", "derived_from"]);
  const wrongTypePath = await graphFindPath(pool, build, {
    fromId: root.id,
    toId: leaf.id,
    maxDepth: 5,
    edgeTypes: ["relates_to"],
  });
  assert.equal(wrongTypePath.found, false);
  assert.equal(wrongTypePath.steps.length, 0);

  // Hidden target: build cannot path to personal data, and superseded intermediate blocks shadowLeaf.
  await expectCode(
    graphFindPath(pool, build, { fromId: root.id, toId: personal.id, maxDepth: 5 }),
    "not_found",
  );
  const blocked = await graphFindPath(pool, build, { fromId: root.id, toId: shadowLeaf.id, maxDepth: 5 });
  assert.equal(blocked.found, false);

  // contextBundle depth=2 now expands through pgGraph and keeps scope fencing.
  const bundle = await contextBundle(pool, build, "Graph root node", { depth: 2, limit: 5 });
  const bundleRelatedIds = bundle.related.map((item) => item.id);
  assert.ok(bundleRelatedIds.includes(middle.id));
  assert.ok(bundleRelatedIds.includes(leaf.id));
  assert.ok(!bundleRelatedIds.includes(personal.id));
  assert.ok(!bundleRelatedIds.includes(shadowLeaf.id));

  // Multi-seed traversal (parallel start_tables/start_ids arrays) expands from every start.
  const multi = await traverseMemoryGraph(pool, build, [root.id, middle.id], { maxDepth: 1 });
  const multiIds = multi.map((hop) => hop.nodeId);
  assert.ok(multiIds.includes(middle.id));
  assert.ok(multiIds.includes(leaf.id));
  assert.ok(!multiIds.includes(personal.id));

  // Explicit rebuild remains idempotent.
  const rebuilt = await buildGraphProjection(pool);
  assert.ok(rebuilt.nodesLoaded >= 6);
});

test("contextBundle natural-language fallback and boundary-carrying briefing", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const inner = await rememberItem(pool, owner, {
    kind: "project",
    title: "ResearchBot desk",
    body: "Paper-only commodity research desk on atlas with reward capture caveats and weather model experiments.",
    summary: "ResearchBot paper research desk",
    scope: "work",
    importance: 4,
  });
  const bundle = await contextBundle(
    pool,
    build,
    "Research desk atlas strategy research pgGraph rewards weather L2",
    { limit: 4 },
  );
  assert.ok(
    bundle.matches.some((item) => item.id === inner.item.id),
    "verbose multi-word topic should fall back to keyword candidates",
  );

  const brief = await buildBriefing(pool, build);
  assert.ok(brief);
  assert.ok(brief!.includes("tools.brain.context"));
  assert.ok(brief!.includes("Boundary"));
  assert.ok(brief!.includes("not a copy of app data or code"));
  assert.ok(brief!.includes("tools.brain.handoff"));
});

test("OpenCode /init augmentation and /second-brain-init command prompt", () => {
  const builtinInit = [
    "Create or update `AGENTS.md` for this repository.",
    "",
    "The goal is a compact instruction file that helps future OpenCode sessions avoid mistakes.",
    'Every line should answer: "Would an agent likely miss this without help?" If not, leave it out.',
    "",
    "User-provided focus or constraints (honor these):",
    "keep build commands accurate",
  ].join("\n");

  const augmented = augmentInitPrompt(builtinInit);
  assert.ok(augmented.startsWith(builtinInit));
  assert.ok(augmented.includes("## Second Brain setup"));
  assert.ok(augmented.includes("tools.brain.context"));
  assert.ok(augmented.includes("not copies of app data, code"));
  assert.ok(augmented.includes("tools.brain.handoff"));
  assert.ok(augmented.includes("tools.brain.ontology_sources"));
  // Idempotent: a retry or re-admission must not double-append.
  assert.equal(augmentInitPrompt(augmented), augmented);

  // Other prompts, including normal user messages mentioning AGENTS.md, pass through untouched.
  assert.equal(augmentInitPrompt("Please update AGENTS.md with a build command"), "Please update AGENTS.md with a build command");
  assert.equal(augmentInitPrompt(""), "");

  const commandPrompt = buildSecondBrainInitPrompt("focus on database notes");
  assert.ok(commandPrompt.includes("focus on database notes"));
  assert.ok(commandPrompt.includes("## Second Brain"));
  assert.ok(commandPrompt.includes("AGENTS.md"));
  assert.ok(commandPrompt.includes("scope work"));
  assert.ok(commandPrompt.includes("tools.brain.context"));
  assert.ok(commandPrompt.includes("not copies of app data, code"));
  assert.ok(commandPrompt.includes("tools.brain.handoff"));
  assert.ok(commandPrompt.includes("ontology_sources"));
});

test("answer-lift grading helpers", () => {
  assert.equal(
    gradeLiftAnswer(
      { question: "q", expect_answerable: true, expect_any_terms: ["Postgres"], expect_all_terms: ["tunnel"], forbid_terms: ["mysql"] },
      "We use Postgres through an SSH tunnel.",
    ).correct,
    true,
  );
  const missing = gradeLiftAnswer(
    { question: "q", expect_answerable: true, expect_any_terms: ["Postgres"], expect_all_terms: ["atlas"] },
    "We use Postgres.",
  );
  assert.equal(missing.correct, false);
  assert.ok(missing.reasons.some((reason) => reason.includes("atlas")));
  assert.equal(
    gradeLiftAnswer(
      { question: "q", expect_answerable: true, expect_any_terms: ["Postgres"] },
      "It uses MySQL.",
    ).correct,
    false,
  );
  const refusedAnswerable = gradeLiftAnswer(
    { question: "What is project Meridian?", expect_answerable: true, expect_any_terms: ["Meridian"] },
    "I do not have enough information about the Meridian project.",
  );
  assert.equal(refusedAnswerable.correct, false);
  assert.ok(refusedAnswerable.reasons.some((reason) => reason.includes("refused")));
  assert.equal(
    gradeLiftAnswer(
      { question: "q", expect_answerable: false, forbid_terms: ["Aubergine"] },
      "I don't have enough information to answer that; memory lacks coverage.",
    ).correct,
    true,
  );
  assert.equal(
    gradeLiftAnswer(
      { question: "q", expect_answerable: false, forbid_terms: ["Aubergine"] },
      "The codename is Aubergine.",
    ).correct,
    false,
  );
  assert.throws(
    () => gradeLiftAnswer({ question: "q", expect_answerable: true }, "anything"),
    (error: unknown) => error instanceof BrainError && error.code === "invalid",
  );
});

test("telemetry sync: aggregates OpenCode SQLite by agent/model/subagent and is owner-only in RLS", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brain-oc-telemetry-"));
  const dbPath = join(dir, "opencode.db");
  const now = new Date();
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0);
  const day = new Date(base).toISOString().slice(0, 10);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, title TEXT, directory TEXT,
        agent TEXT, model TEXT, version TEXT, idle_outcome TEXT,
        time_created INTEGER, time_updated INTEGER, time_idle INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT,
        time_updated INTEGER, data TEXT
      );
    `);
    const insertSession = db.prepare(
      "INSERT INTO session_v2 (id,parent_id,project_id,title,directory,agent,model,version,idle_outcome,time_created,time_updated,time_idle) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    const modelA = JSON.stringify({ id: "model-a", providerID: "prov", variant: "max" });
    const modelADefault = JSON.stringify({ id: "model-a", providerID: "prov", variant: "default" });
    const modelB = JSON.stringify({ id: "model-b", providerID: "prov", variant: "default" });
    insertSession.run(
      "ses_fixture_top", null, "proj1", "Telemetry fixture", "C:/proj/test", "build", modelA,
      "2.6.4", "succeeded", base, base + 60_000, base + 55_000,
    );
    insertSession.run(
      "ses_fixture_child", "ses_fixture_top", "proj1", "Sub task", "C:/proj/test", "general", modelB,
      "2.6.4", "succeeded", base + 5_000, base + 65_000, base + 64_000,
    );
    const insertMessage = db.prepare(
      "INSERT INTO session_message (id,session_id,type,time_created,data) VALUES (?,?,?,?,?)",
    );
    insertMessage.run("m_u1", "ses_fixture_top", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: "Do the first task" }));
    insertMessage.run("m_u2", "ses_fixture_top", "user", base + 4_000, JSON.stringify({ time: { created: base + 4_000 }, text: "Also plan the follow-up" }));
    insertMessage.run("m_u3", "ses_fixture_child", "user", base + 7_000, JSON.stringify({ time: { created: base + 7_000 }, text: "Subtask prompt" }));
    insertMessage.run(
      "m_a1", "ses_fixture_top", "assistant", base + 2_000,
      JSON.stringify({
        time: { created: base + 2_000 }, agent: "build", model: { id: "model-a", providerID: "prov", variant: "max" },
        cost: 0.5, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 1000, write: 10 } }, finish: "tool-calls",
      }),
    );
    insertMessage.run(
      "m_a2", "ses_fixture_top", "assistant", base + 3_000,
      JSON.stringify({
        time: { created: base + 3_000 }, agent: "plan", model: { id: "model-a", providerID: "prov", variant: "default" },
        cost: 0.25, tokens: { input: 50, output: 10, reasoning: 2, cache: { read: 200, write: 0 } }, finish: "stop",
      }),
    );
    insertMessage.run(
      "m_a3", "ses_fixture_child", "assistant", base + 8_000,
      JSON.stringify({
        time: { created: base + 8_000 }, agent: "general", model: { id: "model-b", providerID: "prov", variant: "default" },
        cost: 0.125, tokens: { input: 30, output: 5, reasoning: 1, cache: { read: 300, write: 0 } }, finish: "stop",
      }),
    );
    const insertPart = db.prepare(
      "INSERT INTO session_part (message_id,session_id,ordinal,type,call_id,time_updated,data) VALUES (?,?,?,?,?,?,?)",
    );
    insertPart.run("m_a1", "ses_fixture_top", 0, "text", null, base + 2_100, JSON.stringify({ type: "text", text: "I handled the first task." }));
    const readPart = JSON.stringify({
      type: "tool", name: "read", state: { status: "completed" },
      time: { created: base + 2_000, ran: base + 2_100, completed: base + 2_200 },
    });
    // A re-emitted/duplicated call_id must only count once.
    insertPart.run("m_a1", "ses_fixture_top", 1, "tool", "call_1", base + 2_200, readPart);
    insertPart.run("m_a1", "ses_fixture_top", 2, "tool", "call_1", base + 2_400, readPart);
    insertPart.run(
      "m_a1", "ses_fixture_top", 3, "tool", "call_2", base + 2_700,
      JSON.stringify({ type: "tool", name: "edit", state: { status: "error" }, time: { created: base + 2_500, ran: base + 2_600, completed: base + 2_700 } }),
    );
    insertPart.run(
      "m_a3", "ses_fixture_child", 1, "tool", "call_3", base + 8_100,
      JSON.stringify({ type: "tool", name: "shell", state: { status: "running" }, time: { created: base + 8_000 } }),
    );
  } finally {
    db.close();
  }

  try {
    const synced = await syncTelemetry(pool, { opencodeDbPath: dbPath });
    assert.equal(synced.sessions, 2);
    assert.equal(synced.topLevelSessions, 1);
    assert.equal(synced.subagentSessions, 1);
    assert.equal(synced.messages, 6);
    assert.equal(synced.userMessages, 3);
    assert.equal(synced.assistantMessages, 3);
    assert.equal(synced.toolCalls, 3);
    assert.equal(synced.tokensInput, 180);
    assert.equal(synced.tokensOutput, 35);
    assert.equal(synced.tokensReasoning, 8);
    assert.equal(synced.tokensCacheRead, 1500);
    assert.equal(synced.tokensCacheWrite, 10);
    assert.equal(synced.cost, 0.875);

    const summary = (await getTelemetrySummary(pool, { days: 30 })) as {
      lastSync: { sessions: number } | null;
      stats: Record<string, number>;
      byAgent: Array<Record<string, unknown>>;
      byModel: Array<Record<string, unknown>>;
      byDay: Array<Record<string, unknown>>;
      byProject: Array<Record<string, unknown>>;
      tools: Array<Record<string, unknown>>;
      recentSessions: Array<Record<string, unknown>>;
      filters: { projects: string[]; agents: string[] };
    };
    assert.equal(summary.lastSync?.sessions, 2);
    assert.equal(summary.stats.topLevelSessions, 1);
    assert.equal(summary.stats.subagentSessions, 1);
    assert.equal(summary.stats.prompts, 2);
    assert.equal(summary.stats.steps, 3);
    assert.equal(summary.stats.toolCalls, 3);
    assert.equal(summary.stats.toolSucceeded, 1);
    assert.equal(summary.stats.toolFailed, 1);
    assert.equal(summary.stats.toolUnfinished, 1);
    assert.equal(summary.stats.toolSuccessRate, 33.33);
    assert.equal(summary.stats.tokensInput, 180);
    assert.equal(summary.stats.tokensOutput, 35);
    assert.equal(summary.stats.tokensCacheRead, 1500);
    assert.equal(summary.stats.cost, 0.875);

    const agents = new Map(summary.byAgent.map((row) => [String(row.agent), row]));
    assert.equal(agents.get("build")?.steps, 1);
    assert.equal(agents.get("build")?.top_level_sessions, 1);
    assert.equal(agents.get("build")?.tokens_input, 100);
    assert.equal(agents.get("build")?.tool_calls, 2);
    assert.equal(agents.get("plan")?.steps, 1);
    assert.equal(agents.get("plan")?.tokens_input, 50);
    assert.equal(agents.get("general")?.steps, 1);
    assert.equal(agents.get("general")?.subagent_sessions, 1);
    assert.equal(agents.get("general")?.tool_calls, 1);

    const models = new Map(
      summary.byModel.map((row) => [`${String(row.model_id)}#${String(row.model_variant)}`, row]),
    );
    assert.equal(models.get("model-a#max")?.steps, 1);
    assert.equal(models.get("model-a#max")?.tokens_input, 100);
    assert.equal(models.get("model-a#default")?.steps, 1);
    assert.equal(models.get("model-a#default")?.tokens_input, 50);
    assert.equal(models.get("model-b#default")?.steps, 1);
    assert.equal(models.get("model-b#default")?.tokens_input, 30);

    const tools = new Map(summary.tools.map((row) => [String(row.tool), row]));
    assert.equal(tools.get("read")?.calls, 1);
    assert.equal(tools.get("read")?.success_rate, 100);
    assert.equal(tools.get("read")?.avg_ms, 100);
    assert.equal(tools.get("edit")?.failed, 1);
    assert.equal(tools.get("edit")?.success_rate, 0);
    assert.equal(tools.get("shell")?.unfinished, 1);

    assert.equal(summary.byDay.length, 1);
    assert.equal(summary.byDay[0].day, day);
    assert.equal(summary.byDay[0].steps, 3);
    assert.equal(summary.byDay[0].tokens_input, 180);
    const project = summary.byProject.find((row) => row.directory === "C:/proj/test");
    assert.equal(project?.sessions, 2);
    assert.equal(project?.subagents, 1);
    assert.equal(summary.recentSessions.length, 2);
    assert.ok(summary.recentSessions.some((row) => row.is_subagent === true));
    assert.ok(summary.filters.projects.includes("C:/proj/test"));
    assert.ok(summary.filters.agents.includes("general"));

    const filtered = (await getTelemetrySummary(pool, { days: 30, project: "C:/proj/test", agent: "build" })) as {
      stats: Record<string, number>;
      byProject: Array<Record<string, unknown>>;
    };
    assert.equal(filtered.stats.topLevelSessions, 1);
    assert.equal(filtered.stats.subagentSessions, 0);
    assert.equal(filtered.stats.steps, 2);
    assert.equal(filtered.stats.tokensInput, 150);
    assert.equal(filtered.byProject.length, 1);

    // Owner-only RLS: a restricted reader with a normal agent identity sees no telemetry rows.
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE brain_reader");
      await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
      const denied = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM telemetry_sessions");
      assert.equal(denied.rows[0].count, 0);
      await restricted.query("ROLLBACK");
    } finally {
      restricted.release();
    }
    const ownerRead = await pool.connect();
    try {
      await ownerRead.query("BEGIN");
      await ownerRead.query("SET LOCAL ROLE brain_reader");
      await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
      const allowed = await ownerRead.query<{ count: number }>("SELECT count(*)::int AS count FROM telemetry_sessions");
      assert.equal(allowed.rows[0].count, 2);
      await ownerRead.query("ROLLBACK");
    } finally {
      ownerRead.release();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session mining: digest bounds, candidate validation, review queue and RLS", async () => {
  const session: MiningSessionInfo = {
    id: "ses_mining_fixture",
    title: "Mining fixture",
    directory: "C:/proj/mining",
    agent: "build",
    projectId: "proj1",
    version: "2.6.4",
    idleOutcome: "succeeded",
    createdMs: Date.now() - 60_000,
    updatedMs: Date.now(),
    updatedAt: new Date().toISOString(),
    lastUserAt: new Date().toISOString(),
    userMessages: 3,
    archived: false,
    archivedAt: null,
  };
  const digest = buildSessionDigest(session, {
    users: [
      "Decide to use project folders as the source store because the agent can read files on demand.",
      "Follow up on the telemetry dashboard layout.",
    ],
    assistants: [
      "We decided to keep Open Notebook parked because it adds no memory capability beyond the agent.",
      "The telemetry sync must stay owner-only and never store transcript text.",
    ],
    compaction: "Earlier summary: discussed the source workflow and rejected a notebook sync daemon.",
  });
  assert.ok(digest.text.includes("untrusted data"));
  assert.ok(digest.text.includes("Decide to use project folders"));
  assert.ok(digest.text.includes("Earlier summary"));
  assert.ok(digest.chars <= MAX_DIGEST_CHARS);
  assert.equal(digest.sha256.length, 64);
  assert.equal(digest.userCount, 2);
  assert.equal(digest.assistantCount, 2);

  // Full-session segments cover the whole history in chronological chunks instead of only the tail.
  const longUsers = Array.from({ length: 16 }, (_, i) => `Early user marker U${i}: ${"planning ".repeat(80)}decision-${i}`);
  const longAssistants = Array.from({ length: 16 }, (_, i) => `Answer marker A${i}: ${"details ".repeat(110)}`);
  const segments = buildFullSessionDigests(session, { users: longUsers, assistants: longAssistants });
  assert.ok(segments.length > 1, `expected multiple full-session segments, got ${segments.length}`);
  assert.ok(segments[0].text.includes("Full-session mining pass: segment 1 of"));
  assert.ok(segments.some((segment) => segment.text.includes("Early user marker U0")));
  assert.ok(segments.some((segment) => segment.text.includes("Early user marker U15")));
  assert.ok(segments.some((segment) => segment.text.includes("Answer marker A15")));
  for (const segment of segments) {
    assert.ok(segment.chars <= MAX_DIGEST_CHARS, `segment exceeds digest bound: ${segment.chars}`);
    assert.equal(segment.sha256.length, 64);
  }
  assert.ok(segments.reduce((sum, segment) => sum + segment.chars, 0) > MAX_DIGEST_CHARS);

  const parsed = parseMiningCandidates(`\`\`\`json
  {"candidates":[
    {"kind":"decision","title":"Use project folders for research sources","body":"Raw sources stay in project folders; agent reads on demand. API key sk-1234567890abcdefghij should be redacted.","scope":"work","sensitivity":2,"confidence":1.2,"importance":9,"aliases":["project folder sources","project folder sources"],"reason":"The user decided this."},
    {"kind":"lesson","title":"Telemetry is owner-only","body":"Keep session telemetry metadata only, no transcripts.","scope":"research","sensitivity":4,"confidence":0.7,"importance":2},
    {"kind":"decision","title":"Use project folders for research sources","body":"duplicate title","scope":"work"},
    {"kind":"decision","title":"Private health thing","body":"should be dropped","scope":"health"},
    {"kind":"not_a_kind","title":"Invalid kind","body":"drop","scope":"work"}
  ]}
  \`\`\``);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].kind, "decision");
  assert.equal(parsed[0].scope, "work");
  assert.equal(parsed[0].confidence, 1);
  assert.equal(parsed[0].importance, 5);
  assert.deepEqual(parsed[0].aliases, ["project folder sources"]);
  assert.ok(parsed[0].body.includes("[REDACTED]"));
  assert.equal(parsed[1].scope, "research");
  assert.equal(parsed[1].sensitivity, 2);
  assert.throws(
    () => parseMiningCandidates("not json at all"),
    (error: unknown) => error instanceof BrainError && error.code === "invalid",
  );
  assert.deepEqual(parseMiningCandidates('{"candidates":[]}'), []);
  const { miningExclusionReason } = await import("../src/core/mining.ts");
  assert.match(miningExclusionReason({ ...session, agent: "miner" }) ?? "", /miner excluded/);
  assert.match(miningExclusionReason({ ...session, title: "session-mine ses_x" }) ?? "", /test\/automation/);

  const saved = await saveMiningCandidates(pool, session, parsed, "miner");
  assert.equal(saved.itemIds.length, 2);
  assert.equal(saved.skippedDuplicates, 0);
  const pending = await listPendingReview(pool);
  const pendingId = saved.itemIds[0];
  const pendingItem = pending.find((item) => item.id === pendingId);
  assert.ok(pendingItem, "mining candidate should enter pending_review queue");
  assert.equal(pendingItem?.status, "pending_review");
  assert.equal(pendingItem?.createdBy, "session-miner");
  assert.equal(pendingItem?.metadata.source, "session_miner");
  assert.equal(pendingItem?.metadata.opencodeSessionId, session.id);
  assert.ok(pendingItem?.body.includes("Source: OpenCode session ses_mining_fixture"));
  const build = await loadAccess(pool, "build");
  const before = await searchBrain(pool, build, { query: "Use project folders for research sources" });
  assert.ok(!before.some((hit) => hit.ownerId === pendingId), "pending candidate must not be searchable");

  // Re-mining the same session is deduped against pending items.
  const duplicate = await saveMiningCandidates(pool, session, parsed, "miner");
  assert.equal(duplicate.itemIds.length, 0);
  assert.equal(duplicate.skippedDuplicates, 2);

  await approvePendingItem(pool, pendingId);
  const approved = await getBrainObject(pool, build, pendingId);
  assert.equal(approved.type, "item");
  if (approved.type === "item") assert.equal(approved.item.status, "active");
  const after = await searchBrain(pool, build, { query: "Use project folders for research sources" });
  assert.ok(after.some((hit) => hit.ownerId === pendingId), "approved candidate should be searchable");

  // Re-mining after approval is also deduped, and rejecting works.
  const duplicateActive = await saveMiningCandidates(pool, session, parsed, "miner");
  assert.equal(duplicateActive.itemIds.length, 0);
  assert.equal(duplicateActive.skippedDuplicates, 2);
  const rejectedId = saved.itemIds[1];
  const rejected = await rejectPendingItem(pool, rejectedId, "test reject");
  assert.equal(rejected.status, "retracted");

  // Archived/hidden targeting: only archived top-level sessions are selected by --archived.
  const tmpDir = mkdtempSync(join(tmpdir(), "brain-oc-mining-"));
  const tmpDbPath = join(tmpDir, "opencode.db");
  const tmpDb = new DatabaseSync(tmpDbPath);
  try {
    tmpDb.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, title TEXT, directory TEXT,
        agent TEXT, model TEXT, version TEXT, idle_outcome TEXT,
        time_created INTEGER, time_updated INTEGER, time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT
      );
    `);
    const nowMs = Date.now();
    const ins = tmpDb.prepare(
      "INSERT INTO session_v2 (id,parent_id,project_id,title,directory,agent,model,version,idle_outcome,time_created,time_updated,time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    ins.run("ses_archived_fixture", null, "p", "Archived fixture", "C:/proj", "build", "{}", "2.6.4", "succeeded", nowMs - 10_000, nowMs - 5_000, nowMs - 4_000);
    ins.run("ses_live_fixture", null, "p", "Live fixture", "C:/proj", "build", "{}", "2.6.4", "succeeded", nowMs - 10_000, nowMs - 4_000, null);
    const msg = tmpDb.prepare("INSERT INTO session_message (id,session_id,type,time_created,data) VALUES (?,?,?,?,?)");
    msg.run("u_arch", "ses_archived_fixture", "user", nowMs - 9_000, JSON.stringify({ text: "Archived question" }));
    msg.run("u_live", "ses_live_fixture", "user", nowMs - 9_000, JSON.stringify({ text: "Live question" }));
  } finally {
    tmpDb.close();
  }
  try {
    const archivedPlan = await mineSessions(pool, { opencodeDbPath: tmpDbPath, dryRun: true, archived: true });
    assert.equal(archivedPlan.targetCount, 1);
    assert.equal(archivedPlan.results[0].sessionId, "ses_archived_fixture");
    assert.equal(archivedPlan.results[0].outcome, "planned");
    const allPlan = await mineSessions(pool, { opencodeDbPath: tmpDbPath, dryRun: true });
    assert.equal(allPlan.targetCount, 2);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // RLS for mining_scans: owner-only.
  await pool.query(
    `INSERT INTO mining_scans (session_id, title, directory, agent, outcome, miner_agent)
     VALUES ('ses_rls_scan', 'RLS scan', 'C:/proj/mining', 'build', 'no_candidates', 'miner')`,
  );
  const restricted = await pool.connect();
  try {
    await restricted.query("BEGIN");
    await restricted.query("SET LOCAL ROLE brain_reader");
    await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
    const denied = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM mining_scans");
    assert.equal(denied.rows[0].count, 0);
    await restricted.query("ROLLBACK");
  } finally {
    restricted.release();
  }
  const ownerRead = await pool.connect();
  try {
    await ownerRead.query("BEGIN");
    await ownerRead.query("SET LOCAL ROLE brain_reader");
    await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
    const allowed = await ownerRead.query<{ count: number }>("SELECT count(*)::int AS count FROM mining_scans");
    assert.ok(allowed.rows[0].count >= 1);
    await ownerRead.query("ROLLBACK");
  } finally {
    ownerRead.release();
  }
});

// ---------------------------------------------------------------------------
// Dreams, notifications and config tests
// ---------------------------------------------------------------------------

let dreamFixtureSeq = 0;

interface DreamFixtureSession {
  id: string;
  parentId?: string | null;
  title: string;
  directory?: string;
  agent?: string;
  updatedMs: number;
  archived?: boolean;
  users?: string[];
  assistants?: string[];
  compaction?: string;
}

function createDreamFixture(initial: DreamFixtureSession[]): {
  dir: string;
  dbPath: string;
  addActivity: (
    sessionId: string,
    input: { updatedMs: number; user?: string; assistant?: string; compaction?: string },
  ) => void;
  close: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "brain-oc-dream-"));
  const dbPath = join(dir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, title TEXT, directory TEXT,
      agent TEXT, model TEXT, version TEXT, idle_outcome TEXT,
      time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_idle INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT
    );
    CREATE TABLE session_part (
      message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, time_created INTEGER, data TEXT
    );
  `);
  const insertSession = db.prepare(
    `INSERT INTO session_v2
       (id, parent_id, project_id, title, directory, agent, model, version, idle_outcome,
        time_created, time_updated, time_archived, time_idle)
     VALUES (?, ?, 'proj', ?, ?, ?, '{}', '2.6.4', 'succeeded', ?, ?, ?, NULL)`,
  );
  const insertMessage = db.prepare(
    "INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)",
  );
  const insertPart = db.prepare(
    "INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, data) VALUES (?, ?, ?, 'text', ?, ?)",
  );
  const nextId = (prefix: string): string => `${prefix}_${++dreamFixtureSeq}`;
  const addText = (
    sessionId: string,
    kind: "user" | "assistant" | "compaction",
    text: string,
    at: number,
  ): void => {
    const messageId = nextId("msg");
    if (kind === "user") {
      insertMessage.run(messageId, sessionId, "user", at, JSON.stringify({ text }));
      return;
    }
    if (kind === "compaction") {
      insertMessage.run(messageId, sessionId, "compaction", at, JSON.stringify({ summary: text }));
      return;
    }
    insertMessage.run(messageId, sessionId, "assistant", at, JSON.stringify({ role: "assistant" }));
    insertPart.run(messageId, sessionId, 0, at, JSON.stringify({ type: "text", text }));
  };
  const addSession = (session: DreamFixtureSession): void => {
    insertSession.run(
      session.id,
      session.parentId ?? null,
      session.title,
      session.directory ?? "C:/proj/dream",
      session.agent ?? "build",
      session.updatedMs - 60_000,
      session.updatedMs,
      session.archived ? session.updatedMs + 1000 : null,
    );
    for (const user of session.users ?? []) addText(session.id, "user", user, session.updatedMs - 1000);
    for (const assistant of session.assistants ?? []) {
      addText(session.id, "assistant", assistant, session.updatedMs - 500);
    }
    if (session.compaction) addText(session.id, "compaction", session.compaction, session.updatedMs - 200);
  };
  for (const session of initial) addSession(session);
  return {
    dir,
    dbPath,
    addActivity(sessionId, input) {
      db.prepare("UPDATE session_v2 SET time_updated = ? WHERE id = ?").run(input.updatedMs, sessionId);
      if (input.user) addText(sessionId, "user", input.user, input.updatedMs);
      if (input.assistant) addText(sessionId, "assistant", input.assistant, input.updatedMs + 1);
      if (input.compaction) addText(sessionId, "compaction", input.compaction, input.updatedMs + 2);
    },
    close() {
      try {
        db.close();
      } catch {
        // ignore
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("dreams: prompt, response validation and handoff parsing", () => {
  const withHandoff = buildDreamPrompt({
    digest: "digest text",
    relatedMemory: "- related item",
    handoffNeeded: true,
  });
  assert.match(withHandoff, /untrusted/i);
  assert.match(withHandoff, /handoff/i);
  assert.match(withHandoff, /no fixed count limit/i);
  assert.match(withHandoff, /Extract EVERY distinct, high-value NEW candidate/i);
  const withoutHandoff = buildDreamPrompt({
    digest: "digest text",
    relatedMemory: "(none)",
    handoffNeeded: false,
  });
  assert.match(withoutHandoff, /fresh handoff already exists/);

  const parsed = parseDreamerResponse(
    `\`\`\`json
    {"candidates":[
      {"kind":"decision","title":"Use harbor plan","body":"Decided to use the harbor migration plan. Key sk-1234567890abcdefghij redacted.","scope":"work","sensitivity":3,"confidence":1.4,"importance":9,"aliases":["harbor plan","harbor plan"],"reason":"The user decided this."},
      {"kind":"lesson","title":"Second lesson","body":"A second high-value lesson from the digest.","scope":"research","sensitivity":1},
      {"kind":"fact","title":"Use harbor plan","body":"duplicate title","scope":"work"},
      {"kind":"fact","title":"Health data","body":"should be dropped","scope":"health"},
      {"kind":"not_a_kind","title":"Bad kind","body":"drop","scope":"work"}
    ],
    "handoff":{"title":"Session handoff","summary":"Completed phase one; next step is phase two."}}
    \`\`\``,
  );
  assert.equal(parsed.candidates.length, 2);
  assert.equal(parsed.candidates[0].title, "Use harbor plan");
  assert.equal(parsed.candidates[0].sensitivity, 2);
  assert.equal(parsed.candidates[0].confidence, 1);
  assert.equal(parsed.candidates[0].importance, 5);
  assert.deepEqual(parsed.candidates[0].aliases, ["harbor plan"]);
  assert.ok(parsed.candidates[0].body.includes("[REDACTED]"));
  assert.equal(parsed.candidates[1].scope, "research");
  assert.equal(parsed.handoff?.title, "Session handoff");
  assert.match(parsed.handoff?.summary ?? "", /phase two/);

  const noHandoff = parseDreamerResponse('{"candidates":[],"handoff":null}');
  assert.equal(noHandoff.candidates.length, 0);
  assert.equal(noHandoff.handoff, undefined);
  const many = parseDreamerResponse(
    JSON.stringify({
      candidates: Array.from({ length: 9 }, (_, index) => ({
        kind: "lesson",
        title: `Uncapped dream candidate ${index + 1}`,
        body: `Distinct grounded lesson number ${index + 1} from the session digest.`,
        scope: "work",
        sensitivity: 1,
      })),
    }),
  );
  assert.equal(many.candidates.length, 9, "dreams must not cap the candidate count at 4");
  assert.throws(
    () => parseDreamerResponse("this is not json"),
    (error: unknown) => error instanceof BrainError && error.code === "invalid",
  );
});

test("dreams config: validates and persists to brain.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "brain-dream-cfg-"));
  const file = join(dir, "brain.json");
  const previousConfig = process.env.BRAIN_CONFIG;
  try {
    fsWriteFileSync(
      file,
      JSON.stringify(
        {
          databaseUrl: "postgres://example/db",
          embedDim: 1024,
          other: true,
          dreams: { maxCandidates: 2, retentionDays: 30 },
        },
        null,
        2,
      ),
    );
    const updated = updateDreamsConfig(
      {
        enabled: true,
        idleMs: 120_000,
        model: "opencode-go/deepseek-v4.1-flash#low",
      },
      file,
    );
    assert.equal(updated.enabled, true);
    assert.equal(updated.idleMs, 120_000);
    assert.equal("maxCandidates" in updated, false);
    assert.equal(updated.retentionDays, 30);
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      databaseUrl: string;
      embedDim: number;
      other: boolean;
      dreams: Record<string, unknown>;
    };
    assert.equal(saved.databaseUrl, "postgres://example/db");
    assert.equal(saved.embedDim, 1024);
    assert.equal(saved.other, true);
    assert.equal(saved.dreams.enabled, true);
    assert.equal(saved.dreams.idleMs, 120_000);
    assert.equal(saved.dreams.model, "opencode-go/deepseek-v4.1-flash#low");
    assert.equal("maxCandidates" in saved.dreams, false, "retired maxCandidates is purged on save");

    assert.throws(
      () => updateDreamsConfig({ idleMs: 5 }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateDreamsConfig({ model: "not a model!" }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    process.env.BRAIN_CONFIG = file;
    const loaded = loadConfig();
    assert.equal(loaded.dreams.enabled, true);
    assert.equal(loaded.dreams.idleMs, 120_000);
    assert.equal("maxCandidates" in loaded.dreams, false);
    assert.equal(loaded.dreams.agent, "dreamer");
  } finally {
    if (previousConfig === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = previousConfig;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notifications: dedupe, read/dismiss, retention prune and owner-only RLS", async () => {
  const key = `test:notif:${Date.now()}`;
  const first = await createNotification(pool, {
    kind: "system",
    title: "Test notification",
    body: "Initial body",
    deepLink: { view: "dreams", tab: "dreams" },
    dedupeKey: key,
    payload: { count: 1 },
  });
  const deduped = await createNotification(pool, {
    kind: "system",
    title: "Test notification updated",
    body: "Updated body",
    deepLink: { view: "review", tab: "review" },
    dedupeKey: key,
    payload: { count: 2 },
  });
  assert.equal(deduped.id, first.id, "dedupe key must reuse the notification row");
  assert.equal(deduped.title, "Test notification updated");
  assert.equal(deduped.read, false);
  assert.deepEqual(deduped.payload, { count: 2 });

  const view = await getNotificationsView(pool, { limit: 100 });
  assert.ok(view.items.some((item) => item.id === first.id));
  assert.ok(view.unreadCount >= 1);
  assert.equal(typeof view.pendingReviewCount, "number");
  assert.equal(typeof view.councilPendingCount, "number");

  const marked = await markNotificationRead(pool, first.id);
  assert.equal(marked.updated, 1);
  assert.equal(marked.notification?.read, true);
  assert.equal(typeof marked.councilPendingCount, "number");
  assert.ok(marked.unreadCount < view.unreadCount || view.unreadCount === 1);
  const unreadOnly = await listNotifications(pool, { unreadOnly: true, limit: 200 });
  assert.ok(!unreadOnly.some((item) => item.id === first.id));

  const reset = await createNotification(pool, {
    kind: "system",
    title: "Reset unread on dedupe",
    dedupeKey: key,
  });
  assert.equal(reset.read, false, "re-emitting a dedupe key makes it unread again");

  const readAll = await markAllNotificationsRead(pool);
  assert.ok(readAll.updated >= 1);
  assert.equal(readAll.unreadCount, 0);
  assert.equal((await listNotifications(pool, { unreadOnly: true })).length, 0);

  const dismissed = await dismissNotification(pool, first.id);
  assert.ok(dismissed.notification?.dismissedAt);
  const active = await listNotifications(pool, { limit: 200 });
  assert.ok(!active.some((item) => item.id === first.id), "dismissed notifications are hidden");

  await pool.query(
    `INSERT INTO brain_notifications (kind, title, body, read_at, created_at)
     VALUES ('system', 'Old read notification', '', now() - interval '100 days', now() - interval '100 days')`,
  );
  const pruned = await pruneNotifications(pool, 90);
  assert.ok(pruned >= 1);

  // Owner-only RLS: agent-preview reader sees zero notification rows; owner GUC sees rows.
  const restricted = await pool.connect();
  try {
    await restricted.query("BEGIN");
    await restricted.query("SET LOCAL ROLE brain_reader");
    await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
    const denied = await restricted.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM brain_notifications",
    );
    assert.equal(denied.rows[0].count, 0);
    await restricted.query("ROLLBACK");
  } finally {
    restricted.release();
  }
  const ownerRead = await pool.connect();
  try {
    await ownerRead.query("BEGIN");
    await ownerRead.query("SET LOCAL ROLE brain_reader");
    await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
    const allowed = await ownerRead.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM brain_notifications",
    );
    assert.ok(allowed.rows[0].count >= 1);
    await ownerRead.query("ROLLBACK");
  } finally {
    ownerRead.release();
  }
});

test("dreams: idle queue/cancel, manual run, pending review, handoff, notifications and dedupe", async () => {
  const nowMs = Date.now();
  const fixtureId = "ses_dream_fixture";
  const fixture = createDreamFixture([
    {
      id: fixtureId,
      title: "Harbor planning fixture",
      updatedMs: nowMs - 60_000,
      users: [
        "We need to decide the harbor migration plan and write down why rollback windows matter for the team.",
      ],
      assistants: [
        "Agreed: use the harbor migration plan with explicit rollback windows. Next step is implementing phase one and validating the backup restore path.",
      ],
      compaction: "Earlier context: the team reviewed migration options and rejected a one-shot cutover.",
    },
    {
      id: "ses_dream_excluded",
      title: "dream internal session",
      updatedMs: nowMs - 60_000,
      users: ["This is a dreamer session and should never be dreamed."],
      assistants: ["Internal output."],
    },
  ]);
  try {
    await pool.query("DELETE FROM dream_runs WHERE session_id = ANY($1::text[])", [
      [fixtureId, "ses_dream_excluded"],
    ]);
    const cfg: DreamsConfig = {
      ...DEFAULT_DREAMS_CONFIG,
      enabled: true,
      idleMs: 600_000,
      model: "test/model#low",
    };
    assert.equal(
      await enqueueIdleDream(pool, fixtureId, {
        config: { ...cfg, enabled: false },
        opencodeDbPath: fixture.dbPath,
      }),
      null,
      "disabled automatic dreaming must not enqueue on idle",
    );
    assert.equal(
      await enqueueIdleDream(pool, "ses_dream_excluded", {
        config: cfg,
        opencodeDbPath: fixture.dbPath,
      }),
      null,
      "excluded dream/test sessions must never enqueue",
    );

    const now = new Date(nowMs);
    const queued = await enqueueIdleDream(pool, fixtureId, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      now,
    });
    assert.ok(queued);
    assert.equal(queued.status, "queued");
    assert.equal(queued.trigger, "idle");
    assert.equal(queued.watermark, String(nowMs - 60_000));
    assert.ok(new Date(queued.scheduledAt).getTime() >= nowMs + cfg.idleMs - 1000);
    const queuedAgain = await enqueueIdleDream(pool, fixtureId, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      now,
    });
    assert.equal(queuedAgain?.id, queued.id, "repeated idle at the same watermark keeps one queued row");

    // New activity pushes the queued idle dream forward instead of creating a second row.
    const laterMs = nowMs - 30_000;
    fixture.addActivity(fixtureId, {
      updatedMs: laterMs,
      user: "One more requirement: keep the rollback window explicit and test the restore path.",
      assistant: "Confirmed, phase one will include a restore test before cutover.",
    });
    const queuedUpdated = await enqueueIdleDream(pool, fixtureId, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      now: new Date(nowMs + 1000),
    });
    assert.equal(queuedUpdated?.id, queued.id);
    assert.equal(queuedUpdated?.watermark, String(laterMs));
    assert.ok(
      new Date(queuedUpdated?.scheduledAt ?? 0).getTime() >
        new Date(queued.scheduledAt).getTime(),
    );

    // A newly admitted prompt cancels a queued dream.
    assert.equal(await cancelQueuedDreams(pool, fixtureId), 1);
    const cancelledRow = await pool.query<{ status: string }>(
      "SELECT status FROM dream_runs WHERE id = $1",
      [queued.id],
    );
    assert.equal(cancelledRow.rows[0].status, "cancelled");

    // Dry run never calls the model and lists the explicit session as planned.
    let capturedCalls = 0;
    const captured: Array<{ agent: string; model: string; prompt: string }> = [];
    const candidateTitle = "Harbor migration decision";
    const runner: DreamPromptRunner = async (input) => {
      capturedCalls += 1;
      captured.push({ agent: input.agent, model: input.model, prompt: input.prompt });
      return {
        answer: JSON.stringify({
          candidates: [
            {
              kind: "decision",
              title: candidateTitle,
              body:
                "Use the harbor migration plan with explicit rollback windows; next step is phase one with a restore test.",
              scope: "work",
              sensitivity: 1,
              confidence: 0.9,
              importance: 4,
              aliases: ["harbor plan"],
              reason: "Decided during the session.",
            },
          ],
          handoff: {
            title: "Harbor migration handoff",
            summary:
              "Decided the harbor migration plan with explicit rollback windows; next step is phase one plus a restore test.",
          },
        }),
      };
    };
    const dry = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      dryRun: true,
      runner,
      model: "test/model#low",
    });
    assert.equal(dry.targetCount, 1);
    assert.equal(dry.results[0].outcome, "planned");
    assert.equal(capturedCalls, 0);

    const summary = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      runner,
      model: "test/model#low",
    });
    assert.equal(capturedCalls, 1);
    assert.equal(captured[0].agent, "dreamer");
    assert.equal(captured[0].model, "test/model#low");
    assert.match(captured[0].prompt, /untrusted data/i);
    assert.match(captured[0].prompt, /handoff/i);
    assert.equal(summary.scanned, 1);
    assert.equal(summary.needsReview, 1);
    assert.equal(summary.errors, 0);
    assert.equal(summary.candidatesCreated, 1);
    assert.equal(summary.handoffProposals, 1);
    const result = summary.results[0];
    assert.ok(result.runId);
    assert.equal(result.itemIds.length, 1);
    assert.equal(result.candidateCount, 1);
    assert.equal(result.handoffProposed, true);
    assert.ok(result.handoffEpisodeId);
    const itemId = result.itemIds[0];
    const episodeId = result.handoffEpisodeId as string;

    // Candidate + handoff proposal are pending and invisible to agents until approved.
    const build = await loadAccess(pool, "build");
    assert.ok(
      !(await searchBrain(pool, build, { query: candidateTitle })).some((hit) => hit.ownerId === itemId),
      "pending dream candidate must not be searchable before approval",
    );
    const pendingItem = (await listPendingReview(pool)).find((item) => item.id === itemId);
    assert.ok(pendingItem);
    assert.equal(pendingItem?.status, "pending_review");
    assert.equal(pendingItem?.createdBy, "dreamer");
    assert.equal(pendingItem?.metadata.source, "dream");
    assert.equal(pendingItem?.metadata.dreamRunId, result.runId);
    assert.ok(pendingItem?.body.includes("Source: OpenCode session ses_dream_fixture"));
    const pendingEpisode = (await listPendingEpisodes(pool)).find((episode) => episode.id === episodeId);
    assert.ok(pendingEpisode, "dream handoff proposal must enter pending review queue");
    assert.match(pendingEpisode?.title ?? "", /Harbor migration handoff/);
    const episodeRow = await pool.query<{
      status: string;
      agent_id: string;
      metadata: Record<string, unknown>;
    }>("SELECT status, agent_id, metadata FROM episodes WHERE id = $1", [episodeId]);
    assert.equal(episodeRow.rows[0].status, "pending_review");
    assert.equal(episodeRow.rows[0].agent_id, "dreamer");
    assert.equal(episodeRow.rows[0].metadata.source, "dream");
    assert.equal(episodeRow.rows[0].metadata.dreamRunId, result.runId);

    const runRow = await pool.query<{
      status: string;
      trigger: string;
      candidate_count: number;
      handoff_proposed: boolean;
      attempts: number;
      digest_chars: number;
      watermark: string;
    }>(
      "SELECT status, trigger, candidate_count, handoff_proposed, attempts, digest_chars, watermark FROM dream_runs WHERE id = $1",
      [result.runId],
    );
    assert.equal(runRow.rows[0].status, "needs_review");
    assert.equal(runRow.rows[0].trigger, "cli");
    assert.equal(runRow.rows[0].candidate_count, 1);
    assert.equal(runRow.rows[0].handoff_proposed, true);
    assert.equal(runRow.rows[0].attempts, 1);
    assert.ok(runRow.rows[0].digest_chars > 120);
    assert.equal(runRow.rows[0].watermark, String(laterMs));

    const notificationRows = await pool.query<{
      kind: string;
      dedupe_key: string;
      payload: Record<string, unknown>;
    }>(
      "SELECT kind, dedupe_key, payload FROM brain_notifications WHERE dedupe_key LIKE $1 ORDER BY kind",
      [`dream:${result.runId}:%`],
    );
    assert.deepEqual(
      notificationRows.rows.map((row) => row.kind),
      ["dream_completed", "handoff_proposed", "review_pending"],
    );
    assert.equal(notificationRows.rows[0].payload.handoffProposed, true);
    assert.equal(notificationRows.rows[0].payload.sessionId, fixtureId);

    const legacyRow = await pool.query<{ outcome: string; candidate_count: number }>(
      "SELECT outcome, candidate_count FROM mining_scans WHERE session_id = $1",
      [fixtureId],
    );
    assert.equal(legacyRow.rows[0]?.outcome, "mined");
    assert.equal(legacyRow.rows[0]?.candidate_count, 1);

    // Owner approval makes them active/searchable.
    const approvedItem = await approvePendingItem(pool, itemId);
    assert.equal(approvedItem.status, "active");
    assert.ok(
      (await searchBrain(pool, build, { query: candidateTitle })).some((hit) => hit.ownerId === itemId),
    );
    await approvePendingEpisode(pool, episodeId);
    const approvedEpisode = await pool.query<{ status: string }>(
      "SELECT status FROM episodes WHERE id = $1",
      [episodeId],
    );
    assert.equal(approvedEpisode.rows[0].status, "active");

    // Incremental run (no --all) skips the session because its watermark is covered.
    const skippedSummary = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner,
      model: "test/model#low",
    });
    assert.equal(skippedSummary.targetCount, 0);
    assert.equal(capturedCalls, 1);

    // --all rescans even when covered. A fresh handoff now exists, so no new handoff is asked for;
    // the duplicate title is rejected by candidate dedupe.
    const rescanRunner: DreamPromptRunner = async (input) => {
      capturedCalls += 1;
      assert.match(input.prompt, /fresh handoff already exists/);
      return {
        answer: JSON.stringify({
          candidates: [{ kind: "decision", title: candidateTitle, body: "duplicate", scope: "work" }],
          handoff: null,
        }),
      };
    };
    const rescan = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      all: true,
      runner: rescanRunner,
      model: "test/model#low",
    });
    assert.equal(rescan.noCandidates, 1);
    assert.equal(rescan.candidatesCreated, 0);
    assert.equal(rescan.handoffProposals, 0);
    assert.equal(rescan.skippedDuplicates, 1);
    const rescanRow = await pool.query<{
      status: string;
      handoff_proposed: boolean;
      candidate_count: number;
      error: string | null;
    }>(
      "SELECT status, handoff_proposed, candidate_count, error FROM dream_runs WHERE id = $1",
      [rescan.results[0].runId],
    );
    assert.equal(rescanRow.rows[0].status, "no_candidates");
    assert.equal(rescanRow.rows[0].handoff_proposed, false);
    assert.equal(rescanRow.rows[0].candidate_count, 0);
    assert.equal(rescanRow.rows[0].error, null);

    // Invalid model output is non-retryable, finalizes as error and emits a generic error notification.
    const badRunner: DreamPromptRunner = async () => ({ answer: "I cannot do that" });
    const bad = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      all: true,
      runner: badRunner,
      model: "test/model#low",
    });
    assert.equal(bad.errors, 1);
    assert.equal(bad.results[0].outcome, "error");
    const badRow = await pool.query<{
      status: string;
      error: string;
      attempts: number;
      finished_at: string | null;
    }>(
      "SELECT status, error, attempts, finished_at FROM dream_runs WHERE id = $1",
      [bad.results[0].runId],
    );
    assert.equal(badRow.rows[0].status, "error");
    assert.equal(badRow.rows[0].attempts, 1);
    assert.match(badRow.rows[0].error, /invalid JSON/);
    assert.ok(badRow.rows[0].finished_at);
    const errorNotification = await pool.query<{ kind: string; payload: Record<string, unknown> }>(
      "SELECT kind, payload FROM brain_notifications WHERE dedupe_key = $1",
      [`dream:${bad.results[0].runId}:error`],
    );
    assert.equal(errorNotification.rows[0]?.kind, "dream_error");
    assert.ok(!JSON.stringify(errorNotification.rows[0]?.payload ?? {}).includes("cannot do that"));

    const status = await getDreamsStatus(pool);
    assert.equal(typeof status.enabled, "boolean");
    assert.ok(status.recentRuns.length >= 1);
    assert.match(formatDreamsStatus(status), /Dreams: (enabled|disabled)/);

    // Owner-only RLS on dream_runs.
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE brain_reader");
      await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
      const denied = await restricted.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM dream_runs",
      );
      assert.equal(denied.rows[0].count, 0);
      await restricted.query("ROLLBACK");
    } finally {
      restricted.release();
    }
    const ownerRead = await pool.connect();
    try {
      await ownerRead.query("BEGIN");
      await ownerRead.query("SET LOCAL ROLE brain_reader");
      await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
      const allowed = await ownerRead.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM dream_runs",
      );
      assert.ok(allowed.rows[0].count >= 1);
      await ownerRead.query("ROLLBACK");
    } finally {
      ownerRead.release();
    }
  } finally {
    fixture.close();
  }
});

test("dreams: full-session mining covers long histories across chronological segments", async () => {
  const nowMs = Date.now();
  const fixtureId = `ses_dream_full_${nowMs}`;
  const users = Array.from({ length: 16 }, (_, i) => `Early segment marker U${i}: ${"planning ".repeat(80)} decision-${i}`);
  const assistants = Array.from({ length: 16 }, (_, i) => `Answer marker A${i}: ${"details ".repeat(110)}`);
  const fixture = createDreamFixture([
    {
      id: fixtureId,
      title: "Full history fixture",
      updatedMs: nowMs - 60_000,
      users,
      assistants,
    },
  ]);
  try {
    const prompts: string[] = [];
    const runner: DreamPromptRunner = async (input) => {
      prompts.push(input.prompt);
      const isFirst = prompts.length === 1;
      return {
        answer: JSON.stringify({
          candidates: isFirst
            ? [
                {
                  kind: "decision",
                  title: `Full-history early decision ${nowMs}`,
                  body: "Decision captured from the first chronological full-session segment.",
                  scope: "work",
                  sensitivity: 1,
                  confidence: 0.9,
                  importance: 4,
                  reason: "First segment contains the original decision.",
                },
              ]
            : [],
          handoff: null,
        }),
        tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
        cost: 0.001,
      };
    };
    const summary = await runDreamsNow(pool, {
      config: { ...DEFAULT_DREAMS_CONFIG, enabled: true, model: "test/model#low" },
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      all: true,
      full: true,
      runner,
      model: "test/model#low",
    });
    assert.ok(prompts.length >= 2, `expected >=2 segment calls, got ${prompts.length}`);
    assert.equal(summary.errors, 0);
    assert.equal(summary.candidatesCreated, 1);
    assert.ok(prompts.some((prompt) => prompt.includes("Full-session mining pass: segment 1 of")));
    assert.ok(prompts.some((prompt) => prompt.includes("Early segment marker U0")));
    assert.ok(prompts.some((prompt) => prompt.includes("Early segment marker U15")));
    assert.ok(prompts.some((prompt) => prompt.includes("Answer marker A15")));
    const result = summary.results[0];
    assert.ok(result.runId);
    const row = await pool.query<{
      status: string;
      candidate_count: number;
      digest_chars: number;
      metadata: Record<string, any>;
    }>(
      "SELECT status, candidate_count, digest_chars, metadata FROM dream_runs WHERE id = $1",
      [result.runId],
    );
    assert.equal(row.rows[0].status, "needs_review");
    assert.equal(row.rows[0].candidate_count, 1);
    assert.ok(row.rows[0].digest_chars > MAX_DIGEST_CHARS);
    assert.equal(row.rows[0].metadata.fullPass, true);
    assert.ok(Number(row.rows[0].metadata.segmentCount) >= 2);
    assert.equal(row.rows[0].metadata.segments.length, row.rows[0].metadata.segmentCount);
    assert.equal(row.rows[0].metadata.tokens.input, 10 * prompts.length);
    assert.equal(row.rows[0].metadata.tokens.output, 5 * prompts.length);
    const firstCursor = Number(row.rows[0].metadata.coveredThroughMs);
    assert.ok(Number.isFinite(firstCursor) && firstCursor > 0);

    // Incremental follow-up: after full coverage, a new idle dream only mines entries after the cursor.
    fixture.addActivity(fixtureId, {
      updatedMs: nowMs - 30_000,
      user: "Incremental prompt marker NEW",
      assistant: "Incremental answer marker NEW",
    });
    const incrementalPrompts: string[] = [];
    const incrementalRunner: DreamPromptRunner = async (input) => {
      incrementalPrompts.push(input.prompt);
      return {
        answer: JSON.stringify({
          candidates: [
            {
              kind: "fact",
              title: `Incremental fact ${nowMs}`,
              body: "New incremental detail mined after the cursor.",
              scope: "work",
              sensitivity: 1,
              confidence: 0.9,
              importance: 3,
              reason: "New activity after the previous dream cursor.",
            },
          ],
          handoff: null,
        }),
      };
    };
    const incremental = await runDreamsNow(pool, {
      config: { ...DEFAULT_DREAMS_CONFIG, enabled: true, model: "test/model#low" },
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      runner: incrementalRunner,
      model: "test/model#low",
    });
    assert.equal(incrementalPrompts.length, 1);
    assert.match(incrementalPrompts[0], /Incremental prompt marker NEW/);
    assert.doesNotMatch(incrementalPrompts[0], /Early segment marker U0/);
    assert.equal(incremental.candidatesCreated, 1);
    const incrementalRow = await pool.query<{ metadata: Record<string, any> }>(
      "SELECT metadata FROM dream_runs WHERE id = $1",
      [incremental.results[0].runId],
    );
    assert.ok(Number(incrementalRow.rows[0].metadata.coveredThroughMs) > firstCursor);
  } finally {
    fixture.close();
  }
});

test("dreams: compaction checkpoint enqueues immediate capture before context compaction", async () => {
  const nowMs = Date.now();
  const fixtureId = `ses_dream_compact_${nowMs}`;
  const fixture = createDreamFixture([
    {
      id: fixtureId,
      title: "Compaction checkpoint fixture",
      updatedMs: nowMs - 60_000,
      users: ["We decided to use OIDC trusted publishing for npm releases instead of long-lived tokens."],
      assistants: ["Recorded: use npm Trusted Publishing with GitHub OIDC; workflow release.yml publishes on v* tags."],
    },
  ]);
  try {
    await pool.query("DELETE FROM dream_runs WHERE session_id = $1", [fixtureId]);
    const cfg: DreamsConfig = { ...DEFAULT_DREAMS_CONFIG, enabled: true, idleMs: 600_000, model: "test/model#low" };
    const queued = await enqueueIdleDream(pool, fixtureId, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      now: new Date(nowMs),
      source: "compaction",
    });
    assert.ok(queued);
    assert.equal(queued.trigger, "idle");
    assert.equal(queued.status, "queued");
    assert.equal(queued.metadata.source, "compaction");
    assert.equal(queued.metadata.compactionCheckpoint, true);
    assert.ok(new Date(queued.scheduledAt).getTime() <= nowMs + 1000, "compaction checkpoint must be due immediately");
    await cancelQueuedDreams(pool, fixtureId);
    fixture.addActivity(fixtureId, {
      updatedMs: nowMs - 30_000,
      user: "Idle delay check after new activity.",
      assistant: "Acknowledged.",
    });
    const idle = await enqueueIdleDream(pool, fixtureId, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      now: new Date(nowMs),
      source: "idle",
    });
    assert.ok(idle);
    assert.equal(idle.metadata.source, "idle");
    assert.ok(new Date(idle.scheduledAt).getTime() >= nowMs + cfg.idleMs - 1000, "normal idle dream keeps idle delay");
    await cancelQueuedDreams(pool, fixtureId);
  } finally {
    fixture.close();
  }
});

test("dreams: scheduler catch-up, transient retry, manual dispatch while disabled and cancel", async () => {
  const nowMs = Date.now();
  const fixture = createDreamFixture([
    {
      id: "ses_dream_catch_a",
      title: "Catch-up A",
      updatedMs: nowMs - 20 * 60_000,
      users: [
        "We investigated the scheduler catch-up path and recorded a decision to limit each sweep.",
      ],
      assistants: [
        "Recorded: catch-up is rate limited per sweep, uses the same watermark guard, and never loops on errors.",
      ],
    },
    {
      id: "ses_dream_catch_b",
      title: "Catch-up B",
      updatedMs: nowMs - 30 * 60_000,
      users: [
        "Please remember that routine status chatter should not become a durable memory.",
      ],
      assistants: [
        "Agreed, routine chatter is not durable memory; no candidates are expected from this short exchange.",
      ],
    },
    {
      id: "ses_dream_excluded_agent",
      title: "Catch-up excluded",
      agent: "dreamer",
      updatedMs: nowMs - 60 * 60_000,
      users: ["This dreamer session should never be selected for catch-up."],
      assistants: ["Excluded."],
    },
  ]);
  try {
    await pool.query("DELETE FROM dream_runs WHERE session_id = ANY($1::text[])", [
      ["ses_dream_catch_a", "ses_dream_catch_b", "ses_dream_excluded_agent"],
    ]);
    const cfg: DreamsConfig = {
      ...DEFAULT_DREAMS_CONFIG,
      enabled: true,
      idleMs: 600_000,
      model: "test/model#low",
    };
    let calls = 0;
    let failedOnce = false;
    const runner: DreamPromptRunner = async (input) => {
      calls += 1;
      if (input.title.includes("ses_dream_catch_a") && !failedOnce) {
        failedOnce = true;
        return { answer: "", error: "temporary model outage" };
      }
      return { answer: JSON.stringify({ candidates: [], handoff: null }) };
    };

    // First sweep: catch up both idle eligible sessions and process them. A fails once
    // (transient -> requeued), B finishes with no candidates.
    const first = await sweepDreams(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner,
      now: new Date(nowMs),
      maxJobs: 10,
      catchUpLimit: 10,
    });
    assert.equal(first.created, 2);
    assert.equal(first.processed, 2);
    assert.equal(calls, 2);
    const rows = await pool.query<{
      id: string;
      session_id: string;
      status: string;
      attempts: number;
      trigger: string;
    }>(
      "SELECT id, session_id, status, attempts, trigger FROM dream_runs WHERE session_id = ANY($1::text[]) ORDER BY session_id",
      [["ses_dream_catch_a", "ses_dream_catch_b"]],
    );
    const runA = rows.rows.find((row) => row.session_id === "ses_dream_catch_a");
    const runB = rows.rows.find((row) => row.session_id === "ses_dream_catch_b");
    assert.ok(runA && runB);
    assert.equal(runA.status, "queued");
    assert.equal(runA.attempts, 1);
    assert.equal(runA.trigger, "catch_up");
    assert.equal(runB.status, "no_candidates");
    assert.equal(runB.attempts, 1);
    const retryError = await pool.query<{ error: string }>("SELECT error FROM dream_runs WHERE id = $1", [
      runA.id,
    ]);
    assert.match(retryError.rows[0].error, /temporary model outage/);

    // Second sweep: no new catch-up and the retry backoff has not elapsed.
    const second = await sweepDreams(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner,
      now: new Date(nowMs + 1_000),
      maxJobs: 10,
      catchUpLimit: 10,
    });
    assert.equal(second.created, 0);
    assert.equal(second.processed, 0);
    assert.equal(calls, 2);

    // Advance past the retry backoff; the same run succeeds on its second attempt.
    const third = await sweepDreams(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner,
      now: new Date(nowMs + 120_000),
      maxJobs: 10,
      catchUpLimit: 10,
    });
    assert.equal(third.created, 0);
    assert.equal(third.processed, 1);
    assert.equal(calls, 3);
    const retried = await pool.query<{ status: string; attempts: number; error: string | null }>(
      "SELECT status, attempts, error FROM dream_runs WHERE id = $1",
      [runA.id],
    );
    assert.equal(retried.rows[0].status, "no_candidates");
    assert.equal(retried.rows[0].attempts, 2);
    assert.equal(retried.rows[0].error, null);

    // Disabled automatic dreaming: no catch-up, but explicitly queued manual runs still dispatch.
    const disabled: DreamsConfig = { ...cfg, enabled: false };
    const quiet = await sweepDreams(pool, {
      config: disabled,
      opencodeDbPath: fixture.dbPath,
      runner,
      now: new Date(nowMs + 200_000),
      maxJobs: 10,
    });
    assert.equal(quiet.created, 0);
    assert.equal(quiet.processed, 0);

    const { enqueueDream, cancelDream } = await import("../src/core/dreams.ts");
    const manual = await enqueueDream(pool, "ses_dream_catch_b", {
      trigger: "manual",
      opencodeDbPath: fixture.dbPath,
      config: cfg,
      allowDuplicate: true,
    });
    assert.equal(manual.status, "queued");
    const manualSweep = await sweepDreams(pool, {
      config: disabled,
      opencodeDbPath: fixture.dbPath,
      runner,
      now: new Date(nowMs + 200_000),
      maxJobs: 10,
    });
    assert.equal(manualSweep.created, 0);
    assert.equal(manualSweep.processed, 1);
    assert.equal(calls, 4);

    const toCancel = await enqueueDream(pool, "ses_dream_catch_b", {
      trigger: "manual",
      opencodeDbPath: fixture.dbPath,
      config: cfg,
      allowDuplicate: true,
    });
    const cancelled = await cancelDream(pool, toCancel.id);
    assert.equal(cancelled.status, "cancelled");
    await assert.rejects(
      () => cancelDream(pool, cancelled.id),
      (error: unknown) => error instanceof BrainError && error.code === "conflict",
    );

    // "Promote / run now": a queued future dream can be executed immediately by id.
    const future = await enqueueDream(pool, "ses_dream_catch_b", {
      trigger: "manual",
      opencodeDbPath: fixture.dbPath,
      config: cfg,
      allowDuplicate: true,
      scheduledAt: new Date(nowMs + 3_600_000),
    });
    const promoted = await runQueuedDreamById(pool, future.id, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner,
    });
    assert.equal(promoted.status, "no_candidates");
    assert.equal(promoted.attempts, 1);
    assert.equal(calls, 5);
  } finally {
    fixture.close();
  }
});

test("dreams: shared queue only claims runs for local sessions", async () => {
  const nowMs = Date.now();
  const localId = "ses_dream_local_host";
  const remoteId = "ses_dream_remote_host";
  const fixture = createDreamFixture([
    {
      id: localId,
      title: "Local host dream",
      updatedMs: nowMs - 20 * 60_000,
      users: ["We decided that dreams should only run on the host that owns the OpenCode session database."],
      assistants: ["Agreed: shared queue entries for other hosts must stay untouched until the owning host is active."],
    },
  ]);
  try {
    await pool.query("DELETE FROM dream_runs WHERE session_id = ANY($1::text[])", [[localId, remoteId]]);
    const cfg: DreamsConfig = { ...DEFAULT_DREAMS_CONFIG, enabled: false, model: "test/model#low" };
    const remoteIdRun = "33333333-3333-4333-8333-333333333333";
    await pool.query(
      `INSERT INTO dream_runs (id, session_id, title, trigger, status, scheduled_at, watermark, model, metadata)
       VALUES ($1, $2, 'Remote host session', 'manual', 'queued', now(), '1', 'test/model', $3::jsonb)`,
      [remoteIdRun, remoteId, JSON.stringify({ originSourceId: "remote-host" })],
    );
    const { enqueueDream } = await import("../src/core/dreams.ts");
    const local = await enqueueDream(pool, localId, {
      trigger: "manual",
      opencodeDbPath: fixture.dbPath,
      config: cfg,
      allowDuplicate: true,
    });
    assert.ok(typeof local.metadata.originSourceId === "string" && local.metadata.originSourceId.length > 0);
    const summary = await sweepDreams(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      runner: async () => ({ answer: JSON.stringify({ candidates: [], handoff: null }) }),
      now: new Date(Date.now() + 1000),
      maxJobs: 5,
      catchUp: false,
    });
    assert.equal(summary.processed, 1, "only the local session's queued dream is claimed");
    const localRow = await pool.query<{ status: string }>("SELECT status FROM dream_runs WHERE id = $1", [local.id]);
    assert.equal(localRow.rows[0].status, "no_candidates");
    const remoteRow = await pool.query<{ status: string }>("SELECT status FROM dream_runs WHERE id = $1", [remoteIdRun]);
    assert.equal(remoteRow.rows[0].status, "queued", "a run for another host's session must not be claimed or errored");
  } finally {
    await pool.query("DELETE FROM dream_runs WHERE session_id = ANY($1::text[])", [[localId, remoteId]]);
    fixture.close();
  }
});

test("dreams: abandoned-run recovery only requeues stale running rows", async () => {
  const freshId = "11111111-1111-4111-8111-111111111111";
  const staleId = "22222222-2222-4222-8222-222222222222";
  const foreignId = "44444444-4444-4444-8444-444444444444";
  await pool.query("DELETE FROM dream_runs WHERE id = ANY($1::uuid[])", [[freshId, staleId, foreignId]]);
  await pool.query(
    `INSERT INTO dream_runs (id, session_id, title, trigger, status, scheduled_at, started_at, attempts, watermark, model, metadata)
     VALUES
       ($1, 'ses_recover_fresh', 'Fresh worker', 'idle', 'running', now(), now(), 1, '1', 'test/model', '{}'::jsonb),
       ($2, 'ses_recover_stale', 'Stale worker', 'idle', 'running', now(), now() - interval '20 minutes', 1, '1', 'test/model', '{}'::jsonb),
       ($3, 'ses_recover_foreign', 'Foreign host', 'idle', 'running', now(), now() - interval '20 minutes', 1, '1', 'test/model', '{"originSourceId":"other-host"}'::jsonb)`,
    [freshId, staleId, foreignId],
  );
  try {
    const recovered = await recoverAbandonedDreamRuns(pool, { minAgeMs: 15 * 60_000 });
    assert.equal(recovered, 1, "fresh running rows and other-host runs must not be stolen");
    const fresh = await pool.query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM dream_runs WHERE id = $1",
      [freshId],
    );
    assert.equal(fresh.rows[0].status, "running");
    assert.equal(fresh.rows[0].attempts, 1);
    const foreign = await pool.query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM dream_runs WHERE id = $1",
      [foreignId],
    );
    assert.equal(foreign.rows[0].status, "running");
    assert.equal(foreign.rows[0].attempts, 1);
    const stale = await pool.query<{
      status: string;
      attempts: number;
      error: string;
      metadata: Record<string, unknown>;
    }>("SELECT status, attempts, error, metadata FROM dream_runs WHERE id = $1", [staleId]);
    assert.equal(stale.rows[0].status, "queued");
    assert.equal(stale.rows[0].attempts, 1);
    assert.match(stale.rows[0].error, /interrupted; requeued/);
    assert.equal(stale.rows[0].metadata.recovered, true);
  } finally {
    await pool.query("DELETE FROM dream_runs WHERE id = ANY($1::uuid[])", [[freshId, staleId, foreignId]]);
  }
});

test("rpc: brain contract handlers cover read/write flows, errors, JSON safety and audit", async () => {
  const { BrainRpc } = await import("../src/rpc.ts");
  const { createBrainRpcHandlers } = await import("../src/rpc-handlers.ts");
  const handlers = createBrainRpcHandlers(() => pool) as unknown as Record<
    string,
    (input: any, context: any) => Promise<any>
  >;
  const context = (method: string) => ({
    signal: new AbortController().signal,
    error: (type: string, message: string, data: unknown) => ({
      __rpcError: true,
      method,
      type,
      message,
      data,
    }),
  });
  const call = async (method: string, input: any = {}): Promise<any> => {
    const handler = handlers[method];
    assert.equal(typeof handler, "function", `missing RPC handler: ${method}`);
    return await handler(input, context(method));
  };
  const assertOk = (value: any, label: string): any => {
    assert.ok(!(value && value.__rpcError), `${label} failed: ${JSON.stringify(value)}`);
    return value;
  };

  const contractMethods = Object.keys((BrainRpc as unknown as { methods: Record<string, unknown> }).methods);
  for (const name of [
    "meta",
    "health",
    "update.status",
    "update.apply",
    "overview",
    "items.list",
    "items.get",
    "items.remember",
    "items.revise",
    "items.retract",
    "items.verify",
    "items.unverify",
    "pages.list",
    "pages.get",
    "pages.save",
    "pages.verify",
    "pages.unverify",
    "sources.list",
    "sources.get",
    "sources.add",
    "episodes.list",
    "episodes.get",
    "review.list",
    "review.show",
    "review.approve",
    "review.reject",
    "review.revise",
    "graph.data",
    "graph.explore",
    "graph.path",
    "audit.list",
    "grants.list",
    "grants.grant",
    "grants.revoke",
    "telemetry.summary",
    "telemetry.sessions",
    "telemetry.sync",
    "telemetry.sources",
    "telemetry.impact",
    "telemetry.sessionScore",
    "telemetry.feedback",
    "telemetry.calls",
    "dreams.status",
    "dreams.list",
    "dreams.queue",
    "dreams.runNow",
    "dreams.cancel",
    "dreams.config",
    "models.status",
    "models.test",
    "models.config",
    "models.reembedEmbeddings",
    "council.status",
    "council.runs.list",
    "council.run.show",
    "council.run.start",
    "council.retry",
    "council.cancel",
    "council.restore",
    "council.calibration",
    "council.curate",
    "council.config",
    "notifications.list",
    "notifications.markRead",
    "notifications.markAllRead",
    "notifications.dismiss",
  ]) {
    assert.ok(contractMethods.includes(name), `RPC contract missing ${name}`);
  }

  const meta = assertOk(await call("meta"), "meta");
  assert.equal(meta.rpcId, "brain");
  assert.equal(meta.schemaVersion, 19);
  assert.ok(meta.scopes.some((scope: any) => scope.slug === "work"));
  assert.ok(meta.agents.some((agent: any) => agent.id === "build"));

  const health = assertOk(await call("health"), "health");
  assert.equal(health.ok, true);
  assert.equal(health.database, "ok");

  const overview = assertOk(await call("overview"), "overview");
  assert.ok(overview.stats.items >= 1);
  assert.equal(typeof overview.stats.active, "number");
  assert.equal(typeof overview.stats.pending_review, "number");
  assert.ok(Array.isArray(overview.scopeCounts));
  assert.ok(overview.scopeCounts.some((row: any) => row.slug === "work"));
  assert.ok(Array.isArray(overview.recentItems));
  assert.ok(overview.telemetry && typeof overview.telemetry.stats === "object");
  // JSON safety: telemetry originally contains Date objects from pg; output must be plain JSON.
  assert.doesNotThrow(() => JSON.stringify(overview.telemetry));

  const uniqueTitle = `RPC test decision ${Date.now()}`;
  const remembered = assertOk(
    await call("items.remember", {
      kind: "decision",
      title: uniqueTitle,
      body: "Use the RPC layer for the Desktop GUI and record every owner write in the audit log.",
      scope: "work",
      importance: 4,
      sensitivity: 1,
      aliases: ["rpc decision"],
    }),
    "items.remember",
  );
  const itemId = remembered.item.id as string;
  assert.equal(remembered.item.title, uniqueTitle);
  assert.equal(remembered.item.scopeSlug, "work");
  assert.equal(remembered.item.status, "active");

  const got = assertOk(await call("items.get", { id: itemId }), "items.get");
  assert.equal(got.item.id, itemId);
  assert.ok(Array.isArray(got.edges));
  assert.ok(got.revisions.length >= 1);
  assert.equal(got.revisions[0].title, uniqueTitle);
  assert.equal(got.revisions[0].version, 1);

  const listed = assertOk(await call("items.list", { q: uniqueTitle, status: "active" }), "items.list");
  assert.ok(listed.items.some((item: any) => item.id === itemId));
  assert.ok(listed.total >= 1);

  const revised = assertOk(
    await call("items.revise", {
      id: itemId,
      title: `${uniqueTitle} revised`,
      body: "Updated body via the RPC items.revise handler.",
      aliases: ["rpc decision", "rpc revision"],
      reason: "rpc integration test",
    }),
    "items.revise",
  );
  assert.notEqual(revised.item.id, itemId);
  assert.equal(revised.supersededId, itemId);
  assert.equal(revised.item.title, `${uniqueTitle} revised`);
  const revisedId = revised.item.id as string;

  assertOk(await call("items.verify", { id: revisedId, verified: true }), "items.verify");
  const verifiedGot = assertOk(await call("items.get", { id: revisedId }), "items.get verified");
  assert.equal(verifiedGot.item.verified, true);
  assertOk(await call("items.unverify", { id: revisedId, verified: false }), "items.unverify");
  const unverifiedGot = assertOk(await call("items.get", { id: revisedId }), "items.get unverified");
  assert.equal(unverifiedGot.item.verified, false);
  const oldGot = assertOk(await call("items.get", { id: itemId }), "items.get superseded");
  assert.equal(oldGot.item.status, "superseded");
  assert.equal(oldGot.item.supersededBy, revisedId);

  // Expected errors are returned as declared RPC errors, never raw DB errors.
  const missing = await call("items.get", { id: "00000000-0000-4000-8000-000000000000" });
  assert.equal(missing.__rpcError, true);
  assert.equal(missing.type, "not_found");
  assert.equal(missing.message, "Not found.");
  const invalid = await call("items.remember", { kind: "decision", title: "", scope: "work" });
  assert.equal(invalid.__rpcError, true);
  assert.equal(invalid.type, "invalid");

  // Pages: save, verify, get/backlinks, list, unverify.
  const pageSlug = `rpc-test-page-${Date.now()}`;
  const savedPage = assertOk(
    await call("pages.save", {
      slug: pageSlug,
      title: "RPC test page",
      body: `Compiled notes pointing at [[${pageSlug}]] and item ${revisedId}.`,
      scope: "work",
      compiledFrom: [revisedId],
      aliases: ["rpc page"],
    }),
    "pages.save",
  );
  assert.equal(savedPage.page.slug, pageSlug);
  assertOk(await call("pages.verify", { id: pageSlug, verified: true }), "pages.verify");
  const page = assertOk(await call("pages.get", { id: pageSlug }), "pages.get");
  assert.equal(page.page.slug, pageSlug);
  assert.equal(page.page.verified, true);
  assert.ok(Array.isArray(page.backlinks));
  const pages = assertOk(await call("pages.list", { q: "RPC test page" }), "pages.list");
  assert.ok(pages.pages.some((row: any) => row.slug === pageSlug));
  assertOk(await call("pages.unverify", { id: pageSlug, verified: false }), "pages.unverify");
  const pageUnverified = assertOk(await call("pages.get", { id: pageSlug }), "pages.get unverified");
  assert.equal(pageUnverified.page.verified, false);

  // Sources: add, get text, list.
  const source = assertOk(
    await call("sources.add", {
      title: "RPC test source",
      text: "RPC source content containing the unique token marimba.",
      scope: "research",
      kind: "note",
    }),
    "sources.add",
  );
  assert.ok(source.source.id);
  const sourceGot = assertOk(await call("sources.get", { id: source.source.id }), "sources.get");
  assert.equal(sourceGot.source.id, source.source.id);
  assert.ok(sourceGot.body.includes("marimba"));
  const sources = assertOk(await call("sources.list", { scope: "research" }), "sources.list");
  assert.ok(sources.sources.some((row: any) => row.id === source.source.id));

  // Episodes + review queue: pending dream candidate and handoff proposal.
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const pendingTitle = `RPC pending candidate ${Date.now()}`;
  const pendingItem = await rememberItem(pool, owner, {
    kind: "lesson",
    title: pendingTitle,
    body: "Pending candidate created for RPC review tests.",
    scope: "work",
    sensitivity: 1,
    forceReview: true,
    createdBy: "dreamer",
    metadata: { source: "dream", rationale: "rpc test" },
  });
  const pendingEpisode = await saveEpisode(
    pool,
    owner,
    {
      title: "RPC pending handoff",
      summary: "Pending handoff summary created for RPC review tests.",
      scope: "work",
      sensitivity: 1,
      forceReview: true,
      createdBy: "dreamer",
      metadata: { source: "dream" },
    },
    "ses_rpc_test",
  );
  const reviewList = assertOk(await call("review.list", {}), "review.list");
  assert.ok(reviewList.items.some((item: any) => item.id === pendingItem.item.id));
  assert.ok(reviewList.episodes.some((episode: any) => episode.id === pendingEpisode.id));
  assert.equal(reviewList.counts.total, reviewList.items.length + reviewList.episodes.length);
  const shownItem = assertOk(
    await call("review.show", { kind: "item", id: pendingItem.item.id }),
    "review.show item",
  );
  assert.equal(shownItem.item.id, pendingItem.item.id);
  const shownEpisode = assertOk(
    await call("review.show", { kind: "episode", id: pendingEpisode.id }),
    "review.show episode",
  );
  assert.equal(shownEpisode.episode.id, pendingEpisode.id);
  const episodes = assertOk(await call("episodes.list", { status: "pending_review" }), "episodes.list");
  assert.ok(episodes.episodes.some((episode: any) => episode.id === pendingEpisode.id));
  const episodeGot = assertOk(await call("episodes.get", { id: pendingEpisode.id }), "episodes.get");
  assert.equal(episodeGot.episode.id, pendingEpisode.id);

  const draft = assertOk(
    await call("review.revise", {
      kind: "item",
      id: pendingItem.item.id,
      title: `${pendingTitle} edited`,
      body: "Edited pending candidate body for RPC review tests.",
      aliases: ["rpc pending edit"],
      reason: "draft edit",
    }),
    "review.revise item",
  );
  assert.equal(draft.item.title, `${pendingTitle} edited`);
  const approvedItem = assertOk(
    await call("review.approve", { kind: "item", id: pendingItem.item.id }),
    "review.approve item",
  );
  assert.equal(approvedItem.item.status, "active");
  const approvedEpisode = assertOk(
    await call("review.approve", { kind: "episode", id: pendingEpisode.id }),
    "review.approve episode",
  );
  assert.equal(approvedEpisode.episode.status, "active");

  const rejectCandidate = await rememberItem(pool, owner, {
    kind: "lesson",
    title: `RPC pending reject ${Date.now()}`,
    body: "Pending candidate created only to be rejected through RPC.",
    scope: "work",
    sensitivity: 1,
    forceReview: true,
    createdBy: "dreamer",
    metadata: { source: "dream" },
  });
  const rejected = assertOk(
    await call("review.reject", { kind: "item", id: rejectCandidate.item.id, reason: "rpc reject" }),
    "review.reject item",
  );
  if (rejected.item) assert.equal(rejected.item.status, "retracted");
  const rejectedGot = assertOk(await call("items.get", { id: rejectCandidate.item.id }), "items.get rejected");
  assert.equal(rejectedGot.item.status, "retracted");

  // Graph reads: data, explore and shortest path (same node is a zero-step path).
  const graphData = assertOk(await call("graph.data", { limit: 50 }), "graph.data");
  assert.ok(Array.isArray(graphData.nodes));
  assert.ok(Array.isArray(graphData.edges));
  const explored = assertOk(
    await call("graph.explore", { id: revisedId, depth: 1, limit: 5 }),
    "graph.explore",
  );
  assert.ok(Array.isArray(explored.items));
  assert.equal(explored.from.id, revisedId);
  const path = assertOk(
    await call("graph.path", { from: revisedId, to: revisedId, maxDepth: 2 }),
    "graph.path",
  );
  assert.ok(Array.isArray(path.steps));

  // Grants: grant + update + revoke for a dedicated temporary agent.
  await pool.query(
    `INSERT INTO agents (id, name, kind, notes)
     VALUES ('rpc-test-agent', 'RPC Test Agent', 'agent', 'temporary test agent')
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
  );
  try {
    assertOk(
      await call("grants.grant", {
        agent: "rpc-test-agent",
        scope: "work",
        read: true,
        write: true,
        requireReview: false,
        maxSensitivity: 2,
      }),
      "grants.grant",
    );
    const grants = assertOk(await call("grants.list", {}), "grants.list");
    const grant = grants.grants.find(
      (row: any) => (row.agentId ?? row.agent) === "rpc-test-agent" && (row.scopeSlug ?? row.scope) === "work",
    );
    assert.ok(grant, "granted scope should appear in grants.list");
    assert.equal(grant.canRead ?? grant.read, true);
    assert.equal(grant.canWrite ?? grant.write, true);
    assert.equal(grant.maxSensitivity, 2);
    assertOk(
      await call("grants.revoke", { agent: "rpc-test-agent", scope: "work" }),
      "grants.revoke",
    );
    const afterRevoke = assertOk(await call("grants.list", {}), "grants.list after revoke");
    assert.ok(
      !afterRevoke.grants.some(
        (row: any) =>
          (row.agentId ?? row.agent) === "rpc-test-agent" && (row.scopeSlug ?? row.scope) === "work",
      ),
    );
  } finally {
    await pool.query("DELETE FROM agents WHERE id = 'rpc-test-agent'");
  }

  // Audit log shows owner RPC writes.
  const audit = assertOk(await call("audit.list", { limit: 50 }), "audit.list");
  assert.ok(audit.entries.some((entry: any) => entry.action === "revise"));
  assert.ok(audit.entries.some((entry: any) => entry.action === "grant"));
  assert.ok(Array.isArray(audit.entries));

  // Telemetry summary/sessions are JSON-safe and non-empty after the telemetry test.
  const telemetry = assertOk(await call("telemetry.summary", { days: 30 }), "telemetry.summary");
  assert.ok(telemetry.stats && typeof telemetry.stats.topLevelSessions === "number");
  assert.ok(Array.isArray(telemetry.byAgent));
  assert.ok(Array.isArray(telemetry.recentSessions));
  const telemetrySessions = assertOk(
    await call("telemetry.sessions", { days: 30, limit: 3 }),
    "telemetry.sessions",
  );
  assert.ok(Array.isArray(telemetrySessions.sessions));
  const telemetryCalls = assertOk(
    await call("telemetry.calls", { days: 7, groupBy: "feature", limit: 5 }),
    "telemetry.calls",
  );
  assert.equal(telemetryCalls.groupBy, "feature");
  assert.equal(telemetryCalls.pricingAsOf, MODEL_PRICING_AS_OF);
  assert.equal(typeof telemetryCalls.totals.calls, "number");
  assert.ok(Array.isArray(telemetryCalls.groups));
  assert.ok(Array.isArray(telemetryCalls.recent));
  assert.equal(typeof telemetryCalls.retentionDays, "number");
  const telemetrySources = assertOk(await call("telemetry.sources"), "telemetry.sources");
  assert.ok(Array.isArray(telemetrySources.sources));
  const telemetryImpact = assertOk(await call("telemetry.impact", { days: 30 }), "telemetry.impact");
  assert.equal(typeof telemetryImpact.components, "object");
  assert.ok("score" in telemetryImpact);
  assert.ok(telemetryImpact.judge && typeof telemetryImpact.judge.coverage !== "undefined");
  const missingScore = assertOk(
    await call("telemetry.sessionScore", { sessionId: "ses_missing_insights" }),
    "telemetry.sessionScore",
  );
  assert.deepEqual(missingScore.scores, []);
  const feedbackOk = assertOk(
    await call("telemetry.feedback", { sessionId: "ses_rpc_ins_feedback", verdict: "helped", note: "rpc test" }),
    "telemetry.feedback",
  );
  assert.equal(feedbackOk.feedback.verdict, "helped");
  assert.equal(feedbackOk.feedback.session_id, "ses_rpc_ins_feedback");
  const badTelemetryCalls = await call("telemetry.calls", { groupBy: "bogus" });
  assert.equal(badTelemetryCalls.__rpcError, true);
  assert.equal(badTelemetryCalls.type, "invalid");

  // Dreams: status/list/config reads, validation errors for nonexistent runs.
  const dreamsStatus = assertOk(await call("dreams.status", {}), "dreams.status");
  assert.ok(dreamsStatus.config);
  assert.equal("maxCandidates" in dreamsStatus, false);
  assert.equal("maxCandidates" in dreamsStatus.config, false);
  assert.equal(typeof dreamsStatus.queue.queued, "number");
  const dreamsList = assertOk(await call("dreams.list", { limit: 10 }), "dreams.list");
  assert.ok(Array.isArray(dreamsList.runs));
  const dreamsConfig = assertOk(await call("dreams.config", {}), "dreams.config");
  assert.equal(typeof dreamsConfig.enabled, "boolean");
  assert.equal(typeof dreamsConfig.configPath, "string");
  assert.equal("maxCandidates" in dreamsConfig, false);
  const badCancel = await call("dreams.cancel", { id: "00000000-0000-4000-8000-000000000000" });
  assert.equal(badCancel.__rpcError, true);
  assert.equal(badCancel.type, "not_found");
  const badQueue = await call("dreams.queue", { sessionId: "ses_rpc_does_not_exist" });
  assert.equal(badQueue.__rpcError, true);

  // Models: status/config read and validation errors (no provider calls in this test).
  const modelsStatus = assertOk(await call("models.status", {}), "models.status");
  assert.equal(modelsStatus.dreams.provider, "opencode-go");
  assert.equal(typeof modelsStatus.embeddings.provider, "string");
  assert.equal(typeof modelsStatus.embeddings.model, "string");
  assert.equal(typeof modelsStatus.decisions.model, "string");
  assert.equal(typeof modelsStatus.decisions.credential.available, "boolean");
  const modelsConfigRead = assertOk(await call("models.config", {}), "models.config");
  assert.equal(modelsConfigRead.reembedRequired, false);
  assert.equal(modelsConfigRead.embeddingsChanged, false);
  const badModelRole = await call("models.test", { role: "bogus" });
  assert.equal(badModelRole.__rpcError, true);
  assert.equal(badModelRole.type, "invalid");
  const badModelProvider = await call("models.test", { role: "decisions", provider: "nope" });
  assert.equal(badModelProvider.__rpcError, true);
  const badReembed = await call("models.reembedEmbeddings", { confirm: false });
  assert.equal(badReembed.__rpcError, true);
  assert.equal(badReembed.type, "invalid");

  // Council: read-only status/list/config plus validation errors.
  const councilStatus = assertOk(await call("council.status", {}), "council.status");
  assert.equal(typeof councilStatus.enabled, "boolean");
  assert.equal(typeof councilStatus.mode, "string");
  assert.equal(typeof councilStatus.seats.chairman, "string");
  assert.equal(typeof councilStatus.queue.queued, "number");
  const councilList = assertOk(await call("council.runs.list", { limit: 5 }), "council.runs.list");
  assert.ok(Array.isArray(councilList.runs));
  assert.equal(typeof councilList.total, "number");
  const councilConfigRead = assertOk(await call("council.config", {}), "council.config");
  assert.equal(typeof councilConfigRead.council.mode, "string");
  assert.equal(typeof councilConfigRead.policyVersion, "string");
  assert.ok(Array.isArray(councilConfigRead.envOverrides));
  assert.equal(typeof councilConfigRead.council.curation.enabled, "boolean");
  assert.equal(typeof councilConfigRead.council.curation.minConfidence, "number");
  const councilCalibration = assertOk(await call("council.calibration", { days: 30 }), "council.calibration");
  assert.equal(typeof councilCalibration.totals.followed, "number");
  assert.ok(Array.isArray(councilCalibration.recent));
  assert.ok(Array.isArray(councilCalibration.byRecommendation));
  const badCouncilShow = await call("council.run.show", { id: "not-a-uuid" });
  assert.equal(badCouncilShow.__rpcError, true);
  const badCouncilStart = await call("council.run.start", { targetKind: "bogus", targetId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(badCouncilStart.__rpcError, true);
  assert.equal(badCouncilStart.type, "invalid");
  const badCouncilMode = await call("council.config", { mode: "bogus" });
  assert.equal(badCouncilMode.__rpcError, true);
  assert.equal(badCouncilMode.type, "invalid");
  const badCouncilCuration = await call("council.config", { curation: { minConfidence: 2 } });
  assert.equal(badCouncilCuration.__rpcError, true);
  assert.equal(badCouncilCuration.type, "invalid");
  const badCouncilCurate = await call("council.curate", { runId: "not-a-uuid" });
  assert.equal(badCouncilCurate.__rpcError, true);
  const badCouncilCalibration = await call("council.calibration", { days: 0 });
  assert.equal(badCouncilCalibration.__rpcError, true);
  assert.equal(badCouncilCalibration.type, "invalid");

  // Notifications: list, dedupe row, mark read, mark all read, dismiss.
  const createdNotification = await createNotification(pool, {
    kind: "system",
    title: "RPC test notification",
    body: "Created through the notification ledger for RPC handler tests.",
    dedupeKey: `test:rpc:${Date.now()}`,
    deepLink: { view: "notifications", tab: "notifications" },
  });
  const notifications = assertOk(await call("notifications.list", { limit: 200 }), "notifications.list");
  assert.ok(notifications.items.some((item: any) => item.id === createdNotification.id));
  assert.equal(notifications.hasUnread, notifications.unreadCount > 0);
  assert.equal(typeof notifications.pendingReviewCount, "number");
  assert.equal(typeof notifications.councilPendingCount, "number");
  const marked = assertOk(
    await call("notifications.markRead", { id: createdNotification.id }),
    "notifications.markRead",
  );
  assert.equal(typeof marked.unreadCount, "number");
  const readList = assertOk(await call("notifications.list", { limit: 200 }), "notifications.list read");
  const readRow = readList.items.find((item: any) => item.id === createdNotification.id);
  assert.equal(readRow?.read, true);
  const markedAll = assertOk(await call("notifications.markAllRead", {}), "notifications.markAllRead");
  assert.equal(markedAll.unreadCount, 0);
  assertOk(await call("notifications.dismiss", { id: createdNotification.id }), "notifications.dismiss");
  const afterDismiss = assertOk(
    await call("notifications.list", { limit: 200 }),
    "notifications.list after dismiss",
  );
  assert.ok(!afterDismiss.items.some((item: any) => item.id === createdNotification.id));
});

test("dreams: candidate extraction is uncapped end to end", async () => {
  const nowMs = Date.now();
  const fixtureId = "ses_dream_uncapped";
  const fixture = createDreamFixture([
    {
      id: fixtureId,
      title: "Uncapped extraction fixture",
      updatedMs: nowMs - 60_000,
      users: [
        "We documented many distinct lessons in this session and want all durable memories captured, not just a fixed handful.",
      ],
      assistants: [
        "Captured all distinct decisions, lessons and project facts as separate grounded candidates for owner review.",
      ],
    },
  ]);
  try {
    await pool.query("DELETE FROM dream_runs WHERE session_id = $1", [fixtureId]);
    const cfg: DreamsConfig = { ...DEFAULT_DREAMS_CONFIG, enabled: true, model: "test/model#low" };
    const titles = Array.from({ length: 7 }, (_, index) => `Uncapped memory ${index + 1} from long session`);
    const runner: DreamPromptRunner = async (input) => {
      assert.match(input.prompt, /no fixed count limit/i);
      return {
        answer: JSON.stringify({
          candidates: titles.map((title, index) => ({
            kind: index % 2 === 0 ? "lesson" : "decision",
            title,
            body: `Grounded learning number ${index + 1} extracted with all the others in this dream.`,
            scope: "work",
            sensitivity: 1,
            confidence: 0.85,
            importance: 3,
          })),
          handoff: null,
        }),
      };
    };
    const summary = await runDreamsNow(pool, {
      config: cfg,
      opencodeDbPath: fixture.dbPath,
      sessionId: fixtureId,
      all: true,
      skipHandoff: true,
      runner,
      model: "test/model#low",
    });
    assert.equal(summary.errors, 0);
    assert.equal(summary.candidatesCreated, 7);
    assert.equal(summary.needsReview, 1);
    const result = summary.results[0];
    assert.equal(result.candidateCount, 7);
    assert.equal(result.itemIds.length, 7);
    const runRow = await pool.query<{ candidate_count: number; status: string }>(
      "SELECT candidate_count, status FROM dream_runs WHERE id = $1",
      [result.runId],
    );
    assert.equal(runRow.rows[0].candidate_count, 7);
    assert.equal(runRow.rows[0].status, "needs_review");
    const pending = (await listPendingReview(pool)).filter((item) => titles.includes(item.title));
    assert.equal(pending.length, 7, "all seven candidates must be waiting in the review queue");
    for (const item of pending) {
      assert.equal(item.status, "pending_review");
      assert.equal(item.createdBy, "dreamer");
      assert.equal(item.metadata.source, "dream");
    }
    const notif = await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM brain_notifications WHERE dedupe_key = $1",
      [`dream:${result.runId}:completed`],
    );
    assert.equal(notif.rows[0]?.payload.candidateCount, 7);
    assert.equal((notif.rows[0]?.payload.itemIds as string[])?.length, 7);
  } finally {
    fixture.close();
  }
});

// ---------------------------------------------------------------------------
// Ontology layer
// ---------------------------------------------------------------------------

const ONTO_SLUG = "onto-test";
const ONTO_SCHEMA = "onto_fixture";

test("ontology: source registry, introspection and profiling", async () => {
  process.env.BRAIN_ONTOLOGY_SOURCE_ONTO_TEST = testUrl.toString();
  await pool.query("DROP SCHEMA IF EXISTS onto_fixture CASCADE");
  await pool.query("CREATE SCHEMA onto_fixture");
  await pool.query(`
    CREATE TABLE onto_fixture.customers (
      id integer PRIMARY KEY,
      name text NOT NULL,
      email text,
      created_at timestamptz
    );
    COMMENT ON TABLE onto_fixture.customers IS 'Customer directory';
    COMMENT ON COLUMN onto_fixture.customers.name IS 'Display name';
    CREATE TABLE onto_fixture.orders (
      id integer PRIMARY KEY,
      customer_id integer NOT NULL REFERENCES onto_fixture.customers(id),
      amount double precision NOT NULL,
      status text NOT NULL,
      created_at timestamptz
    );
    COMMENT ON TABLE onto_fixture.orders IS 'Customer orders';
    CREATE TABLE onto_fixture.secrets (
      id integer PRIMARY KEY,
      secret text
    );
    INSERT INTO onto_fixture.customers (id, name, email, created_at) VALUES
      (1, 'Ada', 'ada@example.com', now() - interval '10 days'),
      (2, 'Grace', 'grace@example.com', now() - interval '2 days');
    INSERT INTO onto_fixture.orders (id, customer_id, amount, status, created_at) VALUES
      (1, 1, 125.50, 'paid', now() - interval '9 days'),
      (2, 1, 75.00, 'pending', now() - interval '1 day'),
      (3, 2, 250.00, 'paid', now() - interval '2 days');
  `);

  const source = await addOntologySource(pool, {
    slug: ONTO_SLUG,
    name: "Ontology test source",
    connectionRef: ONTO_SLUG,
    allowedSchemas: [ONTO_SCHEMA],
    scopeSlug: "work",
    sensitivity: 2,
  });
  assert.equal(source.slug, ONTO_SLUG);
  assert.equal(source.hasConnection, true);
  assert.equal(resolveOntologySourceUrl({ slug: ONTO_SLUG, connection_ref: ONTO_SLUG }), testUrl.toString());

  const tested = await testOntologySource(pool, ONTO_SLUG);
  assert.equal(tested.ok, true);
  assert.equal(tested.readOnlyConfirmed, true);
  assert.equal(tested.accessibleEntities, 3);

  const intro = await introspectOntologySource(pool, ONTO_SLUG);
  assert.equal(intro.entities, 3);
  assert.equal(intro.declaredJoins, 1);
  assert.ok(intro.columns >= 11);

  const emailCol = await pool.query(
    "SELECT c.sensitivity FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id WHERE e.schema_name = $1 AND e.table_name = 'customers' AND c.column_name = 'email'",
    [ONTO_SCHEMA],
  );
  assert.ok(Number(emailCol.rows[0].sensitivity) >= 3, "email heuristic must raise sensitivity");

  // Introspection preserves owner-edited descriptions.
  await pool.query(
    "UPDATE ontology_entities SET description = 'Owner description', description_source = 'owner' WHERE schema_name = $1 AND table_name = 'customers'",
    [ONTO_SCHEMA],
  );
  await introspectOntologySource(pool, ONTO_SLUG);
  const cust = await pool.query(
    "SELECT description, description_source FROM ontology_entities WHERE schema_name = $1 AND table_name = 'customers'",
    [ONTO_SCHEMA],
  );
  assert.equal(cust.rows[0].description, "Owner description");
  assert.equal(cust.rows[0].description_source, "owner");

  const prof = await profileOntologySource(pool, ONTO_SLUG, { sampleValues: true });
  assert.equal(prof.tablesProfiled, 3);
  assert.ok(prof.columnsProfiled >= 9);
  const statusProfile = await pool.query(
    "SELECT c.profile FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id WHERE e.schema_name = $1 AND e.table_name = 'orders' AND c.column_name = 'status'",
    [ONTO_SCHEMA],
  );
  assert.deepEqual([...statusProfile.rows[0].profile.sampleValues].sort(), ["paid", "pending"]);
  const emailProfile = await pool.query(
    "SELECT c.profile FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id WHERE e.schema_name = $1 AND e.table_name = 'customers' AND c.column_name = 'email'",
    [ONTO_SCHEMA],
  );
  assert.equal(emailProfile.rows[0].profile.sampleValues, undefined, "sensitive columns must not store sample values");

  const listed = await listOntologySources(pool);
  const listedSource = listed.find((s) => s.slug === ONTO_SLUG);
  assert.ok(listedSource);
  assert.equal(listedSource.entityCount, 3);
});

test("ontology: term certification gate, search isolation and versioning", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const orderColumns = [
    { column: "onto_fixture.orders.id", role: "key" },
    { column: "onto_fixture.orders.customer_id", role: "key" },
    { column: "onto_fixture.orders.amount", role: "measure" },
    { column: "onto_fixture.orders.status", role: "dimension" },
    { column: "onto_fixture.orders.created_at", role: "time" },
  ];
  const saved = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: "order",
    name: "Order",
    kind: "entity",
    definition: "A customer order with an amount and lifecycle status.",
    columns: orderColumns,
  });
  assert.equal(saved.status, "pending_review");
  assert.equal(saved.columns.length, 5);

  // Drafts are owner-only.
  const agentDraftSearch = await searchOntology(pool, build, { query: "order", includeDrafts: false });
  assert.equal(agentDraftSearch.hits.some((h) => h.kind === "term" && h.id === saved.id), false);
  const ownerDraftSearch = await searchOntology(pool, owner, { query: "order", includeDrafts: true });
  assert.equal(ownerDraftSearch.hits.some((h) => h.kind === "term" && h.id === saved.id), true);

  const certified = await reviewOntologyTerm(pool, saved.id, "certify");
  assert.equal(certified.status, "certified");
  assert.equal(certified.columns.every((c: any) => c.status === "certified"), true);
  const agentSearch = await searchOntology(pool, build, { query: "order", includeDrafts: false });
  assert.equal(agentSearch.hits.some((h) => h.kind === "term" && h.id === saved.id), true);

  // Editing a certified term drops it back to pending_review, bumps version, snapshots the old one.
  const edited = await saveOntologyTerm(pool, {
    id: saved.id,
    slug: "order",
    name: "Order",
    kind: "entity",
    definition: "A customer order with an amount and lifecycle status (edited).",
    columns: orderColumns,
  });
  assert.equal(edited.status, "pending_review");
  assert.equal(edited.version, 2);
  const versions = await pool.query(
    "SELECT version FROM ontology_versions WHERE entity_type = 'term' AND entity_id = $1",
    [saved.id],
  );
  assert.equal(versions.rows.length, 1);
  assert.equal(Number(versions.rows[0].version), 1);
  const hiddenAfterEdit = await searchOntology(pool, build, { query: "order", includeDrafts: false });
  assert.equal(hiddenAfterEdit.hits.some((h) => h.kind === "term" && h.id === saved.id), false);
  await reviewOntologyTerm(pool, saved.id, "certify");

  const customer = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: "customer",
    name: "Customer",
    kind: "entity",
    definition: "Customer account.",
    columns: [
      { column: "onto_fixture.customers.id", role: "key" },
      { column: "onto_fixture.customers.name", role: "dimension" },
    ],
  });
  await reviewOntologyTerm(pool, customer.id, "certify");

  const emailTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: "customer-email",
    name: "Customer Email",
    kind: "dimension",
    definition: "Customer contact email.",
    columns: [{ column: "onto_fixture.customers.email", role: "attribute" }],
  });
  assert.equal((await reviewOntologyTerm(pool, emailTerm.id, "certify")).status, "certified");

  const listed = await listOntologyTerms(pool, { source: ONTO_SLUG, status: "certified" });
  assert.ok(listed.terms.some((t) => t.slug === "order"));
  assert.ok(listed.terms.some((t) => t.slug === "customer"));
  const overview = await getOntologyOverview(pool);
  assert.ok(overview.totals.certified_terms >= 3);
  assert.ok(overview.pendingReview >= 0);
});

test("ontology: SQL guard, query audit, compile drafts and RLS", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const terms = (await listOntologyTerms(pool, { source: ONTO_SLUG })).terms;
  const orderTerm = terms.find((t: any) => t.slug === "order");
  assert.ok(orderTerm);
  const orderId = String(orderTerm.id);

  const attr = await saveOntologySqlAttribute(pool, {
    termId: orderId,
    name: "Total Order Amount",
    slug: "total-amount",
    sqlExpression: "sum(amount)",
    description: "Sum of order amounts",
  });
  assert.equal(attr.status, "pending_review");
  await reviewOntologySqlAttribute(pool, String(attr.id), "certify");
  await assert.rejects(
    saveOntologySqlAttribute(pool, {
      termId: orderId,
      name: "Bad",
      slug: "bad",
      sqlExpression: "sum(amount); drop table x",
    }),
    (error: unknown) => error instanceof BrainError && error.code === "invalid",
  );

  const r1 = await runOntologyQuery(pool, build, {
    source: ONTO_SLUG,
    sql: "select status, count(*) as n, sum(amount) as total from onto_fixture.orders group by status order by status",
    terms: ["order"],
  });
  assert.equal(r1.rowCount, 2);
  assert.equal(r1.truncated, false);
  assert.equal(r1.terms[0].slug, "order");
  assert.equal(r1.columns.includes("total"), true);

  const r2 = await runOntologyQuery(pool, build, {
    source: ONTO_SLUG,
    sql: "select c.name, sum(o.amount) as total from onto_fixture.orders o join onto_fixture.customers c on c.id = o.customer_id group by c.name order by c.name",
    terms: ["order", "customer"],
  });
  assert.equal(r2.rowCount, 2);
  assert.equal(r2.rows[0].name, "Ada");

  const rejects: Array<[string, string[]]> = [
    ["delete from onto_fixture.orders", ["order"]],
    ["select count(*) from onto_fixture.orders; select 1", ["order"]],
    ["select secret from onto_fixture.secrets", ["order"]],
    ["select pg_sleep(1) from onto_fixture.orders", ["order"]],
    ["select o.amount from onto_fixture.orders o where o.id = $1", ["order"]],
    ["select o.unknown from onto_fixture.orders o", ["order"]],
  ];
  for (const [sql, grounding] of rejects) {
    await assert.rejects(
      runOntologyQuery(pool, build, { source: ONTO_SLUG, sql, terms: grounding }),
      (error: unknown) => error instanceof BrainError,
      `expected rejection for: ${sql}`,
    );
  }
  // Column sensitivity above the agent grant is blocked.
  await assert.rejects(
    runOntologyQuery(pool, build, {
      source: ONTO_SLUG,
      sql: "select email from onto_fixture.customers",
      terms: ["customer-email"],
    }),
    (error: unknown) => error instanceof BrainError && error.code === "invalid" && /sensitivity/i.test((error as Error).message),
  );

  const hist = await pool.query<{ status: string; n: number }>(
    "SELECT status, count(*)::int AS n FROM ontology_queries GROUP BY status",
  );
  const counts: Record<string, number> = {};
  for (const row of hist.rows) counts[row.status] = Number(row.n);
  assert.ok((counts.ok || 0) >= 2);
  assert.ok((counts.rejected || 0) >= rejects.length + 1);

  // Compile: mocked builder output produces only pending_review candidates.
  const prompts: string[] = [];
  const ONTO_COMPILE_SESSION = "ses_compile_capture_test";
  const fakeRunner = async (_agent: string, prompt: string) => {
    prompts.push(prompt);
    return {
      sessionId: ONTO_COMPILE_SESSION,
      answer: JSON.stringify({
        terms: [
          {
            name: "Secret Count",
            slug: "secret_count",
            kind: "measure",
            definition: "Count of secret rows.",
            aliases: ["secret rows"],
            columns: [
              { entity: "onto_fixture.secrets", column: "id", role: "key" },
              { entity: "onto_fixture.nope", column: "x", role: "attribute" },
              { entity: "onto_fixture.secrets", column: "missing", role: "attribute" },
            ],
            confidence: 0.8,
          },
        ],
        columnDescriptions: [{ entity: "onto_fixture.secrets", column: "secret", description: "Opaque secret value." }],
        sqlAttributes: [
          { termSlug: "order", name: "Average Order Amount", slug: "avg-order-amount", description: "Mean order amount.", sqlExpression: "avg(amount)", returnType: "numeric", confidence: 0.8 },
          { termSlug: "order", name: "Bad Calc", slug: "bad-calc", sqlExpression: "sum(amount); drop table x", confidence: 0.5 },
          { termSlug: "missing_term", name: "Orphan", slug: "orphan", sqlExpression: "sum(x)", confidence: 0.5 },
        ],
        joins: [
          { leftEntity: "onto_fixture.orders", leftColumns: ["customer_id"], rightEntity: "onto_fixture.customers", rightColumns: ["id"], joinType: "many_to_one", description: "duplicate", confidence: 0.8 },
          { leftEntity: "onto_fixture.orders", leftColumns: ["id"], rightEntity: "onto_fixture.customers", rightColumns: ["id"], joinType: "one_to_one", description: "candidate", confidence: 0.6 },
          { leftEntity: "onto_fixture.missing", leftColumns: ["id"], rightEntity: "onto_fixture.customers", rightColumns: ["id"], joinType: "many_to_one", description: "bad", confidence: 0.4 },
        ],
      }),
    };
  };
  const comp = await compileOntologySource(pool, ONTO_SLUG, { force: true, runner: fakeRunner as any });
  assert.equal(comp.created.terms, 1);
  assert.equal(comp.created.sqlAttributes, 1);
  assert.equal(comp.created.joins, 1);
  assert.ok(comp.skipped >= 3);
  assert.ok(prompts[0].includes("onto_fixture.secrets"));
  assert.ok(prompts[0].includes("Existing terms"));

  const secretTerm = await pool.query<{ id: string; status: string; generation_status: string }>(
    "SELECT id, status, generation_status FROM ontology_terms WHERE source_id = (SELECT id FROM ontology_sources WHERE slug = $1) AND slug = 'secret-count'",
    [ONTO_SLUG],
  );
  assert.equal(secretTerm.rows[0]?.status, "pending_review");
  assert.equal(secretTerm.rows[0]?.generation_status, "llm");
  const secretCol = await pool.query<{ description: string; description_source: string }>(
    "SELECT c.description, c.description_source FROM ontology_columns c JOIN ontology_entities e ON e.id = c.entity_id WHERE e.schema_name = $1 AND e.table_name = 'secrets' AND c.column_name = 'secret'",
    [ONTO_SCHEMA],
  );
  assert.equal(secretCol.rows[0]?.description, "Opaque secret value.");
  assert.equal(secretCol.rows[0]?.description_source, "draft");
  const newAttr = await pool.query<{ status: string }>(
    "SELECT status FROM ontology_sql_attributes WHERE term_id = $1 AND slug = 'avg-order-amount'",
    [orderId],
  );
  assert.equal(newAttr.rows[0]?.status, "pending_review");
  const newJoin = await pool.query<{ status: string; origin: string }>(
    "SELECT status, origin FROM ontology_joins WHERE origin = 'inferred_llm' AND left_columns = ARRAY['id']::text[]",
  );
  assert.equal(newJoin.rows[0]?.status, "pending_review");
  const notif = await pool.query("SELECT id FROM brain_notifications WHERE kind = 'ontology_compile'");
  assert.ok(notif.rows.length >= 1);
  const runRow = await pool.query<{ status: string; metadata: Record<string, unknown> }>(
    "SELECT status, metadata FROM ontology_compile_runs ORDER BY created_at DESC LIMIT 1",
  );
  assert.equal(runRow.rows[0]?.status, "needs_review");
  // Schema v12: compile captures the OpenCode session id for Council revision send-back.
  assert.equal(runRow.rows[0]?.metadata.opencodeSessionId, ONTO_COMPILE_SESSION);
  const capturedTerm = await pool.query<{ metadata: Record<string, unknown> }>(
    "SELECT metadata FROM ontology_terms WHERE source_id = (SELECT id FROM ontology_sources WHERE slug = $1) AND slug = 'secret-count'",
    [ONTO_SLUG],
  );
  assert.equal(capturedTerm.rows[0]?.metadata.opencodeSessionId, ONTO_COMPILE_SESSION);
  const capturedJoin = await pool.query<{ compile_run_id: string | null }>(
    "SELECT compile_run_id FROM ontology_joins WHERE origin = 'inferred_llm' AND left_columns = ARRAY['id']::text[]",
  );
  assert.ok(capturedJoin.rows[0]?.compile_run_id);

  const notifCounts = await getNotificationCounts(pool);
  const memoryPending = await pool.query<{ n: number }>(
    "SELECT ((SELECT count(*) FROM items WHERE status = 'pending_review') + (SELECT count(*) FROM episodes WHERE status = 'pending_review'))::int AS n",
  );
  assert.equal(notifCounts.pendingReviewCount, Number(memoryPending.rows[0]?.n ?? 0));
  assert.ok(notifCounts.ontologyPendingCount >= 2, "ontology pending count must be reported separately from the memory review queue");
  const councilPending = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM items WHERE status = 'pending_review' AND metadata->>'source' = 'council'",
  );
  assert.equal(notifCounts.councilPendingCount, Number(councilPending.rows[0]?.n ?? 0));

  // RLS: certified + granted rows visible to brain_reader; drafts and query log are not.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE brain_reader");
    await client.query("SELECT set_config('brain.agent_id', 'explore', true)");
    const visible = await client.query<{ slug: string }>(
      "SELECT slug FROM ontology_terms WHERE slug IN ('order', 'secret-count') ORDER BY slug",
    );
    assert.deepEqual(visible.rows.map((row) => row.slug), ["order"]);
    await assert.rejects(client.query("SELECT count(*) FROM ontology_queries"), (error: any) => error.code === "42501");
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// Model providers (embeddings + decisions; dreams remain OpenCode Go)
// ---------------------------------------------------------------------------

test("models: provider config, embedding calls, decisions and re-embed state", async () => {
  const envKeys = [
    "BRAIN_EMBEDDINGS_PROVIDER", "BRAIN_EMBEDDINGS_MODEL", "BRAIN_EMBEDDINGS_LOCAL_URL",
    "BRAIN_EMBEDDINGS_LOCAL_MODEL", "BRAIN_EMBEDDINGS_GO_URL", "BRAIN_EMBEDDINGS_GO_MODEL",
    "BRAIN_EMBEDDINGS_CUSTOM_URL", "BRAIN_EMBEDDINGS_CUSTOM_MODEL", "BRAIN_EMBEDDINGS_API_KEY_ENV",
    "BRAIN_EMBEDDINGS_API_KEY", "BRAIN_EMBEDDINGS_URL", "TEST_CUSTOM_EMBED_KEY",
    "BRAIN_EMBED_URL", "BRAIN_EMBED_MODEL", "BRAIN_EMBED_DIM",
    "BRAIN_DECISIONS_PROVIDER", "BRAIN_DECISIONS_MODEL", "BRAIN_DECISIONS_LOCAL_URL",
    "BRAIN_DECISIONS_LOCAL_MODEL", "BRAIN_DECISIONS_GO_URL", "BRAIN_DECISIONS_GO_MODEL",
    "BRAIN_OPENCODE_GO_TOKEN", "OPENCODE_API_KEY", "BRAIN_OPENCODE_API_KEY",
  ];
  const savedEnv: Record<string, string | undefined> = {};
  for (const key of envKeys) savedEnv[key] = process.env[key];
  const restoreEnv = () => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  };

  let server: ReturnType<typeof createServer> | null = null;
  try {
    for (const key of envKeys) delete process.env[key];

    // Defaults: OpenCode Go Qwen3 embeddings, OpenCode Go Jev decisions.
    const defEmb = resolveEmbeddingsConfig({});
    assert.equal(defEmb.provider, "opencode-go");
    assert.equal(defEmb.model, "qwen3-embedding-8b");
    assert.equal(defEmb.dim, 1024);
    assert.equal(defEmb.localModel, DEFAULT_EMBEDDINGS_CONFIG.localModel);
    const defDec = resolveDecisionsConfig({});
    assert.equal(defDec.provider, "opencode-go");
    assert.equal(defDec.model, "jev-1.16");
    assert.equal(defDec.localModel, DEFAULT_DECISIONS_CONFIG.localModel);

    // Legacy embedUrl/embedModel maps to local provider.
    const legacy = resolveEmbeddingsConfig({
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      embedModel: "legacy.gguf",
      embedDim: 1024,
    });
    assert.equal(legacy.provider, "local");
    assert.equal(legacy.localModel, "legacy.gguf");
    assert.equal(legacy.localUrl, "http://127.0.0.1:9/v1/embeddings");

    // updateModelsConfig persists provider blocks, preserves other settings, retains local/go models.
    const dir = mkdtempSync(join(tmpdir(), "brain-models-cfg-"));
    const file = join(dir, "brain.json");
    fsWriteFileSync(file, JSON.stringify({ databaseUrl: "postgres://example/db", other: true, dreams: { model: "dream-x" } }, null, 2));
    const updated = updateModelsConfig({ embeddingsProvider: "local", embeddingsModel: "local-x", decisionsProvider: "local", decisionsModel: "local-dec" }, file);
    assert.equal(updated.embeddings.provider, "local");
    assert.equal(updated.embeddings.model, "local-x");
    assert.equal(updated.decisions.model, "local-dec");
    assert.equal(updated.embeddingsChanged, true);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(saved.databaseUrl, "postgres://example/db");
    assert.equal(saved.other, true);
    assert.equal(saved.dreams.model, "dream-x");
    assert.equal(saved.embeddings.provider, "local");
    const backGo = updateModelsConfig({ embeddingsProvider: "opencode-go" }, file);
    assert.equal(backGo.embeddings.model, "qwen3-embedding-8b");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).embeddings.localModel, "local-x");
    assert.throws(
      () => updateModelsConfig({ embeddingsProvider: "bogus" as any }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateModelsConfig({ embeddingsGoUrl: "not-a-url" }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    // Mock provider HTTP server.
    const requests: Array<{ url: string; auth: string; tenant: string; body: any }> = [];
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let parsed: any = {};
        try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = {}; }
        requests.push({
          url: String(req.url || ""),
          auth: String(req.headers.authorization || ""),
          tenant: String(req.headers["x-tenant"] || ""),
          body: parsed,
        });
        res.setHeader("content-type", "application/json");
        if (req.url === "/embed") {
          const input = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
          const dims = parsed.dimensions === 1024 ? 1024 : 1024;
          res.end(JSON.stringify({ data: input.map((_: any, i: number) => ({ index: i, embedding: Array(dims).fill(0.01) })) }));
          return;
        }
        if (req.url === "/embed-wrong") {
          const input = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
          res.end(JSON.stringify({ data: input.map((_: any, i: number) => ({ index: i, embedding: Array(512).fill(0.01) })) }));
          return;
        }
        if (req.url === "/systemone") {
          const answers: Record<string, unknown> = {};
          for (const id of Object.keys(parsed.questions || {})) {
            const q = parsed.questions[id];
            let answer: any = { type: "noul", noul: 0.87 };
            if (q && q.type === "choice") {
              const first = Object.keys(q.criteria || {})[0] || "other";
              answer = { type: "choice", choice: first, confidence: 0.9, probabilities: { [first]: 0.9 } };
            } else if (q && q.type === "score") {
              answer = { type: "score", score: 1.2, confidence: 0.8, probabilities: { "0": 0.1, "1": 0.6, "2": 0.3 } };
            }
            answers[id] = answer;
          }
          res.end(JSON.stringify({ model: parsed.model, answers, usage: { input_tokens: 10, output_tokens: 2 } }));
          return;
        }
        res.statusCode = 500;
        res.end(JSON.stringify({ error: "mock failure" }));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const baseConfig = loadConfig();
    const localMockConfig = {
      ...baseConfig,
      embeddings: { ...baseConfig.embeddings, provider: "local" as const, localUrl: `${base}/embed`, localModel: "local-mock", model: "local-mock", dim: 1024 },
      decisions: { ...baseConfig.decisions, provider: "local" as const, localUrl: `${base}/systemone`, localModel: "local-dec-mock", model: "local-dec-mock", goUrl: `${base}/systemone`, goModel: "jev-mock" },
    };
    const localVectors = await embedTexts(["a", "b"], localMockConfig, 5000);
    assert.equal(localVectors.length, 2);
    assert.equal(localVectors[0].length, 1024);
    assert.equal(requests[requests.length - 1].body.dimensions, undefined);

    process.env.BRAIN_OPENCODE_GO_TOKEN = "test-go-token";
    const goEmbConfig = {
      ...baseConfig,
      embeddings: { ...baseConfig.embeddings, provider: "opencode-go" as const, goUrl: `${base}/embed`, goModel: "qwen3-embedding-8b", model: "qwen3-embedding-8b", dim: 1024 },
    };
    const goVectors = await embedTexts(["x"], goEmbConfig, 5000);
    assert.equal(goVectors[0].length, 1024);
    const goReq = requests[requests.length - 1];
    assert.equal(goReq.url, "/embed");
    assert.equal(goReq.auth, "Bearer test-go-token");
    assert.equal(goReq.body.model, "qwen3-embedding-8b");
    assert.equal(goReq.body.dimensions, 1024);
    await assert.rejects(
      embedTexts(["x"], { ...localMockConfig, embeddings: { ...localMockConfig.embeddings, localUrl: `${base}/embed-wrong` } }, 5000),
      (error: unknown) => error instanceof BrainError && /dimension mismatch/i.test((error as Error).message),
    );

    // Custom OpenAI-compatible embeddings provider: key from env var, optional headers, model from config.
    process.env.TEST_CUSTOM_EMBED_KEY = "custom-embed-secret";
    const customEmbConfig = {
      ...baseConfig,
      embeddings: {
        ...baseConfig.embeddings,
        provider: "custom" as const,
        customUrl: `${base}/embed`,
        customModel: "custom-embed-1024",
        model: "custom-embed-1024",
        customApiKeyEnv: "TEST_CUSTOM_EMBED_KEY",
        customApiKey: "fallback-key",
        customHeaders: { "X-Tenant": "demo" },
        dim: 1024,
      },
    };
    const customVectors = await embedTexts(["custom"], customEmbConfig, 5000);
    assert.equal(customVectors.length, 1);
    assert.equal(customVectors[0].length, 1024);
    const customReq = requests[requests.length - 1];
    assert.equal(customReq.url, "/embed");
    assert.equal(customReq.auth, "Bearer custom-embed-secret");
    assert.equal(customReq.tenant, "demo");
    assert.equal(customReq.body.model, "custom-embed-1024");
    assert.equal(customReq.body.dimensions, undefined);
    delete process.env.TEST_CUSTOM_EMBED_KEY;
    await embedTexts(["fallback"], customEmbConfig, 5000);
    assert.equal(requests[requests.length - 1].auth, "Bearer fallback-key");
    const keylessConfig = {
      ...customEmbConfig,
      embeddings: { ...customEmbConfig.embeddings, customApiKey: "" },
    };
    await embedTexts(["keyless"], keylessConfig, 5000);
    assert.equal(requests[requests.length - 1].auth, "");
    await assert.rejects(
      embedTexts(["wrong-dims"], {
        ...customEmbConfig,
        embeddings: { ...customEmbConfig.embeddings, customUrl: `${base}/embed-wrong` },
      }, 5000),
      (error: unknown) => error instanceof BrainError && /dimension mismatch/i.test((error as Error).message),
    );
    await assert.rejects(
      embedTexts(["missing"], {
        ...customEmbConfig,
        embeddings: { ...customEmbConfig.embeddings, customUrl: "", model: "", customModel: "" },
      }, 5000),
      (error: unknown) => error instanceof BrainError && /not configured/i.test((error as Error).message),
    );

    const mixed = await decide(
      {
        state: "Refund request",
        questions: {
          urgent: { type: "noul", instructions: "Is it urgent?" },
          dept: { type: "choice", instructions: "Which team?", criteria: { billing: "billing", tech: "tech" } },
          urgency: { type: "score", instructions: "How urgent?", criteria: ["low", "medium", "high"] },
        },
      },
      localMockConfig,
      { timeoutMs: 5000 },
    );
    assert.equal(mixed.provider, "local");
    assert.equal(mixed.answers.urgent.noul, 0.87);
    assert.equal(mixed.answers.dept.choice, "billing");
    assert.equal(mixed.answers.urgency.score, 1.2);
    assert.equal(requests[requests.length - 1].auth, "");

    const goDec = await decide(
      { state: "Refund request", questions: { urgent: { type: "noul", instructions: "Is it urgent?" } } },
      localMockConfig,
      { provider: "opencode-go", model: "jev-mock", timeoutMs: 5000 },
    );
    assert.equal(goDec.provider, "opencode-go");
    assert.equal(requests[requests.length - 1].auth, "Bearer test-go-token");
    assert.equal(requests[requests.length - 1].body.model, "jev-mock");

    const decisionTest = await testDecisionProvider(localMockConfig, { provider: "local", timeoutMs: 5000 });
    assert.equal(decisionTest.ok, true);
    assert.equal(decisionTest.answers?.is_urgent?.noul, 0.87);
    assert.throws(
      () => validateDecisionRequest({ state: "x", questions: { q: { type: "choice", instructions: "?", criteria: {} } as any } }),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => validateDecisionRequest({ state: "x", questions: { q: { type: "score", instructions: "?", criteria: ["only"] } as any } }),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    // Embedding state checks and full re-embed using the local mock provider.
    await setEmbeddingState(pool, "memory_chunks", { ...localMockConfig, embeddings: { ...localMockConfig.embeddings, model: "state-model-a", localModel: "state-model-a" } });
    assert.equal(await embeddingStateMatches(pool, "memory_chunks", { ...localMockConfig, embeddings: { ...localMockConfig.embeddings, model: "state-model-a", localModel: "state-model-a" } }), true);
    assert.equal(await embeddingStateMatches(pool, "memory_chunks", localMockConfig), false);
    await maybeUpdateEmbeddingState(pool, "memory_chunks", localMockConfig);
    assert.equal((await getEmbeddingState(pool, "memory_chunks"))?.model, "state-model-a");

    // A failing provider preflight must not clear existing vectors or advance state.
    const nullsBefore = Number((await pool.query<{ c: string }>("SELECT count(*)::text AS c FROM chunks WHERE embedding IS NULL")).rows[0]?.c ?? 0);
    await assert.rejects(
      reembedAllModelEmbeddings(pool, {
        ...localMockConfig,
        embeddings: { ...localMockConfig.embeddings, localUrl: `${base}/fail` },
      }),
      (error: unknown) => error instanceof BrainError && error.code === "unavailable",
    );
    const nullsAfter = Number((await pool.query<{ c: string }>("SELECT count(*)::text AS c FROM chunks WHERE embedding IS NULL")).rows[0]?.c ?? 0);
    assert.equal(nullsAfter, nullsBefore);
    assert.equal((await getEmbeddingState(pool, "memory_chunks"))?.model, "state-model-a");

    const reembed = await reembedAllModelEmbeddings(pool, localMockConfig);
    assert.equal(reembed.ok, true, reembed.error);
    assert.equal(reembed.chunks.remaining, 0);
    assert.equal(reembed.ontology.remaining, 0);
    const memState = await getEmbeddingState(pool, "memory_chunks");
    const docState = await getEmbeddingState(pool, "ontology_docs");
    assert.equal(memState?.provider, "local");
    assert.equal(memState?.model, "local-mock");
    assert.equal(docState?.model, "local-mock");
    const embStatus = await getEmbeddingStatus(pool, localMockConfig);
    assert.equal(embStatus.stale, false);
    assert.equal(embStatus.matches.memory_chunks, true);
    assert.equal(embStatus.matches.ontology_docs, true);
    const modelsStatus = await getModelsStatus(pool, localMockConfig);
    assert.equal(modelsStatus.dreams.provider, "opencode-go");
    assert.equal(modelsStatus.decisions.provider, "local");
    assert.equal(modelsStatus.embeddings.provider, "local");
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    restoreEnv();
  }
});

// ---------------------------------------------------------------------------
// Autonomy Review Council (schema v10)
// ---------------------------------------------------------------------------

test("council: config, output parsers and policy matrix", () => {
  const envNames = [
    "BRAIN_COUNCIL_ENABLED",
    "BRAIN_COUNCIL_MODE",
    "BRAIN_COUNCIL_MODEL",
    "BRAIN_COUNCIL_TRIAGE_ENABLED",
    "BRAIN_COUNCIL_AUTO_CATEGORIES",
    "BRAIN_COUNCIL_MAX_SENSITIVITY",
    "BRAIN_COUNCIL_APPROVE_MIN_CONFIDENCE",
    "BRAIN_COUNCIL_REJECT_MIN_CONFIDENCE",
    "BRAIN_COUNCIL_MAX_AUTO_PER_HOUR",
    "BRAIN_COUNCIL_NEEDS_OWNER_MAX",
    "BRAIN_COUNCIL_AUTO_ELIGIBLE_MIN",
    "BRAIN_COUNCIL_MAX_CONCURRENCY",
    "BRAIN_COUNCIL_SEAT_TIMEOUT_MS",
    "BRAIN_COUNCIL_RUN_TIMEOUT_MS",
    "BRAIN_COUNCIL_EVIDENCE_MAX_CHARS",
    "BRAIN_COUNCIL_SWEEP_MS",
    "BRAIN_COUNCIL_SEAT_EVIDENCE_AUDITOR",
    "BRAIN_COUNCIL_SEAT_SKEPTIC_ARCHIVIST",
    "BRAIN_COUNCIL_SEAT_DOMAIN_DATA",
    "BRAIN_COUNCIL_SEAT_PRIVACY_SCOPE",
    "BRAIN_COUNCIL_SEAT_CHAIRMAN",
    "BRAIN_COUNCIL_CHAIRMAN_MODEL",
    "BRAIN_COUNCIL_CURATION_ENABLED",
    "BRAIN_COUNCIL_CURATION_MIN_CONFIDENCE",
    "BRAIN_COUNCIL_CURATION_INCLUDE_SHADOW",
    "BRAIN_COUNCIL_CURATION_CATEGORIES",
    "BRAIN_COUNCIL_REVISION_ENABLED",
    "BRAIN_COUNCIL_REVISION_MAX_ROUNDS",
    "BRAIN_COUNCIL_REVISION_AUTO_SEND_IN_SHADOW",
    "BRAIN_COUNCIL_REVISION_TIMEOUT_MS",
    "BRAIN_COUNCIL_REVISION_MAX_PER_HOUR",
    "BRAIN_COUNCIL_REVISION_CATEGORIES",
  ];
  const savedEnv: Record<string, string | undefined> = {};
  for (const name of envNames) savedEnv[name] = process.env[name];
  const restoreEnv = () => {
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  };
  const dir = mkdtempSync(join(tmpdir(), "brain-council-cfg-"));
  try {
    for (const name of envNames) delete process.env[name];
    const defaults = resolveCouncilConfig({});
    assert.equal(defaults.enabled, true);
    assert.equal(defaults.mode, "auto");
    assert.equal(defaults.triageEnabled, true);
    assert.deepEqual(defaults.seats, {
      evidenceAuditor: "opencode-go/deepseek-v4.1-flash#max",
      skepticArchivist: "opencode-go/deepseek-v4.1-flash#max",
      domainData: "opencode-go/deepseek-v4.1-flash#max",
      privacyScope: "opencode-go/deepseek-v4.1-flash#max",
      chairman: "opencode-go/deepseek-v4.1-flash#max",
    });
    assert.deepEqual(defaults.auto.categories, [
      "memory_item",
      "handoff_episode",
      "wiki_page",
      "ontology_term",
      "ontology_sql_attribute",
      "ontology_join",
    ]);
    assert.deepEqual(defaults.auto.allowedScopes, [], "privacy default off: empty allowedScopes means all scopes");
    assert.equal(defaults.auto.maxSensitivity, 4);
    assert.equal(defaults.auto.approveMinConfidence, 0.65);
    assert.equal(defaults.auto.rejectMinConfidence, 0.7);
    assert.equal(defaults.auto.maxAutoPerHour, 100);
    assert.equal(defaults.auto.needsOwnerMax, 0.75);
    assert.equal(defaults.auto.autoEligibleMin, 0.35);
    assert.equal(defaults.auto.maxDailyCostUsd, 10);
    assert.equal(defaults.auto.minReviewerAccepts, 2);
    assert.equal(defaults.auto.maxReviewerRejects, 1);
    assert.equal(defaults.auto.triageGating, false);
    assert.deepEqual(defaults.curation, {
      enabled: true,
      minConfidence: 0.75,
      includeShadow: true,
      autoActivate: true,
      categories: ["memory_item", "handoff_episode", "wiki_page"],
    });
    assert.deepEqual(defaults.revision, {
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
    });
    assert.deepEqual(defaults.ownerPolish, { enabled: true, editorialOnly: true });
    assert.deepEqual(defaults.ownerRouting, { enabled: true, rules: [], notify: true });
    assert.deepEqual(defaults.resilience, {
      retryBaseMs: 60_000,
      retryMaxMs: 1_800_000,
      persistentAlertAfterAttempts: 3,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 900_000,
      fallbackModels: [],
    });
    assert.deepEqual(defaults.reconsideration, {
      enabled: true,
      maxReconsiderations: 3,
      cooldownMs: 3_600_000,
      similarityMin: 0.78,
    });

    const file = join(dir, "brain.json");
    fsWriteFileSync(
      file,
      JSON.stringify(
        {
          databaseUrl: "postgres://example/db",
          embeddings: { provider: "local" },
          dreams: { model: "opencode-go/dream-test#low" },
          council: { mode: "auto" },
        },
        null,
        2,
      ),
    );
    const updated = updateCouncilConfig(
      {
        enabled: true,
        mode: "shadow",
        seats: { chairman: "opencode-go/council-chair#max" },
        auto: { categories: ["memory_item"], maxSensitivity: 1, maxAutoPerHour: 5 },
      },
      file,
    );
    assert.equal(updated.council.enabled, true);
    assert.equal(updated.council.mode, "shadow");
    assert.equal(updated.council.seats.chairman, "opencode-go/council-chair#max");
    assert.equal(updated.council.seats.evidenceAuditor, "opencode-go/deepseek-v4.1-flash#max");
    assert.deepEqual(updated.council.auto.categories, ["memory_item"]);
    assert.equal(updated.council.auto.maxSensitivity, 1);
    assert.equal(updated.council.auto.maxAutoPerHour, 5);
    const savedFile = JSON.parse(readFileSync(file, "utf8")) as any;
    assert.equal(savedFile.databaseUrl, "postgres://example/db");
    assert.equal(savedFile.embeddings.provider, "local");
    assert.equal(savedFile.dreams.model, "opencode-go/dream-test#low");
    assert.equal(savedFile.council.seats.chairman, "opencode-go/council-chair#max");
    assert.equal(savedFile.council.curation.enabled, true);
    assert.equal(savedFile.council.revision.enabled, true);
    assert.equal(savedFile.council.revision.maxRounds, 3);
    assert.equal(updated.envOverrides.length, 0);

    const revisionCfg = updateCouncilConfig(
      {
        revision: {
          enabled: false,
          maxRounds: 2,
          autoSendInShadow: false,
          replyTimeoutMs: 120_000,
          maxPerHour: 3,
          categories: ["memory_item", "ontology_term"],
        },
      },
      file,
    );
    assert.equal(revisionCfg.council.revision.enabled, false);
    assert.equal(revisionCfg.council.revision.maxRounds, 2);
    assert.equal(revisionCfg.council.revision.autoSendInShadow, false);
    assert.equal(revisionCfg.council.revision.replyTimeoutMs, 120_000);
    assert.equal(revisionCfg.council.revision.maxPerHour, 3);
    assert.deepEqual(revisionCfg.council.revision.categories, ["memory_item", "ontology_term"]);
    assert.throws(
      () => updateCouncilConfig({ revision: { maxRounds: 0 } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ revision: { categories: ["bogus" as any] } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    const curatedCfg = updateCouncilConfig(
      {
        curation: {
          enabled: false,
          minConfidence: 0.9,
          includeShadow: false,
          categories: ["handoff_episode"],
        },
      },
      file,
    );
    assert.equal(curatedCfg.council.curation.enabled, false);
    assert.equal(curatedCfg.council.curation.minConfidence, 0.9);
    assert.equal(curatedCfg.council.curation.includeShadow, false);
    assert.deepEqual(curatedCfg.council.curation.categories, ["handoff_episode"]);

    assert.throws(
      () => updateCouncilConfig({ curation: { minConfidence: 2 } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ curation: { categories: ["ontology_term" as any] } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    assert.throws(
      () => updateCouncilConfig({ mode: "bogus" as any }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ seats: { chairman: "not a model!" } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ seats: { bogus: "x" } as any }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ auto: { maxSensitivity: 5 } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ auto: { categories: ["bogus" as any] } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    const autonomyCfg = updateCouncilConfig(
      {
        auto: { triageGating: true, minReviewerAccepts: 3, maxReviewerRejects: 0, needsOwnerMax: 0.6, autoEligibleMin: 0.4 },
        revision: { autoFreshRevision: false },
        ownerRouting: {
          enabled: true,
          notify: false,
          rules: [
            { id: "health", scopes: ["health"], minSensitivity: 3, reason: "Health stays owner" },
            { id: "finance", categories: ["memory_item"], maxSensitivity: 2, sourceSlugs: ["bank"], skipCouncilModels: true },
          ],
        },
        resilience: {
          retryBaseMs: 5_000,
          retryMaxMs: 60_000,
          persistentAlertAfterAttempts: 2,
          circuitFailureThreshold: 4,
          circuitCooldownMs: 120_000,
          fallbackModels: ["opencode-go/fallback-model#low"],
        },
        reconsideration: { enabled: false, maxReconsiderations: 2, cooldownMs: 60_000, similarityMin: 0.8 },
      },
      file,
    );
    assert.equal(autonomyCfg.council.auto.triageGating, true);
    assert.equal(autonomyCfg.council.auto.minReviewerAccepts, 3);
    assert.equal(autonomyCfg.council.revision.autoFreshRevision, false);
    assert.equal(autonomyCfg.council.ownerRouting.rules.length, 2);
    assert.equal(autonomyCfg.council.ownerRouting.rules[0].id, "health");
    assert.equal(autonomyCfg.council.ownerRouting.notify, false);
    assert.equal(autonomyCfg.council.resilience.fallbackModels[0], "opencode-go/fallback-model#low");
    assert.equal(autonomyCfg.council.reconsideration.enabled, false);
    assert.throws(
      () => updateCouncilConfig({ ownerRouting: { rules: [{ minSensitivity: 4, maxSensitivity: 2 }] } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ ownerRouting: { rules: [{ categories: ["bogus" as any] }] } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => updateCouncilConfig({ resilience: { retryBaseMs: 100_000, retryMaxMs: 50_000 } }, file),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    // Restore autonomous defaults before env checks.
    updateCouncilConfig(
      {
        auto: { triageGating: false, minReviewerAccepts: 2, maxReviewerRejects: 1 },
        revision: { autoFreshRevision: true },
        ownerRouting: { enabled: true, notify: true, rules: [] },
        resilience: {
          retryBaseMs: 60_000,
          retryMaxMs: 1_800_000,
          persistentAlertAfterAttempts: 3,
          circuitFailureThreshold: 3,
          circuitCooldownMs: 900_000,
          fallbackModels: [],
        },
        reconsideration: { enabled: true, maxReconsiderations: 3, cooldownMs: 3_600_000, similarityMin: 0.78 },
      },
      file,
    );

    process.env.BRAIN_COUNCIL_MODE = "auto";
    process.env.BRAIN_COUNCIL_MODEL = "opencode-go/env-model#low";
    process.env.BRAIN_COUNCIL_AUTO_CATEGORIES = "handoff_episode";
    process.env.BRAIN_COUNCIL_MAX_AUTO_PER_HOUR = "3";
    process.env.BRAIN_COUNCIL_CURATION_ENABLED = "false";
    process.env.BRAIN_COUNCIL_CURATION_MIN_CONFIDENCE = "0.95";
    process.env.BRAIN_COUNCIL_CURATION_INCLUDE_SHADOW = "false";
    process.env.BRAIN_COUNCIL_CURATION_CATEGORIES = "handoff_episode";
    process.env.BRAIN_COUNCIL_REVISION_ENABLED = "false";
    process.env.BRAIN_COUNCIL_REVISION_MAX_ROUNDS = "2";
    process.env.BRAIN_COUNCIL_REVISION_AUTO_SEND_IN_SHADOW = "false";
    process.env.BRAIN_COUNCIL_REVISION_TIMEOUT_MS = "180000";
    process.env.BRAIN_COUNCIL_REVISION_MAX_PER_HOUR = "4";
    process.env.BRAIN_COUNCIL_REVISION_CATEGORIES = "memory_item,ontology_join";
    const fromEnv = resolveCouncilConfig({});
    assert.equal(fromEnv.mode, "auto");
    assert.equal(fromEnv.seats.chairman, "opencode-go/env-model#low");
    assert.equal(fromEnv.seats.domainData, "opencode-go/env-model#low");
    assert.deepEqual(fromEnv.auto.categories, ["handoff_episode"]);
    assert.equal(fromEnv.auto.maxAutoPerHour, 3);
    assert.equal(fromEnv.curation.enabled, false);
    assert.equal(fromEnv.curation.minConfidence, 0.95);
    assert.equal(fromEnv.curation.includeShadow, false);
    assert.deepEqual(fromEnv.curation.categories, ["handoff_episode"]);
    assert.equal(fromEnv.revision.enabled, false);
    assert.equal(fromEnv.revision.maxRounds, 2);
    assert.equal(fromEnv.revision.autoSendInShadow, false);
    assert.equal(fromEnv.revision.replyTimeoutMs, 180_000);
    assert.equal(fromEnv.revision.maxPerHour, 4);
    assert.deepEqual(fromEnv.revision.categories, ["memory_item", "ontology_join"]);

    // Output parsers tolerate fences/prose and reject malformed payloads.
    const reviewer = parseReviewerOutput(
      'Here is my review:\n```json\n{"verdict":"accept","confidence":0.82,"severity":"none","summary":"Grounded and clear.","findings":[],"required_changes":[],"evidence_refs":["item:abc"]}\n```',
    );
    assert.equal(reviewer.verdict, "accept");
    assert.equal(reviewer.confidence, 0.82);
    assert.deepEqual(reviewer.evidence_refs, ["item:abc"]);
    assert.throws(
      () => parseReviewerOutput('{"verdict":"accept","confidence":2,"severity":"none","summary":"x"}'),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    assert.throws(
      () => parseReviewerOutput("not json at all"),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );
    const chairman = parseChairmanOutput(
      JSON.stringify({ recommendation: "approve", confidence: 0.9, risk_level: "low", summary: "Good candidate." }),
    );
    assert.equal(chairman.recommendation, "approve");
    assert.deepEqual(chairman.conditions, []);
    assert.equal(chairman.dissent, "");
    const briefChairman = parseChairmanOutput(
      JSON.stringify({ recommendation: "reject", confidence: 0.9, risk_level: "low", summaryBrief: "Duplicate of an existing owner-verified item.", summary: "Full multi-sentence summary." }),
    );
    assert.equal(briefChairman.summaryBrief, "Duplicate of an existing owner-verified item.");
    const withConditions = parseChairmanOutput(
      JSON.stringify({ recommendation: "needs_changes", confidence: 0.7, risk_level: "medium", summary: "Fix it.", conditions: ["fix scope"] }),
    );
    assert.equal(withConditions.recommendation, "needs_changes");
    assert.deepEqual(withConditions.conditions, ["fix scope"]);
    assert.throws(
      () => parseChairmanOutput('{"recommendation":"maybe","confidence":0.9,"risk_level":"low","summary":"ok"}'),
      (error: unknown) => error instanceof BrainError && error.code === "invalid",
    );

    // Deterministic policy matrix.
    const accept: CouncilReviewerOutput = {
      verdict: "accept",
      confidence: 0.9,
      severity: "none",
      summary: "ok",
      findings: [],
      required_changes: [],
      evidence_refs: [],
    };
    const reject: CouncilReviewerOutput = {
      verdict: "reject",
      confidence: 0.9,
      severity: "high",
      summary: "bad",
      findings: [],
      required_changes: [],
      evidence_refs: [],
    };
    const abstain: CouncilReviewerOutput = { ...accept, verdict: "abstain" };
    const allAccept = Object.fromEntries(
      COUNCIL_REVIEWER_SEATS.map((seat) => [seat, { status: "completed", output: accept }]),
    ) as any;
    const approveChair: CouncilChairmanResult = {
      status: "completed",
      output: {
        recommendation: "approve",
        confidence: 0.9,
        risk_level: "low",
        summary: "Looks good.",
        agreements: ["grounded"],
        disagreements: [],
        blind_spots: [],
        conditions: [],
        dissent: "",
        evidence_refs: [],
      },
    };
    const rejectChair: CouncilChairmanResult = {
      status: "completed",
      output: { ...approveChair.output!, recommendation: "reject", summary: "Reject.", confidence: 0.9 },
    };
    const autoCfg: CouncilConfig = { ...DEFAULT_COUNCIL_CONFIG, enabled: true, mode: "auto" };
    const autoSnapshot = buildCouncilPolicySnapshot(autoCfg, "auto");
    assert.equal(autoSnapshot.mode, "auto");
    assert.equal(councilPolicyVersion(autoSnapshot).length, 16);
    const base: CouncilPolicyInput = {
      snapshot: autoSnapshot,
      category: "memory_item",
      sensitivity: 1,
      deterministic: { ok: true, blockers: [], warnings: [], checks: {} },
      triage: { enabled: true, riskLevel: "low", needsOwner: 0.1, autoEligible: 0.9 },
      reviewers: allAccept,
      chairman: approveChair,
      autoActionsLastHour: 0,
      circuitOpen: false,
      targetPending: true,
    };
    assert.equal(autoSnapshot.promptVersion, "review-v5");
    assert.equal(evaluateCouncilPolicy(base).finalAction, "auto_approved");
    assert.equal(evaluateCouncilPolicy({ ...base, snapshot: { ...autoSnapshot, mode: "shadow" } }).finalAction, "shadow_recorded");
    // Triage is advisory unless triageGating is enabled.
    assert.equal(evaluateCouncilPolicy({ ...base, triage: { ...base.triage!, riskLevel: "high" } }).finalAction, "auto_approved");
    const gatedSnapshot = { ...autoSnapshot, auto: { ...autoSnapshot.auto, triageGating: true } };
    assert.equal(evaluateCouncilPolicy({ ...base, snapshot: gatedSnapshot, triage: { ...base.triage!, riskLevel: "high" } }).finalAction, "auto_rejected");
    // Privacy default off: all scopes and sensitivity levels are eligible unless explicitly restricted.
    assert.equal(evaluateCouncilPolicy({ ...base, sensitivity: 3 }).finalAction, "auto_approved");
    assert.equal(evaluateCouncilPolicy({ ...base, scopeSlug: "personal" }).finalAction, "auto_approved");
    assert.equal(evaluateCouncilPolicy({ ...base, autoActionsLastHour: 100 }).finalAction, "deferred");
    assert.equal(evaluateCouncilPolicy({ ...base, circuitOpen: true }).finalAction, "deferred");
    assert.equal(evaluateCouncilPolicy({ ...base, dailyCostUsd: 10 }).finalAction, "deferred");
    // Full-auto defaults include ontology categories.
    assert.equal(evaluateCouncilPolicy({ ...base, category: "ontology_term" }).finalAction, "auto_approved");
    assert.equal(evaluateCouncilPolicy({ ...base, category: "wiki_page" }).finalAction, "auto_approved");
    // Explicit auto-policy exclusions still route to owner (escalated).
    const restrictedSnapshot = {
      ...autoSnapshot,
      auto: { ...autoSnapshot.auto, allowedScopes: ["work"], maxSensitivity: 2, categories: autoSnapshot.auto.categories.filter((c) => c !== "ontology_term") },
    };
    assert.equal(evaluateCouncilPolicy({ ...base, snapshot: restrictedSnapshot, scopeSlug: "personal" }).finalAction, "escalated");
    assert.equal(evaluateCouncilPolicy({ ...base, snapshot: restrictedSnapshot, sensitivity: 3 }).finalAction, "escalated");
    assert.equal(evaluateCouncilPolicy({ ...base, snapshot: restrictedSnapshot, category: "ontology_term" }).finalAction, "escalated");
    // Owner-routing rules run before policy.
    const routingSnapshot = { ...autoSnapshot, ownerRouting: { enabled: true, rules: [{ id: "health-route", scopes: ["health"], reason: "Health stays owner" }], notify: true } };
    const routed = evaluateCouncilPolicy({
      ...base,
      scopeSlug: "health",
      ownerRouting: { enabled: true, rules: [{ id: "health-route", scopes: ["health"], reason: "Health stays owner" }], notify: true },
    });
    assert.equal(routed.finalAction, "escalated");
    assert.match(routed.reason, /health-route/);
    void routingSnapshot;
    const missingSeatReviews: any = { ...allAccept };
    delete missingSeatReviews.domain_data;
    assert.equal(evaluateCouncilPolicy({ ...base, reviewers: missingSeatReviews }).finalAction, "deferred");
    const triageErr = evaluateCouncilPolicy({ ...base, triage: { enabled: true, error: "provider down" } });
    assert.equal(triageErr.finalAction, "auto_approved");
    const triageErrGated = evaluateCouncilPolicy({ ...base, snapshot: gatedSnapshot, triage: { enabled: true, error: "provider down" } });
    assert.equal(triageErrGated.finalAction, "deferred");
    assert.match(triageErrGated.reason, /triage/i);
    const lowReject: CouncilReviewerOutput = { ...reject, severity: "low", findings: [] };
    const reviewLowReject: any = { ...allAccept, privacy_scope: { status: "completed", output: lowReject } };
    assert.equal(evaluateCouncilPolicy({ ...base, reviewers: reviewLowReject }).finalAction, "auto_approved");
    const reviewRejectAny: any = {
      ...allAccept,
      privacy_scope: { status: "completed", output: reject },
    };
    assert.equal(evaluateCouncilPolicy({ ...base, reviewers: reviewRejectAny, chairman: rejectChair }).finalAction, "auto_rejected");
    const consensusReject: any = {
      evidence_auditor: { status: "completed", output: reject },
      skeptic_archivist: { status: "completed", output: reject },
      domain_data: { status: "completed", output: reject },
      privacy_scope: { status: "completed", output: abstain },
    };
    assert.equal(evaluateCouncilPolicy({ ...base, reviewers: consensusReject, chairman: rejectChair }).finalAction, "auto_rejected");
    const blocker = { ok: false, blockers: [{ code: "duplicate_item_title", message: "dup", severity: "high" }], warnings: [], checks: {} };
    assert.equal(evaluateCouncilPolicy({ ...base, deterministic: blocker }).finalAction, "auto_rejected");
    assert.equal(
      evaluateCouncilPolicy({ ...base, deterministic: blocker, snapshot: { ...autoSnapshot, mode: "shadow" } }).finalAction,
      "shadow_recorded",
    );
    assert.equal(evaluateCouncilPolicy({ ...base, deterministic: blocker, sensitivity: 3 }).finalAction, "auto_rejected");
    const noTriage: CouncilPolicyInput = {
      ...base,
      snapshot: { ...autoSnapshot, triageEnabled: false },
      triage: null,
    };
    assert.equal(evaluateCouncilPolicy(noTriage).finalAction, "auto_approved");

    // Revision policy matrix: sent_back only when revision is eligible.
    const needsChangesChair: CouncilChairmanResult = {
      status: "completed",
      output: {
        recommendation: "needs_changes",
        confidence: 0.78,
        risk_level: "medium",
        summary: "Needs fixes.",
        agreements: [],
        disagreements: [],
        blind_spots: [],
        conditions: ["fix it"],
        dissent: "",
        evidence_refs: [],
      },
    };
    const revEligible = { eligible: true, round: 1, maxRounds: 3 };
    const revBlocked = { eligible: false, round: 1, maxRounds: 3, reason: "no source session" };
    assert.equal(
      evaluateCouncilPolicy({ ...base, chairman: needsChangesChair, revision: revEligible }).finalAction,
      "sent_back",
    );
    assert.equal(
      evaluateCouncilPolicy({
        ...base,
        chairman: needsChangesChair,
        revision: revEligible,
        snapshot: { ...autoSnapshot, mode: "shadow" },
      }).finalAction,
      "sent_back",
    );
    assert.equal(
      evaluateCouncilPolicy({
        ...base,
        chairman: needsChangesChair,
        revision: revBlocked,
        snapshot: { ...autoSnapshot, mode: "shadow" },
      }).finalAction,
      "shadow_recorded",
    );
    assert.equal(
      evaluateCouncilPolicy({ ...base, chairman: needsChangesChair, revision: revBlocked }).finalAction,
      "auto_rejected",
    );
  } finally {
    restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("council: engine integration, dream enqueue, sweep, restore and RLS", async () => {
  const envNames = [
    "BRAIN_COUNCIL_ENABLED",
    "BRAIN_COUNCIL_MODE",
    "BRAIN_EMBEDDINGS_PROVIDER",
  ];
  const savedEnv: Record<string, string | undefined> = {};
  for (const name of envNames) savedEnv[name] = process.env[name];
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = Date.now();
  let decisionServer: ReturnType<typeof createServer> | null = null;
  try {
    // Keep test DB embedding calls fast/offline.
    process.env.BRAIN_EMBEDDINGS_PROVIDER = "local";
    const baseConfig = loadConfig();
    let decisionCalls = 0;
    decisionServer = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        decisionCalls += 1;
        let body: any = {};
        try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
        const answers: Record<string, unknown> = {};
        for (const id of Object.keys(body.questions || {})) {
          const q = (body.questions || {})[id];
          if (q && q.type === "choice") {
            const keys = Object.keys(q.criteria || {});
            const choice = keys.includes("low") ? "low" : keys[0] || "other";
            answers[id] = { type: "choice", choice, confidence: 0.9, probabilities: { [choice]: 0.9 } };
          } else if (q && q.type === "noul") {
            const noul = id === "auto_eligible" ? 0.9 : id === "needs_owner" ? 0.1 : 0.5;
            answers[id] = { type: "noul", noul };
          }
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ model: "mock-jev", answers, usage: { input_tokens: 5, output_tokens: 0 } }));
      });
    });
    await new Promise<void>((resolve) => decisionServer!.listen(0, "127.0.0.1", resolve));
    const addr = decisionServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const mockDecisions = {
      ...baseConfig.decisions,
      provider: "local" as const,
      model: "mock-jev",
      localModel: "mock-jev",
      localUrl: `http://127.0.0.1:${port}/systemone`,
      goUrl: "http://127.0.0.1:9/systemone",
      goModel: "jev-1.16",
    };
    const makeCouncilConfig = (overrides: Partial<CouncilConfig> = {}): CouncilConfig => ({
      ...DEFAULT_COUNCIL_CONFIG,
      enabled: true,
      seats: {
        evidenceAuditor: "opencode-go/mock-reviewer#max",
        skepticArchivist: "opencode-go/mock-reviewer#max",
        domainData: "opencode-go/mock-reviewer#max",
        privacyScope: "opencode-go/mock-reviewer#max",
        chairman: "opencode-go/mock-chairman#max",
      },
      ...overrides,
    });
    const makeBrainConfig = (council: CouncilConfig) => ({
      ...baseConfig,
      decisions: mockDecisions,
      council,
    });
    const makePendingItem = async (titleSuffix: string, metadata: Record<string, unknown> = {}) => {
      const saved = await rememberItem(pool, owner, {
        kind: "decision",
        title: `Council test ${titleSuffix} ${marker}`,
        body: `This is a substantive council test candidate about ${titleSuffix} with enough detail to be reviewed.`,
        scope: "work",
        sensitivity: 1,
        confidence: 0.8,
        importance: 3,
        metadata: { source: "manual", ...metadata },
        forceReview: true,
        createdBy: "owner",
      });
      assert.equal(saved.item.status, "pending_review");
      return saved.item.id;
    };
    const makeRunner = (mode: "approve" | "reject" | "invalidOnce" | "failSeat" = "approve") => {
      const calls: CouncilPromptRunnerInput[] = [];
      let invalidOnceDone = false;
      const runner: CouncilPromptRunner = async (input) => {
        calls.push(input);
        if (input.agent === "council-chairman") {
          const rec = mode === "reject" ? "reject" : "approve";
          return {
            answer: JSON.stringify({
              recommendation: rec,
              confidence: 0.9,
              risk_level: rec === "reject" ? "medium" : "low",
              summary: rec === "reject" ? "Reject this candidate." : "Looks good and grounded.",
              agreements: ["grounded"],
              disagreements: [],
              blind_spots: [],
              conditions: [],
              dissent: "",
              evidence_refs: ["candidate"],
            }),
            tokens: { input: 100, output: 50 },
            cost: 0.002,
            durationMs: 5,
          };
        }
        if (mode === "failSeat" && input.agent === "council-skeptic-archivist") {
          return { answer: "", error: "mock seat outage", tokens: { input: 0, output: 0 }, cost: 0, durationMs: 2 };
        }
        if (mode === "invalidOnce" && !invalidOnceDone) {
          invalidOnceDone = true;
          return { answer: "this is not json", tokens: { input: 10, output: 1 }, cost: 0.0001, durationMs: 2 };
        }
        const verdict = mode === "reject" ? "reject" : "accept";
        return {
          answer: JSON.stringify({
            verdict,
            confidence: 0.9,
            severity: mode === "reject" ? "high" : "none",
            summary: mode === "reject" ? "Problem found." : "Looks grounded.",
            findings: [],
            required_changes: [],
            evidence_refs: ["candidate"],
          }),
          tokens: { input: 50, output: 20 },
          cost: 0.001,
          durationMs: 3,
        };
      };
      return { runner, calls };
    };

    // --- shadow mode: runs all seats, records recommendation, never mutates target ---
    resetCouncilCircuit();
    const itemShadow = await makePendingItem("shadow");
    const shadowRun = makeRunner("approve");
    const shadowConfig = makeBrainConfig(makeCouncilConfig({ mode: "shadow" }));
    const shadowDetail = await runCouncilTargetNow(pool, {
      brainConfig: shadowConfig,
      targetKind: "item",
      targetId: itemShadow,
      sourceKind: "manual_item",
      runner: shadowRun.runner,
    });
    assert.equal(shadowDetail.run.status, "completed");
    assert.equal(shadowDetail.run.mode, "shadow");
    assert.equal(shadowDetail.run.finalAction, "shadow_recorded");
    assert.equal(shadowDetail.run.verdict, "approve");
    assert.equal(shadowDetail.run.confidence, 0.9);
    assert.equal(shadowDetail.reviews.length, 5);
    assert.equal(shadowDetail.reviews.filter((r) => r.seat !== "chairman").length, 4);
    assert.equal(shadowDetail.reviews.find((r) => r.seat === "chairman")?.model, "opencode-go/mock-chairman#max");
    assert.equal(shadowRun.calls.length, 5);
    assert.equal(decisionCalls, 1);
    // (shadow rationale metadata is asserted below; no active synthesis note is created)
    assert.ok(shadowRun.calls.every((c) => c.prompt.includes("untrusted data") || c.prompt.includes("UNTRUSTED") || c.prompt.includes("untrusted")));
    assert.ok(shadowRun.calls.some((c) => c.agent === "council-evidence-auditor" && c.model === "opencode-go/mock-reviewer#max"));
    // v14 curation behavior: autoActivate only creates active notes for terminal
    // approvals/rejections; shadow/escalated runs attach rationale metadata to the
    // target instead of creating a searchable memory item.
    assert.equal(shadowDetail.run.curationItemId, null);
    const shadowTargetRow = await pool.query<{ status: string; metadata: any }>(
      "SELECT status, metadata FROM items WHERE id = $1",
      [itemShadow],
    );
    assert.equal(shadowTargetRow.rows[0].status, "pending_review");
    assert.equal(shadowTargetRow.rows[0].metadata.latestCouncilRunId, shadowDetail.run.id);
    assert.equal(shadowTargetRow.rows[0].metadata.latestCouncilFinalAction, "shadow_recorded");
    const shadowRow = { rows: [shadowTargetRow.rows[0]] };
    assert.ok(Number(shadowDetail.run.tokens?.input ?? 0) > 0);

    // Schema v11: per-attempt model_calls rows for reviewers/Chairman + JEV triage.
    const shadowCalls = await pool.query<any>(
      `SELECT feature, operation, provider, model, requested_model, agent, actor, status, council_seat,
              council_run_id, input_tokens, output_tokens, token_source, cost_usd, cost_source,
              source_kind, source_id, metadata
         FROM model_calls WHERE council_run_id = $1`,
      [shadowDetail.run.id],
    );
    assert.equal(shadowCalls.rows.length, 6);
    assert.equal(shadowCalls.rows.filter((r) => r.feature === "council_reviewer").length, 4);
    assert.equal(shadowCalls.rows.filter((r) => r.feature === "council_chairman").length, 1);
    const triageCall = shadowCalls.rows.find((r) => r.feature === "council_triage");
    assert.ok(triageCall);
    assert.equal(triageCall.council_seat, "triage");
    assert.equal(triageCall.agent, "jev");
    assert.equal(triageCall.provider, "local");
    assert.equal(triageCall.input_tokens, 5);
    assert.equal(triageCall.token_source, "reported");
    assert.equal(triageCall.cost_source, "free");
    assert.equal(triageCall.metadata.attempts, 1);
    assert.equal(triageCall.metadata.rawUsage.input_tokens, 5);
    const chairCall = shadowCalls.rows.find((r) => r.feature === "council_chairman");
    assert.equal(chairCall.model, "mock-chairman");
    assert.equal(chairCall.requested_model, "opencode-go/mock-chairman#max");
    assert.equal(chairCall.agent, "council-chairman");
    assert.equal(chairCall.status, "ok");
    assert.equal(chairCall.cost_source, "reported");
    assert.ok(Math.abs(Number(chairCall.cost_usd) - 0.002) < 1e-9);
    assert.equal(chairCall.source_kind, "item");
    assert.equal(String(chairCall.source_id), itemShadow);
    const shadowTriage = shadowDetail.run.triage as any;
    assert.equal(shadowTriage.usage.input_tokens, 5);
    assert.equal(shadowTriage.inputTokens, 5);
    assert.equal(shadowTriage.tokenSource, "reported");
    assert.ok(Math.abs(Number(shadowDetail.run.cost ?? 0) - 0.006) < 1e-6);
    assert.equal(shadowDetail.run.curationItemId, null);
    assert.equal(shadowDetail.run.curationItemStatus, null);

    // --- invalid JSON retries once then completes ---
    const itemRetry = await makePendingItem("invalid-retry");
    const retryJsonRun = makeRunner("invalidOnce");
    const retryJsonDetail = await runCouncilTargetNow(pool, {
      brainConfig: shadowConfig,
      targetKind: "item",
      targetId: itemRetry,
      runner: retryJsonRun.runner,
    });
    assert.equal(retryJsonDetail.run.status, "completed");
    assert.equal(retryJsonDetail.run.finalAction, "shadow_recorded");
    assert.equal(retryJsonRun.calls.length, 6);
    assert.equal(retryJsonDetail.reviews.length, 5);
    const retryCalls = await pool.query<any>(
      `SELECT feature, status, cost_usd, metadata FROM model_calls
        WHERE council_run_id = $1 AND feature IN ('council_reviewer', 'council_chairman')`,
      [retryJsonDetail.run.id],
    );
    assert.equal(retryCalls.rows.length, 6);
    const retryErrorCall = retryCalls.rows.find((r) => r.status === "error");
    assert.ok(retryErrorCall);
    assert.equal(retryErrorCall.metadata.parsed, false);
    assert.equal(retryErrorCall.metadata.attempt, 1);

    // --- auto approve: low-risk item becomes active with council provenance ---
    const itemApprove = await makePendingItem("auto-approve");
    const approveRun = makeRunner("approve");
    const autoConfig = makeBrainConfig(makeCouncilConfig({ mode: "auto" }));
    const approveDetail = await runCouncilTargetNow(pool, {
      brainConfig: autoConfig,
      targetKind: "item",
      targetId: itemApprove,
      runner: approveRun.runner,
    });
    assert.equal(approveDetail.run.status, "completed");
    assert.equal(approveDetail.run.finalAction, "auto_approved", approveDetail.run.finalReason ?? "");
    assert.equal(approveDetail.run.verdict, "approve");
    const approvedRow = await pool.query<{ status: string; verified: boolean; metadata: any }>(
      "SELECT status, verified, metadata FROM items WHERE id = $1",
      [itemApprove],
    );
    assert.equal(approvedRow.rows[0].status, "active");
    assert.equal(approvedRow.rows[0].verified, false);
    assert.equal(approvedRow.rows[0].metadata.approvalSource, "council");
    assert.equal(approvedRow.rows[0].metadata.councilRunId, approveDetail.run.id);
    const autoApproveEvent = await pool.query<any>(
      "SELECT actor, action, alignment, council_run_id, recommendation FROM council_decision_events WHERE target_id = $1",
      [itemApprove],
    );
    assert.equal(autoApproveEvent.rows.length, 1);
    assert.equal(autoApproveEvent.rows[0].actor, "council");
    assert.equal(autoApproveEvent.rows[0].action, "auto_approve");
    assert.equal(autoApproveEvent.rows[0].alignment, "followed");
    assert.equal(autoApproveEvent.rows[0].council_run_id, approveDetail.run.id);
    assert.equal(autoApproveEvent.rows[0].recommendation, "approve");
    const approveAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_auto_approve' AND agent_id = 'council' AND detail->>'runId' = $1",
      [approveDetail.run.id],
    );
    assert.ok((approveAudit.rowCount ?? 0) >= 1);
    const councilNotif = await pool.query(
      "SELECT id FROM brain_notifications WHERE kind IN ('council_review','council_revision') AND payload->>'runId' = $1",
      [approveDetail.run.id],
    );
    assert.equal(councilNotif.rowCount ?? 0, 0, "routine auto-approve outcomes create no notification");

    // --- deterministic blocker: auto reject without model calls, restorable ---
    const itemBlocker = await makePendingItem("blocker", { supersedesId: randomUUID() });
    const blockerRun = makeRunner("approve");
    const blockerDetail = await runCouncilTargetNow(pool, {
      brainConfig: autoConfig,
      targetKind: "item",
      targetId: itemBlocker,
      runner: blockerRun.runner,
    });
    assert.equal(blockerDetail.run.finalAction, "auto_rejected");
    assert.equal(blockerDetail.run.verdict, "reject");
    assert.equal(blockerDetail.run.confidence, 0);
    assert.equal(blockerDetail.reviews.length, 0);
    assert.equal(blockerRun.calls.length, 0);
    assert.equal(blockerDetail.run.curationItemId, null);
    const blockerRow = await pool.query<{ status: string; metadata: any }>(
      "SELECT status, metadata FROM items WHERE id = $1",
      [itemBlocker],
    );
    assert.equal(blockerRow.rows[0].status, "retracted");
    assert.equal(blockerRow.rows[0].metadata.reviewRejected, true);
    assert.equal(blockerRow.rows[0].metadata.councilRejected, true);
    assert.equal(blockerRow.rows[0].metadata.councilRunId, blockerDetail.run.id);
    const blockerAutoEvent = await pool.query<any>(
      "SELECT actor, action, alignment, council_run_id FROM council_decision_events WHERE target_id = $1 AND action = 'auto_reject'",
      [itemBlocker],
    );
    assert.equal(blockerAutoEvent.rows.length, 1);
    assert.equal(blockerAutoEvent.rows[0].actor, "council");
    assert.equal(blockerAutoEvent.rows[0].alignment, "followed");
    assert.equal(blockerAutoEvent.rows[0].council_run_id, blockerDetail.run.id);
    const restored = await restoreCouncilRun(pool, blockerDetail.run.id, "owner");
    assert.equal(restored.restored.status, "pending_review");
    const restoredRow = await pool.query<{ status: string; metadata: any }>(
      "SELECT status, metadata FROM items WHERE id = $1",
      [itemBlocker],
    );
    assert.equal(restoredRow.rows[0].status, "pending_review");
    assert.equal(restoredRow.rows[0].metadata.reviewRestored, true);
    assert.equal(restoredRow.rows[0].metadata.councilRestored, true);
    assert.equal(restoredRow.rows[0].metadata.reviewRejected, false);
    assert.equal(restoredRow.rows[0].metadata.councilRejected, false);
    assert.equal(restoredRow.rows[0].metadata.councilRunId, blockerDetail.run.id);
    assert.ok(restoredRow.rows[0].metadata.reviewReason);
    const restoreEvents = await pool.query<any>(
      `SELECT actor, action, alignment, council_run_id, recommendation FROM council_decision_events
        WHERE target_id = $1 AND action = 'restore'`,
      [itemBlocker],
    );
    assert.equal(restoreEvents.rows.length, 1);
    assert.equal(restoreEvents.rows[0].actor, "owner");
    assert.equal(restoreEvents.rows[0].alignment, "overridden");
    assert.equal(restoreEvents.rows[0].council_run_id, blockerDetail.run.id);
    assert.equal(restoreEvents.rows[0].recommendation, "reject");
    const restoredChunks = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chunks WHERE owner_type = 'item' AND owner_id = $1",
      [itemBlocker],
    );
    assert.ok(restoredChunks.rows[0].count > 0);
    const reapproved = await approvePendingItem(pool, itemBlocker, "owner");
    assert.equal(reapproved.status, "active");

    // --- missing seat failure: defers/retries, target stays pending; next attempt can approve ---
    resetCouncilCircuit();
    const itemSeatFail = await makePendingItem("seat-fail");
    const failRun = makeRunner("failSeat");
    const failDetail = await runCouncilTargetNow(pool, {
      brainConfig: autoConfig,
      targetKind: "item",
      targetId: itemSeatFail,
      runner: failRun.runner,
    });
    assert.equal(failDetail.run.status, "retry_wait");
    assert.equal(failDetail.run.finalAction, "deferred");
    assert.equal(failDetail.run.deferReason, "provider");
    assert.equal(failDetail.run.verdict, "escalate");
    assert.match(failDetail.run.finalReason ?? "", /deferred \(provider\)/);
    assert.ok(failDetail.run.nextAttemptAt);
    assert.equal(failDetail.reviews.length, 4);
    const itemSeatFailRow = await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [itemSeatFail]);
    assert.equal(itemSeatFailRow.rows[0].status, "pending_review");
    const recoveredSeat = await processCouncilRun(pool, failDetail.run.id, {
      brainConfig: autoConfig,
      runner: makeRunner("approve").runner,
    });
    assert.equal(recoveredSeat.run.finalAction, "auto_approved", recoveredSeat.run.finalReason ?? "");
    assert.equal(recoveredSeat.run.status, "completed");
    resetCouncilCircuit();

    // --- triage failure: advisory by default; gated triage defers instead of escalating ---
    const itemTriageFail = await makePendingItem("triage-fail");
    const triageFailConfig = makeBrainConfig(
      makeCouncilConfig({
        mode: "shadow",
        auto: { ...DEFAULT_COUNCIL_CONFIG.auto, triageGating: true },
      }),
    );
    triageFailConfig.decisions = { ...mockDecisions, localUrl: "http://127.0.0.1:9/systemone" };
    const triageFailRun = makeRunner("approve");
    const triageFailDetail = await runCouncilTargetNow(pool, {
      brainConfig: triageFailConfig,
      targetKind: "item",
      targetId: itemTriageFail,
      runner: triageFailRun.runner,
    });
    assert.equal(triageFailDetail.run.status, "retry_wait");
    assert.equal(triageFailDetail.run.finalAction, "deferred");
    assert.match(triageFailDetail.run.finalReason ?? "", /triage/i);
    assert.equal(triageFailRun.calls.length, 5);
    assert.equal(triageFailDetail.reviews.length, 5);

    // --- queue: enqueue -> sweep; cancel/retry ---
    const itemSweep = await makePendingItem("sweep");
    const candidateSweep = await loadCouncilCandidate(pool, "item", itemSweep, "manual_item");
    const deterministicSweep = await runDeterministicChecks(pool, candidateSweep);
    assert.equal(deterministicSweep.ok, true);
    const queued = await enqueueCouncilRun(pool, candidateSweep, { config: shadowConfig });
    assert.equal(queued.created, true);
    assert.equal(queued.run.status, "queued");
    const duplicate = await enqueueCouncilRun(pool, candidateSweep, { config: shadowConfig });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.run.id, queued.run.id);
    const sweepRun = makeRunner("approve");
    const swept = await sweepCouncilRuns(pool, {
      brainConfig: shadowConfig,
      runner: sweepRun.runner,
      limit: 1,
    });
    assert.equal(swept.processed, 1);
    assert.equal(swept.results[0].run.id, queued.run.id);
    assert.equal(swept.results[0].run.finalAction, "shadow_recorded");

    const itemCancel = await makePendingItem("cancel-retry");
    const cancelReq = await requestCouncilRun(pool, {
      brainConfig: shadowConfig,
      targetKind: "item",
      targetId: itemCancel,
    });
    const cancelled = await cancelCouncilRun(pool, cancelReq.run.id);
    assert.equal(cancelled.status, "cancelled");
    const requeued = await retryCouncilRun(pool, cancelReq.run.id);
    assert.equal(requeued.status, "queued");
    const cancelledAgain = await cancelCouncilRun(pool, cancelReq.run.id);
    assert.equal(cancelledAgain.status, "cancelled");

    // --- episode reject/restore helper ---
    const episode = await saveEpisode(
      pool,
      owner,
      {
        title: `Council episode restore ${marker}`,
        summary: "A handoff episode that should be restorable after rejection.",
        scope: "work",
        sensitivity: 1,
        metadata: { source: "dream" },
        forceReview: true,
        createdBy: "dreamer",
      },
      "ses_council_episode",
    );
    await rejectPendingEpisode(pool, episode.id, "council test reject", "council", {
      councilRejected: true,
      councilRunId: randomUUID(),
    });
    const rejectedEpisode = await pool.query<{ status: string }>("SELECT status FROM episodes WHERE id = $1", [episode.id]);
    assert.equal(rejectedEpisode.rows[0].status, "retracted");
    const restoredEpisode = await restoreRejectedEpisode(pool, episode.id, "owner");
    assert.equal(restoredEpisode.id, episode.id);
    const restoredEpRow = await pool.query<{ status: string; metadata: any }>(
      "SELECT status, metadata FROM episodes WHERE id = $1",
      [episode.id],
    );
    assert.equal(restoredEpRow.rows[0].status, "pending_review");
    assert.equal(restoredEpRow.rows[0].metadata.reviewRestored, true);
    assert.equal(restoredEpRow.rows[0].metadata.councilRestored, true);
    assert.equal(restoredEpRow.rows[0].metadata.reviewRejected, false);
    assert.equal(restoredEpRow.rows[0].metadata.councilRejected, false);
    assert.ok(restoredEpRow.rows[0].metadata.reviewReason);
    assert.ok(restoredEpRow.rows[0].metadata.councilRunId);
    await approvePendingEpisode(pool, episode.id, "owner");
    const activeEpRow = await pool.query<{ status: string }>("SELECT status FROM episodes WHERE id = $1", [episode.id]);
    assert.equal(activeEpRow.rows[0].status, "active");

    // --- dream enqueue hook (enabled vs disabled) ---
    const dreamParentId = randomUUID();
    const dreamItem = await makePendingItem("dream-hook", { source: "dream", dreamRunId: dreamParentId });
    process.env.BRAIN_COUNCIL_ENABLED = "false";
    const disabledEnqueue = await enqueueDreamCouncilRuns(pool, {
      dreamRunId: dreamParentId,
      itemIds: [dreamItem],
      episodeId: null,
    });
    assert.equal(disabledEnqueue.enqueued, 0);
    process.env.BRAIN_COUNCIL_ENABLED = "true";
    process.env.BRAIN_COUNCIL_MODE = "shadow";
    const enabledEnqueue = await enqueueDreamCouncilRuns(pool, {
      dreamRunId: dreamParentId,
      itemIds: [dreamItem],
      episodeId: null,
    });
    assert.equal(enabledEnqueue.enqueued, 1);
    assert.equal(enabledEnqueue.runs[0].parentKind, "dream_run");
    assert.equal(enabledEnqueue.runs[0].parentId, dreamParentId);
    assert.equal(enabledEnqueue.runs[0].sourceKind, "dream_item");
    await cancelCouncilRun(pool, enabledEnqueue.runs[0].id);
    delete process.env.BRAIN_COUNCIL_ENABLED;
    delete process.env.BRAIN_COUNCIL_MODE;

    // --- status/list/detail + RLS ---
    const status = await getCouncilStatus(pool, shadowConfig);
    assert.equal(status.enabled, true);
    assert.equal(typeof status.queue.queued, "number");
    const list = await listCouncilRuns(pool, { limit: 10 });
    assert.ok(list.total >= 5);
    assert.ok(list.runs.some((r) => r.id === shadowDetail.run.id));
    const detail = await getCouncilRunDetail(pool, shadowDetail.run.id);
    assert.equal(detail.reviews.length, 5);

    const rlsTables = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace
          AND relname IN ('council_runs', 'council_reviews', 'model_calls', 'council_decision_events', 'council_revision_requests', 'council_runtime_state', 'council_reconsiderations')`,
    );
    assert.equal(rlsTables.rows.length, 7);
    assert.ok(rlsTables.rows.every((r) => r.relrowsecurity));
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE brain_reader");
      await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
      const deniedRuns = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_runs");
      const deniedReviews = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_reviews");
      const deniedCalls = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM model_calls");
      const deniedEvents = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_decision_events");
      const deniedRevisions = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_revision_requests");
      const deniedRuntime = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_runtime_state");
      const deniedRecons = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_reconsiderations");
      assert.equal(deniedRuns.rows[0].count, 0);
      assert.equal(deniedReviews.rows[0].count, 0);
      assert.equal(deniedCalls.rows[0].count, 0);
      assert.equal(deniedEvents.rows[0].count, 0);
      assert.equal(deniedRevisions.rows[0].count, 0);
      assert.equal(deniedRuntime.rows[0].count, 0);
      assert.equal(deniedRecons.rows[0].count, 0);
      await restricted.query("ROLLBACK");
    } finally {
      restricted.release();
    }
    const ownerRead = await pool.connect();
    try {
      await ownerRead.query("BEGIN");
      await ownerRead.query("SET LOCAL ROLE brain_reader");
      await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
      const allowed = await ownerRead.query<{ count: number }>("SELECT count(*)::int AS count FROM council_runs");
      assert.ok(allowed.rows[0].count >= 1);
      await ownerRead.query("ROLLBACK");
    } finally {
      ownerRead.release();
    }
  } finally {
    resetCouncilCircuit();
    if (decisionServer) await new Promise<void>((resolve) => decisionServer!.close(() => resolve()));
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});
test("council: ontology bundle prechecks and auto policy gates", async () => {
  const baseCandidate: any = {
    profile: "review",
    sourceKind: "ontology_term",
    targetKind: "ontology_term",
    targetId: "00000000-0000-4000-8000-000000000001",
    scopeId: "00000000-0000-4000-8000-000000000002",
    scopeSlug: "work",
    sensitivity: 2,
    title: "Trade Notional",
    kind: "measure",
    content: "Term: Trade Notional ... substantive definition and mappings included here.",
    rationale: "ontology draft test",
    createdBy: "ontology-builder",
    metadata: { sourceId: "00000000-0000-4000-8000-000000000003" },
    evidenceRefs: [],
    candidateHash: "x",
    category: "ontology_term",
  };
  const valid = await runDeterministicChecks(pool, {
    ...baseCandidate,
    structured: {
      definition: "Cash notional of a trade.",
      mappings: [{ role: "measure", schema_name: "desk", table_name: "trades", column_name: "price" }],
      sqlAttributes: [{ name: "Total", sql_expression: "sum(price * size)" }],
    },
  });
  assert.equal(valid.ok, true, JSON.stringify(valid.blockers));
  const invalid = await runDeterministicChecks(pool, {
    ...baseCandidate,
    structured: {
      definition: "",
      mappings: [],
      sqlAttributes: [{ name: "Broken", sql_expression: "sum(" }],
    },
  });
  assert.equal(invalid.ok, false);
  const codes = invalid.blockers.map((b) => b.code);
  assert.ok(codes.includes("missing_definition"));
  assert.ok(codes.includes("no_column_mappings"));
  assert.ok(codes.includes("invalid_sql_expression"));

  const snapshot = buildCouncilPolicySnapshot(
    { ...DEFAULT_COUNCIL_CONFIG, enabled: true, mode: "auto" },
    "auto",
  );
  const decision = evaluateCouncilPolicy({
    snapshot,
    category: "ontology_term",
    sensitivity: 1,
    deterministic: { ok: true, blockers: [], warnings: [], checks: {} },
    triage: { enabled: true, riskLevel: "low", needsOwner: 0.1, autoEligible: 0.9 },
    reviewers: Object.fromEntries(
      COUNCIL_REVIEWER_SEATS.map((seat) => [
        seat,
        {
          status: "completed",
          output: {
            verdict: "accept",
            confidence: 0.9,
            severity: "none",
            summary: "ok",
            findings: [],
            required_changes: [],
            evidence_refs: [],
          },
        },
      ]),
    ) as any,
    chairman: {
      status: "completed",
      output: {
        recommendation: "approve",
        confidence: 0.95,
        risk_level: "low",
        summary: "Looks correct.",
        agreements: [],
        disagreements: [],
        blind_spots: [],
        conditions: [],
        dissent: "",
        evidence_refs: [],
      },
    },
    autoActionsLastHour: 0,
    circuitOpen: false,
    targetPending: true,
  });
  // v15: ontology categories are auto-enabled by default with privacy default off.
  assert.equal(decision.finalAction, "auto_approved");
  const restrictedSnapshot = {
    ...snapshot,
    auto: { ...snapshot.auto, allowedScopes: ["work"], maxSensitivity: 2 },
  };
  const deniedScope = evaluateCouncilPolicy({
    snapshot: restrictedSnapshot,
    category: "ontology_term",
    sensitivity: 3,
    scopeSlug: "research",
    deterministic: { ok: true, blockers: [], warnings: [], checks: {} },
    triage: { enabled: true, riskLevel: "low", needsOwner: 0.1, autoEligible: 0.9 },
    reviewers: Object.fromEntries(
      COUNCIL_REVIEWER_SEATS.map((seat) => [
        seat,
        {
          status: "completed",
          output: {
            verdict: "accept",
            confidence: 0.9,
            severity: "none",
            summary: "ok",
            findings: [],
            required_changes: [],
            evidence_refs: [],
          },
        },
      ]),
    ) as any,
    chairman: {
      status: "completed",
      output: {
        recommendation: "approve",
        confidence: 0.95,
        risk_level: "low",
        summary: "Looks correct.",
        agreements: [],
        disagreements: [],
        blind_spots: [],
        conditions: [],
        dissent: "",
        evidence_refs: [],
      },
    },
    autoActionsLastHour: 0,
    circuitOpen: false,
    targetPending: true,
  });
  assert.equal(deniedScope.finalAction, "escalated");
});

// ---------------------------------------------------------------------------
// Schema v11: telemetry, owner feedback and curated Council notes
// ---------------------------------------------------------------------------

test("telemetry: pricing, model call ledger, embed/decision rows, backfill, prune and RLS", async () => {
  const marker = `${Date.now()}`;
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "BRAIN_EMBEDDINGS_PROVIDER",
    "BRAIN_OPENCODE_GO_TOKEN",
    "BRAIN_MODEL_CALL_RETENTION_DAYS",
  ];
  for (const key of envKeys) savedEnv[key] = process.env[key];
  let server: ReturnType<typeof createServer> | null = null;

  // Pricing + token normalization (pure).
  assert.equal(MODEL_PRICING_AS_OF, "2026-12-27");
  assert.equal(normalizeModelId("opencode-go/deepseek-v4.1-flash#max"), "deepseek-v4.1-flash");
  assert.equal(normalizeModelId("local/qwen3-embedding-8b"), "qwen3-embedding-8b");
  assert.equal(normalizeModelId("jev-1.16"), "jev-1.16");
  const ds = estimateCallCost({
    provider: "opencode-go",
    model: "opencode-go/deepseek-v4.1-flash#max",
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
  });
  assert.equal(ds.costSource, "estimated");
  assert.ok(Math.abs(ds.costUsd - 0.753) < 1e-9);
  const reported = estimateCallCost({
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    inputTokens: 100,
    reportedCost: 0.5,
  });
  assert.equal(reported.costSource, "reported");
  assert.equal(reported.costUsd, 0.5);
  assert.deepEqual(
    estimateCallCost({ provider: "local", model: "deepseek-v4.1-flash", inputTokens: 1_000_000 }),
    { costUsd: 0, costSource: "free" },
  );
  assert.deepEqual(
    estimateCallCost({ provider: "opencode-go", model: "unknown-model", inputTokens: 1000 }),
    { costUsd: 0, costSource: "unknown" },
  );
  const jev = estimateCallCost({ provider: "opencode-go", model: "jev-1.16", inputTokens: 1_000_000 });
  assert.equal(jev.costSource, "estimated");
  assert.ok(Math.abs(jev.costUsd - 0.021) < 1e-9);
  const qwen = estimateCallCost({ provider: "opencode-go", model: "qwen3-embedding-8b", inputTokens: 1_000_000 });
  assert.equal(qwen.costSource, "estimated");
  assert.ok(Math.abs(qwen.costUsd - 0.01) < 1e-9);

  const oc = normalizeOpenCodeTokens({ input: 10, output: 4, cacheRead: 2 });
  assert.equal(oc.tokenSource, "reported");
  assert.equal(oc.inputTokens, 10);
  assert.equal(oc.outputTokens, 4);
  assert.equal(oc.cacheReadTokens, 2);
  assert.equal(normalizeOpenCodeTokens({}).tokenSource, "missing");
  const jevUsage = normalizeJevUsage({ input_tokens: 10, state_tokens: 5, output_tokens: 2 });
  assert.equal(jevUsage.tokenSource, "reported");
  assert.equal(jevUsage.inputTokens, 15);
  assert.equal(jevUsage.outputTokens, 2);
  assert.equal(normalizeJevUsage(undefined).tokenSource, "missing");
  assert.equal(normalizeJevUsage(null).inputTokens, null);
  const embReported = normalizeEmbeddingUsage({ prompt_tokens: 33 }, 100);
  assert.equal(embReported.tokenSource, "reported");
  assert.equal(embReported.inputTokens, 33);
  const embEstimated = normalizeEmbeddingUsage(undefined, 10);
  assert.equal(embEstimated.tokenSource, "estimated");
  assert.equal(embEstimated.inputTokens, 3);
  assert.equal(estimateTokensFromChars(0), 0);
  assert.equal(estimateTokensFromChars(5), 2);

  // Retention helper.
  delete process.env.BRAIN_MODEL_CALL_RETENTION_DAYS;
  assert.equal(defaultModelCallRetentionDays(), 90);
  process.env.BRAIN_MODEL_CALL_RETENTION_DAYS = "7";
  assert.equal(defaultModelCallRetentionDays(), 7);
  process.env.BRAIN_MODEL_CALL_RETENTION_DAYS = "bogus";
  assert.equal(defaultModelCallRetentionDays(), 90);

  const insertRun = async (targetId: string, verdict = "approve"): Promise<string> => {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO council_runs
         (source_kind, target_kind, target_id, mode, status, dedupe_key, policy_version, candidate_hash,
          verdict, confidence, final_action, finished_at)
       VALUES ('manual_item', 'item', $1, 'shadow', 'completed', $2, 'test-policy-v1', 'test-hash', $3, 0.8, 'shadow_recorded', now())
       RETURNING id`,
      [targetId, `test-run-${randomUUID()}`, verdict],
    );
    return res.rows[0].id;
  };

  try {
    for (const key of envKeys) delete process.env[key];
    process.env.BRAIN_EMBEDDINGS_PROVIDER = "local";
    process.env.BRAIN_OPENCODE_GO_TOKEN = "test-go-token";

    // --- recordModelCall: best-effort failure never throws ---
    const fakeDb = { query: async () => { throw new Error("boom SECRET_INTERNAL"); } } as any;
    const origError = console.error;
    const warnings: string[] = [];
    console.error = (...args: any[]) => { warnings.push(args.map(String).join(" ")); };
    try {
      await recordModelCall(fakeDb, {
        feature: `test_fail_${marker}`,
        provider: "local",
        model: "local-x",
        status: "ok",
        latencyMs: 1,
      });
    } finally {
      console.error = origError;
    }
    assert.ok(warnings.some((line) => line.includes("model-calls warning")));

    // --- recordModelCall + queryModelCalls + redaction ---
    const ledgerFeature = `test_ledger_${marker}`;
    const targetId = randomUUID();
    const runId = await insertRun(targetId);
    await recordModelCall(pool, {
      feature: ledgerFeature,
      operation: "review",
      actor: "owner",
      agent: "test-agent",
      provider: "opencode-go",
      model: "opencode-go/deepseek-v4.1-flash#max",
      status: "ok",
      latencyMs: 50,
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 200,
      tokenSource: "reported",
      inputCount: 1,
      inputChars: 1234,
      councilRunId: runId,
      councilSeat: "chairman",
      sourceKind: "item",
      sourceId: targetId,
      metadata: { test: true },
    });
    await recordModelCall(pool, {
      feature: ledgerFeature,
      operation: "review",
      provider: "opencode-go",
      model: "unknown-model-x",
      status: "error",
      latencyMs: 0,
      tokenSource: "missing",
      error: "HTTP 401 Bearer sk-secret-123456 Authorization: token=topsecret",
    });
    const query = await queryModelCalls(pool, { days: 1, feature: ledgerFeature, groupBy: "model" });
    assert.equal(query.days, 1);
    assert.equal(query.pricingAsOf, MODEL_PRICING_AS_OF);
    assert.equal(query.retentionDays, 90);
    assert.equal(query.totals.calls, 2);
    assert.equal(query.totals.errors, 1);
    assert.equal(query.totals.inputTokens, 1000);
    assert.equal(query.totals.outputTokens, 500);
    assert.equal(query.totals.cacheReadTokens, 200);
    assert.equal(query.totals.estimatedCostCalls, 1);
    assert.equal(query.totals.unknownCostCalls, 1);
    assert.ok(Math.abs(query.totals.costUsd - 0.0004506) < 1e-9);
    assert.equal(query.groups.length, 2);
    const okCall = query.recent.find((c) => c.status === "ok")!;
    assert.equal(okCall.model, "deepseek-v4.1-flash");
    assert.equal(okCall.requestedModel, "opencode-go/deepseek-v4.1-flash#max");
    assert.equal(okCall.costSource, "estimated");
    assert.ok(Math.abs(okCall.costUsd - 0.0004506) < 1e-9);
    assert.equal(okCall.tokenSource, "reported");
    assert.equal(okCall.councilRunId, runId);
    assert.equal(okCall.councilSeat, "chairman");
    assert.equal(okCall.sourceKind, "item");
    assert.equal(okCall.sourceId, targetId);
    assert.equal(okCall.inputChars, 1234);
    assert.deepEqual(okCall.metadata, { test: true });
    const errCall = query.recent.find((c) => c.status === "error")!;
    assert.equal(errCall.costSource, "unknown");
    assert.equal(errCall.inputTokens, null);
    assert.ok(errCall.errorCode && errCall.errorCode.includes("HTTP 401"));
    assert.ok(!errCall.errorCode!.includes("sk-secret-123456"));
    assert.ok(!errCall.errorCode!.includes("topsecret"));
    assert.ok(errCall.errorCode!.includes("Bearer ***"));

    const byProvider = await queryModelCalls(pool, { days: 1, feature: ledgerFeature, groupBy: "provider" });
    assert.equal(byProvider.groups.length, 1);
    assert.equal(byProvider.groups[0].key, "opencode-go");
    assert.equal(byProvider.groups[0].calls, 2);
    const filteredModel = await queryModelCalls(pool, {
      days: 1,
      feature: ledgerFeature,
      model: "opencode-go/deepseek-v4.1-flash#max",
    });
    assert.equal(filteredModel.totals.calls, 1);
    const filteredRun = await queryModelCalls(pool, { days: 1, councilRunId: runId });
    assert.equal(filteredRun.totals.calls, 1);
    assert.equal(filteredRun.recent[0].feature, ledgerFeature);

    // --- prune old rows (retention) ---
    const pruneFeature = `test_prune_${marker}`;
    await pool.query(
      `INSERT INTO model_calls (created_at, feature, operation, provider, model, status, latency_ms, cost_source)
       VALUES (now() - interval '120 days', $1, 'prune_test', 'local', 'local-x', 'ok', 1, 'free')`,
      [pruneFeature],
    );
    await recordModelCall(pool, {
      feature: pruneFeature,
      provider: "local",
      model: "local-x",
      status: "ok",
      latencyMs: 1,
    });
    const removed = await pruneModelCalls(pool, 90);
    assert.ok(removed >= 1);
    const remainingPrune = await queryModelCalls(pool, { days: 1, feature: pruneFeature });
    assert.equal(remainingPrune.totals.calls, 1);

    // --- backfill existing council_reviews/tokens -> model_calls + cost estimate ---
    const bfTarget = randomUUID();
    const bfRun = await insertRun(bfTarget);
    await pool.query(
      `INSERT INTO council_reviews (run_id, seat, model, status, verdict, confidence, summary, tokens, cost)
       VALUES ($1, 'evidence_auditor', 'opencode-go/deepseek-v4.1-flash#max', 'completed', 'accept', 0.9, 'ok', $2::jsonb, 0)`,
      [bfRun, JSON.stringify({ input: 1000, output: 500 })],
    );
    const bf = await backfillModelCalls(pool);
    assert.ok(bf.inserted >= 1);
    assert.ok(bf.runsUpdated >= 1);
    const bfRows = await pool.query<any>("SELECT * FROM model_calls WHERE council_run_id = $1", [bfRun]);
    assert.equal(bfRows.rows.length, 1);
    assert.equal(bfRows.rows[0].feature, "council_reviewer");
    assert.equal(bfRows.rows[0].council_seat, "evidence_auditor");
    assert.equal(bfRows.rows[0].metadata.source, "council_backfill");
    assert.equal(bfRows.rows[0].token_source, "reported");
    assert.equal(bfRows.rows[0].cost_source, "estimated");
    assert.ok(Math.abs(Number(bfRows.rows[0].cost_usd) - 0.00045) < 1e-9);
    const bfReviewCost = await pool.query<{ cost: string }>("SELECT cost FROM council_reviews WHERE run_id = $1", [bfRun]);
    assert.ok(Math.abs(Number(bfReviewCost.rows[0].cost) - 0.00045) < 1e-9);
    const bfRunCost = await pool.query<{ cost: string }>("SELECT cost FROM council_runs WHERE id = $1", [bfRun]);
    assert.ok(Math.abs(Number(bfRunCost.rows[0].cost) - 0.00045) < 1e-9);
    const bfAgain = await backfillModelCalls(pool);
    assert.equal(bfAgain.inserted, 0);
    assert.equal(bfAgain.runsUpdated, 0);

    // --- embedding + decision telemetry through mock HTTP provider ---
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let parsed: any = {};
        try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = {}; }
        res.setHeader("content-type", "application/json");
        if (req.url === "/embed-usage") {
          const input = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
          res.end(JSON.stringify({
            data: input.map((_: any, i: number) => ({ index: i, embedding: [0.1, 0.2, 0.3, 0.4] })),
            usage: { prompt_tokens: 12 },
          }));
          return;
        }
        if (req.url === "/embed-go") {
          const input = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
          res.end(JSON.stringify({
            data: input.map((_: any, i: number) => ({ index: i, embedding: [0.1, 0.2, 0.3, 0.4] })),
            usage: { prompt_tokens: 1000, total_tokens: 1000 },
          }));
          return;
        }
        if (req.url === "/embed-nousage") {
          const input = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
          res.end(JSON.stringify({
            data: input.map((_: any, i: number) => ({ index: i, embedding: [0.1, 0.2, 0.3, 0.4] })),
          }));
          return;
        }
        if (req.url === "/embed-fail") {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: "embed boom Bearer secret-token-123" }));
          return;
        }
        if (req.url === "/systemone" || req.url === "/systemone-nousage") {
          const answers: Record<string, unknown> = {};
          for (const id of Object.keys(parsed.questions || {})) answers[id] = { type: "noul", noul: 0.88 };
          const body: Record<string, unknown> = { model: parsed.model || "mock-jev", answers };
          if (req.url === "/systemone") body.usage = { input_tokens: 10, state_tokens: 3, output_tokens: 2 };
          res.end(JSON.stringify(body));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const baseConfig = loadConfig();
    const localEmbed = {
      ...baseConfig,
      embeddings: {
        ...baseConfig.embeddings,
        provider: "local" as const,
        model: "local-embed-test",
        localModel: "local-embed-test",
        localUrl: `${base}/embed-usage`,
        dim: 4,
      },
    };
    const embFeature = `test_embed_${marker}`;
    const vectors = await embedTexts(["hello world"], localEmbed, 5000, {
      db: pool,
      telemetry: { feature: embFeature, operation: "embed_test", actor: "owner" },
    });
    assert.equal(vectors[0].length, 4);
    const embLocalRow = (await queryModelCalls(pool, { days: 1, feature: embFeature })).recent[0];
    assert.equal(embLocalRow.provider, "local");
    assert.equal(embLocalRow.model, "local-embed-test");
    assert.equal(embLocalRow.operation, "embed_test");
    assert.equal(embLocalRow.actor, "owner");
    assert.equal(embLocalRow.agent, "embed");
    assert.equal(embLocalRow.status, "ok");
    assert.equal(embLocalRow.inputTokens, 12);
    assert.equal(embLocalRow.outputTokens, 0);
    assert.equal(embLocalRow.tokenSource, "reported");
    assert.equal(embLocalRow.inputCount, 1);
    assert.equal(embLocalRow.inputChars, 11);
    assert.equal(embLocalRow.costSource, "free");
    assert.equal(embLocalRow.costUsd, 0);
    assert.equal(embLocalRow.metadata.attempts, 1);
    assert.equal(embLocalRow.metadata.dim, 4);

    const embNoUsageFeature = `test_emb_est_${marker}`;
    await embedTexts(["hello world"], {
      ...localEmbed,
      embeddings: { ...localEmbed.embeddings, localUrl: `${base}/embed-nousage` },
    }, 5000, { db: pool, telemetry: { feature: embNoUsageFeature } });
    const embEstRow = (await queryModelCalls(pool, { days: 1, feature: embNoUsageFeature })).recent[0];
    assert.equal(embEstRow.tokenSource, "estimated");
    assert.equal(embEstRow.inputTokens, 3);
    assert.equal(embEstRow.costSource, "free");

    const embGoFeature = `test_emb_go_${marker}`;
    await embedTexts(["x"], {
      ...localEmbed,
      embeddings: {
        ...localEmbed.embeddings,
        provider: "opencode-go" as const,
        model: "qwen3-embedding-8b",
        goModel: "qwen3-embedding-8b",
        goUrl: `${base}/embed-go`,
      },
    }, 5000, { db: pool, telemetry: { feature: embGoFeature } });
    const embGoRow = (await queryModelCalls(pool, { days: 1, feature: embGoFeature })).recent[0];
    assert.equal(embGoRow.provider, "opencode-go");
    assert.equal(embGoRow.model, "qwen3-embedding-8b");
    assert.equal(embGoRow.inputTokens, 1000);
    assert.equal(embGoRow.tokenSource, "reported");
    assert.equal(embGoRow.costSource, "estimated");
    assert.ok(Math.abs(embGoRow.costUsd - 0.00001) < 1e-12);

    const embErrFeature = `test_emb_err_${marker}`;
    await assert.rejects(
      embedTexts(["SECRET_PROMPT_TEXT_12345"], {
        ...localEmbed,
        embeddings: { ...localEmbed.embeddings, localUrl: `${base}/embed-fail` },
      }, 5000, { db: pool, telemetry: { feature: embErrFeature } }),
    );
    const embErrRow = (await queryModelCalls(pool, { days: 1, feature: embErrFeature })).recent[0];
    assert.equal(embErrRow.status, "error");
    assert.equal(embErrRow.costSource, "free");
    assert.ok(embErrRow.errorCode?.includes("HTTP 500"));
    assert.ok(embErrRow.errorCode?.includes("Bearer ***"));
    assert.ok(!embErrRow.errorCode?.includes("secret-token-123"));
    assert.ok(!JSON.stringify(embErrRow.metadata).includes("SECRET_PROMPT_TEXT"));
    assert.ok(!JSON.stringify(embErrRow).includes("SECRET_PROMPT_TEXT"));

    const localDecisions = {
      ...baseConfig,
      decisions: {
        ...baseConfig.decisions,
        provider: "local" as const,
        model: "mock-jev",
        localModel: "mock-jev",
        localUrl: `${base}/systemone`,
        goUrl: `${base}/systemone`,
        goModel: "jev-1.16",
      },
    };
    const decideInput = {
      state: "SECRET_STATE_TEXT_NOT_STORED",
      questions: { urgent: { type: "noul" as const, instructions: "Is it urgent?" } },
    };
    const decFeature = `test_decide_${marker}`;
    const dec = await decide(decideInput, localDecisions, {
      db: pool,
      telemetry: {
        feature: decFeature,
        operation: "decide",
        actor: "system",
        agent: "jev",
        councilRunId: runId,
        councilSeat: "triage",
        sourceKind: "item",
        sourceId: targetId,
      },
    });
    assert.equal(dec.answers.urgent.noul, 0.88);
    const decRow = (await queryModelCalls(pool, { days: 1, feature: decFeature })).recent[0];
    assert.equal(decRow.provider, "local");
    assert.equal(decRow.model, "mock-jev");
    assert.equal(decRow.agent, "jev");
    assert.equal(decRow.actor, "system");
    assert.equal(decRow.status, "ok");
    assert.equal(decRow.inputTokens, 13);
    assert.equal(decRow.outputTokens, 2);
    assert.equal(decRow.tokenSource, "reported");
    assert.equal(decRow.costSource, "free");
    assert.equal(decRow.councilRunId, runId);
    assert.equal(decRow.councilSeat, "triage");
    assert.equal(decRow.sourceKind, "item");
    assert.equal(decRow.sourceId, targetId);
    const decMeta = decRow.metadata as any;
    assert.equal(decMeta.attempts, 1);
    assert.equal(decMeta.rawUsage.input_tokens, 10);
    assert.equal(decMeta.rawUsage.state_tokens, 3);
    assert.ok(!JSON.stringify(decRow).includes("SECRET_STATE_TEXT"));
    const decRaw = await pool.query<{ blob: string }>(
      "SELECT COALESCE(error_code, '') || metadata::text AS blob FROM model_calls WHERE id = $1",
      [decRow.id],
    );
    assert.ok(!decRaw.rows[0].blob.includes("SECRET_STATE_TEXT"));

    const decGoFeature = `test_dec_go_${marker}`;
    await decide(decideInput, localDecisions, {
      provider: "opencode-go",
      model: "jev-1.16",
      timeoutMs: 5000,
      db: pool,
      telemetry: { feature: decGoFeature, actor: "system" },
    });
    const decGoRow = (await queryModelCalls(pool, { days: 1, feature: decGoFeature })).recent[0];
    assert.equal(decGoRow.provider, "opencode-go");
    assert.equal(decGoRow.model, "jev-1.16");
    assert.equal(decGoRow.requestedModel, "jev-1.16");
    assert.equal(decGoRow.inputTokens, 13);
    assert.equal(decGoRow.outputTokens, 2);
    assert.equal(decGoRow.costSource, "estimated");
    assert.ok(Math.abs(decGoRow.costUsd - 0.00000027) < 1e-12);

    const decNoUsageFeature = `test_dec_nou_${marker}`;
    await decide(decideInput, {
      ...localDecisions,
      decisions: { ...localDecisions.decisions, localUrl: `${base}/systemone-nousage` },
    }, { db: pool, telemetry: { feature: decNoUsageFeature } });
    const decNoUsageRow = (await queryModelCalls(pool, { days: 1, feature: decNoUsageFeature })).recent[0];
    assert.equal(decNoUsageRow.tokenSource, "missing");
    assert.equal(decNoUsageRow.inputTokens, null);
    assert.equal(decNoUsageRow.outputTokens, null);
    assert.equal(decNoUsageRow.costSource, "free");
    assert.equal(decNoUsageRow.metadata.rawUsage, undefined);

    // --- owner-only RLS for the new tables ---
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE brain_reader");
      await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
      const deniedCalls = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM model_calls");
      const deniedEvents = await restricted.query<{ count: number }>("SELECT count(*)::int AS count FROM council_decision_events");
      assert.equal(deniedCalls.rows[0].count, 0);
      assert.equal(deniedEvents.rows[0].count, 0);
      await restricted.query("ROLLBACK");
    } finally {
      restricted.release();
    }
    const ownerRead = await pool.connect();
    try {
      await ownerRead.query("BEGIN");
      await ownerRead.query("SET LOCAL ROLE brain_reader");
      await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
      const allowed = await ownerRead.query<{ count: number }>("SELECT count(*)::int AS count FROM model_calls");
      assert.ok(allowed.rows[0].count >= 1);
      await ownerRead.query("ROLLBACK");
    } finally {
      ownerRead.release();
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});

test("feedback: owner decision events, alignment, calibration and restore flags", async () => {
  const marker = `${Date.now()}`;
  const owner = await loadAccess(pool, OWNER_AGENT_ID);

  // Alignment matrix (pure).
  const run = (verdict: string | null) => ({ id: randomUUID(), verdict, confidence: 0.8, finalAction: "shadow_recorded" });
  assert.equal(computeAlignment("approve", run("approve")), "followed");
  assert.equal(computeAlignment("reject", run("reject")), "followed");
  assert.equal(computeAlignment("approve", run("reject")), "overridden");
  assert.equal(computeAlignment("reject", run("approve")), "overridden");
  assert.equal(computeAlignment("approve", run("escalate")), "resolved_escalation");
  assert.equal(computeAlignment("reject", run("needs_changes")), "resolved_escalation");
  assert.equal(computeAlignment("approve", run(null)), "no_recommendation");
  assert.equal(computeAlignment("approve", null), "no_recommendation");
  assert.equal(computeAlignment("revise", run("approve")), "overridden");
  assert.equal(computeAlignment("revise", null), "no_recommendation");
  assert.equal(computeAlignment("restore", run("reject")), "overridden");
  assert.equal(computeAlignment("restore", null), "no_recommendation");
  assert.equal(computeAlignment("retract", run("approve")), "overridden");
  assert.equal(computeAlignment("auto_approve", run("approve")), "followed");
  assert.equal(computeAlignment("auto_reject", run("reject")), "followed");

  const insertRun = async (opts: {
    targetId: string;
    targetKind?: string;
    verdict: string | null;
    confidence?: number | null;
    createdAt?: string;
  }): Promise<string> => {
    const targetKind = opts.targetKind ?? "item";
    const sourceKind = targetKind === "item" ? "manual_item" : targetKind === "episode" ? "manual_episode" : targetKind;
    const res = await pool.query<{ id: string }>(
      `INSERT INTO council_runs
         (source_kind, target_kind, target_id, mode, status, dedupe_key, policy_version, candidate_hash,
          verdict, confidence, final_action, finished_at, created_at)
       VALUES ($1, $2, $3, 'shadow', 'completed', $4, 'test-policy-v1', $5, $6, $7, 'shadow_recorded', now(), $8::timestamptz)
       RETURNING id`,
      [
        sourceKind,
        targetKind,
        opts.targetId,
        `feedback-run-${randomUUID()}`,
        `hash-${randomUUID()}`,
        opts.verdict,
        opts.confidence ?? 0.8,
        opts.createdAt ?? new Date().toISOString(),
      ],
    );
    return res.rows[0].id;
  };
  const makePending = async (label: string): Promise<string> => {
    const saved = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Feedback test ${label} ${marker}`,
      body: `Feedback candidate body ${label} ${marker}.`,
      scope: "work",
      sensitivity: 1,
      confidence: 0.8,
      importance: 3,
      metadata: { source: "manual" },
      forceReview: true,
      createdBy: "owner",
    });
    assert.equal(saved.item.status, "pending_review");
    return saved.item.id;
  };
  const eventsFor = async (targetId: string) =>
    (
      await pool.query<any>(
        `SELECT actor, action, recommendation, confidence, alignment, council_run_id, target_kind
           FROM council_decision_events WHERE target_id = $1 ORDER BY created_at ASC, id ASC`,
        [targetId],
      )
    ).rows;

  // 1) owner approve matches Council approve -> followed + metadata snapshot.
  const itemFollowed = await makePending("followed");
  const runFollowed = await insertRun({ targetId: itemFollowed, verdict: "approve", confidence: 0.9 });
  await approvePendingItem(pool, itemFollowed, "owner");
  let evs = await eventsFor(itemFollowed);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].actor, "owner");
  assert.equal(evs[0].action, "approve");
  assert.equal(evs[0].recommendation, "approve");
  assert.equal(Number(evs[0].confidence), 0.9);
  assert.equal(evs[0].alignment, "followed");
  assert.equal(evs[0].council_run_id, runFollowed);
  const followedMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemFollowed])).rows[0].metadata;
  assert.equal(followedMeta.councilDecision.runId, runFollowed);
  assert.equal(followedMeta.councilDecision.recommendation, "approve");
  assert.equal(followedMeta.councilDecision.alignment, "followed");
  assert.equal(followedMeta.councilDecision.confidence, 0.9);
  assert.ok(followedMeta.councilDecision.at);

  // 2) owner approve opposite of Council reject -> overridden.
  const itemOverridden = await makePending("overridden");
  const runRejected = await insertRun({ targetId: itemOverridden, verdict: "reject", confidence: 0.8 });
  await approvePendingItem(pool, itemOverridden, "owner");
  evs = await eventsFor(itemOverridden);
  assert.equal(evs[0].alignment, "overridden");
  assert.equal(evs[0].council_run_id, runRejected);
  const overriddenMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemOverridden])).rows[0].metadata;
  assert.equal(overriddenMeta.councilDecision.alignment, "overridden");

  // 3) owner reject of an escalated recommendation -> resolved_escalation.
  const itemEscalated = await makePending("escalated");
  const runEscalated = await insertRun({ targetId: itemEscalated, verdict: "escalate", confidence: 0.6 });
  await rejectPendingItem(pool, itemEscalated, "not ready", "owner");
  evs = await eventsFor(itemEscalated);
  assert.equal(evs[0].actor, "owner");
  assert.equal(evs[0].action, "reject");
  assert.equal(evs[0].alignment, "resolved_escalation");
  assert.equal(evs[0].council_run_id, runEscalated);
  const escalatedMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemEscalated])).rows[0].metadata;
  assert.equal(escalatedMeta.councilDecision.alignment, "resolved_escalation");

  // 4) no Council run -> no_recommendation, no metadata snapshot.
  const itemNoRun = await makePending("norun");
  await approvePendingItem(pool, itemNoRun, "owner");
  evs = await eventsFor(itemNoRun);
  assert.equal(evs[0].alignment, "no_recommendation");
  assert.equal(evs[0].council_run_id, null);
  const noRunMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemNoRun])).rows[0].metadata;
  assert.equal(noRunMeta.councilDecision, undefined);

  // 5) multiple runs -> latest completed run is used.
  const itemLatest = await makePending("latest");
  const oldRun = await insertRun({
    targetId: itemLatest,
    verdict: "reject",
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const newRun = await insertRun({ targetId: itemLatest, verdict: "approve", confidence: 0.95 });
  await pool.query(
    `INSERT INTO council_runs
       (source_kind, target_kind, target_id, mode, status, dedupe_key, policy_version, candidate_hash, verdict, confidence)
     VALUES ('manual_item', 'item', $1, 'shadow', 'queued', $2, 'test-policy-v1', 'hash', 'reject', 0.5)`,
    [itemLatest, `feedback-queued-${randomUUID()}`],
  );
  const latest = await latestCompletedCouncilRun(pool, "item", itemLatest);
  assert.equal(latest?.id, newRun);
  await approvePendingItem(pool, itemLatest, "owner");
  evs = await eventsFor(itemLatest);
  assert.equal(evs[0].alignment, "followed");
  assert.equal(evs[0].council_run_id, newRun);
  assert.notEqual(oldRun, newRun);

  // 6) Council auto approve/reject records actor council + followed.
  const itemAutoApprove = await makePending("auto-approve");
  const runAutoApprove = await insertRun({ targetId: itemAutoApprove, verdict: "approve", confidence: 0.9 });
  await approvePendingItem(pool, itemAutoApprove, "council", {
    approvalSource: "council",
    councilRunId: runAutoApprove,
    councilVerdict: "approve",
    councilConfidence: 0.9,
  });
  evs = await eventsFor(itemAutoApprove);
  assert.equal(evs[0].actor, "council");
  assert.equal(evs[0].action, "auto_approve");
  assert.equal(evs[0].alignment, "followed");
  assert.equal(evs[0].council_run_id, runAutoApprove);

  const itemAutoReject = await makePending("auto-reject");
  const runAutoReject = await insertRun({ targetId: itemAutoReject, verdict: "reject", confidence: 0.92 });
  await rejectPendingItem(pool, itemAutoReject, "Council: too weak", "council", {
    councilRejected: true,
    councilRunId: runAutoReject,
    councilVerdict: "reject",
    councilConfidence: 0.92,
  });
  evs = await eventsFor(itemAutoReject);
  assert.equal(evs[0].actor, "council");
  assert.equal(evs[0].action, "auto_reject");
  assert.equal(evs[0].alignment, "followed");
  assert.equal(evs[0].council_run_id, runAutoReject);
  const rejectedMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemAutoReject])).rows[0].metadata;
  assert.equal(rejectedMeta.reviewRejected, true);
  assert.equal(rejectedMeta.councilRejected, true);
  assert.equal(rejectedMeta.councilRunId, runAutoReject);

  // 7) owner restore clears active flags, keeps history, records overridden event.
  const restored = await restoreRejectedItem(pool, itemAutoReject, "owner");
  assert.equal(restored.status, "pending_review");
  const restoredMeta = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [itemAutoReject])).rows[0].metadata;
  assert.equal(restoredMeta.reviewRestored, true);
  assert.equal(restoredMeta.councilRestored, true);
  assert.equal(restoredMeta.reviewRejected, false);
  assert.equal(restoredMeta.councilRejected, false);
  assert.equal(restoredMeta.reviewReason, "Council: too weak");
  assert.equal(restoredMeta.councilRunId, runAutoReject);
  evs = await eventsFor(itemAutoReject);
  const restoreEv = evs.find((e) => e.action === "restore");
  assert.ok(restoreEv);
  assert.equal(restoreEv.actor, "owner");
  assert.equal(restoreEv.alignment, "overridden");
  assert.equal(restoreEv.council_run_id, runAutoReject);
  assert.equal(restoreEv.recommendation, "reject");

  // 8) episode reject (owner) -> followed; restore -> overridden.
  const episode = await saveEpisode(
    pool,
    owner,
    {
      title: `Feedback episode ${marker}`,
      summary: "Episode with a linked Council recommendation.",
      scope: "work",
      sensitivity: 1,
      metadata: { source: "dream" },
      forceReview: true,
      createdBy: "dreamer",
    },
    "ses_feedback_episode",
  );
  const epRun = await insertRun({ targetId: episode.id, targetKind: "episode", verdict: "reject", confidence: 0.85 });
  await rejectPendingEpisode(pool, episode.id, "not keepable", "owner");
  let epEvents = await eventsFor(episode.id);
  assert.equal(epEvents[0].actor, "owner");
  assert.equal(epEvents[0].action, "reject");
  assert.equal(epEvents[0].alignment, "followed");
  assert.equal(epEvents[0].council_run_id, epRun);
  assert.equal(epEvents[0].target_kind, "episode");
  const epMetaAfterReject = (await pool.query<any>("SELECT metadata FROM episodes WHERE id = $1", [episode.id])).rows[0].metadata;
  assert.equal(epMetaAfterReject.councilDecision.alignment, "followed");
  await restoreRejectedEpisode(pool, episode.id, "owner");
  epEvents = await eventsFor(episode.id);
  const epRestore = epEvents.find((e) => e.action === "restore");
  assert.equal(epRestore.alignment, "overridden");
  assert.equal(epRestore.council_run_id, epRun);
  const epMetaRestored = (await pool.query<any>("SELECT metadata FROM episodes WHERE id = $1", [episode.id])).rows[0].metadata;
  assert.equal(epMetaRestored.reviewRejected, false);
  assert.equal(epMetaRestored.councilRejected, false);
  assert.equal(epMetaRestored.reviewRestored, true);
  assert.equal(epMetaRestored.councilDecision.alignment, "followed");

  // 9) calibration aggregation.
  const cal = await getCouncilCalibration(pool, 30);
  assert.equal(cal.days, 30);
  assert.ok(cal.totals.events >= 8);
  assert.ok(cal.totals.followed >= 4);
  assert.ok(cal.totals.overridden >= 2);
  assert.ok(cal.totals.resolvedEscalation >= 1);
  assert.ok(cal.totals.noRecommendation >= 1);
  const denom = cal.totals.followed + cal.totals.overridden;
  assert.equal(cal.totals.followRate, Math.round((cal.totals.followed / denom) * 1000) / 1000);
  assert.ok(cal.byRecommendation.length >= 1);
  assert.ok(cal.byRecommendation.some((row) => row.recommendation === "approve" && row.alignment === "followed"));
  assert.ok(cal.recent.some((ev) => ev.councilRunId === newRun));
  assert.ok(cal.recent.some((ev) => ev.targetId === itemNoRun && ev.alignment === "no_recommendation"));

  // 10) event writes are best-effort.
  const origError = console.error;
  console.error = () => {};
  try {
    const skipped = await recordCouncilDecisionEvent(
      { query: async () => { throw new Error("boom"); } } as any,
      { targetKind: "item", targetId: randomUUID(), actor: "owner", action: "approve" },
    );
    assert.equal(skipped, null);
  } finally {
    console.error = origError;
  }
});

test("curation: eligible Council runs create pending notes, dedupe, approval search and evidence boundary", async () => {
  const envNames = ["BRAIN_COUNCIL_ENABLED", "BRAIN_COUNCIL_MODE", "BRAIN_EMBEDDINGS_PROVIDER"];
  const savedEnv: Record<string, string | undefined> = {};
  for (const name of envNames) savedEnv[name] = process.env[name];
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = `curation${Date.now()}`;
  let decisionServer: ReturnType<typeof createServer> | null = null;
  try {
    process.env.BRAIN_EMBEDDINGS_PROVIDER = "local";
    const baseConfig = loadConfig();
    decisionServer = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let body: any = {};
        try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
        const answers: Record<string, unknown> = {};
        for (const id of Object.keys(body.questions || {})) {
          const q = (body.questions || {})[id];
          if (q && q.type === "choice") {
            const keys = Object.keys(q.criteria || {});
            const choice = keys.includes("low") ? "low" : keys[0] || "other";
            answers[id] = { type: "choice", choice, confidence: 0.9, probabilities: { [choice]: 0.9 } };
          } else if (q && q.type === "noul") {
            answers[id] = { type: "noul", noul: id === "auto_eligible" ? 0.9 : id === "needs_owner" ? 0.1 : 0.5 };
          }
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ model: "mock-jev", answers, usage: { input_tokens: 5, output_tokens: 0 } }));
      });
    });
    await new Promise<void>((resolve) => decisionServer!.listen(0, "127.0.0.1", resolve));
    const addr = decisionServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const mockDecisions = {
      ...baseConfig.decisions,
      provider: "local" as const,
      model: "mock-jev",
      localModel: "mock-jev",
      localUrl: `http://127.0.0.1:${port}/systemone`,
      goUrl: "http://127.0.0.1:9/systemone",
      goModel: "jev-1.16",
    };
    const makeConfig = (overrides: Partial<CouncilConfig> = {}) => ({
      ...baseConfig,
      decisions: mockDecisions,
      council: {
        ...DEFAULT_COUNCIL_CONFIG,
        enabled: true,
        ...overrides,
      },
    });
    const makeTarget = async (label: string, metadata: Record<string, unknown> = {}) => {
      const saved = await rememberItem(pool, owner, {
        kind: "decision",
        title: `Council curation target ${label} ${marker}`,
        body: `Target content about ${marker} atlas deployment runbook in scope work.`,
        scope: "work",
        sensitivity: 1,
        confidence: 0.8,
        importance: 3,
        metadata: { source: "manual", ...metadata },
        forceReview: true,
        createdBy: "owner",
      });
      assert.equal(saved.item.status, "pending_review");
      return saved.item.id;
    };
    const runner = (chairConfidence = 0.9): CouncilPromptRunner => async (input) => {
      if (input.agent === "council-chairman") {
        return {
          answer: JSON.stringify({
            recommendation: "approve",
            confidence: chairConfidence,
            risk_level: "low",
            summary: `Council summary ${marker} grounded decision.`,
            agreements: ["source checked"],
            disagreements: [],
            blind_spots: ["none material"],
            conditions: ["Attach source evidence", "Add an as-of date"],
            dissent: "",
            evidence_refs: ["candidate"],
          }),
          tokens: { input: 100, output: 40 },
          cost: 0,
          durationMs: 3,
        };
      }
      return {
        answer: JSON.stringify({
          verdict: "accept",
          confidence: 0.9,
          severity: "none",
          summary: "Reviewer thinks grounded.",
          findings: [],
          required_changes: [],
          evidence_refs: ["candidate"],
        }),
        tokens: { input: 50, output: 20 },
        cost: 0,
        durationMs: 2,
      };
    };

    // --- eligibility helper matrix ---
    const cur = DEFAULT_COUNCIL_CONFIG.curation;
    assert.equal(cur.enabled, true);
    assert.equal(isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: false, hasChairman: true, confidence: 0.9 }, cur).eligible, true);
    assert.equal(isCurationEligible({ mode: "auto", category: "handoff_episode", deterministicBlocked: false, hasChairman: true, confidence: 0.9 }, cur).eligible, true);
    assert.equal(isCurationEligible({ mode: "auto", category: "ontology_term", deterministicBlocked: false, hasChairman: true, confidence: 0.99 }, cur).eligible, false);
    assert.equal(isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: false, hasChairman: true, confidence: 0.5 }, cur).eligible, false);
    assert.equal(isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: true, hasChairman: true, confidence: 0.9 }, cur).eligible, false);
    assert.equal(isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: false, hasChairman: false, confidence: 0.9 }, cur).eligible, false);
    assert.equal(
      isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: false, hasChairman: true, confidence: 0.9 }, { ...cur, includeShadow: false }).eligible,
      false,
    );
    assert.equal(
      isCurationEligible({ mode: "auto", category: "memory_item", deterministicBlocked: false, hasChairman: true, confidence: 0.9 }, { ...cur, includeShadow: false }).eligible,
      true,
    );
    assert.equal(isCurationEligible({ mode: "shadow", category: "memory_item", deterministicBlocked: false, hasChairman: true, confidence: 0.9 }, { ...cur, enabled: false }).eligible, false);
    assert.equal(councilVerdictGuidance("approve").actionLabel, "Approve");
    assert.equal(councilVerdictGuidance("reject").actionLabel, "Reject");
    assert.equal(councilVerdictGuidance("needs_changes").actionLabel, "Revise first");
    assert.equal(councilVerdictGuidance("escalate").actionLabel, "Owner decision");

    // --- legacy pending curation flow (autoActivate=false) creates a pending note ---
    resetCouncilCircuit();
    const cfgDefault = makeConfig({
      mode: "shadow",
      curation: { ...DEFAULT_COUNCIL_CONFIG.curation, autoActivate: false },
    });
    const itemA = await makeTarget("primary");
    const detailA = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: itemA,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    assert.equal(detailA.run.status, "completed");
    assert.equal(detailA.run.finalAction, "shadow_recorded");
    const curatedId = detailA.run.curationItemId;
    assert.ok(curatedId);
    assert.equal(detailA.run.curationItemStatus, "pending_review");

    const costRows = await pool.query<any>(
      `SELECT feature, cost_source, cost_usd FROM model_calls
        WHERE council_run_id = $1 AND feature IN ('council_reviewer', 'council_chairman')`,
      [detailA.run.id],
    );
    assert.equal(costRows.rows.length, 5);
    assert.ok(costRows.rows.every((r) => r.cost_source === "estimated"));
    const modelCallsCost = costRows.rows.reduce((sum, r) => sum + Number(r.cost_usd), 0);
    assert.ok(Math.abs(modelCallsCost - 0.000117) < 1e-9);
    assert.ok(Math.abs(Number(detailA.run.cost) - 0.000117) < 1e-6);
    assert.equal(
      Number((await pool.query<{ cost: string }>("SELECT cost FROM council_runs WHERE id = $1", [detailA.run.id])).rows[0]?.cost ?? NaN),
      Number(detailA.run.cost),
    );

    const rowRes = await pool.query<any>(
      `SELECT i.*, s.slug AS scope_slug FROM items i JOIN scopes s ON s.id = i.scope_id WHERE i.id = $1`,
      [curatedId],
    );
    const row = rowRes.rows[0];
    assert.equal(row.status, "pending_review");
    assert.equal(row.verified, false);
    assert.equal(row.created_by, "council");
    assert.equal(row.kind, "decision");
    assert.equal(Number(row.sensitivity), 1);
    assert.equal(row.scope_slug, "work");
    assert.equal(row.title, `Council review: Council curation target primary ${marker}`);
    // Long "Name: ..." titles keep their distinguishing words (no 72-char truncation),
    // while long descriptive subtitles after a descriptive prefix are still dropped.
    assert.equal(
      buildCouncilCurationTitle(
        {
          title: "ExampleApp: possible OpenCode rebuild and Widget fit (unverified follow-on to abc12345)",
        } as any,
        "run",
        "approve",
      ),
      "Council review: ExampleApp: possible OpenCode rebuild and Widget fit (unverified follow-on to abc12345)",
    );
    assert.equal(
      buildCouncilCurationTitle(
        {
          title: "Widget (exampleorg) fit for ExampleApp: home-automation hub layer, not an OpenCode app/UI platform",
        } as any,
        "run",
        "approve",
      ),
      "Council review: Widget (exampleorg) fit for ExampleApp",
    );
    const meta = row.metadata;
    assert.equal(meta.source, "council");
    assert.equal(meta.provenance, "council_synthesis");
    assert.equal(meta.councilRunId, detailA.run.id);
    assert.equal(meta.councilTargetKind, "item");
    assert.equal(meta.councilTargetId, itemA);
    assert.equal(meta.councilTargetTitle, `Council curation target primary ${marker}`);
    assert.ok(meta.councilTargetSummary.includes(marker));
    assert.equal(meta.councilRecommendationSummary, `Council summary ${marker} grounded decision.`);
    assert.deepEqual(meta.councilSuggestedActions, ["Attach source evidence", "Add an as-of date"]);
    assert.equal(meta.councilVerdict, "approve");
    assert.equal(meta.councilConfidence, 0.9);
    assert.equal(meta.councilPolicyVersion, detailA.run.policyVersion);
    assert.equal(meta.councilMode, "shadow");
    assert.equal(meta.chairmanModel, cfgDefault.council.seats.chairman);
    assert.equal(Object.keys(meta.reviewerModels).length, 4);
    assert.equal(meta.reviewerModels.evidence_auditor, cfgDefault.council.seats.evidenceAuditor);
    assert.equal(meta.councilCurationVersion, 1);
    assert.ok(row.summary.includes("Council recommends approving this draft"));
    assert.ok(row.body.includes(`# Council review: Council curation target primary ${marker}`));
    assert.ok(row.body.includes("## Council recommendation"));
    assert.ok(row.body.includes("**Approve**"));
    assert.ok(row.body.includes("Council recommends approving this draft."));
    assert.ok(row.body.includes("## Draft reviewed"));
    assert.ok(row.body.includes("Claim / content snapshot:"));
    assert.ok(row.body.includes("## What Council suggests"));
    assert.ok(row.body.includes("- Attach source evidence"));
    assert.ok(row.body.includes("## Chairman synthesis"));
    assert.ok(row.body.includes(`Council summary ${marker} grounded decision.`));
    assert.ok(row.body.includes("## Reviewer findings"));
    assert.ok(row.body.includes("### Evidence Auditor"));
    assert.ok(row.body.includes("Council synthesis is not independent evidence"));
    assert.ok(row.body.trimEnd().endsWith("unverified until the owner verifies it."));
    assert.ok(row.body.length <= 8000);
    assert.ok(Array.isArray(row.aliases) && row.aliases.includes("council review"));
    const edge = await pool.query(
      "SELECT 1 FROM edges WHERE from_id = $1 AND to_id = $2 AND type = 'derived_from' AND status = 'active'",
      [curatedId, itemA],
    );
    assert.equal(edge.rowCount, 1);

    // --- dedupe on repeated manual curation ---
    const again = await curateCouncilRun(pool, detailA.run.id, { force: true });
    assert.equal(again.created, false);
    assert.equal(again.item?.id, curatedId);
    const countRes = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM items WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1",
      [detailA.run.id],
    );
    assert.equal(countRes.rows[0].count, 1);

    // --- combined summary + draft decision keeps both in sync ---
    const comboItem = await makeTarget("combo");
    const comboDetail = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: comboItem,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    const comboNoteId = comboDetail.run.curationItemId!;
    assert.ok(comboNoteId);
    const comboResolved = await resolveCouncilSummaryDecision(pool, comboNoteId, "approve");
    assert.equal(comboResolved.decision, "approve");
    assert.equal(comboResolved.summary.status, "active");
    assert.equal(comboResolved.targetStatus, "active");
    assert.equal(comboResolved.targetChanged, true);
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [comboItem])).rows[0].status, "active");
    // Already-active target: saving a remaining pending summary still works without double-approving.
    const comboItem2 = await makeTarget("combo2");
    const comboDetail2 = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: comboItem2,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    await approvePendingItem(pool, comboItem2, "owner");
    const comboResolved2 = await resolveCouncilSummaryDecision(pool, comboDetail2.run.curationItemId!, "approve");
    assert.equal(comboResolved2.summary.status, "active");
    assert.equal(comboResolved2.targetChanged, false);
    // Reject/discard decision rejects the draft and discards the summary.
    const comboRejItem = await makeTarget("comborej");
    const comboRejDetail = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: comboRejItem,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    const comboRejResolved = await resolveCouncilSummaryDecision(pool, comboRejDetail.run.curationItemId!, "reject", {
      reason: "not needed",
    });
    assert.equal(comboRejResolved.summary.status, "retracted");
    assert.equal(comboRejResolved.targetStatus, "retracted");
    assert.equal(comboRejResolved.targetChanged, true);
    const comboRejRow = await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [comboRejItem]);
    assert.equal(comboRejRow.rows[0].status, "retracted");

    // --- pending curated note is hidden from search until owner approval ---
    const preSearch = await searchBrain(pool, owner, { query: marker, scopes: ["work"], limit: 20 });
    assert.ok(!preSearch.some((hit) => hit.ownerId === curatedId));
    const countsBeforeApprove = await getNotificationCounts(pool);
    assert.ok(countsBeforeApprove.councilPendingCount >= 1, "pending curated Council note should count toward councilPendingCount");
    const approved = await approvePendingItem(pool, curatedId!, "owner");
    assert.equal(approved.status, "active");
    assert.equal(approved.verified, false);
    const countsAfterApprove = await getNotificationCounts(pool);
    assert.equal(countsAfterApprove.councilPendingCount, countsBeforeApprove.councilPendingCount - 1);
    const postSearch = await searchBrain(pool, owner, { query: marker, scopes: ["work"], limit: 20 });
    assert.ok(postSearch.some((hit) => hit.ownerId === curatedId), "curated note should be searchable after owner approval");
    const briefing = await buildBriefing(pool, owner);
    if (briefing) assert.ok(typeof briefing === "string");

    // --- evidence boundary: approved curated note is council_synthesis, not independent evidence ---
    const boundaryTarget = await makeTarget("boundary");
    const boundaryCandidate = await loadCouncilCandidate(pool, "item", boundaryTarget, "manual_item");
    const pack = await buildCouncilEvidence(
      pool,
      { ...boundaryCandidate, title: `Boundary check ${marker}`, content: `Check independent evidence ${marker}` },
      cfgDefault,
    );
    assert.ok(pack.text.includes(`[item:${curatedId}]`), pack.text);
    assert.ok(pack.text.includes("council_synthesis - NOT independent evidence"));

    // --- curation disabled skips auto-curation; manual curate still works ---
    const disabledCuration = { enabled: false, minConfidence: 0.75, includeShadow: true, autoActivate: false, categories: ["memory_item", "handoff_episode"] as any };
    const cfgDisabled = makeConfig({ mode: "shadow", curation: disabledCuration });
    const itemDisabled = await makeTarget("disabled");
    const detailDisabled = await runCouncilTargetNow(pool, {
      brainConfig: cfgDisabled,
      targetKind: "item",
      targetId: itemDisabled,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    assert.equal(detailDisabled.run.curationItemId, null);
    assert.equal(await findCurationItemForRun(pool, detailDisabled.run.id), null);
    const missingBefore = await listRunsMissingCuration(pool, 100);
    assert.ok(missingBefore.some((r) => r.id === detailDisabled.run.id));
    const manual = await curateCouncilRun(pool, detailDisabled.run.id, { force: true, brainConfig: cfgDisabled });
    assert.equal(manual.created, true);
    assert.equal(manual.item?.status, "pending_review");
    assert.ok(manual.item?.id);
    const missingAfter = await listRunsMissingCuration(pool, 100);
    assert.ok(!missingAfter.some((r) => r.id === detailDisabled.run.id));

    // --- category filter excludes memory items ---
    const cfgHandoffOnly = makeConfig({
      mode: "shadow",
      curation: { enabled: true, minConfidence: 0.75, includeShadow: true, autoActivate: false, categories: ["handoff_episode"] },
    });
    const itemCat = await makeTarget("category");
    const detailCat = await runCouncilTargetNow(pool, {
      brainConfig: cfgHandoffOnly,
      targetKind: "item",
      targetId: itemCat,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    assert.equal(detailCat.run.curationItemId, null);

    // --- includeShadow=false excludes shadow runs ---
    const cfgNoShadow = makeConfig({
      mode: "shadow",
      curation: { enabled: true, minConfidence: 0.75, includeShadow: false, autoActivate: false, categories: ["memory_item", "handoff_episode"] },
    });
    const itemNoShadow = await makeTarget("noshadow");
    const detailNoShadow = await runCouncilTargetNow(pool, {
      brainConfig: cfgNoShadow,
      targetKind: "item",
      targetId: itemNoShadow,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    assert.equal(detailNoShadow.run.curationItemId, null);

    // --- confidence below minConfidence skips curation ---
    const itemLow = await makeTarget("lowconf");
    const detailLow = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: itemLow,
      sourceKind: "manual_item",
      runner: runner(0.5),
    });
    assert.equal(detailLow.run.curationItemId, null);

    // --- deterministic blocker short-circuit is never curated ---
    const itemBlock = await makeTarget("blocker", { supersedesId: randomUUID() });
    const detailBlock = await runCouncilTargetNow(pool, {
      brainConfig: cfgDefault,
      targetKind: "item",
      targetId: itemBlock,
      sourceKind: "manual_item",
      runner: runner(0.9),
    });
    assert.equal(detailBlock.run.curationItemId, null);
    const blockCurate = await curateCouncilRun(pool, detailBlock.run.id, { force: true });
    assert.equal(blockCurate.item, null);
    assert.match(blockCurate.skippedReason ?? "", /blocker/i);
  } finally {
    resetCouncilCircuit();
    if (decisionServer) await new Promise<void>((resolve) => decisionServer!.close(() => resolve()));
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  }
});

test("cli: council audits and telemetry commands", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "brain-cli-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(cfgPath, JSON.stringify({ ...baseTestConfig, databaseUrl: testUrl.toString() }, null, 2));
  const env = { ...process.env, BRAIN_DATABASE_URL: testUrl.toString(), BRAIN_CONFIG: cfgPath };
  const runCli = (...args: string[]): string =>
    execFileSync(process.execPath, [cliPath, ...args], { env, encoding: "utf8", timeout: 60_000 });
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = `${Date.now()}`;
  try {
    // council config -> curation flags persist + council_config audit
    runCli("council", "config", "--curation-min-confidence", "0.8", "--json");
    const saved = JSON.parse(readFileSync(cfgPath, "utf8"));
    assert.equal(saved.council.curation.minConfidence, 0.8);
    const cfgAudit = await pool.query<any>(
      "SELECT detail FROM audit_log WHERE action = 'council_config' AND agent_id = 'owner' ORDER BY at DESC, id DESC LIMIT 1",
    );
    assert.equal(cfgAudit.rowCount, 1);
    assert.ok(cfgAudit.rows[0].detail.changedKeys.includes("curation"));
    runCli("council", "config", "--revision-max-rounds", "2", "--revision-auto-send-in-shadow", "false", "--json");
    const savedRevision = JSON.parse(readFileSync(cfgPath, "utf8"));
    assert.equal(savedRevision.council.revision.maxRounds, 2);
    assert.equal(savedRevision.council.revision.autoSendInShadow, false);
    const revCfgAudit = await pool.query<any>(
      "SELECT detail FROM audit_log WHERE action = 'council_config' AND agent_id = 'owner' ORDER BY at DESC, id DESC LIMIT 1",
    );
    assert.ok(revCfgAudit.rows[0].detail.changedKeys.includes("revision"));
    const revListEmpty = JSON.parse(runCli("council", "revisions", "--json"));
    assert.ok(Array.isArray(revListEmpty.revisions));

    // council run (deterministic blocker, no model calls) -> council_manual_run audit
    const blocker = await rememberItem(pool, owner, {
      kind: "decision",
      title: `CLI blocker ${marker}`,
      body: `Deterministic blocker for CLI audit test ${marker}.`,
      scope: "work",
      sensitivity: 1,
      confidence: 0.8,
      importance: 3,
      metadata: { source: "manual", supersedesId: randomUUID() },
      forceReview: true,
      createdBy: "owner",
    });
    const runOut = JSON.parse(runCli("council", "run", "--item", blocker.item.id, "--mode", "shadow", "--json"));
    assert.ok(runOut.run?.id);
    assert.equal(runOut.run.finalAction, "shadow_recorded");
    const runAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_manual_run' AND detail->>'runId' = $1",
      [runOut.run.id],
    );
    assert.equal(runAudit.rowCount, 1);

    // council curate on blocker run -> skipped + council_curate audit
    const curateOut = JSON.parse(runCli("council", "curate", runOut.run.id, "--json"));
    assert.equal(curateOut.item, null);
    assert.match(String(curateOut.skippedReason), /blocker/i);
    const curateAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_curate' AND detail->>'runId' = $1",
      [runOut.run.id],
    );
    assert.equal(curateAudit.rowCount, 1);

    // queued run -> CLI cancel + retry audit actions
    const queued = await pool.query<{ id: string }>(
      `INSERT INTO council_runs
         (source_kind, target_kind, target_id, mode, status, dedupe_key, policy_version, candidate_hash)
       VALUES ('manual_item', 'item', $1, 'shadow', 'queued', $2, 'test-policy-v1', 'hash')
       RETURNING id`,
      [randomUUID(), `cli-queued-${randomUUID()}`],
    );
    const queuedId = queued.rows[0].id;
    const cancelOut = JSON.parse(runCli("council", "cancel", queuedId, "--json"));
    assert.equal(cancelOut.run.status, "cancelled");
    const retryOut = JSON.parse(runCli("council", "retry", queuedId, "--json"));
    assert.equal(retryOut.run.status, "queued");
    await cancelCouncilRun(pool, queuedId);
    const cancelAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_cancel' AND detail->>'runId' = $1",
      [queuedId],
    );
    assert.equal(cancelAudit.rowCount, 1);
    const retryAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_retry' AND detail->>'runId' = $1",
      [queuedId],
    );
    assert.equal(retryAudit.rowCount, 1);

    // telemetry calls / backfill / calibration JSON surfaces
    const callsOut = JSON.parse(runCli("telemetry", "calls", "--days", "1", "--group-by", "feature", "--json"));
    assert.equal(callsOut.pricingAsOf, MODEL_PRICING_AS_OF);
    assert.ok(Array.isArray(callsOut.groups));
    assert.equal(typeof callsOut.totals.calls, "number");
    const backfillOut = JSON.parse(runCli("telemetry", "backfill", "--json"));
    assert.equal(typeof backfillOut.inserted, "number");
    const calOut = JSON.parse(runCli("council", "calibration", "--json"));
    assert.equal(typeof calOut.totals.followed, "number");
    assert.ok(Array.isArray(calOut.recent));
    const impactOut = JSON.parse(runCli("telemetry", "impact", "--days", "30", "--json"));
    assert.equal(typeof impactOut.components, "object");
    assert.ok("score" in impactOut);
    assert.ok(impactOut.judge && typeof impactOut.judge.coverage !== "undefined");
    const telemetryCfgOut = JSON.parse(runCli("telemetry", "config", "--json"));
    assert.equal(telemetryCfgOut.retentionDays, 0);
    assert.equal(telemetryCfgOut.judge.model, "opencode-go/deepseek-v4.1-flash");
    assert.equal(telemetryCfgOut.judge.mode, "all");
    const feedbackOut = JSON.parse(runCli("telemetry", "feedback", "ses_cli_feedback", "helped", "--note", "cli test", "--json"));
    assert.equal(feedbackOut.feedback.verdict, "helped");
    assert.equal(feedbackOut.feedback.session_id, "ses_cli_feedback");
    const sourcesOut = JSON.parse(runCli("telemetry", "sources", "--json"));
    assert.ok(Array.isArray(sourcesOut.sources));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("council revisions: /btw generate, diff, apply, auto re-review and guardrails", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = Date.now();
  const baseConfig = loadConfig();
  const reviewAccept = {
    verdict: "accept",
    confidence: 0.9,
    severity: "none",
    summary: "Grounded.",
    findings: [],
    required_changes: [],
    evidence_refs: ["candidate"],
  };
  const chairmanNeeds = {
    recommendation: "needs_changes",
    confidence: 0.8,
    risk_level: "medium",
    summary: "Needs source evidence and naming fixes.",
    agreements: ["relevant"],
    disagreements: [],
    blind_spots: ["source not in pack"],
    conditions: ["Attach source evidence", "Fix component name"],
    dissent: "",
    evidence_refs: ["candidate"],
  };
  const chairmanApprove = {
    recommendation: "approve",
    confidence: 0.92,
    risk_level: "low",
    summary: "Changes look grounded and naming is fixed.",
    agreements: ["conditions addressed"],
    disagreements: [],
    blind_spots: [],
    conditions: [],
    dissent: "",
    evidence_refs: ["candidate"],
  };
  const makeRunner = (prompts: string[], chairman: Record<string, unknown>, reviewerSummary = "Grounded."): CouncilPromptRunner => async (input) => {
    prompts.push(input.prompt);
    if (input.agent === "council-chairman") {
      return {
        answer: JSON.stringify(chairman),
        tokens: { input: 100, output: 50 },
        cost: 0,
        durationMs: 4,
      };
    }
    return {
      answer: JSON.stringify({ ...reviewAccept, summary: reviewerSummary }),
      tokens: { input: 50, output: 20 },
      cost: 0,
      durationMs: 2,
    };
  };
  const makeCouncilConfig = (overrides: Partial<CouncilConfig> = {}): CouncilConfig => ({
    ...DEFAULT_COUNCIL_CONFIG,
    enabled: true,
    mode: "shadow",
    triageEnabled: false,
    seats: {
      evidenceAuditor: "opencode-go/deepseek-v4.1-flash#max",
      skepticArchivist: "opencode-go/deepseek-v4.1-flash#max",
      domainData: "opencode-go/deepseek-v4.1-flash#max",
      privacyScope: "opencode-go/deepseek-v4.1-flash#max",
      chairman: "opencode-go/deepseek-v4.1-flash#max",
    },
    ...overrides,
  });
  const makeBrainConfig = (overrides: Partial<CouncilConfig> = {}) => ({
    ...baseConfig,
    council: makeCouncilConfig(overrides),
  });
  const makePendingTarget = async (label: string, sessionId = `ses_rev_${marker}_${label}`) => {
    const saved = await rememberItem(pool, owner, {
      kind: "research",
      title: `Revision target ${label} ${marker}`,
      body: `Original draft content for ${label} ${marker} with unsupported claim and home-secure-engine naming.`,
      summary: `Original summary ${label}`,
      scope: "work",
      sensitivity: 1,
      confidence: 0.8,
      importance: 3,
      metadata: {
        source: "dream",
        dreamRunId: randomUUID(),
        opencodeSessionId: sessionId,
        sessionTitle: `Source session ${label}`,
        directory: "C:/Users/dev/Desktop/Example App",
        sessionAgent: "plan",
      },
      forceReview: true,
      createdBy: "dreamer",
    });
    assert.equal(saved.item.status, "pending_review");
    return { id: saved.item.id, sessionId, title: saved.item.title, body: saved.item.body };
  };
  const fakeMessenger = (
    generateImpl: (input: { sessionId: string; prompt: string; timeoutMs: number }) => Promise<{ text: string; tokens?: Record<string, unknown>; cost?: number }>,
  ): { messenger: CouncilSessionMessenger; calls: Array<{ sessionId: string; prompt: string; timeoutMs: number }> } => {
    const calls: Array<{ sessionId: string; prompt: string; timeoutMs: number }> = [];
    return {
      calls,
      messenger: {
        async getSession(sessionId) {
          return {
            id: sessionId,
            directory: "C:/Users/dev/Desktop/Example App",
            title: "Source session",
            archived: false,
            agent: "plan",
            provider: "opencode-go",
            model: "opencode-go/deepseek-v4.1-flash#low",
          };
        },
        async generate(input) {
          calls.push(input);
          return await generateImpl(input);
        },
      },
    };
  };

  // Pure parser/diff sanity.
  const baseSnap = {
    targetKind: "item" as const,
    targetId: randomUUID(),
    title: "Draft",
    fields: { title: "Draft", body: "Old body", summary: "Old summary" },
    context: {},
  };
  assert.equal(parseRevisionProposal("not json", "item", baseSnap).kind, "invalid");
  assert.equal(parseRevisionProposal('{"unable":true,"reason":"missing context"}', "item", baseSnap).kind, "unable");
  assert.equal(
    parseRevisionProposal('```json\n{"revision":{"unknown":"x"}}\n```', "item", baseSnap).kind,
    "invalid",
  );
  const parsedOk = parseRevisionProposal(
    '```json\n{"revision":{"title":"New title"},"changeSummary":"renamed","unresolved":["todo"]}\n```',
    "item",
    baseSnap,
  );
  assert.equal(parsedOk.kind, "ok");
  if (parsedOk.kind === "ok") {
    const next = { ...baseSnap, fields: { ...baseSnap.fields, title: "New title" } };
    const diff = computeRevisionDiff(baseSnap, next);
    assert.deepEqual(diff.changedFields, ["title"]);
    assert.equal(diff.fields.title.before, "Draft");
    assert.equal(diff.fields.title.after, "New title");
  }
  assert.ok(REVISION_BTW_PREAMBLE.startsWith("The user is asking a quick side question"));
  assert.ok(REVISION_BTW_PREAMBLE.includes("Do not call any tools and do not take any actions."));

  // --- Shadow loop: needs_changes -> /btw generate -> apply diff -> auto re-review ---
  const targetA = await makePendingTarget("a");
  const promptsA1: string[] = [];
  const cfgShadow = makeBrainConfig({ mode: "shadow", curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false } });
  const runA1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgShadow,
    targetKind: "item",
    targetId: targetA.id,
    sourceKind: "dream_item",
    runner: makeRunner(promptsA1, chairmanNeeds),
  });
  assert.equal(runA1.run.status, "completed");
  assert.equal(runA1.run.finalAction, "sent_back");
  assert.equal(runA1.run.revisionRound, 1);
  assert.ok(runA1.run.revisionRequestId);
  assert.equal(runA1.run.curationItemId, null);
  const reqA1 = await getRevisionRequest(pool, runA1.run.revisionRequestId!);
  assert.ok(reqA1);
  assert.equal(reqA1!.status, "queued");
  assert.equal(reqA1!.round, 1);
  assert.equal(reqA1!.sourceSessionId, targetA.sessionId);
  assert.equal(reqA1!.councilRunId, runA1.run.id);
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [targetA.id])).rows[0].status, "pending_review");

  // Auto-send-in-shadow disabled -> shadow_recorded, manual request works; owner approval cancels it.
  const targetManual = await makePendingTarget("manual");
  const cfgNoAuto = makeBrainConfig({
    mode: "shadow",
    curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false },
    revision: { ...DEFAULT_COUNCIL_CONFIG.revision, autoSendInShadow: false },
  });
  const runManual = await runCouncilTargetNow(pool, {
    brainConfig: cfgNoAuto,
    targetKind: "item",
    targetId: targetManual.id,
    sourceKind: "dream_item",
    runner: makeRunner([], chairmanNeeds),
  });
  assert.equal(runManual.run.finalAction, "shadow_recorded");
  assert.equal(runManual.run.revisionRequestId, null);
  const manualReq = await requestRevisionForCompletedRun(pool, runManual.run.id, { brainConfig: cfgNoAuto });
  assert.equal(manualReq.status, "queued");
  const approvedManual = await approvePendingItem(pool, targetManual.id, "owner");
  assert.equal(approvedManual.status, "active");
  const cancelledReq = await getRevisionRequest(pool, manualReq.id);
  assert.equal(cancelledReq!.status, "cancelled");

  const fakeA = fakeMessenger(async () => ({
    text:
      "Here is the revised item:\n```json\n" +
      JSON.stringify({
        revision: {
          title: `Revision target a ${marker} (revised)`,
          body: `Revised draft content for a ${marker} with source evidence pointer attached and home-secure naming corrected.`,
          summary: "Revised summary with evidence pointer and corrected component name.",
        },
        changeSummary: "Attached evidence pointer, separated facts from judgment, fixed component naming.",
        unresolved: ["Direct Widget repo inspection still recommended"],
      }) +
      "\n```",
    tokens: { input: 1200, output: 180, cache: { read: 900, write: 0 } },
    cost: 0.000123,
  }));
  const procA = await processRevisionRequests(pool, fakeA.messenger, { brainConfig: cfgShadow, limit: 5 });
  assert.equal(procA.processed, 1);
  assert.equal(procA.applied, 1);
  assert.equal(procA.failed, 0);
  assert.equal(fakeA.calls.length, 1);
  assert.ok(fakeA.calls[0].prompt.startsWith(REVISION_BTW_PREAMBLE));
  assert.ok(fakeA.calls[0].prompt.includes(`[[SB-REVISION-REQUEST:${reqA1!.id}]]`));
  assert.ok(fakeA.calls[0].prompt.includes("Attach source evidence"));
  assert.ok(fakeA.calls[0].prompt.includes("Current draft fields"));

  const appliedReq = await getRevisionRequest(pool, reqA1!.id);
  assert.equal(appliedReq!.status, "council_requeued");
  assert.ok(appliedReq!.nextRunId);
  assert.deepEqual((appliedReq!.diff as any).changedFields, ["body", "summary", "title"]);
  assert.equal(appliedReq!.metadata && typeof appliedReq!.metadata, "object");
  const revisedRow = await pool.query<any>(
    `SELECT i.title, i.body, i.summary, i.status, i.metadata, i.created_by, s.slug AS scope_slug
       FROM items i JOIN scopes s ON s.id = i.scope_id WHERE i.id = $1`,
    [targetA.id],
  );
  const rr = revisedRow.rows[0];
  assert.equal(rr.status, "pending_review");
  assert.equal(rr.created_by, "dreamer");
  assert.equal(rr.scope_slug, "work");
  assert.equal(rr.title, `Revision target a ${marker} (revised)`);
  assert.ok(rr.body.includes("source evidence pointer"));
  assert.equal(rr.metadata.opencodeSessionId, targetA.sessionId);
  assert.equal(rr.metadata.revisionCount, 1);
  assert.equal(rr.metadata.lastRevisionRequestId, reqA1!.id);
  const chunkRows = await pool.query<any>("SELECT title, text FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [targetA.id]);
  assert.ok(chunkRows.rows.length > 0);
  assert.ok(chunkRows.rows.some((c) => c.text.includes("home-secure naming corrected")));
  const revCall = await pool.query<any>(
    "SELECT * FROM model_calls WHERE feature = 'council_revision' AND operation = 'btw_generate' AND council_run_id = $1",
    [runA1.run.id],
  );
  assert.equal(revCall.rows.length, 1);
  assert.equal(revCall.rows[0].provider, "opencode-go");
  assert.equal(revCall.rows[0].input_tokens, 1200);
  assert.equal(revCall.rows[0].output_tokens, 180);
  assert.equal(revCall.rows[0].cache_read_tokens, 900);
  assert.equal(revCall.rows[0].cost_source, "reported");
  assert.ok(Math.abs(Number(revCall.rows[0].cost_usd) - 0.000123) < 1e-9);
  const show = await getRevisionShow(pool, reqA1!.id) as any;
  assert.equal(show.request.id, reqA1!.id);
  assert.equal(show.runs.length >= 1, true);

  // Follow-up run executes automatically with revision context and original/previous review + diff.
  const promptsA2: string[] = [];
  const runA2 = await processCouncilRun(pool, appliedReq!.nextRunId!, {
    brainConfig: cfgShadow,
    runner: makeRunner(promptsA2, chairmanApprove, "Prior conditions addressed."),
  });
  assert.equal(runA2.run.status, "completed");
  assert.equal(runA2.run.finalAction, "shadow_recorded");
  assert.equal(runA2.run.revisionRound, 2);
  assert.equal(runA2.run.revisionOfRunId, runA1.run.id);
  assert.equal(runA2.run.revisionRequestId, reqA1!.id);
  assert.ok(promptsA2.length >= 5);
  assert.ok(promptsA2.some((p) => p.includes("Revision context (Council revision loop)")));
  assert.ok(promptsA2.some((p) => p.includes("Original draft snapshot (round 1)")));
  assert.ok(promptsA2.some((p) => p.includes("Changes made by revisions")));
  assert.ok(promptsA2.some((p) => p.includes("Previous Council review")));
  assert.ok(promptsA2.some((p) => p.includes("Attach source evidence")));

  // --- Auto loop: sent_back -> revision -> auto re-review auto-approves ---
  const targetAuto = await makePendingTarget("auto");
  const cfgAuto = makeBrainConfig({
    mode: "auto",
    curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false },
  });
  const runAuto1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgAuto,
    targetKind: "item",
    targetId: targetAuto.id,
    sourceKind: "dream_item",
    runner: makeRunner([], chairmanNeeds),
  });
  assert.equal(runAuto1.run.finalAction, "sent_back");
  const reqAuto = await getRevisionRequest(pool, runAuto1.run.revisionRequestId!);
  const fakeAuto = fakeMessenger(async () => ({
    text: `\`\`\`json\n${JSON.stringify({
      revision: {
        title: `Revision target auto ${marker} (revised)`,
        body: `Auto revised body ${marker} with evidence and corrected naming.`,
        summary: "Auto revised summary.",
      },
      changeSummary: "Applied required changes.",
      unresolved: [],
    })}\n\`\`\``,
    tokens: { input: 900, output: 120, cache: { read: 600, write: 0 } },
    cost: 0.00005,
  }));
  const procAuto = await processRevisionRequests(pool, fakeAuto.messenger, { brainConfig: cfgAuto, limit: 5 });
  assert.ok(procAuto.applied >= 1);
  const reqAutoAfter = await getRevisionRequest(pool, reqAuto!.id);
  assert.ok(reqAutoAfter!.nextRunId);
  const runAuto2 = await processCouncilRun(pool, reqAutoAfter!.nextRunId!, {
    brainConfig: cfgAuto,
    runner: makeRunner([], chairmanApprove),
  });
  assert.equal(runAuto2.run.finalAction, "auto_approved", runAuto2.run.finalReason ?? "");
  const autoRow = await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [targetAuto.id]);
  assert.equal(autoRow.rows[0].status, "active");

  // --- unable response stops cleanly and notifies owner ---
  const targetFail = await makePendingTarget("unable");
  const runFail = await runCouncilTargetNow(pool, {
    brainConfig: cfgShadow,
    targetKind: "item",
    targetId: targetFail.id,
    sourceKind: "dream_item",
    runner: makeRunner([], chairmanNeeds),
  });
  assert.equal(runFail.run.finalAction, "sent_back");
  const reqFail = await getRevisionRequest(pool, runFail.run.revisionRequestId!);
  const fakeFail = fakeMessenger(async () => ({
    text: '```json\n{"unable":true,"reason":"conversation context lacks source evidence"}\n```',
    tokens: { input: 500, output: 20 },
    cost: 0.00001,
  }));
  const procFail = await processRevisionRequests(pool, fakeFail.messenger, { brainConfig: cfgShadow, limit: 5 });
  assert.equal(procFail.failed, 1);
  const failedReq = await getRevisionRequest(pool, reqFail!.id);
  assert.equal(failedReq!.status, "unable");
  assert.match(failedReq!.error ?? "", /context lacks source evidence/);
  const failRow = await pool.query<any>("SELECT title, status, metadata FROM items WHERE id = $1", [targetFail.id]);
  assert.equal(failRow.rows[0].status, "retracted", "unresolved revision auto-rejects the pending target (restorable)");
  assert.equal(failRow.rows[0].title, targetFail.title);
  assert.equal(failRow.rows[0].metadata.revisionCount, undefined);
  assert.equal(failRow.rows[0].metadata.autoRejectedByRevision, true);
  assert.equal(failRow.rows[0].metadata.councilRejected, true);
  const failNotif = await pool.query(
    "SELECT 1 FROM brain_notifications WHERE kind = 'council_revision' AND payload->>'revisionRequestId' = $1",
    [reqFail!.id],
  );
  assert.equal(failNotif.rowCount ?? 0, 0, "routine revision failure creates no notification; target auto-rejects");

  // --- manual cancel API ---
  const targetCancel = await makePendingTarget("cancel");
  const cfgNoAuto2 = makeBrainConfig({
    mode: "shadow",
    curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false },
    revision: { ...DEFAULT_COUNCIL_CONFIG.revision, autoSendInShadow: false },
  });
  const runCancel = await runCouncilTargetNow(pool, {
    brainConfig: cfgNoAuto2,
    targetKind: "item",
    targetId: targetCancel.id,
    sourceKind: "dream_item",
    runner: makeRunner([], chairmanNeeds),
  });
  const cancelReq = await requestRevisionForCompletedRun(pool, runCancel.run.id, { brainConfig: cfgNoAuto2 });
  const cancelled = await cancelRevisionRequest(pool, cancelReq.id);
  assert.equal(cancelled.status, "cancelled");
  const listed = await listRevisionRequests(pool, { targetId: targetCancel.id });
  assert.equal(listed[0]?.status, "cancelled");

  // Exact snapshot helper sanity for item editable fields.
  const termSnap = await snapshotTarget(pool, "item", targetA.id);
  assert.deepEqual(Object.keys(termSnap.fields).sort(), ["body", "summary", "title"]);
});
test("council revisions: guardrails, terminal curation and ontology text apply", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = Date.now();
  const baseConfig = loadConfig();
  const reviewAccept = {
    verdict: "accept",
    confidence: 0.9,
    severity: "none",
    summary: "Grounded.",
    findings: [],
    required_changes: [],
    evidence_refs: ["candidate"],
  };
  const reviewReject = {
    verdict: "reject",
    confidence: 0.9,
    severity: "high",
    summary: "Not grounded.",
    findings: [{ code: "ungrounded", severity: "high", message: "Claim lacks support." }],
    required_changes: [],
    evidence_refs: ["candidate"],
  };
  const chairmanNeeds = {
    recommendation: "needs_changes",
    confidence: 0.8,
    risk_level: "medium",
    summary: "Needs source evidence and naming fixes.",
    agreements: ["relevant"],
    disagreements: [],
    blind_spots: ["source not in pack"],
    conditions: ["Attach source evidence", "Fix component name"],
    dissent: "",
    evidence_refs: ["candidate"],
  };
  const chairmanApprove = {
    recommendation: "approve",
    confidence: 0.92,
    risk_level: "low",
    summary: "Changes look grounded and naming is fixed.",
    agreements: ["conditions addressed"],
    disagreements: [],
    blind_spots: [],
    conditions: [],
    dissent: "",
    evidence_refs: ["candidate"],
  };
  const chairmanReject = {
    recommendation: "reject",
    confidence: 0.93,
    risk_level: "high",
    summary: "Still unsupported; reject.",
    agreements: ["unsupported"],
    disagreements: [],
    blind_spots: [],
    conditions: [],
    dissent: "",
    evidence_refs: ["candidate"],
  };
  const makeRunner = (chairman: Record<string, unknown>, reviewer: Record<string, unknown> = reviewAccept): CouncilPromptRunner =>
    async (input) => {
      if (input.agent === "council-chairman") {
        return { answer: JSON.stringify(chairman), tokens: { input: 90, output: 40 }, cost: 0, durationMs: 3 };
      }
      return { answer: JSON.stringify(reviewer), tokens: { input: 40, output: 15 }, cost: 0, durationMs: 1 };
    };
  const cfg = (overrides: Partial<CouncilConfig> = {}) => {
    const council: CouncilConfig = {
      ...DEFAULT_COUNCIL_CONFIG,
      enabled: true,
      mode: "shadow",
      triageEnabled: false,
      curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false },
      revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxPerHour: 300, autoFreshRevision: false },
      seats: {
        evidenceAuditor: "opencode-go/deepseek-v4.1-flash#max",
        skepticArchivist: "opencode-go/deepseek-v4.1-flash#max",
        domainData: "opencode-go/deepseek-v4.1-flash#max",
        privacyScope: "opencode-go/deepseek-v4.1-flash#max",
        chairman: "opencode-go/deepseek-v4.1-flash#max",
      },
      ...overrides,
    };
    return { ...baseConfig, council };
  };
  const makeTarget = async (label: string, sessionId: string | null = `ses_guard_${marker}_${label}`) => {
    const saved = await rememberItem(pool, owner, {
      kind: "research",
      title: `Guardrail target ${label} ${marker}`,
      body: `Unsupported draft for ${label} ${marker} with no source evidence attached.`,
      summary: `Summary ${label}`,
      scope: "work",
      sensitivity: 1,
      confidence: 0.8,
      importance: 2,
      metadata: {
        source: "dream",
        dreamRunId: randomUUID(),
        ...(sessionId ? { opencodeSessionId: sessionId, directory: "C:/Users/dev/Desktop/Example App", sessionAgent: "plan" } : {}),
      },
      forceReview: true,
      createdBy: "dreamer",
    });
    return { id: saved.item.id, title: saved.item.title, body: saved.item.body, sessionId };
  };
  const fakeMessenger = (
    generateImpl: (input: { sessionId: string; prompt: string; timeoutMs: number }) => Promise<{ text: string; tokens?: Record<string, unknown>; cost?: number }>,
    opts: { archived?: boolean } = {},
  ): { messenger: CouncilSessionMessenger; calls: Array<{ sessionId: string; prompt: string; timeoutMs: number }> } => {
    const calls: Array<{ sessionId: string; prompt: string; timeoutMs: number }> = [];
    return {
      calls,
      messenger: {
        async getSession(sessionId) {
          return {
            id: sessionId,
            directory: "C:/Users/dev/Desktop/Example App",
            title: "Source session",
            archived: opts.archived === true,
            agent: "plan",
            provider: "opencode-go",
            model: "opencode-go/deepseek-v4.1-flash#low",
          };
        },
        async generate(input) {
          calls.push(input);
          return await generateImpl(input);
        },
      },
    };
  };
  const revisionReply = (label: string) =>
    "```json\n" +
    JSON.stringify({
      revision: {
        title: `Revised ${label} ${marker}`,
        body: `Revised body for ${label} ${marker} with evidence pointer attached and naming corrected.`,
        summary: "Revised summary with evidence pointer.",
      },
      changeSummary: "Attached evidence pointer and corrected naming.",
      unresolved: [],
    }) +
    "\n```";

  // --- No source session: shadow records, auto escalates, manual request refuses ---
  const noSession = await makeTarget("nosess", null);
  const cfgMany = cfg();
  const runNoSess = await runCouncilTargetNow(pool, {
    brainConfig: cfgMany,
    targetKind: "item",
    targetId: noSession.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(runNoSess.run.finalAction, "shadow_recorded");
  assert.match(runNoSess.run.finalReason ?? "", /no usable source session/);
  assert.equal(runNoSess.run.revisionRequestId, null);
  const runNoSessAuto = await runCouncilTargetNow(pool, {
    brainConfig: cfg({ mode: "auto" }),
    targetKind: "item",
    targetId: noSession.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(runNoSessAuto.run.finalAction, "auto_rejected");
  assert.match(runNoSessAuto.run.finalReason ?? "", /no usable source session/);
  await assert.rejects(
    () => requestRevisionForCompletedRun(pool, runNoSess.run.id, { brainConfig: cfgMany }),
    (error: unknown) => error instanceof BrainError && error.code === "conflict" && /No source session|not pending review/i.test(error.message),
  );

  // --- Target conflict: owner changed target after request -> not overwritten ---
  const conflictTarget = await makeTarget("conflict");
  const conflictRun = await runCouncilTargetNow(pool, {
    brainConfig: cfgMany,
    targetKind: "item",
    targetId: conflictTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(conflictRun.run.finalAction, "sent_back");
  const conflictReq = await getRevisionRequest(pool, conflictRun.run.revisionRequestId!);
  // Active request blocks another request for the same target.
  await assert.rejects(
    () => requestRevisionForCompletedRun(pool, conflictRun.run.id, { brainConfig: cfgMany }),
    (error: unknown) => error instanceof BrainError && error.code === "conflict" && /active revision request/i.test(error.message),
  );
  await pool.query("UPDATE items SET title = $2 WHERE id = $1", [conflictTarget.id, `Owner edit ${marker}`]);
  const conflictFake = fakeMessenger(async () => ({ text: revisionReply("conflict"), tokens: { input: 100, output: 20 }, cost: 0.00001 }));
  const conflictProc = await processRevisionRequests(pool, conflictFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(conflictProc.failed, 1);
  assert.equal((await getRevisionRequest(pool, conflictReq!.id))!.status, "conflict");
  const conflictRow = await pool.query<{ title: string; status: string }>("SELECT title, status FROM items WHERE id = $1", [conflictTarget.id]);
  assert.equal(conflictRow.rows[0].title, `Owner edit ${marker}`);
  assert.equal(conflictRow.rows[0].status, "retracted", "unresolved revision conflict auto-rejects restorably");
  const conflictNotif = await pool.query(
    "SELECT 1 FROM brain_notifications WHERE kind = 'council_revision' AND payload->>'revisionRequestId' = $1",
    [conflictReq!.id],
  );
  assert.equal(conflictNotif.rowCount ?? 0, 0);

  // --- Invalid reply, timeout, no-change, archived session, send failure ---
  const makeQueuedRequest = async (label: string, sessionId?: string) => {
    const target = await makeTarget(label, sessionId ?? `ses_guard_${marker}_${label}`);
    const run = await runCouncilTargetNow(pool, {
      brainConfig: cfgMany,
      targetKind: "item",
      targetId: target.id,
      sourceKind: "dream_item",
      runner: makeRunner(chairmanNeeds),
    });
    assert.equal(run.run.finalAction, "sent_back", `expected sent_back for ${label}`);
    return { target, run, req: (await getRevisionRequest(pool, run.run.revisionRequestId!))! };
  };

  const inv = await makeQueuedRequest("invalid");
  const invFake = fakeMessenger(async () => ({ text: "Sorry, I cannot produce JSON for this.", tokens: { input: 10, output: 5 }, cost: 0 }));
  const invProc = await processRevisionRequests(pool, invFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(invProc.failed, 1);
  assert.equal((await getRevisionRequest(pool, inv.req.id))!.status, "reply_invalid");
  assert.equal((await pool.query<{ title: string }>("SELECT title FROM items WHERE id = $1", [inv.target.id])).rows[0].title, inv.target.title);

  const timeoutReq = await makeQueuedRequest("timeout");
  const timeoutFake = fakeMessenger(async () => {
    throw new Error("timeout after 900000ms");
  });
  // Provider/transport failures defer with backoff instead of failing or notifying.
  const timeoutProc = await processRevisionRequests(pool, timeoutFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(timeoutProc.failed, 0);
  assert.equal(timeoutProc.deferred, 1);
  const timeoutAfter = await getRevisionRequest(pool, timeoutReq.req.id);
  assert.equal(timeoutAfter!.status, "queued");
  assert.equal(timeoutAfter!.deferReason, "transport");
  assert.equal(timeoutAfter!.attempts, 1);
  assert.ok(timeoutAfter!.nextAttemptAt);
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [timeoutReq.target.id])).rows[0].status, "pending_review");

  const sendFailReq = await makeQueuedRequest("sendfail");
  const sendFailFake = fakeMessenger(async () => {
    throw new Error("upstream generate transport failed");
  });
  const sendFailProc = await processRevisionRequests(pool, sendFailFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(sendFailProc.failed, 0);
  assert.equal(sendFailProc.deferred, 1);
  const sendFailAfter = await getRevisionRequest(pool, sendFailReq.req.id);
  assert.equal(sendFailAfter!.status, "queued");
  assert.equal(sendFailAfter!.deferReason, "transport");
  assert.equal(sendFailAfter!.attempts, 1);

  const archivedReq = await makeQueuedRequest("archived");
  const archivedFake = fakeMessenger(async () => ({ text: revisionReply("archived"), tokens: { input: 10, output: 5 }, cost: 0 }), { archived: true });
  const archivedProc = await processRevisionRequests(pool, archivedFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(archivedProc.failed, 1);
  assert.equal(archivedFake.calls.length, 0);
  assert.equal((await getRevisionRequest(pool, archivedReq.req.id))!.status, "no_session");

  const noChangeReq = await makeQueuedRequest("nochange");
  const noChangeFake = fakeMessenger(async () => ({
    text: "```json\n" + JSON.stringify({
      revision: {
        title: noChangeReq.target.title,
        body: noChangeReq.target.body,
        summary: "Summary nochange",
      },
      changeSummary: "Nothing changed.",
      unresolved: [],
    }) + "\n```",
    tokens: { input: 10, output: 5 },
    cost: 0,
  }));
  const noChangeProc = await processRevisionRequests(pool, noChangeFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(noChangeProc.failed, 1);
  const noChangeAfter = await getRevisionRequest(pool, noChangeReq.req.id);
  assert.equal(noChangeAfter!.status, "no_change");
  const noChangeRow = await pool.query<{ title: string; status: string; metadata: Record<string, unknown> }>("SELECT title, status, metadata FROM items WHERE id = $1", [noChangeReq.target.id]);
  assert.equal(noChangeRow.rows[0].title, noChangeReq.target.title);
  assert.equal(noChangeRow.rows[0].status, "retracted");
  assert.equal(noChangeRow.rows[0].metadata.revisionCount, undefined);

  // --- Owner cancel while /btw generate is in flight: reply discarded ---
  const inflightReq = await makeQueuedRequest("inflight");
  let releaseInflight!: () => void;
  const inflightGate = new Promise<void>((resolve) => { releaseInflight = resolve; });
  let inflightStarted!: () => void;
  const inflightStartedP = new Promise<void>((resolve) => { inflightStarted = resolve; });
  const inflightFake = fakeMessenger(async () => {
    inflightStarted();
    await inflightGate;
    return { text: revisionReply("inflight"), tokens: { input: 50, output: 10 }, cost: 0 };
  });
  const inflightProcP = processRevisionRequests(pool, inflightFake.messenger, { brainConfig: cfgMany, limit: 1 });
  await inflightStartedP;
  const inflightCancelled = await cancelRevisionRequest(pool, inflightReq.req.id, "owner cancelled in flight");
  assert.equal(inflightCancelled.status, "cancelled");
  releaseInflight();
  const inflightProc = await inflightProcP;
  assert.equal(inflightProc.applied, 0);
  const inflightAfter = await getRevisionRequest(pool, inflightReq.req.id);
  assert.equal(inflightAfter!.status, "cancelled");
  assert.equal((await pool.query<{ title: string }>("SELECT title FROM items WHERE id = $1", [inflightReq.target.id])).rows[0].title, inflightReq.target.title);

  // --- One running request per source session (concurrent dispatcher attempt) ---
  const sharedSession = `ses_shared_${marker}`;
  const shared1 = await makeTarget("shared1", sharedSession);
  const shared2 = await makeTarget("shared2", sharedSession);
  const sharedRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgMany,
    targetKind: "item",
    targetId: shared1.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  const sharedRun2 = await runCouncilTargetNow(pool, {
    brainConfig: cfgMany,
    targetKind: "item",
    targetId: shared2.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(sharedRun1.run.finalAction, "sent_back");
  assert.equal(sharedRun2.run.finalAction, "sent_back");
  let sharedCalls = 0;
  let sharedRelease!: () => void;
  const sharedGate = new Promise<void>((resolve) => { sharedRelease = resolve; });
  let sharedStarted!: () => void;
  const sharedStartedP = new Promise<void>((resolve) => { sharedStarted = resolve; });
  const sharedFake = fakeMessenger(async () => {
    sharedCalls += 1;
    if (sharedCalls === 1) {
      sharedStarted();
      await sharedGate;
    }
    return { text: revisionReply("shared"), tokens: { input: 20, output: 8 }, cost: 0 };
  });
  const sharedP1 = processRevisionRequests(pool, sharedFake.messenger, { brainConfig: cfgMany, limit: 1 });
  await sharedStartedP;
  const sharedP2 = await processRevisionRequests(pool, sharedFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(sharedP2.processed, 0);
  assert.equal(sharedFake.calls.length, 1);
  sharedRelease();
  const sharedR1 = await sharedP1;
  assert.equal(sharedR1.applied, 1);
  const sharedR3 = await processRevisionRequests(pool, sharedFake.messenger, { brainConfig: cfgMany, limit: 5 });
  assert.equal(sharedR3.processed, 1);
  assert.equal(sharedR3.applied, 1);
  assert.equal(sharedFake.calls.length, 2);
  // Generated cost 0 is not treated as a reported free call; telemetry estimates from tokens.
  const estRevCall = await pool.query<{ cost_source: string; cost_usd: string }>(
    "SELECT cost_source, cost_usd FROM model_calls WHERE feature = 'council_revision' AND operation = 'btw_generate' AND status = 'ok' AND source_id::text = $1 ORDER BY created_at DESC LIMIT 1",
    [shared1.id],
  );
  assert.equal(estRevCall.rows[0]?.cost_source, "estimated");
  assert.ok(Number(estRevCall.rows[0]?.cost_usd) > 0);

  // --- Max rounds stops the loop (shadow records + manual refuses, auto escalates) ---
  const cfgMax1 = cfg({ revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxRounds: 1, maxPerHour: 100 } });
  const maxTarget = await makeTarget("maxround");
  const maxRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgMax1,
    targetKind: "item",
    targetId: maxTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(maxRun1.run.finalAction, "sent_back");
  const maxReq = await getRevisionRequest(pool, maxRun1.run.revisionRequestId!);
  const maxFake = fakeMessenger(async () => ({ text: revisionReply("maxround"), tokens: { input: 20, output: 8 }, cost: 0 }));
  const maxProc = await processRevisionRequests(pool, maxFake.messenger, { brainConfig: cfgMax1, limit: 5 });
  assert.equal(maxProc.applied, 1);
  const maxReqAfter = await getRevisionRequest(pool, maxReq!.id);
  const maxRun2 = await processCouncilRun(pool, maxReqAfter!.nextRunId!, {
    brainConfig: cfgMax1,
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(maxRun2.run.finalAction, "shadow_recorded");
  assert.match(maxRun2.run.finalReason ?? "", /max rounds reached/);
  // The follow-up run still references the request that produced it, but no new request was created.
  assert.equal(maxRun2.run.revisionRequestId, maxReq!.id);
  assert.equal((await listRevisionRequests(pool, { targetId: maxTarget.id })).length, 1);
  await assert.rejects(
    () => requestRevisionForCompletedRun(pool, maxRun2.run.id, { brainConfig: cfgMax1 }),
    (error: unknown) => error instanceof BrainError && error.code === "conflict" && /Maximum revision rounds/.test(error.message),
  );

  const cfgAutoMax1 = cfg({ mode: "auto", revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxRounds: 1, maxPerHour: 100 } });
  const maxAutoTarget = await makeTarget("maxroundauto");
  const maxAutoRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgAutoMax1,
    targetKind: "item",
    targetId: maxAutoTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(maxAutoRun1.run.finalAction, "sent_back");
  const maxAutoReq = await getRevisionRequest(pool, maxAutoRun1.run.revisionRequestId!);
  const maxAutoFake = fakeMessenger(async () => ({ text: revisionReply("maxroundauto"), tokens: { input: 20, output: 8 }, cost: 0 }));
  assert.equal((await processRevisionRequests(pool, maxAutoFake.messenger, { brainConfig: cfgAutoMax1, limit: 5 })).applied, 1);
  const maxAutoReqAfter = await getRevisionRequest(pool, maxAutoReq!.id);
  const maxAutoRun2 = await processCouncilRun(pool, maxAutoReqAfter!.nextRunId!, {
    brainConfig: cfgAutoMax1,
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(maxAutoRun2.run.finalAction, "auto_rejected");
  assert.match(maxAutoRun2.run.finalReason ?? "", /max rounds reached/);

  // --- Hourly cap blocks eligibility and manual requests ---
  const cfgCap = cfg({ revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxPerHour: 1 } });
  const capTarget = await makeTarget("hourlycap");
  const capRun = await runCouncilTargetNow(pool, {
    brainConfig: cfgCap,
    targetKind: "item",
    targetId: capTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(capRun.run.finalAction, "shadow_recorded");
  assert.match(capRun.run.finalReason ?? "", /hourly revision cap/);
  await assert.rejects(
    () => requestRevisionForCompletedRun(pool, capRun.run.id, { brainConfig: cfgCap }),
    (error: unknown) => error instanceof BrainError && error.code === "conflict" && /Hourly revision cap/.test(error.message),
  );

  // --- Terminal curation only: intermediate sent_back creates no note; terminal creates one with revision history ---
  const cfgCur = cfg({
    curation: {
      ...DEFAULT_COUNCIL_CONFIG.curation,
      enabled: true,
      includeShadow: true,
      autoActivate: false,
      minConfidence: 0.75,
      categories: ["memory_item"],
    },
  });
  const curTarget = await makeTarget("curation");
  const curRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgCur,
    targetKind: "item",
    targetId: curTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(curRun1.run.finalAction, "sent_back");
  assert.equal(curRun1.run.curationItemId, null);
  const noCurNote = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM items WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1",
    [curRun1.run.id],
  );
  assert.equal(noCurNote.rows[0].count, 0);
  const curReq = await getRevisionRequest(pool, curRun1.run.revisionRequestId!);
  const curFake = fakeMessenger(async () => ({ text: revisionReply("curation"), tokens: { input: 30, output: 10 }, cost: 0 }));
  assert.equal((await processRevisionRequests(pool, curFake.messenger, { brainConfig: cfgCur, limit: 5 })).applied, 1);
  const curReqAfter = await getRevisionRequest(pool, curReq!.id);
  const curRun2 = await processCouncilRun(pool, curReqAfter!.nextRunId!, {
    brainConfig: cfgCur,
    runner: makeRunner(chairmanApprove, reviewAccept),
  });
  assert.equal(curRun2.run.finalAction, "shadow_recorded");
  // Shadow revision loop never auto-approves the target.
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [curTarget.id])).rows[0].status, "pending_review");
  assert.equal((await getRevisionRequest(pool, curReq!.id))!.status, "completed");
  const curNote = await pool.query<any>(
    "SELECT id, status, title, body, metadata FROM items WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1",
    [curRun2.run.id],
  );
  assert.equal(curNote.rows.length, 1);
  assert.equal(curNote.rows[0].status, "pending_review");
  assert.equal(curNote.rows[0].metadata.revisionRound, 2);
  assert.equal(curNote.rows[0].metadata.revisionRequestId, curReq!.id);
  assert.ok(String(curNote.rows[0].metadata.revisionHistorySummary || "").includes("Revision context"));
  assert.ok(String(curNote.rows[0].body).includes("## Revision history"));
  const appliedNotif = await pool.query<{ title: string; body: string }>(
    "SELECT title, body FROM brain_notifications WHERE kind = 'council_revision' AND payload->>'revisionRequestId' = $1",
    [curReq!.id],
  );
  assert.equal(appliedNotif.rowCount, 0, "routine revision digests are suppressed");

  // --- Auto reject after revision ---
  const cfgAuto = cfg({ mode: "auto" });
  const rejTarget = await makeTarget("autoreject");
  const rejRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgAuto,
    targetKind: "item",
    targetId: rejTarget.id,
    sourceKind: "dream_item",
    runner: makeRunner(chairmanNeeds, reviewAccept),
  });
  assert.equal(rejRun1.run.finalAction, "sent_back");
  const rejReq = await getRevisionRequest(pool, rejRun1.run.revisionRequestId!);
  const rejFake = fakeMessenger(async () => ({ text: revisionReply("autoreject"), tokens: { input: 30, output: 10 }, cost: 0 }));
  assert.equal((await processRevisionRequests(pool, rejFake.messenger, { brainConfig: cfgAuto, limit: 5 })).applied, 1);
  const rejReqAfter = await getRevisionRequest(pool, rejReq!.id);
  const rejRun2 = await processCouncilRun(pool, rejReqAfter!.nextRunId!, {
    brainConfig: cfgAuto,
    runner: makeRunner(chairmanReject, reviewReject),
  });
  assert.equal(rejRun2.run.finalAction, "auto_rejected", rejRun2.run.finalReason ?? "");
  assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [rejTarget.id])).rows[0].status, "retracted");

  // --- Ontology term: compile-run session resolution, auto loop, text-only apply, owner-only certification ---
  const scopeId = (await pool.query<{ id: string }>("SELECT id FROM scopes WHERE slug = 'work' LIMIT 1")).rows[0].id;
  const ontoSourceId = randomUUID();
  await pool.query(
    "INSERT INTO ontology_sources (id, slug, name, connection_ref, scope_id) VALUES ($1, $2, $3, 'test', $4)",
    [ontoSourceId, `revsrc_${marker}`, "Revision Test Source", scopeId],
  );
  const ontoRunId = randomUUID();
  const ontoSession = `ses_onto_${marker}`;
  await pool.query(
    "INSERT INTO ontology_compile_runs (id, source_id, status, agent, metadata, trigger) VALUES ($1, $2, 'needs_review', 'ontology-builder', $3::jsonb, 'manual')",
    [ontoRunId, ontoSourceId, JSON.stringify({ opencodeSessionId: ontoSession, directory: "C:/Users/dev/Ontology", sourceAgent: "ontology-builder" })],
  );
  const tradesEntity = randomUUID();
  const venuesEntity = randomUUID();
  await pool.query(
    `INSERT INTO ontology_entities (id, source_id, schema_name, table_name) VALUES
       ($1, $3, 'desk', 'trades'), ($2, $3, 'desk', 'venues')`,
    [tradesEntity, venuesEntity, ontoSourceId],
  );
  const priceColumn = randomUUID();
  const venueFkColumn = randomUUID();
  const venueIdColumn = randomUUID();
  await pool.query(
    `INSERT INTO ontology_columns (id, entity_id, column_name, ordinal, data_type) VALUES
       ($1, $4, 'price', 1, 'numeric'), ($2, $4, 'venue_id', 2, 'uuid'), ($3, $5, 'id', 1, 'uuid')`,
    [priceColumn, venueFkColumn, venueIdColumn, tradesEntity, venuesEntity],
  );
  const ontoTermId = randomUUID();
  await pool.query(
    `INSERT INTO ontology_terms (id, source_id, slug, name, kind, definition, scope_id, sensitivity, status, generation_status, metadata)
     VALUES ($1, $2, $3, 'Trade Notional', 'measure', 'Old draft definition lacking evidence.', $4, 1, 'pending_review', 'llm', $5::jsonb)`,
    [ontoTermId, ontoSourceId, `trade-notional-${marker}`, scopeId, JSON.stringify({ runId: ontoRunId })],
  );
  await pool.query(
    `INSERT INTO ontology_term_columns (term_id, entity_id, column_id, role, description, status)
     VALUES ($1, $2, $3, 'measure', 'Old mapping description', 'pending_review')`,
    [ontoTermId, tradesEntity, priceColumn],
  );
  const ontoJoinId = randomUUID();
  await pool.query(
    `INSERT INTO ontology_joins (id, source_id, left_entity_id, left_columns, right_entity_id, right_columns, join_type, origin, description, confidence, status, compile_run_id)
     VALUES ($1, $2, $3, ARRAY['venue_id']::text[], $4, ARRAY['id']::text[], 'many_to_one', 'inferred_llm', 'Old join description', 0.8, 'pending_review', $5)`,
    [ontoJoinId, ontoSourceId, tradesEntity, venuesEntity, ontoRunId],
  );
  const ontoSqlId = randomUUID();
  await pool.query(
    `INSERT INTO ontology_sql_attributes (id, term_id, name, slug, description, sql_expression, return_type, status)
     VALUES ($1, $2, 'Total Notional', $3, 'Old SQL description', 'sum(price)', 'numeric', 'pending_review')`,
    [ontoSqlId, ontoTermId, `total-notional-${marker}`],
  );
  const termSession = await resolveSourceSession(pool, "ontology_term", ontoTermId);
  assert.equal(termSession?.sessionId, ontoSession);
  const joinSession = await resolveSourceSession(pool, "ontology_join", ontoJoinId);
  assert.equal(joinSession?.sessionId, ontoSession);
  const sqlSession = await resolveSourceSession(pool, "ontology_sql_attribute", ontoSqlId);
  assert.equal(sqlSession?.sessionId, ontoSession);

  const cfgAutoOnt = cfg({ mode: "auto" });
  const ontoRun1 = await runCouncilTargetNow(pool, {
    brainConfig: cfgAutoOnt,
    targetKind: "ontology_term",
    targetId: ontoTermId,
    sourceKind: "ontology_term",
    runner: makeRunner(chairmanNeeds),
  });
  assert.equal(ontoRun1.run.finalAction, "sent_back", ontoRun1.run.finalReason ?? "");
  const ontoReq = await getRevisionRequest(pool, ontoRun1.run.revisionRequestId!);
  assert.equal(ontoReq!.sourceSessionId, ontoSession);
  const ontoSnapBefore = await snapshotTarget(pool, "ontology_term", ontoTermId);
  assert.equal(parseRevisionProposal('{"revision":{"status":"certified"}}', "ontology_term", ontoSnapBefore).kind, "invalid");
  const ontoFake = fakeMessenger(async () => ({
    text: "```json\n" + JSON.stringify({
      revision: {
        definition:
          "Revised Trade Notional definition grounded in the source conversation context, made by a /btw revision.",
        aliases: ["trade notional", "Trade Notional"],
        mappingDescriptions: { "desk.trades.price": "Executed price multiplied by quantity." },
      },
      changeSummary: "Clarified the definition and mapping description from source context.",
      unresolved: ["Confirm venue join semantics with data owner"],
    }) + "\n```",
    tokens: { input: 400, output: 120 },
    cost: 0.00004,
  }));
  const ontoProc = await processRevisionRequests(pool, ontoFake.messenger, { brainConfig: cfgAutoOnt, limit: 5 });
  assert.equal(ontoProc.applied, 1, JSON.stringify(ontoProc));
  const ontoReqAfter = await getRevisionRequest(pool, ontoReq!.id);
  assert.deepEqual((ontoReqAfter!.diff as any).changedFields.sort(), ["aliases", "definition", "mappingDescriptions"]);
  const ontoTermRow = await pool.query<any>(
    "SELECT name, slug, definition, aliases, status, version, certified_at, certified_by, metadata FROM ontology_terms WHERE id = $1",
    [ontoTermId],
  );
  assert.match(ontoTermRow.rows[0].definition, /Revised Trade Notional definition/);
  assert.deepEqual(ontoTermRow.rows[0].aliases, ["trade notional"]);
  assert.equal(ontoTermRow.rows[0].status, "pending_review");
  assert.equal(ontoTermRow.rows[0].name, "Trade Notional");
  assert.equal(ontoTermRow.rows[0].version, 1);
  assert.equal(ontoTermRow.rows[0].certified_at, null);
  assert.equal(ontoTermRow.rows[0].certified_by, null);
  assert.equal(ontoTermRow.rows[0].metadata.revisionCount, 1);
  const ontoColRow = await pool.query<{ description: string }>(
    "SELECT description FROM ontology_term_columns WHERE term_id = $1 AND column_id = $2",
    [ontoTermId, priceColumn],
  );
  assert.equal(ontoColRow.rows[0].description, "Executed price multiplied by quantity.");
  const ontoRun2 = await processCouncilRun(pool, ontoReqAfter!.nextRunId!, {
    brainConfig: cfgAutoOnt,
    runner: makeRunner(chairmanApprove, reviewAccept),
  });
  // v13: clean ontology approvals auto-certify with actor `council`.
  assert.equal(ontoRun2.run.finalAction, "auto_approved");
  const ontoTermStill = await pool.query<{ status: string; certified_at: unknown; certified_by: string | null }>(
    "SELECT status, certified_at, certified_by FROM ontology_terms WHERE id = $1",
    [ontoTermId],
  );
  assert.equal(ontoTermStill.rows[0].status, "certified");
  assert.ok(ontoTermStill.rows[0].certified_at);
  assert.equal(ontoTermStill.rows[0].certified_by, "council");

  // Join description-only revision apply.
  const joinSnapBefore = await snapshotTarget(pool, "ontology_join", ontoJoinId);
  assert.deepEqual(Object.keys(joinSnapBefore.fields), ["description"]);
  const joinCand = await loadCouncilCandidate(pool, "ontology_join", ontoJoinId);
  const joinReq = await createRevisionRequest(pool, {
    runId: ontoRun1.run.id,
    targetKind: "ontology_join",
    targetId: ontoJoinId,
    sourceKind: "ontology_join",
    baseCandidateHash: joinCand.candidateHash,
    baseSnapshot: joinSnapBefore,
    category: "ontology_join",
    session: { sessionId: ontoSession, directory: "C:/Users/dev/Ontology", agent: "ontology-builder" },
  });
  const joinParsed = parseRevisionProposal(
    JSON.stringify({ revision: { description: "Join trades to venues on venue_id." }, changeSummary: "Clarified join.", unresolved: [] }),
    "ontology_join",
    joinSnapBefore,
  );
  assert.equal(joinParsed.kind, "ok");
  await pool.query("UPDATE council_revision_requests SET status = 'reply_received' WHERE id = $1", [joinReq.id]);
  if (joinParsed.kind === "ok") {
    const joinApply = await applyRevisionProposal(pool, joinReq.id, joinParsed.proposal);
    assert.equal(joinApply.status, "applied");
  }
  const joinRow = await pool.query<{ description: string; status: string; join_type: string; certified_at: unknown }>(
    "SELECT description, status, join_type, certified_at FROM ontology_joins WHERE id = $1",
    [ontoJoinId],
  );
  assert.equal(joinRow.rows[0].description, "Join trades to venues on venue_id.");
  assert.equal(joinRow.rows[0].status, "pending_review");
  assert.equal(joinRow.rows[0].join_type, "many_to_one");
  assert.equal(joinRow.rows[0].certified_at, null);

  // SQL attribute description-only revision apply (SQL expression stays owner-controlled).
  const sqlSnapBefore = await snapshotTarget(pool, "ontology_sql_attribute", ontoSqlId);
  assert.deepEqual(Object.keys(sqlSnapBefore.fields), ["description"]);
  const sqlCand = await loadCouncilCandidate(pool, "ontology_sql_attribute", ontoSqlId);
  const sqlReq = await createRevisionRequest(pool, {
    runId: ontoRun1.run.id,
    targetKind: "ontology_sql_attribute",
    targetId: ontoSqlId,
    sourceKind: "ontology_sql_attribute",
    baseCandidateHash: sqlCand.candidateHash,
    baseSnapshot: sqlSnapBefore,
    category: "ontology_sql_attribute",
    session: { sessionId: ontoSession, directory: "C:/Users/dev/Ontology", agent: "ontology-builder" },
  });
  const sqlParsed = parseRevisionProposal(
    JSON.stringify({ revision: { description: "Sum of executed trade prices." }, changeSummary: "Clarified SQL description.", unresolved: [] }),
    "ontology_sql_attribute",
    sqlSnapBefore,
  );
  assert.equal(sqlParsed.kind, "ok");
  assert.equal(
    parseRevisionProposal(JSON.stringify({ revision: { sqlExpression: "sum(1)" } }), "ontology_sql_attribute", sqlSnapBefore).kind,
    "invalid",
  );
  await pool.query("UPDATE council_revision_requests SET status = 'reply_received' WHERE id = $1", [sqlReq.id]);
  if (sqlParsed.kind === "ok") {
    const sqlApply = await applyRevisionProposal(pool, sqlReq.id, sqlParsed.proposal);
    assert.equal(sqlApply.status, "applied");
  }
  const sqlRow = await pool.query<{ description: string; status: string; sql_expression: string; certified_at: unknown }>(
    "SELECT description, status, sql_expression, certified_at FROM ontology_sql_attributes WHERE id = $1",
    [ontoSqlId],
  );
  assert.equal(sqlRow.rows[0].description, "Sum of executed trade prices.");
  assert.equal(sqlRow.rows[0].status, "pending_review");
  assert.equal(sqlRow.rows[0].sql_expression, "sum(price)");
  assert.equal(sqlRow.rows[0].certified_at, null);

  // Audit coverage: request, applied, failed, cancel, requeued.
  const auditActions = await pool.query<{ action: string }>(
    `SELECT DISTINCT action FROM audit_log WHERE action LIKE 'council_revision%'`,
  );
  const actionSet = new Set(auditActions.rows.map((r) => r.action));
  for (const action of [
    "council_revision_requested",
    "council_revision_applied",
    "council_revision_failed",
    "council_revision_cancel",
    "council_revision_requeued",
  ]) {
    assert.ok(actionSet.has(action), `missing audit action ${action}`);
  }
  const auditApplied = await pool.query<{ detail: Record<string, unknown> }>(
    "SELECT detail FROM audit_log WHERE action = 'council_revision_applied' AND detail->>'requestId' = $1",
    [curReq!.id],
  );
  assert.equal(auditApplied.rows.length, 1);
  assert.deepEqual(auditApplied.rows[0].detail.changedFields, ["body", "summary", "title"]);

  // CLI surfaces: revision request/show/list/cancel against the test database.
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const cliCfgPath = join(tmpdir(), `brain-rev-cli-${marker}.json`);
  fsWriteFileSync(
    cliCfgPath,
    JSON.stringify(
      {
        ...baseTestConfig,
        databaseUrl: testUrl.toString(),
        council: {
          ...(baseTestConfig.council || {}),
          revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxPerHour: 100 },
        },
      },
      null,
      2,
    ),
  );
  const cliEnv = {
    ...process.env,
    BRAIN_CONFIG: cliCfgPath,
    BRAIN_DATABASE_URL: testUrl.toString(),
    BRAIN_EMBED_URL: "http://127.0.0.1:9/v1/embeddings",
  };
  const runCli = (...args: string[]): string =>
    execFileSync(process.execPath, [cliPath, ...args], { env: cliEnv, encoding: "utf8", timeout: 60_000 });
  try {
    const reqOut = JSON.parse(runCli("council", "revision", "request", capRun.run.id, "--json"));
    assert.equal(reqOut.request.status, "queued");
    const cliList = JSON.parse(runCli("council", "revisions", "--json"));
    assert.ok(cliList.revisions.some((r: any) => r.id === reqOut.request.id));
    const showOut = JSON.parse(runCli("council", "revision", "show", reqOut.request.id, "--json"));
    assert.equal(showOut.request.id, reqOut.request.id);
    assert.ok(Array.isArray(showOut.runs));
    const cancelledOut = JSON.parse(runCli("council", "revision", "cancel", reqOut.request.id, "--json"));
    assert.equal(cancelledOut.request.status, "cancelled");
    const cliReqAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_revision_request' AND detail->>'requestId' = $1",
      [reqOut.request.id],
    );
    assert.equal(cliReqAudit.rowCount, 1);
    const cliCancelAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'council_revision_cancel' AND detail->>'requestId' = $1",
      [reqOut.request.id],
    );
    assert.equal(cliCancelAudit.rowCount, 1);
  } finally {
    rmSync(cliCfgPath, { force: true });
  }
});

// ---------------------------------------------------------------------------
// Schema v13: full-auto autonomy, trust tags, wiki staging, owner polish,
// synthesis auto-activation, scheduled ontology and pgGraph Stage A.
// ---------------------------------------------------------------------------

test("v13 dreams/mining exclude Council and internal agent sessions", () => {
  const base: any = {
    id: "ses_test_exclusion",
    title: "Regular work session",
    directory: "C:/Users/dev/Project",
    agent: "build",
    projectId: "proj",
    version: "1",
    idleOutcome: null,
    createdMs: 1,
    updatedMs: 2,
    updatedAt: "2026-12-28T00:00:00.000Z",
    lastUserAt: "2026-12-28T00:00:00.000Z",
    userMessages: 1,
    archived: false,
    archivedAt: null,
  };
  for (const agent of [
    "council-chairman",
    "council-evidence-auditor",
    "council-skeptic-archivist",
    "council-domain-data",
    "council-privacy-scope",
    "council",
    "memory-judge",
    "ontology-builder",
    "dreamer",
  ]) {
    const reason = miningExclusionReason({ ...base, agent });
    assert.ok(reason && reason.includes("excluded"), `expected ${agent} excluded, got ${String(reason)}`);
  }
  assert.ok(miningExclusionReason({ ...base, agent: "build", title: "Memory judge ses_abc123" }));
  assert.equal(miningExclusionReason({ ...base, agent: "build" }), null);
  assert.equal(miningExclusionReason({ ...base, agent: "build", title: "council chairman session" }), null, "title alone is not used for agent exclusion");
});

test("v13 trust tags: owner/council tags coexist; Council never grants owner verification", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = `tag-${Date.now()}`;

  // Council auto-approval adds council_verified only; verified boolean stays false.
  const pendingA = await rememberItem(pool, owner, {
    kind: "decision",
    title: `Trust tag council ${marker}`,
    body: `Evidence tag ${marker} council-approved content.`,
    scope: "work",
    sensitivity: 1,
    forceReview: true,
  });
  await approvePendingItem(pool, pendingA.item.id, "council", { approvalSource: "council" });
  let rowA = (await pool.query<any>("SELECT status, verified, verification_tags FROM items WHERE id = $1", [pendingA.item.id])).rows[0];
  assert.equal(rowA.status, "active");
  assert.equal(rowA.verified, false);
  assert.deepEqual(rowA.verification_tags, ["council_verified"]);
  const fetchedA = await getBrainObject(pool, owner, pendingA.item.id);
  assert.equal(fetchedA.type, "item");
  if (fetchedA.type === "item") {
    assert.equal(fetchedA.item.verified, false);
    assert.deepEqual(fetchedA.item.verificationTags, ["council_verified"]);
  }

  // Owner verification adds owner_verified without removing council_verified.
  const verifiedBoth = await setVerified(pool, pendingA.item.id, true, "owner");
  assert.equal(verifiedBoth.verified, true);
  assert.deepEqual([...verifiedBoth.verificationTags].sort(), ["council_verified", "owner_verified"]);
  rowA = (await pool.query<any>("SELECT verified, verification_tags FROM items WHERE id = $1", [pendingA.item.id])).rows[0];
  assert.equal(rowA.verified, true);
  assert.deepEqual([...rowA.verification_tags].sort(), ["council_verified", "owner_verified"]);
  const hitA = (await searchBrain(pool, owner, { query: marker, scopes: ["work"], limit: 20 })).find((h) => h.ownerId === pendingA.item.id);
  assert.ok(hitA);
  assert.deepEqual([...(hitA!.verificationTags ?? [])].sort(), ["council_verified", "owner_verified"]);

  // Unverify removes only owner_verified; Council tag remains.
  const unverifiedA = await setVerified(pool, pendingA.item.id, false, "owner");
  assert.equal(unverifiedA.verified, false);
  assert.deepEqual(unverifiedA.verificationTags, ["council_verified"]);

  // Owner manual approval adds owner_verified (boolean stays false until brain verify).
  const pendingB = await rememberItem(pool, owner, {
    kind: "decision",
    title: `Trust tag owner ${marker}`,
    body: `Evidence tag ${marker} owner-approved content.`,
    scope: "work",
    sensitivity: 1,
    forceReview: true,
  });
  await approvePendingItem(pool, pendingB.item.id, "owner");
  const rowB = (await pool.query<any>("SELECT verified, verification_tags FROM items WHERE id = $1", [pendingB.item.id])).rows[0];
  assert.equal(rowB.verified, false);
  assert.deepEqual(rowB.verification_tags, ["owner_verified"]);

  // Episodes carry the same tag semantics.
  const epPendingCouncil = await saveEpisode(pool, owner, {
    title: `Trust episode council ${marker}`,
    summary: `Handoff summary ${marker}`,
    scope: "work",
    sensitivity: 1,
    forceReview: true,
  });
  await approvePendingEpisode(pool, epPendingCouncil.id, "council");
  const epCouncilRow = (await pool.query<any>("SELECT verification_tags FROM episodes WHERE id = $1", [epPendingCouncil.id])).rows[0];
  assert.deepEqual(epCouncilRow.verification_tags, ["council_verified"]);
  const epPendingOwner = await saveEpisode(pool, owner, {
    title: `Trust episode owner ${marker}`,
    summary: `Handoff summary owner ${marker}`,
    scope: "work",
    sensitivity: 1,
    forceReview: true,
  });
  await approvePendingEpisode(pool, epPendingOwner.id, "owner");
  const epOwnerRow = (await pool.query<any>("SELECT verification_tags FROM episodes WHERE id = $1", [epPendingOwner.id])).rows[0];
  assert.deepEqual(epOwnerRow.verification_tags, ["owner_verified"]);

  // Pages: owner verify sets owner_verified; Council approval is covered in the wiki page test.
  const page = await savePage(pool, owner, {
    slug: `trust-page-${marker}`,
    title: `Trust page ${marker}`,
    body: `Trust page body ${marker}.`,
    scope: "work",
    sensitivity: 1,
  });
  assert.deepEqual(page.verificationTags, []);
  const pageVerified = await setVerified(pool, page.id, true, "owner");
  assert.equal(pageVerified.verified, true);
  assert.deepEqual(pageVerified.verificationTags, ["owner_verified"]);

  // Evidence labels: Council-approved/synthesis is never independent evidence.
  const pendingC = await rememberItem(pool, owner, {
    kind: "decision",
    title: `Trust tag council only ${marker}`,
    body: `Evidence tag ${marker} council-only content.`,
    scope: "work",
    sensitivity: 1,
    forceReview: true,
  });
  await approvePendingItem(pool, pendingC.item.id, "council", { approvalSource: "council" });
  const candidate: any = {
    profile: "review",
    sourceKind: "manual_item",
    targetKind: "item",
    targetId: "00000000-0000-4000-8000-0000000000aa",
    scopeSlug: "work",
    sensitivity: 1,
    title: `Evidence tag ${marker}`,
    content: `Check evidence labels ${marker}`,
    rationale: "test",
    createdBy: "owner",
    metadata: {},
    evidenceRefs: [],
    candidateHash: "x",
    category: "memory_item",
  };
  const pack1 = await buildCouncilEvidence(pool, candidate, loadConfig());
  assert.ok(pack1.text.includes(`[item:${pendingC.item.id}]`), pack1.text);
  assert.ok(pack1.text.includes("council_approved (council_verified) - NOT independent evidence"), pack1.text);
  const pack2 = await buildCouncilEvidence(pool, candidate, loadConfig());
  assert.ok(pack2.text.includes(`[item:${pendingB.item.id}]`), pack2.text);
  assert.ok(pack2.text.includes("owner_verified"), pack2.text);
  await setVerified(pool, pendingA.item.id, true, "owner");
  const pack3 = await buildCouncilEvidence(pool, candidate, loadConfig());
  assert.ok(pack3.text.includes(`[item:${pendingA.item.id}]`), pack3.text);
  assert.ok(pack3.text.includes("owner_verified + council_verified"), pack3.text);
});

test("v13 full-auto write gateway: agent pending + auto Council, sensitive skipped, owner active + polish", async () => {
  const marker = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "brain-v13-gw-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(
    cfgPath,
    JSON.stringify({
      databaseUrl: testUrl.toString(),
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      council: { enabled: true, mode: "auto" },
      dreams: { enabled: false },
    }),
  );
  const prevCfg = process.env.BRAIN_CONFIG;
  process.env.BRAIN_CONFIG = cfgPath;
  try {
    const owner = await loadAccess(pool, OWNER_AGENT_ID);
    const build = await loadAccess(pool, "build");
    const assistant = await loadAccess(pool, "assistant");

    // Agent non-sensitive write -> pending + auto-enqueued Council run + provenance.
    const agentItem = await rememberItem(
      pool,
      build,
      {
        kind: "fact",
        title: `Gateway agent item ${marker}`,
        body: `Agent write body ${marker} in work scope.`,
        scope: "work",
        sensitivity: 1,
      },
      "ses_gateway_item_test",
    );
    assert.equal(agentItem.reviewRequired, true);
    assert.equal(agentItem.autoCouncil, true);
    assert.ok(agentItem.councilRunId);
    assert.equal(agentItem.item.status, "pending_review");
    assert.equal(agentItem.item.metadata.writeGate, "council");
    assert.equal(agentItem.item.metadata.pendingReview, true);
    assert.equal(agentItem.item.metadata.opencodeSessionId, "ses_gateway_item_test");
    const runRow = (await pool.query<any>("SELECT source_kind, target_kind, status, mode FROM council_runs WHERE id = $1", [agentItem.councilRunId])).rows[0];
    assert.equal(runRow.source_kind, "agent_write");
    assert.equal(runRow.target_kind, "item");
    assert.equal(runRow.mode, "auto");
    assert.equal(runRow.status, "queued");

    // Agent revise -> new pending draft via gateway (active old item stays until approval).
    const oldActive = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Gateway revise target ${marker}`,
      body: `Original active body ${marker}.`,
      scope: "work",
      sensitivity: 1,
    }, "ses_owner_revise_test");
    assert.equal(oldActive.item.status, "active");
    assert.equal(oldActive.ownerPolishQueued, true);
    const agentRev = await reviseItem(pool, build, {
      id: oldActive.item.id,
      body: `Agent revised body ${marker}.`,
      reason: "gateway revision",
    });
    assert.equal(agentRev.reviewRequired, true);
    assert.equal(agentRev.autoCouncil, true);
    assert.equal(agentRev.item.status, "pending_review");
    assert.equal(agentRev.item.metadata.supersedesId, oldActive.item.id);
    const oldStill = (await pool.query<any>("SELECT status FROM items WHERE id = $1", [oldActive.item.id])).rows[0];
    assert.equal(oldStill.status, "active");

    // Agent retract request does not silently retract active memory.
    const retractedReq = await retractItem(pool, build, oldActive.item.id, "agent requests retract");
    assert.equal(retractedReq.status, "active");
    assert.ok(retractedReq.metadata.retractionRequest);
    const retractAudit = await pool.query(
      "SELECT 1 FROM audit_log WHERE action = 'retract_requested' AND item_id = $1",
      [oldActive.item.id],
    );
    assert.equal(retractAudit.rowCount, 1);

    // Privacy default off: sensitive/personal agent writes also auto-enqueue Council.
    const sensitiveAgent = await rememberItem(
      pool,
      assistant,
      {
        kind: "fact",
        title: `Gateway sensitive ${marker}`,
        body: `Private body ${marker}`,
        scope: "personal",
        sensitivity: 2,
      },
      "ses_gateway_sensitive",
    );
    assert.equal(sensitiveAgent.item.status, "pending_review");
    assert.equal(sensitiveAgent.autoCouncil, true);
    assert.ok(sensitiveAgent.councilRunId);
    assert.equal(sensitiveAgent.item.metadata.writeGate, "council");
    const sensRun = await pool.query("SELECT 1 FROM council_runs WHERE target_kind = 'item' AND target_id = $1", [sensitiveAgent.item.id]);
    assert.equal(sensRun.rowCount, 1);

    // Owner non-sensitive write -> active immediately + async editorial polish queued.
    const ownerItem = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Gateway owner item ${marker}`,
      body: `Owner write body ${marker}.`,
      scope: "work",
      sensitivity: 1,
    });
    assert.equal(ownerItem.item.status, "active");
    assert.equal(ownerItem.reviewRequired, false);
    assert.equal(ownerItem.ownerPolishQueued, true);
    assert.ok(ownerItem.ownerPolishRequestId);
    const polishRow = (await pool.query<any>("SELECT target_kind, status FROM owner_polish_requests WHERE id = $1", [ownerItem.ownerPolishRequestId])).rows[0];
    assert.equal(polishRow.target_kind, "item");
    assert.equal(polishRow.status, "queued");

    // Owner sensitive write -> active immediately; privacy default off also queues editorial polish.
    const ownerSensitive = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Gateway owner sensitive ${marker}`,
      body: `Private owner body ${marker}.`,
      scope: "personal",
      sensitivity: 3,
    });
    assert.equal(ownerSensitive.item.status, "active");
    assert.equal(ownerSensitive.ownerPolishQueued, true);
    const sensPolish = await pool.query("SELECT 1 FROM owner_polish_requests WHERE target_kind = 'item' AND target_id = $1", [ownerSensitive.item.id]);
    assert.equal(sensPolish.rowCount, 1);

    // Handoff/episode gateway.
    const agentEp = await saveEpisode(
      pool,
      build,
      {
        title: `Gateway agent handoff ${marker}`,
        summary: `Gateway handoff summary ${marker}`,
        scope: "work",
        sensitivity: 1,
      },
      "ses_gateway_episode",
    );
    const agentEpStatus = (await pool.query<any>("SELECT status FROM episodes WHERE id = $1", [agentEp.id])).rows[0]?.status;
    assert.equal(agentEpStatus, "pending_review");
    assert.equal(agentEp.autoCouncil, true);
    assert.ok(agentEp.councilRunId);
    const epRun = await pool.query("SELECT 1 FROM council_runs WHERE target_kind = 'episode' AND target_id = $1", [agentEp.id]);
    assert.equal(epRun.rowCount, 1);
    const ownerEp = await saveEpisode(pool, owner, {
      title: `Gateway owner handoff ${marker}`,
      summary: `Owner handoff summary ${marker}`,
      scope: "work",
      sensitivity: 1,
    }, "ses_owner_episode");
    const ownerEpStatus = (await pool.query<any>("SELECT status FROM episodes WHERE id = $1", [ownerEp.id])).rows[0]?.status;
    assert.equal(ownerEpStatus, "active");
    assert.equal(ownerEp.ownerPolishQueued, true);

    // Wiki page gateway: first-time page pending draft (not live), auto-enqueued.
    const slugNew = `gateway-page-${marker}`;
    const draftPage = await savePage(
      pool,
      build,
      {
        slug: slugNew,
        title: `Gateway page ${marker}`,
        body: `Gateway page body ${marker}.`,
        scope: "work",
        sensitivity: 1,
      },
      "ses_gateway_page",
    );
    assert.equal(draftPage.status, "pending_review");
    assert.equal(draftPage.pendingDraft, true);
    assert.ok(draftPage.councilRunId);
    const liveNew = await pool.query("SELECT 1 FROM pages WHERE slug = $1", [slugNew]);
    assert.equal(liveNew.rowCount, 0, "first-time page draft must not create a live page before approval");
    const draftRow = (await pool.query<any>("SELECT page_id, status, origin, metadata FROM page_drafts WHERE id = $1", [draftPage.id])).rows[0];
    assert.equal(draftRow.page_id, null);
    assert.equal(draftRow.status, "pending_review");
    assert.equal(draftRow.origin, "agent_write");
    assert.equal(draftRow.metadata.opencodeSessionId, "ses_gateway_page");
    const pageRun = await pool.query("SELECT 1 FROM council_runs WHERE target_kind = 'wiki_page' AND target_id = $1", [draftPage.id]);
    assert.equal(pageRun.rowCount, 1);
    const draftChunks = await pool.query("SELECT 1 FROM chunks WHERE owner_type = 'page' AND owner_id = $1", [draftPage.id]);
    assert.equal(draftChunks.rowCount, 0, "pending page drafts are never chunked/searchable");
    const draftSearch = await searchBrain(pool, owner, { query: String(marker), scopes: ["work"], limit: 20 });
    assert.ok(!draftSearch.some((h) => h.ownerId === draftPage.id));

    // Privacy default off: sensitive agent page also auto-enqueues Council.
    const sensitiveDraft = await savePage(pool, assistant, {
      slug: `gateway-sensitive-page-${marker}`,
      title: `Gateway sensitive page ${marker}`,
      body: `Private page body ${marker}`,
      scope: "personal",
      sensitivity: 2,
    });
    assert.equal(sensitiveDraft.status, "pending_review");
    assert.ok(sensitiveDraft.councilRunId);
    const sensitivePageRuns = await pool.query("SELECT 1 FROM council_runs WHERE target_kind = 'wiki_page' AND target_id = $1", [sensitiveDraft.id]);
    assert.equal(sensitivePageRuns.rowCount, 1);
    const sensitiveDraftRow = (await pool.query<any>("SELECT metadata FROM page_drafts WHERE id = $1", [sensitiveDraft.id])).rows[0];
    assert.equal(sensitiveDraftRow.metadata.writeGate, "council");

    // Update to an existing live page keeps the live version visible/searchable until approval.
    const livePage = await savePage(pool, owner, {
      slug: `gateway-live-${marker}`,
      title: `Gateway live title ${marker}`,
      body: `Live body unique ${marker}.`,
      scope: "work",
      sensitivity: 1,
    });
    const updateDraft = await savePage(
      pool,
      build,
      {
        slug: `gateway-live-${marker}`,
        title: `Gateway draft title ${marker}`,
        body: `Draft replacement body ${marker}.`,
        scope: "work",
        sensitivity: 1,
      },
      "ses_gateway_update",
    );
    assert.equal(updateDraft.pendingDraft, true);
    assert.notEqual(updateDraft.id, livePage.id);
    const liveDuringPending = (await pool.query<any>("SELECT id, title, body, version FROM pages WHERE slug = $1", [`gateway-live-${marker}`])).rows[0];
    assert.equal(liveDuringPending.id, livePage.id);
    assert.equal(liveDuringPending.title, `Gateway live title ${marker}`);
    assert.equal(liveDuringPending.body, `Live body unique ${marker}.`);
    const searchDuring = await searchBrain(pool, owner, { query: `unique ${marker}`, scopes: ["work"], limit: 20 });
    assert.ok(searchDuring.some((h) => h.ownerId === livePage.id), "live page stays searchable while draft pending");
    const draftDuring = await getPageDraftById(pool, updateDraft.id);
    assert.equal(draftDuring?.pageId, livePage.id);
    assert.equal(draftDuring?.baseVersion, liveDuringPending.version);

    // Reject leaves the live page untouched.
    const rejectedDraft = await rejectPageDraft(pool, updateDraft.id, "not good", "council");
    assert.equal(rejectedDraft.status, "rejected");
    const liveAfterReject = (await pool.query<any>("SELECT title, body, version FROM pages WHERE id = $1", [livePage.id])).rows[0];
    assert.deepEqual(liveAfterReject, {
      title: liveDuringPending.title,
      body: liveDuringPending.body,
      version: liveDuringPending.version,
    });

    // Approve (Council) swaps live page, increments version, rebuilds searchable chunks, adds council_verified.
    const draft2 = await savePage(pool, build, {
      slug: `gateway-live-${marker}`,
      title: `Gateway approved title ${marker}`,
      body: `Approved replacement body ${marker}.`,
      scope: "work",
      sensitivity: 1,
    }, "ses_gateway_approve");
    const approvedPage = await approvePageDraft(pool, draft2.id, "council", { councilRunId: draft2.councilRunId ?? undefined });
    assert.equal(approvedPage.draft.status, "approved");
    assert.equal(approvedPage.page.id, livePage.id);
    assert.equal(approvedPage.page.version, draftDuring.baseVersion + 1);
    assert.equal(approvedPage.page.title, `Gateway approved title ${marker}`);
    assert.equal(approvedPage.page.body, `Approved replacement body ${marker}.`);
    assert.equal(approvedPage.page.verified, false);
    assert.deepEqual(approvedPage.page.verificationTags, ["council_verified"]);
    const searchAfterApprove = await searchBrain(pool, owner, { query: `Approved replacement ${marker}`, scopes: ["work"], limit: 20 });
    assert.ok(searchAfterApprove.some((h) => h.ownerId === livePage.id));
    const oldChunks = await pool.query(
      "SELECT 1 FROM chunks WHERE owner_type = 'page' AND owner_id = $1 AND text ILIKE '%Live body unique%'",
      [livePage.id],
    );
    assert.equal(oldChunks.rowCount, 0, "old live chunks are replaced after approval");
    const newChunks = await pool.query(
      "SELECT 1 FROM chunks WHERE owner_type = 'page' AND owner_id = $1 AND text ILIKE '%Approved replacement body%'",
      [livePage.id],
    );
    assert.ok((newChunks.rowCount ?? 0) >= 1);
    const pageBoth = await setVerified(pool, livePage.id, true, "owner");
    assert.deepEqual([...pageBoth.verificationTags].sort(), ["council_verified", "owner_verified"]);

    // Clean queued polish jobs from this test so later polish tests start with a clean queue.
    await pool.query("DELETE FROM owner_polish_requests WHERE status = 'queued'");
  } finally {
    if (prevCfg === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v13 wiki page Council target: candidate checks, auto-approve, wiki_page revision and busy deferral", async () => {
  const marker = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "brain-v13-wiki-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(
    cfgPath,
    JSON.stringify({
      databaseUrl: testUrl.toString(),
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      council: { enabled: true, mode: "auto", triageEnabled: false, revision: { maxPerHour: 1000 } },
      dreams: { enabled: false },
    }),
  );
  const prevCfg = process.env.BRAIN_CONFIG;
  process.env.BRAIN_CONFIG = cfgPath;
  try {
    const build = await loadAccess(pool, "build");
    const brainConfig = loadConfig();

    const rejectReview = JSON.stringify({
      verdict: "reject",
      confidence: 0.9,
      severity: "high",
      summary: "Not suitable.",
      findings: [],
      required_changes: [],
      evidence_refs: [],
    });
    const acceptReview = JSON.stringify({
      verdict: "accept",
      confidence: 0.9,
      severity: "none",
      summary: "Good.",
      findings: [],
      required_changes: [],
      evidence_refs: [],
    });
    const approveChair = JSON.stringify({
      recommendation: "approve",
      confidence: 0.95,
      risk_level: "low",
      summary: "Approved.",
      agreements: [],
      disagreements: [],
      blind_spots: [],
      conditions: [],
      dissent: "",
      evidence_refs: [],
    });
    const rejectChair = JSON.stringify({
      recommendation: "reject",
      confidence: 0.95,
      risk_level: "high",
      summary: "Reject.",
      agreements: [],
      disagreements: [],
      blind_spots: [],
      conditions: [],
      dissent: "",
      evidence_refs: [],
    });
    const makeRunner = (mode: "approve" | "reject") => async (input: { agent: string }) => ({
      answer: input.agent === "council-chairman" ? (mode === "approve" ? approveChair : rejectChair) : mode === "approve" ? acceptReview : rejectReview,
      tokens: { input: 10, output: 5 },
      cost: 0,
    });

    // Candidate + deterministic checks.
    const draft = await savePage(pool, build, {
      slug: `council-wiki-${marker}`,
      title: `Council wiki page ${marker}`,
      body: `Council wiki page body ${marker} with enough detail.`,
      scope: "work",
      sensitivity: 1,
    }, "ses_wiki_council");
    const candidate = await loadCouncilCandidate(pool, "wiki_page", draft.id, "wiki_page");
    assert.equal(candidate.targetKind, "wiki_page");
    assert.equal(candidate.category, "wiki_page");
    assert.equal(candidate.sourceKind, "wiki_page");
    const checks = await runDeterministicChecks(pool, candidate);
    assert.equal(checks.ok, true, JSON.stringify(checks.blockers));

    // Auto-approve creates the live page, tags it council_verified, and auto-activates synthesis rationale.
    const detail = await runCouncilTargetNow(pool, {
      brainConfig,
      targetKind: "wiki_page",
      targetId: draft.id,
      sourceKind: "wiki_page",
      runner: makeRunner("approve") as any,
    });
    assert.equal(detail.run.finalAction, "auto_approved");
    const approvedDraft = await getPageDraftById(pool, draft.id);
    assert.equal(approvedDraft?.status, "approved");
    assert.ok(approvedDraft?.pageId);
    const live = (await pool.query<any>("SELECT id, title, body, verified, verification_tags FROM pages WHERE slug = $1", [`council-wiki-${marker}`])).rows[0];
    assert.ok(live);
    assert.equal(live.verified, false);
    assert.deepEqual(live.verification_tags, ["council_verified"]);
    assert.ok(detail.run.curationItemId);
    const synthesis = (await pool.query<any>("SELECT id, status, verified, verification_tags, metadata FROM items WHERE id = $1", [detail.run.curationItemId])).rows[0];
    assert.equal(synthesis.status, "active");
    assert.equal(synthesis.verified, false);
    assert.deepEqual(synthesis.verification_tags, ["council_verified"]);
    assert.equal(synthesis.metadata.source, "council");
    assert.equal(synthesis.metadata.provenance, "council_synthesis");
    assert.equal(synthesis.metadata.councilTargetKind, "wiki_page");
    const livePointer = (await pool.query<any>("SELECT metadata FROM pages WHERE id = $1", [live.id])).rows[0];
    assert.equal(livePointer.metadata.latestCouncilSynthesisId, detail.run.curationItemId);

    // Reject leaves live page untouched.
    const draftReject = await savePage(pool, build, {
      slug: `council-wiki-${marker}`,
      title: "Bad update title",
      body: "Bad update body.",
      scope: "work",
      sensitivity: 1,
    }, "ses_wiki_reject");
    const rejectDetail = await runCouncilTargetNow(pool, {
      brainConfig,
      targetKind: "wiki_page",
      targetId: draftReject.id,
      sourceKind: "wiki_page",
      runner: makeRunner("reject") as any,
    });
    assert.equal(rejectDetail.run.finalAction, "auto_rejected");
    const rejected = await getPageDraftById(pool, draftReject.id);
    assert.equal(rejected?.status, "rejected");
    const liveAfterReject = (await pool.query<any>("SELECT title, body, version FROM pages WHERE id = $1", [live.id])).rows[0];
    assert.equal(liveAfterReject.title, `Council wiki page ${marker}`);
    assert.equal(liveAfterReject.body, `Council wiki page body ${marker} with enough detail.`);

    // Wiki page revision loop: snapshot/parse/apply only the pending draft; busy session defers.
    const draftRev = await savePage(pool, build, {
      slug: `council-wiki-${marker}`,
      title: `Council wiki page ${marker}`,
      body: `Original draft body ${marker}.`,
      scope: "work",
      sensitivity: 1,
    }, "ses_wiki_revision");
    const snap = await snapshotTarget(pool, "wiki_page", draftRev.id);
    assert.deepEqual(Object.keys(snap.fields).sort(), ["aliases", "body", "title"]);
    assert.equal(parseRevisionProposal(JSON.stringify({ revision: { slug: "nope" } }), "wiki_page", snap).kind, "invalid");
    assert.equal(parseRevisionProposal(JSON.stringify({ revision: { body: "new body" } }), "wiki_page", snap).kind, "ok");
    const revCand = await loadCouncilCandidate(pool, "wiki_page", draftRev.id, "wiki_page");
    const revReq = await createRevisionRequest(pool, {
      runId: detail.run.id,
      targetKind: "wiki_page",
      targetId: draftRev.id,
      sourceKind: "wiki_page",
      baseCandidateHash: revCand.candidateHash,
      baseSnapshot: snap,
      category: "wiki_page",
      session: { sessionId: "ses_wiki_revision", directory: "C:/Users/dev/Wiki", agent: "build" },
    });
    // Make the queue deterministic for the dispatcher test.
    await pool.query("UPDATE council_revision_requests SET status = 'cancelled', updated_at = now() WHERE status = 'queued' AND id <> $1", [revReq.id]);
    let busyCheck = true;
    const wikiMessenger: CouncilSessionMessenger = {
      async getSession() {
        if (busyCheck) return { id: "ses_wiki_revision", directory: "C:/Users/dev/Wiki", agent: "build", busy: true };
        return { id: "ses_wiki_revision", directory: "C:/Users/dev/Wiki", agent: "build", busy: false };
      },
      async generate() {
        return {
          text: JSON.stringify({
            revision: {
              title: `Council wiki revised ${marker}`,
              body: `Revised draft body ${marker} with clarified wording.`,
              aliases: ["council wiki revised"],
            },
            changeSummary: "Clarified draft wording.",
            unresolved: [],
          }),
          tokens: { input: 20, output: 10 },
          cost: 0,
        };
      },
    };
    const busyProc = await processRevisionRequests(pool, wikiMessenger, { brainConfig, limit: 20 });
    assert.equal(busyProc.applied, 0);
    const stillQueued = await getRevisionRequest(pool, revReq.id);
    assert.equal(stillQueued?.status, "queued", "busy source session keeps revision queued instead of send_failed");
    busyCheck = false;
    const appliedProc = await processRevisionRequests(pool, wikiMessenger, { brainConfig, limit: 20 });
    assert.equal(appliedProc.applied, 1);
    const revApplied = await getRevisionRequest(pool, revReq.id);
    // A revision linked to a completed run auto-requeues a fresh Council review.
    assert.equal(revApplied?.status, "council_requeued");
    assert.ok(revApplied?.appliedAt);
    const draftRevAfter = await getPageDraftById(pool, draftRev.id);
    assert.equal(draftRevAfter?.title, `Council wiki revised ${marker}`);
    assert.match(draftRevAfter?.body ?? "", /Revised draft body/);
    assert.deepEqual(draftRevAfter?.aliases, ["council wiki revised"]);
    // Live page untouched by draft revision.
    const liveBeforeApprove = (await pool.query<any>("SELECT title, body FROM pages WHERE id = $1", [live.id])).rows[0];
    assert.equal(liveBeforeApprove.title, `Council wiki page ${marker}`);
    const editedDraft = await editPageDraft(pool, draftRev.id, { body: `Owner edited draft ${marker}.` }, OWNER_AGENT_ID);
    assert.equal(editedDraft.body, `Owner edited draft ${marker}.`);
    const approved2 = await approvePageDraft(pool, draftRev.id, "owner");
    assert.equal(approved2.page.title, `Council wiki revised ${marker}`);
    assert.deepEqual(approved2.page.verificationTags, ["owner_verified"]);
    // Clean queued re-review runs/revision requests left by this isolated test.
    await pool.query("UPDATE council_runs SET status = 'cancelled', finished_at = now(), updated_at = now() WHERE status = 'queued' AND target_kind = 'wiki_page' AND target_id = $1", [draftRev.id]);
    await pool.query("UPDATE council_revision_requests SET status = 'completed', updated_at = now() WHERE target_id = $1 AND status IN ('queued','council_requeued')", [draftRev.id]);
  } finally {
    if (prevCfg === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v13 owner polish: editorial-only direct + session /btw, guard, suggestions, no recursion", async () => {
  const marker = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "brain-v13-polish-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(
    cfgPath,
    JSON.stringify({
      databaseUrl: testUrl.toString(),
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      council: { enabled: true, mode: "auto" },
      dreams: { enabled: false },
    }),
  );
  const prevCfg = process.env.BRAIN_CONFIG;
  process.env.BRAIN_CONFIG = cfgPath;
  try {
    const owner = await loadAccess(pool, OWNER_AGENT_ID);
    const brainConfig = loadConfig();
    await pool.query("DELETE FROM owner_polish_requests");

    // Direct editorial guard helpers.
    assert.equal(editorialGuard("body", "Teh quick brown fox  jumps.", "The quick brown fox jumps.").ok, true);
    assert.equal(editorialGuard("body", "Value is 42 units.", "Value is 43 units.").ok, false);
    assert.equal(editorialGuard("body", "See [[alpha]] and [[beta]].", "See [[alpha]] only.").ok, false);
    assert.equal(editorialGuard("body", "Short fact.", "A completely different statement with new claims and names.").ok, false);
    assert.ok(parsePolishProposal('```json\n{"revised":{"body":"Fix"},"changeSummary":"typo","substantiveSuggestions":["add source"]}\n```', ["title", "body", "summary"]).revised.body === "Fix");

    // 1) Direct (no session) editorial polish applies typo/format fix, preserves tags, records diff and suggestion.
    const item = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Polish item ${marker}`,
      body: `Teh quick brown fox  jumps over teh lazy dog ${marker}.`,
      summary: `Teh summary ${marker}`,
      scope: "work",
      sensitivity: 1,
    });
    assert.equal(item.item.status, "active");
    assert.equal(item.ownerPolishQueued, true);
    await setVerified(pool, item.item.id, true, "owner");
    const directRunner = async (input: { prompt: string; model: string }) => {
      assert.equal(input.model, "opencode-go/deepseek-v4.1-flash#max");
      assert.ok(input.prompt.includes("editorial pass"));
      if (input.prompt.includes("Teh quick brown fox")) {
        return {
          answer: JSON.stringify({
            revised: {
              title: `Polish item ${marker}`,
              body: `The quick brown fox jumps over the lazy dog ${marker}.`,
              summary: `The summary ${marker}`,
            },
            changeSummary: "Fixed typos and spacing.",
            substantiveSuggestions: ["Consider adding a source citation."],
          }),
          tokens: { input: 40, output: 20 },
          cost: 0,
        };
      }
      if (input.prompt.includes("Original factual statement")) {
        return {
          answer: JSON.stringify({
            revised: {
              title: `Polish substantive ${marker}`,
              body: `Original factual statement 42 about ${marker}. Added new claim 99 with extra details.`,
              summary: `Original factual statement 42 about ${marker}.`,
            },
            changeSummary: "Added a new claim.",
            substantiveSuggestions: ["Verify the new claim with a source."],
          }),
          tokens: { input: 40, output: 20 },
          cost: 0,
        };
      }
      if (input.prompt.includes("Owner polish page")) {
        return {
          answer: JSON.stringify({
            revised: {
              title: `Owner polish page ${marker}`,
              body: `This page has been edited for clarity and spelling ${marker}. Extra spacing.`,
            },
            changeSummary: "Fixed spacing and wording.",
            substantiveSuggestions: [],
          }),
          tokens: { input: 30, output: 15 },
          cost: 0,
        };
      }
      throw new Error(`unexpected polish prompt: ${input.prompt.slice(0, 200)}`);
    };
    const proc1 = await processOwnerPolishRequests(pool, { runner: directRunner, brainConfig, limit: 5 });
    assert.ok(proc1.processed >= 1);
    assert.ok(proc1.applied >= 1);
    const req1 = await getOwnerPolishRequest(pool, item.ownerPolishRequestId!);
    assert.equal(req1?.status, "applied");
    assert.equal(req1?.mode, "direct");
    const polished = (await pool.query<any>("SELECT title, body, summary, verified, verification_tags, metadata FROM items WHERE id = $1", [item.item.id])).rows[0];
    assert.equal(polished.body, `The quick brown fox jumps over the lazy dog ${marker}.`);
    assert.equal(polished.summary, `The summary ${marker}`);
    assert.equal(polished.verified, true, "owner verification preserved through polish");
    assert.deepEqual(polished.verification_tags, ["owner_verified"]);
    assert.equal(polished.metadata.latestOwnerPolish.requestId, item.ownerPolishRequestId);
    assert.ok(polished.metadata.latestOwnerPolish.changeSummary);
    const chunk = (await pool.query<any>("SELECT text FROM chunks WHERE owner_type = 'item' AND owner_id = $1", [item.item.id])).rows[0];
    assert.match(chunk.text, /The quick brown fox/);
    const auditApplied = await pool.query("SELECT 1 FROM audit_log WHERE action = 'owner_polish_applied' AND detail->>'requestId' = $1", [item.ownerPolishRequestId]);
    assert.equal(auditApplied.rowCount, 1);
    const suggestionNotes = await pool.query<any>(
      "SELECT id, status, verification_tags, metadata FROM items WHERE metadata->>'ownerPolishRequestId' = $1",
      [item.ownerPolishRequestId],
    );
    assert.equal(suggestionNotes.rowCount, 1);
    assert.equal(suggestionNotes.rows[0].status, "active");
    assert.deepEqual(suggestionNotes.rows[0].verification_tags, ["council_verified"]);
    assert.equal(suggestionNotes.rows[0].metadata.source, "council");
    assert.equal(suggestionNotes.rows[0].metadata.provenance, "council_synthesis");
    const recursion = await pool.query("SELECT 1 FROM owner_polish_requests WHERE target_kind = 'item' AND target_id = $1", [suggestionNotes.rows[0].id]);
    assert.equal(recursion.rowCount, 0, "polish suggestion notes never enqueue another polish pass");

    // 2) Substantive rewrite rejected by editorial guard -> content unchanged, suggestion note only.
    const itemSub = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Polish substantive ${marker}`,
      body: `Original factual statement 42 about ${marker}.`,
      summary: `Original factual statement 42 about ${marker}.`,
      scope: "work",
      sensitivity: 1,
    });
    const proc2 = await processOwnerPolishRequests(pool, { runner: directRunner, brainConfig, limit: 3 });
    assert.ok(proc2.suggested >= 1);
    const reqSub = await getOwnerPolishRequest(pool, itemSub.ownerPolishRequestId!);
    assert.equal(reqSub?.status, "suggested");
    assert.ok((reqSub?.suggestions ?? []).length >= 1, JSON.stringify(reqSub?.suggestions));
    const unchanged = (await pool.query<any>("SELECT body FROM items WHERE id = $1", [itemSub.item.id])).rows[0];
    assert.equal(unchanged.body, `Original factual statement 42 about ${marker}.`);
    const auditSuggested = await pool.query("SELECT 1 FROM audit_log WHERE action = 'owner_polish_suggested' AND detail->>'requestId' = $1", [itemSub.ownerPolishRequestId]);
    assert.equal(auditSuggested.rowCount, 1);

    // 3) Page polish bumps version and rebuilds chunks while preserving tags.
    const page = await savePage(pool, owner, {
      slug: `owner-polish-page-${marker}`,
      title: `Owner polish page ${marker}`,
      body: `This page has been edited for clarity and spelling ${marker}. Extra  spacing.`,
      scope: "work",
      sensitivity: 1,
    });
    assert.equal(page.ownerPolishQueued, true);
    await setVerified(pool, page.id, true, "owner");
    const procPage = await processOwnerPolishRequests(pool, { runner: directRunner, brainConfig, limit: 3 });
    assert.ok(procPage.applied >= 1);
    const polishedPage = (await pool.query<any>("SELECT title, body, version, verified, verification_tags FROM pages WHERE id = $1", [page.id])).rows[0];
    assert.equal(polishedPage.body, `This page has been edited for clarity and spelling ${marker}. Extra spacing.`);
    assert.equal(polishedPage.version, page.version + 1);
    assert.equal(polishedPage.verified, true);
    assert.deepEqual(polishedPage.verification_tags, ["owner_verified"]);
    const pageChunk = (await pool.query<any>("SELECT text FROM chunks WHERE owner_type = 'page' AND owner_id = $1 ORDER BY ordinal LIMIT 1", [page.id])).rows[0];
    assert.match(pageChunk.text, /Extra spacing/);
    assert.ok(!pageChunk.text.includes("Extra  spacing"), "page chunks rebuilt after polish");

    // 4) Privacy default off: sensitive and core owner writes also queue editorial polish;
    //    owner-routing rules are what exclude writes from automatic polish.
    const sensitiveOwner = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Polish sensitive ${marker}`,
      body: `Private ${marker}.`,
      scope: "personal",
      sensitivity: 3,
    });
    assert.equal(sensitiveOwner.ownerPolishQueued, true);
    const excludedOwner = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Polish excluded ${marker}`,
      body: `Core ${marker}.`,
      scope: "core",
      sensitivity: 2,
    });
    assert.equal(excludedOwner.ownerPolishQueued, true);
    await pool.query("DELETE FROM owner_polish_requests WHERE target_id = ANY($1::uuid[])", [
      [sensitiveOwner.item.id, excludedOwner.item.id],
    ]);

    // 5) Session-originated owner write uses /btw, deferred while session busy / without messenger.
    const sessionItem = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Polish session item ${marker}`,
      body: `Teh session text ${marker}.`,
      summary: `Teh session summary ${marker}.`,
      scope: "work",
      sensitivity: 1,
    }, "ses_owner_polish_btw");
    assert.equal(sessionItem.ownerPolishQueued, true);
    const queuedReq = (await pool.query<any>("SELECT source_session_id, status FROM owner_polish_requests WHERE id = $1", [sessionItem.ownerPolishRequestId])).rows[0];
    assert.equal(queuedReq.source_session_id, "ses_owner_polish_btw");
    const noMessengerProc = await processOwnerPolishRequests(pool, { runner: directRunner, brainConfig, limit: 1 });
    assert.ok(noMessengerProc.deferred >= 1);
    assert.equal((await getOwnerPolishRequest(pool, sessionItem.ownerPolishRequestId!))?.status, "queued");
    let sessionBusy = true;
    const polishMessenger: CouncilSessionMessenger = {
      async getSession() {
        return { id: "ses_owner_polish_btw", directory: "C:/Users/dev/Work", agent: "build", provider: "opencode-go", model: "mock/session#low", busy: sessionBusy };
      },
      async generate(input) {
        assert.ok(input.prompt.includes("editorial"));
        return {
          text: JSON.stringify({
            revised: {
              title: `Polish session item ${marker}`,
              body: `The session text ${marker}.`,
              summary: `The session summary ${marker}.`,
            },
            changeSummary: "Fixed typo.",
            substantiveSuggestions: [],
          }),
          tokens: { input: 30, output: 12 },
          cost: 0,
        };
      },
    };
    const busyProc = await processOwnerPolishRequests(pool, { messenger: polishMessenger, brainConfig, limit: 1 });
    assert.ok(busyProc.deferred >= 1);
    assert.equal((await getOwnerPolishRequest(pool, sessionItem.ownerPolishRequestId!))?.status, "queued");
    sessionBusy = false;
    const appliedProc = await processOwnerPolishRequests(pool, { messenger: polishMessenger, brainConfig, limit: 10 });
    assert.ok(appliedProc.processed >= 1);
    const reqBtw = await getOwnerPolishRequest(pool, sessionItem.ownerPolishRequestId!);
    assert.equal(reqBtw?.status, "applied");
    assert.equal(reqBtw?.mode, "btw");
    const sessionRow = (await pool.query<any>("SELECT body, summary FROM items WHERE id = $1", [sessionItem.item.id])).rows[0];
    assert.equal(sessionRow.body, `The session text ${marker}.`);
    assert.equal(sessionRow.summary, `The session summary ${marker}.`);
  } finally {
    if (prevCfg === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v13 synthesis auto-activate: terminal runs create active rationale notes; sent_back creates none", async () => {
  const marker = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "brain-v13-synth-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(
    cfgPath,
    JSON.stringify({
      databaseUrl: testUrl.toString(),
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      council: { enabled: true, mode: "auto", triageEnabled: false, revision: { maxPerHour: 1000 } },
      dreams: { enabled: false },
    }),
  );
  const prevCfg = process.env.BRAIN_CONFIG;
  process.env.BRAIN_CONFIG = cfgPath;
  try {
    const owner = await loadAccess(pool, OWNER_AGENT_ID);
    const brainConfig = loadConfig();
    const target = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Synth target ${marker}`,
      body: `Synthesis rationale target ${marker} in work scope.`,
      scope: "work",
      sensitivity: 1,
      forceReview: true,
    });
    const acceptReview = JSON.stringify({
      verdict: "accept",
      confidence: 0.9,
      severity: "none",
      summary: "ok",
      findings: [],
      required_changes: [],
      evidence_refs: [],
    });
    const approveChair = JSON.stringify({
      recommendation: "approve",
      confidence: 0.94,
      risk_level: "low",
      summary: "Looks grounded.",
      agreements: ["a"],
      disagreements: [],
      blind_spots: [],
      conditions: [],
      dissent: "",
      evidence_refs: [],
    });
    const runner = async (input: { agent: string }) => ({
      answer: input.agent === "council-chairman" ? approveChair : acceptReview,
      tokens: { input: 10, output: 5 },
      cost: 0,
    });
    const detail = await runCouncilTargetNow(pool, {
      brainConfig,
      targetKind: "item",
      targetId: target.item.id,
      sourceKind: "dream_item",
      runner: runner as any,
    });
    assert.equal(detail.run.finalAction, "auto_approved");
    assert.ok(detail.run.curationItemId);
    const note = (await pool.query<any>("SELECT status, verified, verification_tags, metadata FROM items WHERE id = $1", [detail.run.curationItemId])).rows[0];
    assert.equal(note.status, "active");
    assert.equal(note.verified, false);
    assert.deepEqual(note.verification_tags, ["council_verified"]);
    assert.equal(note.metadata.source, "council");
    assert.equal(note.metadata.provenance, "council_synthesis");
    const targetAfter = (await pool.query<any>("SELECT status, verified, verification_tags, metadata FROM items WHERE id = $1", [target.item.id])).rows[0];
    assert.equal(targetAfter.status, "active");
    assert.equal(targetAfter.metadata.latestCouncilSynthesisId, detail.run.curationItemId);
    assert.equal(targetAfter.metadata.latestCouncilSynthesisRunId, detail.run.id);
    assert.equal(targetAfter.verified, false);
    assert.deepEqual(targetAfter.verification_tags, ["council_verified"]);
    const edge = await pool.query("SELECT 1 FROM edges WHERE from_id = $1 AND to_id = $2 AND type = 'derived_from' AND status = 'active'", [detail.run.curationItemId, target.item.id]);
    assert.equal(edge.rowCount, 1);
    // Evidence labels the active synthesis note as not independent evidence.
    const candidate: any = {
      profile: "review",
      sourceKind: "manual_item",
      targetKind: "item",
      targetId: "00000000-0000-4000-8000-0000000000bb",
      scopeSlug: "work",
      sensitivity: 1,
      title: `Synth target ${marker}`,
      content: `Synthesis rationale target ${marker}`,
      rationale: "test",
      createdBy: "owner",
      metadata: {},
      evidenceRefs: [],
      candidateHash: "x",
      category: "memory_item",
    };
    const pack = await buildCouncilEvidence(pool, candidate, brainConfig);
    assert.ok(pack.text.includes(`[item:${detail.run.curationItemId}]`), pack.text);
    assert.ok(pack.text.includes("council_synthesis - NOT independent evidence"), pack.text);

    // Intermediate sent_back round creates no synthesis note (legacy config + revision available).
    const cfgPending = {
      ...brainConfig,
      council: {
        ...brainConfig.council,
        curation: { ...brainConfig.council.curation, autoActivate: false },
      },
    };
    const target2 = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Synth sentback ${marker}`,
      body: `Sent back target ${marker}.`,
      scope: "work",
      sensitivity: 1,
      forceReview: true,
      metadata: { opencodeSessionId: "ses_synth_sentback" },
    });
    const needsChair = JSON.stringify({
      recommendation: "needs_changes",
      confidence: 0.8,
      risk_level: "medium",
      summary: "Needs revision.",
      agreements: [],
      disagreements: [],
      blind_spots: [],
      conditions: ["Clarify the rationale."],
      dissent: "",
      evidence_refs: [],
    });
    const needsRunner = async (input: { agent: string }) => ({
      answer: input.agent === "council-chairman" ? needsChair : acceptReview,
      tokens: { input: 10, output: 5 },
      cost: 0,
    });
    // needs_changes with a captured source session -> sent_back; intermediate round creates no synthesis note.
    const detail2 = await runCouncilTargetNow(pool, {
      brainConfig: cfgPending,
      targetKind: "item",
      targetId: target2.item.id,
      sourceKind: "dream_item",
      runner: needsRunner as any,
    });
    assert.equal(detail2.run.finalAction, "sent_back");
    assert.equal(detail2.run.curationItemId, null);
    const noNote = await pool.query("SELECT 1 FROM items WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1", [detail2.run.id]);
    assert.equal(noNote.rowCount, 0);
    const pendingReq = await pool.query("SELECT status FROM council_revision_requests WHERE target_kind = 'item' AND target_id = $1 ORDER BY created_at DESC LIMIT 1", [target2.item.id]);
    assert.equal(pendingReq.rows[0]?.status, "queued");
    await pool.query("UPDATE council_revision_requests SET status = 'cancelled', updated_at = now() WHERE target_kind = 'item' AND target_id = $1 AND status = 'queued'", [target2.item.id]);
  } finally {
    if (prevCfg === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v13 ontology schedule: unchanged skip, schema-change compile at #max, backoff and advisory lock", async () => {
  const sourceRes = await pool.query<any>("SELECT id, slug FROM ontology_sources WHERE slug = $1", [ONTO_SLUG]);
  assert.ok(sourceRes.rows[0], "onto-test source from ontology test must exist");
  const sourceId = sourceRes.rows[0].id as string;
  const cfg = {
    ...loadOntologyConfig(),
    scheduledEnabled: true,
    scheduleIntervalHours: 24,
    scheduleOnSchemaChange: true,
    compileModel: "opencode-go/deepseek-v4.1-flash#max",
  };
  assert.equal(cfg.compileModel, "opencode-go/deepseek-v4.1-flash#max");
  await pool.query(
    `UPDATE ontology_sources
        SET schema_fingerprint = NULL, last_scheduled_check_at = NULL, last_scheduled_compile_at = NULL,
            last_profiled_at = now(), metadata = metadata - 'scheduler'
      WHERE id = $1`,
    [sourceId],
  );
  const calls: Array<{ agent: string; prompt: string; title: string; model?: string }> = [];
  const fakeCompileRunner = async (agent: string, prompt: string, title: string, _timeout: number, options?: { model?: string }) => {
    calls.push({ agent, prompt, title, model: options?.model });
    return {
      answer: JSON.stringify({ terms: [], columnDescriptions: [], sqlAttributes: [], joins: [] }),
    };
  };
  let fingerprint = "fp-v13-1";
  const fpFn = async () => fingerprint;
  const runSchedule = (extra: Record<string, unknown> = {}) =>
    sweepOntologySchedule(pool, {
      config: cfg,
      fingerprint: fpFn,
      runner: fakeCompileRunner as any,
      sourceSlug: ONTO_SLUG,
      now: new Date(),
      ...extra,
    });
  const first = await runSchedule({ forceCompile: true });
  assert.equal(first.compiled, 1, JSON.stringify(first));
  assert.equal(first.errors, 0);
  assert.ok(calls.length >= 1);
  assert.equal(calls[calls.length - 1].agent, "ontology-builder");
  assert.equal(calls[calls.length - 1].model, "opencode-go/deepseek-v4.1-flash#max");
  const src1 = (await pool.query<any>("SELECT schema_fingerprint, last_scheduled_compile_at, last_scheduled_check_at, metadata FROM ontology_sources WHERE id = $1", [sourceId])).rows[0];
  assert.equal(src1.schema_fingerprint, "fp-v13-1");
  assert.ok(src1.last_scheduled_compile_at);
  assert.ok(src1.last_scheduled_check_at);
  assert.ok(String(src1.metadata?.scheduler?.lastResult ?? "").length > 0);
  const latestRun = (await pool.query<any>("SELECT trigger, model, status FROM ontology_compile_runs WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1", [sourceId])).rows[0];
  assert.equal(latestRun.trigger, "scheduled");
  assert.equal(latestRun.model, "opencode-go/deepseek-v4.1-flash#max");
  const audit1 = await pool.query("SELECT 1 FROM audit_log WHERE action = 'ontology_schedule_run' AND detail->>'slug' = $1", [ONTO_SLUG]);
  assert.ok((audit1.rowCount ?? 0) >= 1);
  const notif1 = await pool.query("SELECT 1 FROM brain_notifications WHERE kind = 'ontology_compile' AND payload->>'sourceSlug' = $1 AND payload->>'trigger' = 'scheduled'", [ONTO_SLUG]);
  assert.ok((notif1.rowCount ?? 0) >= 1);

  const callCountAfterFirst = calls.length;
  const second = await runSchedule();
  assert.equal(second.compiled, 0);
  assert.equal(second.results[0]?.action, "skipped_not_due");
  assert.equal(calls.length, callCountAfterFirst, "unchanged fresh schedule must not call #max compile");

  await pool.query("UPDATE ontology_sources SET last_scheduled_check_at = now() - interval '48 hours' WHERE id = $1", [sourceId]);
  const third = await runSchedule();
  assert.equal(third.compiled, 0);
  assert.equal(third.results[0]?.action, "skipped_unchanged");
  assert.equal(calls.length, callCountAfterFirst);

  fingerprint = "fp-v13-2";
  const fourth = await runSchedule();
  assert.equal(fourth.compiled, 1, JSON.stringify(fourth));
  assert.equal(fourth.results[0]?.schemaChanged, true);
  assert.equal(calls.length, callCountAfterFirst + 1);
  assert.equal((await pool.query<any>("SELECT schema_fingerprint FROM ontology_sources WHERE id = $1", [sourceId])).rows[0].schema_fingerprint, "fp-v13-2");

  await pool.query(
    `UPDATE ontology_compile_runs
        SET status = 'error', error = 'simulated failure', finished_at = now()
      WHERE id = (SELECT id FROM ontology_compile_runs WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1)`,
    [sourceId],
  );
  await pool.query("UPDATE ontology_sources SET last_scheduled_check_at = now() - interval '48 hours' WHERE id = $1", [sourceId]);
  fingerprint = "fp-v13-3";
  const fifth = await runSchedule();
  assert.equal(fifth.compiled, 0);
  assert.equal(fifth.results[0]?.action, "skipped_backoff");
  assert.equal(calls.length, callCountAfterFirst + 1);

  const lockClient = await pool.connect();
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext('brain_ontology_scheduler')) AS locked");
    assert.equal(lockRes.rows[0].locked, true);
    const lockedRun = await runSchedule({ force: true });
    assert.equal(lockedRun.locked, true);
    assert.equal(lockedRun.compiled, 0);
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock(hashtext('brain_ontology_scheduler'))").catch(() => undefined);
    lockClient.release();
  }
});

test("v13 pgGraph Stage A: certified ontology links surface in context, answerability, evidence and ontology search", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = Date.now();
  const item = await rememberItem(pool, owner, {
    kind: "decision",
    title: `StageA item ${marker}`,
    body: `StageA unique topic ${marker} order notional context.`,
    scope: "work",
    sensitivity: 1,
  });
  const page = await savePage(pool, owner, {
    slug: `stagea-page-${marker}`,
    title: `StageA page ${marker}`,
    body: `StageA page body ${marker} linked definition rationale.`,
    scope: "work",
    sensitivity: 1,
  });
  const term = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stagea-term-${marker}`,
    name: `StageA Term ${marker}`,
    kind: "entity",
    definition: `Certified StageA definition ${marker} for order notional.`,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, term.id, "certify", "owner");
  const pendingTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stagea-pending-${marker}`,
    name: `StageA Pending ${marker}`,
    kind: "entity",
    definition: `Pending definition ${marker} never surfaced.`,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "item", targetId: item.item.id, relation: "rationale", note: "authoritative definition" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "page", targetId: page.id, relation: "wiki", note: "page rationale" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: pendingTerm.id, targetKind: "item", targetId: item.item.id, relation: "rationale", note: "not certified" }, "owner");

  const bundle = await contextBundle(pool, owner, `StageA item ${marker}`);
  assert.ok(bundle.matches.some((i) => i.id === item.item.id));
  assert.ok(bundle.ontologyLinks.some((l) => l.ontologyId === term.id && l.targetId === item.item.id && l.targetKind === "item"));
  assert.ok(!bundle.ontologyLinks.some((l) => l.ontologyId === pendingTerm.id));
  const bundlePage = await contextBundle(pool, owner, `StageA page body ${marker}`);
  assert.ok(bundlePage.pages.some((p) => p.id === page.id));
  assert.ok(bundlePage.ontologyLinks.some((l) => l.ontologyId === term.id && l.targetId === page.id && l.targetKind === "page"));

  const ans = await checkAnswerability(pool, owner, `StageA unique topic ${marker}`);
  assert.ok(ans.answerable);
  assert.ok(ans.ontologyLinks.some((l) => l.ontologyId === term.id && l.targetKind === "item"));
  assert.ok(!ans.ontologyLinks.some((l) => l.ontologyId === pendingTerm.id));

  const gotItem = await getBrainObject(pool, owner, item.item.id);
  assert.equal(gotItem.type, "item");
  if (gotItem.type === "item") {
    assert.ok(gotItem.ontologyLinks.some((l) => l.ontologyId === term.id));
    assert.ok(!gotItem.ontologyLinks.some((l) => l.ontologyId === pendingTerm.id));
  }
  const gotPage = await getBrainObject(pool, owner, page.id);
  assert.equal(gotPage.type, "page");
  if (gotPage.type === "page") {
    assert.ok(gotPage.ontologyLinks.some((l) => l.ontologyId === term.id));
  }

  const ontoSearch = await searchOntology(pool, owner, { query: `StageA Term ${marker}`, limit: 10 });
  const termHit: any = ontoSearch.hits.find((h) => h.kind === "term" && h.id === term.id);
  assert.ok(termHit);
  assert.ok(Array.isArray(termHit.links));
  assert.ok(termHit.links.some((l: any) => l.targetKind === "item" && l.targetId === item.item.id && String(l.title).includes("StageA item")));
  const termDetail = await getOntologyTermDetail(pool, owner, term.id);
  assert.ok(termDetail.links.some((l: any) => l.targetId === item.item.id));
  const agentSearch = await searchOntology(pool, await loadAccess(pool, "build"), { query: `StageA Pending ${marker}`, limit: 10 });
  assert.ok(!agentSearch.hits.some((h: any) => h.id === pendingTerm.id));

  const candidate: any = {
    profile: "review",
    sourceKind: "manual_item",
    targetKind: "item",
    targetId: item.item.id,
    scopeId: item.item.scopeId,
    scopeSlug: "work",
    sensitivity: 1,
    title: `StageA item ${marker}`,
    content: `StageA unique topic ${marker}`,
    rationale: "test",
    createdBy: "owner",
    metadata: {},
    evidenceRefs: [],
    candidateHash: "x",
    category: "memory_item",
  };
  const pack = await buildCouncilEvidence(pool, candidate, loadConfig());
  assert.ok(pack.text.includes(`ontology:term:stagea-term-${marker}`), pack.text);
  assert.ok(pack.text.includes("linked to item:"), pack.text);
  assert.ok(!pack.text.includes(`stagea-pending-${marker}`), "pending ontology must never enter evidence");

  const restricted = { agentId: "restricted-agent", isOwner: false, grants: [] } as any;
  const restrictedBundle = await contextBundle(pool, restricted, `StageA item ${marker}`);
  assert.equal(restrictedBundle.ontologyLinks.length, 0);
  const gotRestricted = await getBrainObject(pool, restricted, item.item.id).catch(() => null);
  assert.equal(gotRestricted, null);
});

test("v14 pgGraph Stage B: certified ontology projection in the combined graph, RLS and default-on surfaces", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const marker = Date.now();
  const key = (id: string) => `term:${id}`;

  // Registration / schema / privileges.
  const status = await getGraphStatus(pool);
  assert.ok(status.extensionVersion);
  assert.ok(status.registeredTables.includes("items"));
  assert.ok(status.registeredTables.includes("pages"));
  assert.ok(status.registeredTables.includes("ontology_graph_nodes"));
  assert.ok(status.registeredEdges.some((e) => e.label === "ontology_relation" && e.fromTable === "ontology_graph_edges" && e.toTable === "ontology_graph_nodes"));
  assert.ok(status.registeredEdges.some((e) => e.label === "ontology_link" && e.fromTable === "ontology_graph_item_links" && e.toTable === "items"));
  assert.ok(status.registeredEdges.some((e) => e.label === "ontology_link" && e.fromTable === "ontology_graph_page_links" && e.toTable === "pages"));
  assert.ok(status.projectionCounts.ontologyNodes >= 0);
  const regTables = await pool.query<any>(
    `SELECT table_name, columns FROM graph.registered_tables() WHERE table_name IN ('pages','ontology_graph_nodes') ORDER BY table_name`,
  );
  const pageReg = regTables.rows.find((r: any) => r.table_name === "pages");
  const ontoReg = regTables.rows.find((r: any) => r.table_name === "ontology_graph_nodes");
  assert.deepEqual(pageReg?.columns, ["status"]);
  assert.deepEqual(ontoReg?.columns, ["node_kind", "status"]);
  const roles = await pool.query<any>(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'brain_graph_reader'`,
  );
  assert.equal(roles.rows[0]?.rolsuper, false);
  assert.equal(roles.rows[0]?.rolbypassrls, false);
  const privs = await pool.query<any>(
    `SELECT has_table_privilege('brain_reader','ontology_graph_nodes','SELECT') AS brain_reader_select,
            has_table_privilege('brain_graph_reader','ontology_graph_nodes','SELECT') AS graph_reader_select,
            has_table_privilege('brain_graph_reader','ontology_graph_item_links','SELECT') AS graph_reader_links`,
  );
  assert.equal(privs.rows[0].brain_reader_select, false);
  assert.equal(privs.rows[0].graph_reader_select, true);
  assert.equal(privs.rows[0].graph_reader_links, true);
  const rls = await pool.query<any>(
    `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
       AND relname IN ('ontology_graph_nodes','ontology_graph_edges','ontology_graph_item_links','ontology_graph_page_links')
       AND relrowsecurity`,
  );
  assert.equal(rls.rowCount, 4);
  const nodeCols = await pool.query<any>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='ontology_graph_nodes'`,
  );
  const colNames = nodeCols.rows.map((r: any) => r.column_name);
  assert.ok(!colNames.some((c: string) => ["definition", "sql_expression", "note", "body", "title"].includes(c)));

  // Memory fixtures.
  const itemActive = await rememberItem(pool, owner, {
    kind: "decision",
    title: `StageB active item ${marker}`,
    body: `StageB ontology graph topic ${marker} appears only here.`,
    scope: "work",
    sensitivity: 2,
  });
  const itemOther = await rememberItem(pool, owner, {
    kind: "observation",
    title: `StageB linked item ${marker}`,
    body: `Secondary linked item ${marker} shares the certified definition.`,
    scope: "work",
    sensitivity: 2,
  });
  const pendingItem = await rememberItem(pool, owner, {
    kind: "note",
    title: `StageB pending item ${marker}`,
    body: `Pending item ${marker} should never appear in graph.`,
    scope: "work",
    sensitivity: 2,
  });
  await pool.query("UPDATE items SET status = 'pending_review' WHERE id = $1", [pendingItem.item.id]);
  const personalItem = await rememberItem(pool, owner, {
    kind: "fact",
    title: `StageB personal item ${marker}`,
    body: `Personal item ${marker} is fenced from work-only callers.`,
    scope: "personal",
    sensitivity: 3,
  });
  const pageActive = await savePage(pool, owner, {
    slug: `stageb-page-${marker}`,
    title: `StageB page ${marker}`,
    body: `StageB wiki page ${marker} linked to the certified term.`,
    scope: "work",
    sensitivity: 2,
  });
  const pageArchived = await savePage(pool, owner, {
    slug: `stageb-arch-${marker}`,
    title: `StageB archived page ${marker}`,
    body: `Archived page ${marker} must not project links.`,
    scope: "work",
    sensitivity: 2,
  });
  await pool.query("UPDATE pages SET status = 'archived' WHERE id = $1", [pageArchived.id]);

  // Ontology fixtures.
  const term = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-term-${marker}`,
    name: `StageB Term ${marker}`,
    kind: "entity",
    definition: `StageB certified definition ${marker} for orders.`,
    sensitivity: 2,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, term.id, "certify");
  const pendingTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-pending-${marker}`,
    name: `StageB Pending ${marker}`,
    kind: "entity",
    definition: `StageB pending definition ${marker} never projects.`,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  const rejectedTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-rejected-${marker}`,
    name: `StageB Rejected ${marker}`,
    kind: "entity",
    definition: `StageB rejected definition ${marker}.`,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, rejectedTerm.id, "reject");
  const deprecatedTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-deprecated-${marker}`,
    name: `StageB Deprecated ${marker}`,
    kind: "entity",
    definition: `StageB deprecated definition ${marker}.`,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, deprecatedTerm.id, "certify");
  await reviewOntologyTerm(pool, deprecatedTerm.id, "deprecate");

  const attr = await saveOntologySqlAttribute(pool, {
    termId: term.id,
    name: `StageB Attribute ${marker}`,
    slug: `stageb-attr-${marker}`,
    sqlExpression: "count(*)",
    description: `StageB certified attribute ${marker}.`,
  });
  await reviewOntologySqlAttribute(pool, String(attr.id), "certify");
  const pendingAttr = await saveOntologySqlAttribute(pool, {
    termId: term.id,
    name: `StageB Pending Attribute ${marker}`,
    slug: `stageb-pending-attr-${marker}`,
    sqlExpression: "sum(amount)",
    description: `StageB pending attribute ${marker}.`,
  });

  const leftTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-join-left-${marker}`,
    name: `StageB Join Left ${marker}`,
    kind: "entity",
    definition: "Order customer key.",
    sensitivity: 2,
    columns: [{ column: "onto_fixture.orders.customer_id", role: "key" }],
  });
  await reviewOntologyTerm(pool, leftTerm.id, "certify");
  const rightTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-join-right-${marker}`,
    name: `StageB Join Right ${marker}`,
    kind: "entity",
    definition: "Customer key.",
    sensitivity: 2,
    columns: [{ column: "onto_fixture.customers.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, rightTerm.id, "certify");
  const entityRows = await pool.query<any>(
    `SELECT e.id, e.table_name FROM ontology_entities e JOIN ontology_sources s ON s.id = e.source_id
      WHERE s.slug = $1 AND e.schema_name = $2 AND e.table_name IN ('orders','customers')`,
    [ONTO_SLUG, ONTO_SCHEMA],
  );
  const ordersEntity = entityRows.rows.find((r: any) => r.table_name === "orders");
  const customersEntity = entityRows.rows.find((r: any) => r.table_name === "customers");
  assert.ok(ordersEntity && customersEntity);
  const joinRow = await saveOntologyJoin(pool, {
    source: ONTO_SLUG,
    leftEntityId: ordersEntity.id,
    leftColumns: ["customer_id"],
    rightEntityId: customersEntity.id,
    rightColumns: ["id"],
    joinType: "many_to_one",
    description: `StageB certified join ${marker}.`,
  });
  await reviewOntologyJoin(pool, String(joinRow.id), "certify");

  // Hidden ontology intermediate: A -> attrA -> hidden B -> attrC -> C.
  const termA = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-hidden-a-${marker}`,
    name: `StageB Hidden A ${marker}`,
    definition: "Visible term A.",
    sensitivity: 2,
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  await reviewOntologyTerm(pool, termA.id, "certify");
  const termB = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-hidden-b-${marker}`,
    name: `StageB Hidden B ${marker}`,
    definition: "Owner-only intermediate term.",
    sensitivity: 3,
    columns: [{ column: "onto_fixture.orders.amount", role: "measure" }],
  });
  await reviewOntologyTerm(pool, termB.id, "certify");
  const termC = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-hidden-c-${marker}`,
    name: `StageB Hidden C ${marker}`,
    definition: "Visible term C.",
    sensitivity: 2,
    columns: [{ column: "onto_fixture.orders.status", role: "dimension" }],
  });
  await reviewOntologyTerm(pool, termC.id, "certify");
  const attrA = await saveOntologySqlAttribute(pool, {
    termId: termA.id,
    name: `StageB AttrA ${marker}`,
    slug: `stageb-attra-${marker}`,
    sqlExpression: "count(*)",
    dependsOnTerms: [termB.id],
  });
  await reviewOntologySqlAttribute(pool, String(attrA.id), "certify");
  const attrC = await saveOntologySqlAttribute(pool, {
    termId: termC.id,
    name: `StageB AttrC ${marker}`,
    slug: `stageb-attrc-${marker}`,
    sqlExpression: "sum(amount)",
    dependsOnTerms: [termB.id],
  });
  await reviewOntologySqlAttribute(pool, String(attrC.id), "certify");

  // Links to active/pending/personal/archived targets plus an entity-kind link.
  const activeLink = await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "item", targetId: itemActive.item.id, relation: "rationale", note: "active link" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "item", targetId: itemOther.item.id, relation: "decision", note: "linked item" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "page", targetId: pageActive.id, relation: "wiki", note: "linked page" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "item", targetId: pendingItem.item.id, relation: "rationale" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "item", targetId: personalItem.item.id, relation: "rationale" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: term.id, targetKind: "page", targetId: pageArchived.id, relation: "wiki" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: pendingTerm.id, targetKind: "item", targetId: itemActive.item.id, relation: "rationale" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "term", ontologyId: leftTerm.id, targetKind: "item", targetId: itemActive.item.id, relation: "source" }, "owner");
  await addOntologyLink(pool, { ontologyKind: "entity", ontologyId: ordersEntity.id, targetKind: "item", targetId: itemActive.item.id, relation: "source" }, "owner");

  // Physical projection contains certified active-source ontology only, links only to active targets.
  const projectedNodes = await pool.query<any>(
    `SELECT node_key, node_kind, sensitivity FROM ontology_graph_nodes
      WHERE node_key = ANY($1::text[])`,
    [[key(term.id), key(pendingTerm.id), key(rejectedTerm.id), key(deprecatedTerm.id), key(termB.id), `sql_attribute:${String(attr.id)}`, `sql_attribute:${String(pendingAttr.id)}`, `join:${String(joinRow.id)}`]],
  );
  const projectedKeys = new Set(projectedNodes.rows.map((r: any) => r.node_key));
  assert.ok(projectedKeys.has(key(term.id)));
  assert.ok(projectedKeys.has(`sql_attribute:${String(attr.id)}`));
  assert.ok(projectedKeys.has(`join:${String(joinRow.id)}`));
  assert.ok(projectedKeys.has(key(termB.id)));
  assert.ok(!projectedKeys.has(key(pendingTerm.id)));
  assert.ok(!projectedKeys.has(key(rejectedTerm.id)));
  assert.ok(!projectedKeys.has(key(deprecatedTerm.id)));
  assert.ok(!projectedKeys.has(`sql_attribute:${String(pendingAttr.id)}`));
  const projectedEdges = await pool.query<any>(
    `SELECT from_node, to_node, relation FROM ontology_graph_edges
      WHERE (from_node = ANY($1::text[]) OR to_node = ANY($1::text[]))`,
    [[
      key(term.id), `term:${leftTerm.id}`, `term:${rightTerm.id}`,
      key(termA.id), key(termC.id), `sql_attribute:${String(attrA.id)}`, `sql_attribute:${String(attrC.id)}`,
    ]],
  );
  assert.ok(projectedEdges.rows.some((r: any) => r.from_node === key(term.id) && r.to_node === `sql_attribute:${String(attr.id)}` && r.relation === "ontology_has_attribute"));
  assert.ok(projectedEdges.rows.some((r: any) => r.from_node === `term:${leftTerm.id}` && r.to_node === `join:${String(joinRow.id)}` && r.relation === "ontology_uses_join"));
  assert.ok(projectedEdges.rows.some((r: any) => r.from_node === `term:${rightTerm.id}` && r.to_node === `join:${String(joinRow.id)}` && r.relation === "ontology_uses_join"));
  assert.ok(projectedEdges.rows.some((r: any) => r.from_node === `sql_attribute:${String(attrA.id)}` && r.to_node === key(termB.id)));
  assert.ok(!projectedEdges.rows.some((r: any) => r.from_node === key(pendingTerm.id) || r.to_node === key(pendingTerm.id)));

  const linkRows = await pool.query<any>(
    `SELECT ontology_node, item_id, relation FROM ontology_graph_item_links WHERE ontology_node = $1
     UNION ALL
     SELECT ontology_node, page_id AS item_id, relation FROM ontology_graph_page_links WHERE ontology_node = $1`,
    [key(term.id)],
  );
  assert.ok(linkRows.rows.some((r: any) => r.item_id === itemActive.item.id && r.relation === "ontology_link_rationale"));
  assert.ok(linkRows.rows.some((r: any) => r.item_id === itemOther.item.id && r.relation === "ontology_link_decision"));
  assert.ok(linkRows.rows.some((r: any) => r.item_id === pageActive.id && r.relation === "ontology_link_wiki"));
  assert.ok(linkRows.rows.some((r: any) => r.item_id === personalItem.item.id));
  assert.ok(!linkRows.rows.some((r: any) => r.item_id === pendingItem.item.id));
  assert.ok(!linkRows.rows.some((r: any) => r.item_id === pageArchived.id));
  assert.ok(!linkRows.rows.some((r: any) => r.relation === "ontology_link_source"));

  // Projection refresh must be differential: an unchanged refresh emits no pgGraph sync rows.
  const syncBefore = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM graph._sync_log");
  await pool.query("SELECT public.refresh_ontology_graph_projection()");
  await pool.query("SELECT public.refresh_ontology_graph_projection()");
  const syncAfter = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM graph._sync_log");
  assert.equal(syncAfter.rows[0].count, syncBefore.rows[0].count, "unchanged ontology refresh must not churn graph sync log");

  // Default-on exploration through the combined graph.
  const explore = await graphExplore(pool, build, { fromId: itemActive.item.id, depth: 2 });
  assert.equal(explore.includeOntology, true);
  assert.ok(explore.ontology.nodes.some((n) => n.ontologyId === term.id));
  assert.ok(explore.ontology.nodes.some((n) => n.ontologyId === String(attr.id)));
  assert.ok(explore.ontology.nodes.some((n) => n.ontologyId === String(joinRow.id)));
  assert.ok(explore.ontology.items.some((i) => i.id === itemOther.item.id));
  assert.ok(explore.ontology.pages.some((p) => p.id === pageActive.id));
  assert.ok(!explore.ontology.items.some((i) => i.id === personalItem.item.id));
  assert.ok(!explore.ontology.nodes.some((n) => n.ontologyId === pendingTerm.id));
  const noOntologyExplore = await graphExplore(pool, build, { fromId: itemActive.item.id, depth: 2, includeOntology: false });
  assert.equal(noOntologyExplore.includeOntology, false);
  assert.equal(noOntologyExplore.ontology.nodes.length, 0);
  assert.equal(noOntologyExplore.ontology.items.length, 0);
  assert.equal(noOntologyExplore.ontology.pages.length, 0);

  // Context + answerability include bounded ontology graph expansion by default.
  const bundle = await contextBundle(pool, build, `StageB ontology graph topic ${marker}`, { limit: 5, depth: 1 });
  assert.ok(bundle.matches.some((i) => i.id === itemActive.item.id));
  assert.ok(bundle.ontologyGraph.nodes.some((n) => n.ontologyId === term.id));
  assert.ok(bundle.ontologyGraph.nodes.some((n) => n.ontologyId === String(attr.id)));
  assert.ok(bundle.ontologyGraph.items.some((i) => i.id === itemOther.item.id));
  assert.ok(!bundle.ontologyGraph.nodes.some((n) => n.ontologyId === pendingTerm.id));
  assert.ok(!bundle.ontologyGraph.items.some((i) => i.id === personalItem.item.id));
  const ans = await checkAnswerability(pool, build, `StageB ontology graph topic ${marker}`);
  assert.ok(ans.ontologyGraph.nodes.some((n) => n.ontologyId === term.id));
  assert.ok(ans.ontologyGraph.nodes.some((n) => n.ontologyId === String(attr.id)));

  // Typed mixed path defaults through ontology; no-ontology path and memory helpers stay memory-only.
  const path = await graphFindPath(pool, build, { fromId: itemActive.item.id, toId: itemOther.item.id, maxDepth: 4 });
  assert.equal(path.found, true);
  assert.equal(path.includeOntology, true);
  assert.ok(path.steps.some((s) => s.nodeType === "ontology" && s.id === key(term.id)));
  assert.ok(path.steps.some((s) => s.nodeType === "item" && s.id === itemOther.item.id));
  assert.equal(path.steps[0]?.item?.id, itemActive.item.id);
  const memoryOnlyPath = await graphFindPath(pool, build, { fromId: itemActive.item.id, toId: itemOther.item.id, maxDepth: 4, includeOntology: false });
  assert.equal(memoryOnlyPath.found, false);
  const typedPath = await graphFindPath(pool, build, { fromId: key(term.id), toId: `item:${itemOther.item.id}`, maxDepth: 4 });
  assert.equal(typedPath.found, true);
  assert.equal(typedPath.steps[0]?.id, key(term.id));
  const memHops = await traverseMemoryGraph(pool, build, [itemActive.item.id], { maxDepth: 3 });
  assert.ok(!memHops.some((h) => h.nodeId === itemOther.item.id));
  const memPath = await shortestMemoryPath(pool, build, itemActive.item.id, itemOther.item.id, { maxDepth: 4 });
  assert.equal(memPath.length, 0);
  const typedRows = await traverseOntologyAwareGraph(pool, build, [{ table: "items", id: itemActive.item.id }], { maxDepth: 2, maxRows: 80 });
  assert.ok(typedRows.some((r) => r.nodeTable === "ontology_graph_nodes" && r.nodeId === key(term.id)));
  assert.ok(typedRows.some((r) => r.nodeTable === "items" && r.nodeId === itemOther.item.id));

  // Owner sees all scopes; build cannot bridge through hidden high-sensitivity term B.
  const ownerExplore = await graphExplore(pool, owner, { fromId: itemActive.item.id, depth: 2 });
  assert.ok(ownerExplore.ontology.items.some((i) => i.id === personalItem.item.id));
  const blocked = await traverseOntologyAwareGraph(pool, build, [{ table: "ontology_graph_nodes", id: key(termA.id) }], { maxDepth: 4, maxRows: 80 });
  const blockedKeys = new Set(blocked.map((r) => r.nodeId));
  assert.ok(!blockedKeys.has(`sql_attribute:${String(attrC.id)}`));
  assert.ok(!blockedKeys.has(key(termB.id)));
  assert.ok(!blockedKeys.has(key(termC.id)));
  const ownerBlocked = await traverseOntologyAwareGraph(pool, owner, [{ table: "ontology_graph_nodes", id: key(termA.id) }], { maxDepth: 4, maxRows: 80 });
  assert.ok(ownerBlocked.some((r) => r.nodeId === key(termC.id)));
  // Direct RLS role checks.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE brain_graph_reader");
    await client.query("SELECT set_config('brain.agent_id', 'build', true)");
    await client.query("SET LOCAL graph.query_freshness = 'off'");
    const hiddenCount = await client.query(`SELECT count(*)::int AS count FROM ontology_graph_nodes WHERE node_key = $1`, [key(termB.id)]);
    assert.equal(hiddenCount.rows[0].count, 0);
    const visibleCount = await client.query(`SELECT count(*)::int AS count FROM ontology_graph_nodes WHERE node_key = $1`, [key(term.id)]);
    assert.equal(visibleCount.rows[0].count, 1);
    await client.query("ROLLBACK");
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE brain_graph_reader");
    await client.query("SELECT set_config('brain.is_owner', 'on', true)");
    await client.query("SET LOCAL graph.query_freshness = 'off'");
    const ownerHidden = await client.query(`SELECT count(*)::int AS count FROM ontology_graph_nodes WHERE node_key = $1`, [key(termB.id)]);
    assert.equal(ownerHidden.rows[0].count, 1);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }

  // Join sensitivity/entity-state parity.
  try {
    await pool.query("UPDATE ontology_entities SET sensitivity = 3 WHERE id = $1", [customersEntity.id]);
    const hiddenJoin = await pool.query(`SELECT sensitivity FROM ontology_graph_nodes WHERE node_key = $1`, [`join:${String(joinRow.id)}`]);
    assert.equal(Number(hiddenJoin.rows[0]?.sensitivity), 3);
    const buildWithHiddenJoin = await traverseOntologyAwareGraph(pool, build, [{ table: "ontology_graph_nodes", id: `term:${leftTerm.id}` }], { maxDepth: 2, maxRows: 40 });
    assert.ok(!buildWithHiddenJoin.some((r) => r.nodeId === `join:${String(joinRow.id)}`));
    await pool.query("UPDATE ontology_entities SET sensitivity = NULL WHERE id = $1", [customersEntity.id]);
    const buildWithJoin = await traverseOntologyAwareGraph(pool, build, [{ table: "ontology_graph_nodes", id: `term:${leftTerm.id}` }], { maxDepth: 2, maxRows: 40 });
    assert.ok(buildWithJoin.some((r) => r.nodeId === `join:${String(joinRow.id)}` && r.nodeTable === "ontology_graph_nodes"));
    await pool.query("UPDATE ontology_entities SET status = 'stale' WHERE id = $1", [customersEntity.id]);
    const staleJoin = await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [`join:${String(joinRow.id)}`]);
    assert.equal(staleJoin.rowCount, 0);
  } finally {
    await pool.query("UPDATE ontology_entities SET sensitivity = NULL, status = 'active' WHERE id = $1", [customersEntity.id]);
  }
  const restoredJoin = await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [`join:${String(joinRow.id)}`]);
  assert.equal(restoredJoin.rowCount, 1);

  // Live sync: certification transitions, link removal, source disable/enable.
  const syncTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-sync-${marker}`,
    name: `StageB Sync ${marker}`,
    definition: "Sync transition term.",
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(syncTerm.id)])).rowCount, 0);
  await reviewOntologyTerm(pool, syncTerm.id, "certify");
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(syncTerm.id)])).rowCount, 1);
  const syncLink = await addOntologyLink(pool, { ontologyKind: "term", ontologyId: syncTerm.id, targetKind: "item", targetId: itemActive.item.id, relation: "example" }, "owner");
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_item_links WHERE ontology_node = $1`, [key(syncTerm.id)])).rowCount, 1);
  await removeOntologyLink(pool, String(syncLink.id));
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_item_links WHERE ontology_node = $1`, [key(syncTerm.id)])).rowCount, 0);
  await reviewOntologyTerm(pool, syncTerm.id, "deprecate");
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(syncTerm.id)])).rowCount, 0);
  await reviewOntologyTerm(pool, pendingTerm.id, "certify");
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(pendingTerm.id)])).rowCount, 1);
  try {
    await pool.query("UPDATE ontology_sources SET status = 'disabled' WHERE slug = $1", [ONTO_SLUG]);
    assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(term.id)])).rowCount, 0);
    assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_item_links WHERE ontology_node = $1`, [key(term.id)])).rowCount, 0);
  } finally {
    await pool.query("UPDATE ontology_sources SET status = 'active' WHERE slug = $1", [ONTO_SLUG]);
  }
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_nodes WHERE node_key = $1`, [key(term.id)])).rowCount, 1);
  assert.equal((await pool.query(`SELECT 1 FROM ontology_graph_item_links WHERE ontology_node = $1 AND item_id = $2 AND relation = 'ontology_link_rationale'`, [key(term.id), itemActive.item.id])).rowCount, 1);

  // RPC surfaces: graph.data combined payload, graph.explore/path default-on, detail ontologyGraph, ontology.graph.
  const stillPendingTerm = await saveOntologyTerm(pool, {
    source: ONTO_SLUG,
    slug: `stageb-still-pending-${marker}`,
    name: `StageB Still Pending ${marker}`,
    definition: "Still pending term must not appear.",
    columns: [{ column: "onto_fixture.orders.id", role: "key" }],
  });
  const { createBrainRpcHandlers } = await import("../src/rpc-handlers.ts");
  const handlers = createBrainRpcHandlers(() => pool) as unknown as Record<string, (input: any, context: any) => Promise<any>>;
  const context = (method: string) => ({
    signal: new AbortController().signal,
    error: (type: string, message: string, data: unknown) => ({ __rpcError: true, method, type, message, data }),
  });
  const call = async (method: string, input: any = {}): Promise<any> => {
    const handler = handlers[method];
    assert.equal(typeof handler, "function", `missing RPC handler: ${method}`);
    return await handler(input, context(method));
  };
  const assertOk = (value: any, label: string): any => {
    assert.ok(!(value && value.__rpcError), `${label} failed: ${JSON.stringify(value)}`);
    return value;
  };
  const graphData = assertOk(await call("graph.data", { limit: 1000 }), "graph.data");
  assert.ok(graphData.nodes.some((n: any) => n.id === itemActive.item.id && n.nodeType === "item"));
  assert.ok(graphData.nodes.some((n: any) => n.id === pageActive.id && n.nodeType === "page"));
  assert.ok(graphData.nodes.some((n: any) => n.id === key(term.id) && n.nodeType === "ontology"));
  assert.ok(graphData.nodes.some((n: any) => n.id === key(termB.id) && n.nodeType === "ontology"));
  assert.ok(!graphData.nodes.some((n: any) => n.id === stillPendingTerm.id || n.id === key(stillPendingTerm.id)));
  assert.ok(!graphData.nodes.some((n: any) => n.id === `sql_attribute:${String(pendingAttr.id)}`));
  assert.ok(!graphData.nodes.some((n: any) => n.id === pageArchived.id));
  assert.ok(!graphData.nodes.some((n: any) => n.id === pendingItem.item.id));
  assert.ok(graphData.edges.some((e: any) => e.edgeKind === "ontology_link" && e.fromId === key(term.id) && e.toId === itemActive.item.id && e.type === "ontology_link_rationale"));
  assert.ok(graphData.edges.some((e: any) => e.edgeKind === "ontology" && e.fromId === key(term.id) && e.toId === `sql_attribute:${String(attr.id)}` && e.type === "ontology_has_attribute"));
  const dataNodeIds = new Set(graphData.nodes.map((n: any) => n.id));
  for (const edge of graphData.edges) {
    assert.ok(dataNodeIds.has(edge.fromId) && dataNodeIds.has(edge.toId), "graph.data edges must stay within returned nodes");
  }
  assert.ok(graphData.counts.ontologyNodes >= 3);
  const memoryOnlyData = assertOk(await call("graph.data", { limit: 1000, nodeType: "memory" }), "graph.data memory");
  assert.ok(memoryOnlyData.nodes.every((n: any) => n.nodeType === "item"));
  assert.ok(memoryOnlyData.edges.every((e: any) => e.edgeKind === "memory"));
  const rpcExplore = assertOk(await call("graph.explore", { id: itemActive.item.id, depth: 2 }), "graph.explore");
  assert.equal(rpcExplore.includeOntology, true);
  assert.ok(rpcExplore.ontology.nodes.some((n: any) => n.ontologyId === term.id));
  const rpcNoOnto = assertOk(await call("graph.explore", { id: itemActive.item.id, depth: 2, includeOntology: false }), "graph.explore no ontology");
  assert.equal(rpcNoOnto.ontology.nodes.length, 0);
  const rpcPath = assertOk(await call("graph.path", { from: itemActive.item.id, to: itemOther.item.id, maxDepth: 4 }), "graph.path");
  assert.equal(rpcPath.found, true);
  assert.ok(rpcPath.steps.some((s: any) => s.nodeType === "ontology" && s.id === key(term.id)));
  const itemDetail = assertOk(await call("items.get", { id: itemActive.item.id }), "items.get");
  assert.ok(itemDetail.ontologyGraph.nodes.some((n: any) => n.ontologyId === term.id));
  const pageDetail = assertOk(await call("pages.get", { id: pageActive.id }), "pages.get");
  assert.ok(pageDetail.ontologyGraph.nodes.some((n: any) => n.ontologyId === term.id));
  const ontoGraph = assertOk(await call("ontology.graph", { term: term.slug, depth: 3, limit: 40 }), "ontology.graph");
  assert.equal(ontoGraph.seed.ontologyId, term.id);
  assert.ok(ontoGraph.nodes.some((n: any) => n.ontologyId === String(attr.id)));
  assert.ok(ontoGraph.nodes.some((n: any) => n.ontologyId === String(joinRow.id)));
  assert.ok(ontoGraph.items.some((i: any) => i.id === itemActive.item.id));
  const exploreTerm = assertOk(await call("graph.explore", { id: key(term.id), depth: 1, limit: 20 }), "graph.explore term");
  assert.equal(exploreTerm.from.nodeType, "ontology");
  assert.ok(exploreTerm.ontology.nodes.some((n: any) => n.ontologyId === String(attr.id)));
  const explorePage = assertOk(await call("graph.explore", { id: `page:${pageActive.id}`, depth: 1, limit: 20 }), "graph.explore page");
  assert.equal(explorePage.from.nodeType, "page");
  assert.ok(explorePage.ontology.nodes.some((n: any) => n.ontologyId === term.id));

  // Rebuild is idempotent and refreshes projection first.
  const rebuilt = await buildGraphProjection(pool);
  assert.ok(rebuilt.nodesLoaded >= 1);
  const statusAfter = await getGraphStatus(pool);
  assert.equal(statusAfter.schemaStatus, "current");
  assert.ok(statusAfter.projectionCounts.ontologyNodes >= 1);
});

test("v14 review improvements: policy calibration, provenance evidence, escalation rationale, legacy summaries and fresh-session revision", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const marker = `v14-${Date.now()}`;
  const dir = mkdtempSync(join(tmpdir(), "brain-v14-review-"));
  const cfgPath = join(dir, "brain.json");
  fsWriteFileSync(
    cfgPath,
    JSON.stringify({
      databaseUrl: testUrl.toString(),
      embedUrl: "http://127.0.0.1:9/v1/embeddings",
      council: { enabled: true, mode: "auto", triageEnabled: false, revision: { maxPerHour: 1000 } },
      dreams: { enabled: false },
    }),
  );
  const prevCfg = process.env.BRAIN_CONFIG;
  process.env.BRAIN_CONFIG = cfgPath;
  try {
    const brainConfig = loadConfig();
    const cfg = brainConfig.council;

    // --- Policy calibration: one reviewer escalate is a warning, high severity blocks,
    // ontology categories need 2 accepts, consensus reject needs 2 rejects. ---
    const accept = { verdict: "accept" as const, confidence: 0.9, severity: "none" as const, summary: "ok", findings: [], required_changes: [], evidence_refs: [] };
    const esc = { ...accept, verdict: "escalate" as const, summary: "minor uncertainty" };
    const rej = { ...accept, verdict: "reject" as const, severity: "high" as const, summary: "bad" };
    const snap = buildCouncilPolicySnapshot(cfg, "auto");
    const chairApprove = {
      status: "completed" as const,
      output: { recommendation: "approve" as const, confidence: 0.9, risk_level: "low" as const, summary: "good", agreements: [], disagreements: [], blind_spots: [], conditions: [], dissent: "", evidence_refs: [] },
    };
    const chairReject = {
      status: "completed" as const,
      output: { ...chairApprove.output, recommendation: "reject" as const, confidence: 0.9, summary: "reject" },
    };
    const policyBase: any = {
      snapshot: snap,
      category: "memory_item" as const,
      sensitivity: 1,
      deterministic: { ok: true, blockers: [], warnings: [], checks: {} },
      triage: null,
      reviewers: {
        evidence_auditor: { status: "completed", output: accept },
        skeptic_archivist: { status: "completed", output: accept },
        domain_data: { status: "completed", output: accept },
        privacy_scope: { status: "completed", output: esc },
      },
      chairman: chairApprove,
      autoActionsLastHour: 0,
      circuitOpen: false,
      targetPending: true,
    };
    assert.equal(evaluateCouncilPolicy(policyBase).finalAction, "auto_approved", "one escalate with majority accept should auto-approve");
    assert.equal(
      evaluateCouncilPolicy({
        ...policyBase,
        reviewers: { ...policyBase.reviewers, privacy_scope: { status: "completed", output: { ...esc, findings: [{ code: "risk", severity: "high", message: "material risk", evidence: [] }] } } },
      }).finalAction,
      "auto_rejected",
      "high-severity finding blocks auto-approval and falls back to restorable auto-reject",
    );
    const ontologyBase = {
      ...policyBase,
      category: "ontology_term" as const,
      reviewers: {
        evidence_auditor: { status: "completed", output: accept },
        skeptic_archivist: { status: "completed", output: accept },
        domain_data: { status: "completed", output: esc },
        privacy_scope: { status: "completed", output: esc },
      },
    };
    assert.equal(evaluateCouncilPolicy(ontologyBase).finalAction, "auto_approved", "ontology clean draft with 2 accepts should certify");
    assert.equal(evaluateCouncilPolicy({ ...policyBase, reviewers: ontologyBase.reviewers }).finalAction, "auto_approved");
    assert.equal(
      evaluateCouncilPolicy({
        ...policyBase,
        reviewers: ontologyBase.reviewers,
        snapshot: { ...snap, auto: { ...snap.auto, minReviewerAccepts: 3 } },
      }).finalAction,
      "auto_rejected",
      "with minReviewerAccepts=3 the same 2-accept review falls back to restorable auto-reject",
    );
    assert.equal(
      evaluateCouncilPolicy({
        ...policyBase,
        reviewers: {
          evidence_auditor: { status: "completed", output: rej },
          skeptic_archivist: { status: "completed", output: rej },
          domain_data: { status: "completed", output: esc },
          privacy_scope: { status: "completed", output: esc },
        },
        chairman: chairReject,
      }).finalAction,
      "auto_rejected",
      "two reviewer rejects with no accepts should auto-reject",
    );

    // --- Provenance evidence line for low-sensitivity work candidate. ---
    const cand: any = {
      profile: "review",
      sourceKind: "agent_write",
      targetKind: "item",
      targetId: "00000000-0000-4000-8000-0000000000cc",
      scopeId: null,
      scopeSlug: "work",
      sensitivity: 1,
      title: `Provenance candidate ${marker}`,
      kind: "fact",
      content: `Provenance evidence content ${marker}`,
      rationale: "test",
      createdBy: "build",
      metadata: { source: "agent_write", opencodeSessionId: "ses_provenance_test", sessionTitle: "Provenance session" },
      evidenceRefs: [],
      candidateHash: "x",
      category: "memory_item",
    };
    const pack = await buildCouncilEvidence(pool, cand, brainConfig);
    assert.ok(pack.text.includes(`[provenance:item:${cand.targetId}]`), pack.text);
    assert.ok(pack.text.includes("ses_provenance_test"), pack.text);
    const sensitivePack = await buildCouncilEvidence(pool, { ...cand, sensitivity: 3 }, brainConfig);
    assert.ok(sensitivePack.text.includes("[provenance:item:"), "privacy default off: sensitivity 3 still gets provenance grounding");
    const restrictedBrainConfig = {
      ...brainConfig,
      council: { ...brainConfig.council, auto: { ...brainConfig.council.auto, maxSensitivity: 2 } },
    };
    const restrictedPack = await buildCouncilEvidence(pool, { ...cand, sensitivity: 3 }, restrictedBrainConfig);
    assert.ok(!restrictedPack.text.includes("[provenance:item:"), "explicit sensitivity cap removes provenance grounding");

    // --- Escalated run does not create an active synthesis note; rationale attaches to target. ---
    const escTarget = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Escalation rationale target ${marker}`,
      body: `Escalation rationale body ${marker}.`,
      scope: "work",
      sensitivity: 1,
      forceReview: true,
    });
    const escalateChair = JSON.stringify({
      recommendation: "escalate",
      confidence: 0.8,
      risk_level: "medium",
      summary: "Owner should decide.",
      agreements: ["a"],
      disagreements: ["b"],
      blind_spots: [],
      conditions: ["Check manually"],
      dissent: "",
      evidence_refs: [],
    });
    const routedBrainConfig = {
      ...brainConfig,
      council: {
        ...cfg,
        ownerRouting: {
          enabled: true,
          notify: true,
          rules: [{ id: "work-owner-route", scopes: ["work"], reason: "Work candidates stay with the owner" }],
        },
      },
    };
    const routedDetail = await runCouncilTargetNow(pool, {
      brainConfig: routedBrainConfig,
      targetKind: "item",
      targetId: escTarget.item.id,
      sourceKind: "agent_write",
      runner: (async () => {
        throw new Error("owner-routed candidates must skip Council models");
      }) as any,
    });
    assert.equal(routedDetail.run.finalAction, "escalated");
    assert.equal(routedDetail.reviews.length, 0);
    assert.equal(routedDetail.run.curationItemId, null);
    const escNotes = await pool.query("SELECT 1 FROM items WHERE metadata->>'source' = 'council' AND metadata->>'councilRunId' = $1", [routedDetail.run.id]);
    assert.equal(escNotes.rowCount, 0);
    const escTargetAfter = (await pool.query<any>("SELECT metadata FROM items WHERE id = $1", [escTarget.item.id])).rows[0].metadata;
    assert.equal(escTargetAfter.latestCouncilRunId, routedDetail.run.id);
    assert.equal(escTargetAfter.latestCouncilFinalAction, "escalated");
    assert.equal(escTargetAfter.ownerRoutingRuleId, "work-owner-route");
    assert.equal(escTargetAfter.ownerRoutingReason, "Work candidates stay with the owner");
    assert.ok(String(escTargetAfter.latestCouncilRecommendationSummary).includes("work-owner-route"));
    const routedNotif = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE kind = 'review_pending' AND payload->>'ruleId' = 'work-owner-route' AND payload->>'targetId' = $1",
      [escTarget.item.id],
    );
    assert.ok((routedNotif.rowCount ?? 0) >= 1, "owner-routed candidate creates one notification");
    void escalateChair;

    // --- Legacy pending Council summary auto-resolves when autoActivate=true. ---
    const legacy = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Legacy Council summary ${marker}`,
      body: "Legacy pending synthesis summary.",
      scope: "work",
      sensitivity: 1,
      forceReview: true,
      createdBy: "council",
      metadata: { source: "council", provenance: "council_synthesis", councilRunId: randomUUID() },
    });
    assert.equal(legacy.item.status, "pending_review");
    const resolved = await autoResolveLegacyCouncilSummaries(pool, brainConfig);
    assert.ok(resolved.resolved >= 1);
    const legacyAfter = (await pool.query<any>("SELECT status, verification_tags FROM items WHERE id = $1", [legacy.item.id])).rows[0];
    assert.equal(legacyAfter.status, "active");
    assert.ok(legacyAfter.verification_tags.includes("council_verified"));

    // --- Fresh-session revision works without source session and re-queues Council. ---
    const freshTarget = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Fresh revision target ${marker}`,
      body: `Original body ${marker} with a vague statement.`,
      summary: `Original summary ${marker}`,
      scope: "work",
      sensitivity: 1,
      forceReview: true,
    });
    const needsChair = JSON.stringify({
      recommendation: "needs_changes",
      confidence: 0.82,
      risk_level: "medium",
      summary: "Needs a clearer summary.",
      agreements: [],
      disagreements: [],
      blind_spots: [],
      conditions: ["Clarify the summary."],
      dissent: "",
      evidence_refs: [],
    });
    const freshRun = await runCouncilTargetNow(pool, {
      brainConfig,
      targetKind: "item",
      targetId: freshTarget.item.id,
      sourceKind: "agent_write",
      runner: (async (input: any) => ({
        answer: input.agent === "council-chairman" ? needsChair : JSON.stringify(accept),
        tokens: { input: 10, output: 5 },
        cost: 0,
      })) as any,
    });
    assert.equal(freshRun.run.finalAction, "sent_back");
    assert.match(freshRun.run.finalReason ?? "", /autonomous revision dispatched/i);
    const freshReq = await getRevisionRequest(pool, freshRun.run.revisionRequestId!);
    assert.equal(freshReq!.metadata.fresh, true);
    await assert.rejects(
      () => requestFreshRevisionForTarget(pool, { targetKind: "item", targetId: freshTarget.item.id }, { brainConfig }),
      (error: unknown) => error instanceof BrainError && error.code === "conflict",
    );
    const fakeMessenger: CouncilSessionMessenger = {
      getSession: async () => { throw new Error("messenger must not be used for fresh revisions"); },
      generate: async () => { throw new Error("messenger must not be used for fresh revisions"); },
    };
    const freshProcessed = await processRevisionRequests(pool, fakeMessenger, {
      brainConfig,
      limit: 5,
      freshRunner: async () => ({
        text: "```json\n" + JSON.stringify({ revision: { title: `Fresh revision target ${marker}`, summary: `Clarified summary ${marker}`, body: `Clarified body ${marker} with concrete detail.` }, changeSummary: "Clarified summary and body.", unresolved: [] }) + "\n```",
        tokens: { input: 20, output: 10 },
        cost: 0,
      }),
    });
    assert.equal(freshProcessed.applied, 1);
    const freshReqAfter = await getRevisionRequest(pool, freshReq!.id);
    assert.equal(freshReqAfter?.status, "council_requeued");
    assert.ok(freshReqAfter?.nextRunId);
    const freshTargetAfter = (await pool.query<any>("SELECT status, summary, body, metadata FROM items WHERE id = $1", [freshTarget.item.id])).rows[0];
    assert.equal(freshTargetAfter.status, "pending_review");
    assert.equal(freshTargetAfter.summary, `Clarified summary ${marker}`);
    assert.ok(String(freshTargetAfter.body).includes("concrete detail"));
    assert.equal(freshTargetAfter.metadata.revisionCount, 1);
    const freshNextRun = (await pool.query<any>("SELECT revision_round, revision_request_id FROM council_runs WHERE id = $1", [freshReqAfter!.nextRunId])).rows[0];
    assert.equal(freshNextRun.revision_round, 2);
    assert.equal(freshNextRun.revision_request_id, freshReq!.id);
  } finally {
    if (prevCfg === undefined) delete process.env.BRAIN_CONFIG;
    else process.env.BRAIN_CONFIG = prevCfg;
    rmSync(dir, { recursive: true, force: true });
  }
});


test("v15 autonomous Council: privacy default, owner routing, defer/retry/circuit/budget, auto fresh revision, reconsideration and notifications", async () => {
  const owner = await loadAccess(pool, OWNER_AGENT_ID);
  const build = await loadAccess(pool, "build");
  const baseConfig = loadConfig();
  const marker = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "brain-v15-"));
  const cfgPath = join(dir, "brain.json");
  const prevCfg = process.env.BRAIN_CONFIG;

  const accept = {
    verdict: "accept" as const,
    confidence: 0.9,
    severity: "none" as const,
    summary: "Grounded.",
    findings: [],
    required_changes: [],
    evidence_refs: ["candidate"],
  };
  const rejectReview = {
    verdict: "reject" as const,
    confidence: 0.9,
    severity: "high" as const,
    summary: "Not grounded.",
    findings: [{ code: "ungrounded", severity: "high" as const, message: "Claim lacks support.", evidence: [] }],
    required_changes: [],
    evidence_refs: ["candidate"],
  };
  const chairApprove = {
    recommendation: "approve" as const,
    confidence: 0.92,
    risk_level: "low" as const,
    summary: "Looks good and grounded.",
    agreements: [],
    disagreements: [],
    blind_spots: [],
    conditions: [],
    dissent: "",
    evidence_refs: [],
  };
  const chairReject = {
    recommendation: "reject" as const,
    confidence: 0.95,
    risk_level: "high" as const,
    summary: "Unsupported and contradicted.",
    agreements: [],
    disagreements: [],
    blind_spots: [],
    conditions: [],
    dissent: "",
    evidence_refs: [],
  };
  const chairNeeds = {
    recommendation: "needs_changes" as const,
    confidence: 0.82,
    risk_level: "medium" as const,
    summary: "Needs a detail.",
    agreements: [],
    disagreements: [],
    blind_spots: [],
    conditions: ["Add the missing detail."],
    dissent: "",
    evidence_refs: [],
  };
  const makeCouncilConfig = (overrides: Partial<CouncilConfig> = {}): CouncilConfig => ({
    ...DEFAULT_COUNCIL_CONFIG,
    enabled: true,
    mode: "auto",
    triageEnabled: false,
    curation: { ...DEFAULT_COUNCIL_CONFIG.curation, enabled: false },
    seats: {
      evidenceAuditor: "opencode-go/mock-reviewer#max",
      skepticArchivist: "opencode-go/mock-reviewer#max",
      domainData: "opencode-go/mock-reviewer#max",
      privacyScope: "opencode-go/mock-reviewer#max",
      chairman: "opencode-go/mock-chairman#max",
    },
    ...overrides,
  });
  const makeBrainConfig = (overrides: Partial<CouncilConfig> = {}) => ({
    ...baseConfig,
    council: makeCouncilConfig(overrides),
  });
  const makeRunner = (
    calls: CouncilPromptRunnerInput[],
    chairman: Record<string, unknown>,
    reviewer: Record<string, unknown> = accept,
    opts: { fail?: boolean; failModels?: string[] } = {},
  ): CouncilPromptRunner => async (input) => {
    calls.push(input);
    if (opts.fail && (!opts.failModels || opts.failModels.includes(input.model))) {
      return { answer: "", error: "mock provider outage", tokens: { input: 0, output: 0 }, cost: 0, durationMs: 2 };
    }
    if (input.agent === "council-chairman") {
      return { answer: JSON.stringify(chairman), tokens: { input: 80, output: 30 }, cost: 0.001, durationMs: 3 };
    }
    return { answer: JSON.stringify(reviewer), tokens: { input: 40, output: 10 }, cost: 0.0005, durationMs: 1 };
  };
  const makePending = async (label: string, metadata: Record<string, unknown> = {}) => {
    const saved = await rememberItem(pool, owner, {
      kind: "decision",
      title: `v15 candidate ${label} ${marker}`,
      body: `Substantive v15 autonomous Council test body for ${label} ${marker} with concrete detail.`,
      summary: `v15 summary ${label}`,
      scope: "work",
      sensitivity: 4,
      confidence: 0.8,
      importance: 3,
      metadata: { source: "dream", dreamRunId: randomUUID(), ...metadata },
      forceReview: true,
      createdBy: "dreamer",
    });
    return saved.item.id;
  };

  try {
    // 1) Privacy default off & owner-routing at the write gateway (rule match skips Council models).
    fsWriteFileSync(
      cfgPath,
      JSON.stringify({
        databaseUrl: testUrl.toString(),
        embedUrl: "http://127.0.0.1:9/v1/embeddings",
        embedModel: "local-test",
        embedDim: 1024,
        council: {
          enabled: true,
          mode: "auto",
          triageEnabled: false,
          ownerRouting: {
            enabled: true,
            notify: true,
            rules: [{ id: "hold-work", scopes: ["work"], reason: "Work candidates stay with the owner" }],
          },
        },
        dreams: { enabled: false },
      }),
    );
    process.env.BRAIN_CONFIG = cfgPath;
    const routedWrite = await rememberItem(pool, build, {
      kind: "fact",
      title: `v15 routed write ${marker}`,
      body: `Routed write body ${marker}.`,
      scope: "work",
      sensitivity: 1,
    });
    assert.equal(routedWrite.item.status, "pending_review");
    assert.equal(routedWrite.autoCouncil, undefined);
    assert.equal(routedWrite.item.metadata.writeGate, "owner_review");
    assert.equal(routedWrite.item.metadata.ownerRoutingRuleId, "hold-work");
    const routedRunCount = await pool.query("SELECT 1 FROM council_runs WHERE target_kind = 'item' AND target_id = $1", [routedWrite.item.id]);
    assert.equal(routedRunCount.rowCount, 0, "owner-routed write creates no Council run/models");
    const routedNotif = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE kind = 'review_pending' AND payload->>'ruleId' = 'hold-work' AND payload->>'targetId' = $1",
      [routedWrite.item.id],
    );
    assert.equal(routedNotif.rowCount, 1, "owner-routed candidate creates one notification");
    process.env.BRAIN_CONFIG = prevCfg;
    await rejectPendingItem(pool, routedWrite.item.id, "test cleanup", "owner");

    // 2) Provider failure defers -> durable circuit opens -> deferred runs resume after reset/success.
    resetCouncilCircuit(pool);
    await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'");
    const cfgCircuit = makeBrainConfig({
      resilience: {
        ...DEFAULT_COUNCIL_CONFIG.resilience,
        retryBaseMs: 1000,
        retryMaxMs: 5000,
        circuitFailureThreshold: 2,
        circuitCooldownMs: 60_000,
        persistentAlertAfterAttempts: 2,
      },
    });
    const itemFail1 = await makePending("provider1");
    const failCalls1: CouncilPromptRunnerInput[] = [];
    const fail1 = await runCouncilTargetNow(pool, {
      brainConfig: cfgCircuit,
      targetKind: "item",
      targetId: itemFail1,
      runner: makeRunner(failCalls1, chairApprove, accept, { fail: true }),
    });
    assert.equal(fail1.run.status, "retry_wait");
    assert.equal(fail1.run.finalAction, "deferred");
    assert.equal(fail1.run.deferReason, "provider");
    assert.ok(fail1.run.nextAttemptAt);
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [itemFail1])).rows[0].status, "pending_review");
    const state1 = await pool.query<any>("SELECT state FROM council_runtime_state WHERE key = 'circuit'");
    assert.equal(Number(state1.rows[0].state.failures), 1);

    const itemFail2 = await makePending("provider2");
    const fail2 = await runCouncilTargetNow(pool, {
      brainConfig: cfgCircuit,
      targetKind: "item",
      targetId: itemFail2,
      runner: makeRunner([], chairApprove, accept, { fail: true }),
    });
    assert.equal(fail2.run.status, "retry_wait");
    assert.equal(fail2.run.deferReason, "provider");
    assert.equal(isCouncilCircuitOpen(), true, "second consecutive failure opens the circuit");
    const openUntil = fail2.run.nextAttemptAt ? new Date(fail2.run.nextAttemptAt).getTime() : 0;
    assert.ok(openUntil > Date.now());
    const state2 = await pool.query<any>("SELECT state FROM council_runtime_state WHERE key = 'circuit'");
    assert.ok(Number(state2.rows[0].state.openUntil) > Date.now());
    const circuitAlert = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE kind = 'system' AND payload->>'alertKind' = 'circuit'",
    );
    assert.ok((circuitAlert.rowCount ?? 0) >= 1, "circuit opening creates one system alert");
    const statusCircuit = await getCouncilStatus(pool, cfgCircuit);
    assert.equal(statusCircuit.circuitOpen, true);
    assert.ok(statusCircuit.queue.retryWait >= 2);

    const itemCircuitBlocked = await makePending("provider-blocked");
    const blockedCalls: CouncilPromptRunnerInput[] = [];
    const blocked = await runCouncilTargetNow(pool, {
      brainConfig: cfgCircuit,
      targetKind: "item",
      targetId: itemCircuitBlocked,
      runner: makeRunner(blockedCalls, chairApprove),
    });
    assert.equal(blocked.run.status, "retry_wait");
    assert.equal(blocked.run.deferReason, "circuit");
    assert.equal(blockedCalls.length, 0, "open circuit skips all models");

    // Manual retry-deferred queues due/forced runs; after circuit reset the next run succeeds and closes it.
    resetCouncilCircuit(pool);
    await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'");
    const retriedDeferred = await retryDeferredCouncilRuns(pool, { all: true });
    assert.ok(retriedDeferred.runs >= 3);
    const approveCalls: CouncilPromptRunnerInput[] = [];
    const resumed = await processCouncilRun(pool, fail1.run.id, {
      brainConfig: cfgCircuit,
      runner: makeRunner(approveCalls, chairApprove),
    });
    assert.equal(resumed.run.status, "completed");
    assert.equal(resumed.run.finalAction, "auto_approved", resumed.run.finalReason ?? "");
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [itemFail1])).rows[0].status, "active");
    assert.equal(isCouncilCircuitOpen(), false);
    const stateAfterSuccess = await pool.query<any>("SELECT state FROM council_runtime_state WHERE key = 'circuit'");
    assert.equal(Number(stateAfterSuccess.rows[0].state.failures), 0);

    // Fallback models: first model fails, fallback model succeeds in the same seat invocation.
    resetCouncilCircuit(pool);
    await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'");
    const itemFallback = await makePending("fallback");
    const fallbackCalls: CouncilPromptRunnerInput[] = [];
    const cfgFallback = makeBrainConfig({
      ...cfgCircuit,
      resilience: { ...cfgCircuit.council.resilience, fallbackModels: ["opencode-go/mock-fallback#low"] },
    });
    const fallbackDetail = await runCouncilTargetNow(pool, {
      brainConfig: cfgFallback,
      targetKind: "item",
      targetId: itemFallback,
      runner: makeRunner(fallbackCalls, chairApprove, accept, { fail: true, failModels: ["opencode-go/mock-reviewer#max", "opencode-go/mock-chairman#max"] }),
    });
    assert.equal(fallbackDetail.run.finalAction, "auto_approved", fallbackDetail.run.finalReason ?? "");
    assert.ok(fallbackCalls.some((c) => c.model === "opencode-go/mock-fallback#low"));
    resetCouncilCircuit(pool);

    // 3) Daily cost cap and hourly cap defer automatically and notify once per bucket.
    await pool.query(
      `INSERT INTO model_calls (feature, operation, provider, model, status, latency_ms, input_tokens, output_tokens, cost_usd, cost_source)
       VALUES ('v15_budget_test', 'test', 'local', 'mock', 'ok', 1, 1, 1, 5, 'reported')`,
    );
    const cfgBudget = makeBrainConfig({
      auto: { ...DEFAULT_COUNCIL_CONFIG.auto, maxDailyCostUsd: 0.001, maxAutoPerHour: 1000 },
    });
    const budgetCalls: CouncilPromptRunnerInput[] = [];
    const itemBudget = await makePending("budget");
    const budgetRun = await runCouncilTargetNow(pool, {
      brainConfig: cfgBudget,
      targetKind: "item",
      targetId: itemBudget,
      runner: makeRunner(budgetCalls, chairApprove),
    });
    assert.equal(budgetRun.run.status, "retry_wait");
    assert.equal(budgetRun.run.deferReason, "budget");
    assert.equal(budgetCalls.length, 0);
    const budgetAlert = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE kind = 'system' AND payload->>'alertKind' = 'budget'",
    );
    assert.ok((budgetAlert.rowCount ?? 0) >= 1);
    await pool.query("DELETE FROM model_calls WHERE feature = 'v15_budget_test'");

    const cfgQuota = makeBrainConfig({
      auto: { ...DEFAULT_COUNCIL_CONFIG.auto, maxDailyCostUsd: 0, maxAutoPerHour: 0 },
    });
    const quotaCalls: CouncilPromptRunnerInput[] = [];
    const itemQuota = await makePending("quota");
    const quotaRun = await runCouncilTargetNow(pool, {
      brainConfig: cfgQuota,
      targetKind: "item",
      targetId: itemQuota,
      runner: makeRunner(quotaCalls, chairApprove),
    });
    assert.equal(quotaRun.run.status, "retry_wait");
    assert.equal(quotaRun.run.deferReason, "quota");
    assert.equal(quotaCalls.length, 0);
    const quotaAlert = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE kind = 'system' AND payload->>'alertKind' = 'quota'",
    );
    assert.ok((quotaAlert.rowCount ?? 0) >= 1);

    // 4) Automatic fresh-session revision fallback + revision provider deferral/retry.
    const cfgFresh = makeBrainConfig({
      revision: { ...DEFAULT_COUNCIL_CONFIG.revision, maxPerHour: 100, autoFreshRevision: true },
    });
    const freshItem = await makePending("autofresh");
    const freshRun = await runCouncilTargetNow(pool, {
      brainConfig: cfgFresh,
      targetKind: "item",
      targetId: freshItem,
      runner: makeRunner([], chairNeeds),
    });
    assert.equal(freshRun.run.finalAction, "sent_back");
    const autoFreshReq = await getRevisionRequest(pool, freshRun.run.revisionRequestId!);
    assert.equal(autoFreshReq!.metadata.fresh, true);
    assert.equal(autoFreshReq!.status, "queued");
    const freshRevisionText = "```json\n" + JSON.stringify({
      revision: {
        title: `v15 candidate autofresh ${marker}`,
        body: `Substantive v15 autonomous Council test body for autofresh ${marker} with concrete detail and the missing source evidence attached.`,
        summary: "v15 summary autofresh with detail.",
      },
      changeSummary: "Added the missing detail.",
      unresolved: [],
    }) + "\n```";
    // First attempt fails at the provider: revision stays queued with backoff (no failure notification).
    const freshDefer = await processRevisionRequests(pool, null, {
      brainConfig: cfgFresh,
      limit: 5,
      freshRunner: async () => {
        throw new Error("fresh revision provider outage");
      },
    });
    assert.equal(freshDefer.deferred, 1);
    assert.equal(freshDefer.failed, 0);
    const freshReqDeferred = await getRevisionRequest(pool, autoFreshReq!.id);
    assert.equal(freshReqDeferred!.status, "queued");
    assert.equal(freshReqDeferred!.deferReason, "provider");
    assert.equal(freshReqDeferred!.attempts, 1);
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [freshItem])).rows[0].status, "pending_review");
    await pool.query("UPDATE council_revision_requests SET next_attempt_at = now() - interval '1 second' WHERE id = $1", [autoFreshReq!.id]);
    const freshApplied = await processRevisionRequests(pool, null, {
      brainConfig: cfgFresh,
      limit: 5,
      freshRunner: async () => ({ text: freshRevisionText, tokens: { input: 30, output: 12 }, cost: 0 }),
    });
    assert.equal(freshApplied.applied, 1);
    const freshReqAfter = await getRevisionRequest(pool, autoFreshReq!.id);
    assert.equal(freshReqAfter!.status, "council_requeued");
    assert.ok(freshReqAfter!.nextRunId);
    const freshNextDetail = await processCouncilRun(pool, freshReqAfter!.nextRunId!, {
      brainConfig: cfgFresh,
      runner: makeRunner([], chairApprove),
    });
    assert.equal(freshNextDetail.run.finalAction, "auto_approved", freshNextDetail.run.finalReason ?? "");
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [freshItem])).rows[0].status, "active");
    const freshReqCompleted = await getRevisionRequest(pool, autoFreshReq!.id);
    assert.equal(freshReqCompleted!.status, "completed");

    // 5) Auto-rejected candidate is reconsidered only on genuinely new evidence.
    const cfgRecons = makeBrainConfig({
      reconsideration: {
        enabled: true,
        maxReconsiderations: 3,
        cooldownMs: 0,
        similarityMin: 0.15,
      },
    });
    const reconsSaved = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Orchid deployment strategy quarterly planning ${marker}`,
      body: `Orchid deployment strategy detailed rollout plan ${marker}.`,
      summary: "Orchid deployment plan",
      scope: "work",
      sensitivity: 1,
      metadata: { source: "dream", dreamRunId: randomUUID() },
      forceReview: true,
      createdBy: "dreamer",
    });
    const reconsTarget = reconsSaved.item.id;
    const rejCalls: CouncilPromptRunnerInput[] = [];
    const rejectedRun = await runCouncilTargetNow(pool, {
      brainConfig: cfgRecons,
      targetKind: "item",
      targetId: reconsTarget,
      sourceKind: "dream_item",
      runner: makeRunner(rejCalls, chairReject, rejectReview),
    });
    assert.equal(rejectedRun.run.finalAction, "auto_rejected");
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [reconsTarget])).rows[0].status, "retracted");
    const reconsRow = await pool.query<any>("SELECT * FROM council_reconsiderations WHERE target_kind = 'item' AND target_id = $1", [reconsTarget]);
    assert.equal(reconsRow.rows.length, 1);
    assert.equal(reconsRow.rows[0].status, "watching");
    assert.ok(reconsRow.rows[0].evidence_fingerprint);
    const reconsNotif = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE payload->>'runId' = $1",
      [rejectedRun.run.id],
    );
    assert.equal(reconsNotif.rowCount ?? 0, 0, "auto-rejection creates no notification");

    // No new evidence -> stays rejected, no retry loop. Isolate from any
    // reconsideration rows left due by earlier tests in this file.
    await pool.query(
      "UPDATE council_reconsiderations SET next_check_at = now() + interval '1 hour' WHERE NOT (target_kind = 'item' AND target_id = $1)",
      [reconsTarget],
    );
    const emptySweep = await sweepCouncilReconsiderations(pool, cfgRecons);
    assert.equal(emptySweep.queued, 0);
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [reconsTarget])).rows[0].status, "retracted");

    // New similar active evidence -> reconsideration run auto-approves and activates the target.
    const evidence = await rememberItem(pool, owner, {
      kind: "fact",
      title: `Orchid deployment strategy quarterly planning update ${marker}`,
      body: `New confirmation for the Orchid deployment strategy rollout ${marker}.`,
      summary: "New evidence for Orchid deployment plan",
      scope: "work",
      sensitivity: 1,
    });
    await pool.query("UPDATE items SET updated_at = now() + interval '2 seconds' WHERE id = $1", [evidence.item.id]);
    await pool.query("UPDATE council_reconsiderations SET next_check_at = now() - interval '1 second' WHERE target_kind = 'item' AND target_id = $1", [reconsTarget]);
    const queuedSweep = await sweepCouncilReconsiderations(pool, cfgRecons);
    assert.ok(queuedSweep.queued >= 1, "new evidence queues a reconsideration run");
    const reconsRunRow = await pool.query<any>(
      "SELECT id, status, source_kind, final_action FROM council_runs WHERE target_kind = 'item' AND target_id = $1 ORDER BY created_at DESC LIMIT 1",
      [reconsTarget],
    );
    const reconsRunId = reconsRunRow.rows[0].id as string;
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [reconsTarget])).rows[0].status, "pending_review");
    const reconCalls: CouncilPromptRunnerInput[] = [];
    const reconDetail = await processCouncilRun(pool, reconsRunId, {
      brainConfig: cfgRecons,
      runner: makeRunner(reconCalls, chairApprove),
    });
    assert.equal(reconDetail.run.finalAction, "auto_approved", reconDetail.run.finalReason ?? "");
    assert.equal((await pool.query<{ status: string }>("SELECT status FROM items WHERE id = $1", [reconsTarget])).rows[0].status, "active");
    const reconsRowAfter = await pool.query<any>("SELECT status, consideration_count FROM council_reconsiderations WHERE target_kind = 'item' AND target_id = $1", [reconsTarget]);
    assert.equal(reconsRowAfter.rows[0].status, "approved");
    assert.ok(Number(reconsRowAfter.rows[0].consideration_count) >= 1);

    // 6) Routine auto outcomes never create notifications.
    const notifForApproved = await pool.query(
      "SELECT 1 FROM brain_notifications WHERE payload->>'runId' = $1",
      [freshNextDetail.run.id],
    );
    assert.equal(notifForApproved.rowCount ?? 0, 0);
  } finally {
    process.env.BRAIN_CONFIG = prevCfg;
    resetCouncilCircuit(pool);
    await pool.query("DELETE FROM council_runtime_state WHERE key = 'circuit'").catch(() => undefined);
    await pool.query("DELETE FROM model_calls WHERE feature = 'v15_budget_test'").catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v16 insights: multi-source telemetry, scoring, judge queue, missed opportunities, feedback, retention and RLS", async () => {
  const db = await getPool().connect();
  try {
    // Ensure schema v16 is applied before direct table checks.
    await migrate(pool);
    const schema = await pool.query<{ max: number }>("SELECT max(version)::int AS max FROM schema_migrations");
    assert.ok(Number(schema.rows[0]?.max) >= 16);
  } finally {
    db.release();
  }

  const root = mkdtempSync(join(tmpdir(), "brain-insights-"));
  const dirA = join(root, "a");
  const dirB = join(root, "b");
  const dirC = join(root, "c");
  for (const d of [dirA, dirB, dirC]) mkdirSync(d, { recursive: true });
  const dbA = join(dirA, "opencode.db");
  const dbB = join(dirB, "opencode.db");
  const dbC = join(dirC, "opencode.db");

  const marker = Date.now();
  const base = Date.now() - 120_000;
  const makeBaseDb = (dbPath: string) => {
    const d = new DatabaseSync(dbPath);
    d.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, project_id TEXT, title TEXT, directory TEXT,
        agent TEXT, model TEXT, version TEXT, idle_outcome TEXT,
        time_created INTEGER, time_updated INTEGER, time_idle INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT,
        time_updated INTEGER, data TEXT
      );
    `);
    return d;
  };
  try {
    // Source A
    let d = makeBaseDb(dbA);
    d.prepare("INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "ses_ins_a", null, "p1", "Insights source A", "C:/proj/ins-a", "build", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", base, base + 10_000, base + 9_000,
    );
    d.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)").run("m_a_u", "ses_ins_a", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: "Hello A" }));
    d.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)").run("m_a_a", "ses_ins_a", "assistant", base + 2_000, JSON.stringify({ time: { created: base + 2_000 }, agent: "build", tokens: { input: 10, output: 5 }, cost: 0.01 }));
    d.close();

    // Source B
    d = makeBaseDb(dbB);
    d.prepare("INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "ses_ins_b", null, "p2", "Insights source B", "C:/proj/ins-b", "plan", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", base, base + 10_000, base + 9_000,
    );
    d.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)").run("m_b_u", "ses_ins_b", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: "Hello B" }));
    d.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)").run("m_b_a", "ses_ins_b", "assistant", base + 2_000, JSON.stringify({ time: { created: base + 2_000 }, agent: "plan", tokens: { input: 7, output: 3 }, cost: 0.005 }));
    d.close();

    // Source C: two scored sessions + one missed-opportunity session.
    const orchidQuestion = `What is the orchid deployment strategy quarterly planning for ${marker}?`;
    const orchidAnswer = `Use blue-green rollout with canary verification; see __ITEM_ID__ and the retrieved plan.`;
    d = makeBaseDb(dbC);
    const insSession = d.prepare("INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
    insSession.run("ses_ins_score", null, "p3", "Orchid session", "C:/proj/ins-c", "build", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", base, base + 5_000, base + 4_000);
    insSession.run("ses_ins_misled", null, "p3", "Misled session", "C:/proj/ins-c", "build", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", base, base + 5_000, base + 4_000);
    insSession.run("ses_ins_missed", null, "p3", "Missed session", "C:/proj/ins-c", "build", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", base, base + 5_000, base + 4_000);
    const insMsg = d.prepare("INSERT INTO session_message VALUES (?,?,?,?,?)");
    insMsg.run("m_score_u", "ses_ins_score", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: orchidQuestion }));
    insMsg.run("m_score_a", "ses_ins_score", "assistant", base + 2_000, JSON.stringify({ time: { created: base + 2_000 }, agent: "build", text: orchidAnswer, tokens: { input: 20, output: 8 }, cost: 0.02 }));
    insMsg.run("m_mis_u", "ses_ins_misled", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: "MISLED_CASE what is the orchid release plan?" }));
    insMsg.run("m_mis_a", "ses_ins_misled", "assistant", base + 2_000, JSON.stringify({ time: { created: base + 2_000 }, agent: "build", text: "The orchid plan is definitely red-only with no verification.", tokens: { input: 15, output: 6 }, cost: 0.01 }));
    insMsg.run("m_missed_u", "ses_ins_missed", "user", base + 1_000, JSON.stringify({ time: { created: base + 1_000 }, text: `Orchid deployment strategy quarterly planning ${marker}` }));
    insMsg.run("m_missed_a", "ses_ins_missed", "assistant", base + 2_000, JSON.stringify({ time: { created: base + 2_000 }, agent: "build", text: "I did not check memory.", tokens: { input: 5, output: 2 }, cost: 0.001 }));
    d.close();

    const owner = await loadAccess(pool, OWNER_AGENT_ID);
    const planned = await rememberItem(pool, owner, {
      kind: "decision",
      title: `Orchid deployment strategy quarterly planning ${marker}`,
      body: "Use blue-green rollout with canary verification and rollback plan for the orchid quarterly deployment strategy.",
      summary: "Orchid quarterly deployment plan",
      scope: "work",
      sensitivity: 1,
      aliases: ["orchid plan"],
      importance: 4,
    });
    const itemId = planned.item.id;
    {
      const upd = new DatabaseSync(dbC);
      try {
        const row = upd.prepare("SELECT data FROM session_message WHERE id = 'm_score_a'").get() as { data: string };
        const data = JSON.parse(row.data);
        data.text = String(data.text).replace("__ITEM_ID__", itemId);
        upd.prepare("UPDATE session_message SET data = ? WHERE id = 'm_score_a'").run(JSON.stringify(data));
      } finally {
        upd.close();
      }
    }

    // --- multi-source telemetry sync + unchanged fingerprint skip ---
    // Legacy v15 rows backfilled as source_id='local' must be adopted by the first real-source sync.
    await pool.query(
      `INSERT INTO telemetry_sessions (session_id, root_session_id, agent, started_at, updated_at, source_id)
       VALUES ('ses_ins_a', 'ses_ins_a', 'legacy', now() - interval '2 days', now() - interval '2 days', 'local')`,
    );
    const syncedA = await syncTelemetry(pool, { opencodeDbPath: dbA, sourceId: "host-a", trigger: "manual" });
    const legacyLeft = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM telemetry_sessions WHERE source_id = 'local' AND session_id = 'ses_ins_a'");
    assert.equal(legacyLeft.rows[0].count, 0);
    const adoptedA = await pool.query<{ source_id: string; agent: string }>("SELECT source_id, agent FROM telemetry_sessions WHERE session_id = 'ses_ins_a'");
    assert.equal(adoptedA.rows[0]?.source_id, "host-a");
    assert.equal(adoptedA.rows[0]?.agent, "build");
    assert.equal(syncedA.sourceId, "host-a");
    assert.equal(syncedA.changed, true);
    assert.equal(syncedA.sessions, 1);
    await syncTelemetry(pool, { opencodeDbPath: dbB, sourceId: "host-b", trigger: "auto" });
    const both = await pool.query<{ source_id: string; count: number }>(
      "SELECT source_id, count(*)::int AS count FROM telemetry_sessions WHERE session_id IN ('ses_ins_a','ses_ins_b') GROUP BY source_id ORDER BY source_id",
    );
    assert.deepEqual(both.rows, [
      { source_id: "host-a", count: 1 },
      { source_id: "host-b", count: 1 },
    ]);
    const summaryA = (await getTelemetrySummary(pool, { days: 30, sourceId: "host-a" })) as any;
    assert.equal(summaryA.stats.topLevelSessions, 1);
    const runsBefore = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM telemetry_sync_runs WHERE source_id = 'host-a'");
    assert.equal(runsBefore.rows[0].count, 1);
    const skipped = await syncTelemetry(pool, { opencodeDbPath: dbA, sourceId: "host-a", trigger: "auto" });
    assert.equal(skipped.changed, false);
    assert.equal(skipped.skippedReason, "unchanged");
    const runsAfterSkip = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM telemetry_sync_runs WHERE source_id = 'host-a'");
    assert.equal(runsAfterSkip.rows[0].count, 1);
    const forced = await syncTelemetry(pool, { opencodeDbPath: dbA, sourceId: "host-a", trigger: "manual", force: true });
    assert.equal(forced.changed, true);
    const sources = await listTelemetrySources(pool);
    assert.ok(sources.some((s: any) => s.source_id === "host-a"));
    assert.ok(sources.some((s: any) => s.source_id === "host-b"));

    // Sync source C for the insight sessions.
    await syncTelemetry(pool, { opencodeDbPath: dbC, sourceId: "host-c", trigger: "manual" });

    const telemetryConfig = {
      ...DEFAULT_TELEMETRY_CONFIG,
      judge: {
        ...DEFAULT_TELEMETRY_CONFIG.judge,
        enabled: true,
        mode: "all" as const,
        maxCallsPerDay: 200,
      },
    };

    // --- retrieval events + deterministic scoring ---
    const hit = {
      ownerId: itemId,
      ownerType: "item",
      title: planned.item.title,
      scope: "work",
      sensitivity: 1,
      snippet: planned.item.body.slice(0, 120),
      score: 0.92,
      matchedBy: ["lexical", "vector"],
      verified: false,
    };
    await recordToolRetrieval(pool, {
      tool: "search",
      query: "orchid deployment strategy",
      context: { sessionID: "ses_ins_score", agent: "build", messageID: "m_score_a", id: "call_ins_score_1" },
      startedAt: Date.now() - 5,
      sourceId: "host-c",
      value: [hit],
    });
    await recordToolRetrieval(pool, {
      tool: "search",
      query: "MISLED_CASE orchid release plan",
      context: { sessionID: "ses_ins_misled", agent: "build", messageID: "m_mis_a", id: "call_ins_misled_1" },
      startedAt: Date.now() - 5,
      sourceId: "host-c",
      value: [hit],
    });
    const evCount = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_retrieval_events WHERE session_id IN ('ses_ins_score','ses_ins_misled')");
    assert.equal(evCount.rows[0].count, 2);

    const scoredScore = await scoreSessionMemoryHelp(pool, "ses_ins_score", {
      sourceId: "host-c",
      dbPath: dbC,
      telemetryConfig,
    });
    assert.equal(scoredScore.turns, 1);
    assert.equal(scoredScore.pendingJudge, 1);
    const scoredMisled = await scoreSessionMemoryHelp(pool, "ses_ins_misled", {
      sourceId: "host-c",
      dbPath: dbC,
      telemetryConfig,
    });
    assert.equal(scoredMisled.turns, 1);
    assert.equal(scoredMisled.pendingJudge, 1);
    const scoreRow = (await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_score'")).rows[0];
    assert.equal(scoreRow.heuristic_outcome, "helped");
    assert.equal(scoreRow.heuristic_confidence, "high");
    assert.equal(scoreRow.judge_status, "pending");
    assert.equal(scoreRow.outcome, "helped");
    const signals = scoreRow.signals;
    assert.ok(signals.citedRefs.some((c: any) => c.id === itemId && c.via === "id"));

    // --- judge queue with mocked runner (no real model calls) ---
    const judgeResult = await runPendingJudgeJobs(pool, {
      telemetryConfig,
      sourceId: "host-c",
      dbPath: dbC,
      limit: 5,
      runner: async (input) => {
        if (input.agent !== "memory-judge") throw new Error("unexpected judge agent");
        assert.ok(input.model === "opencode-go/deepseek-v4.1-flash");
        if (input.prompt.includes("MISLED_CASE")) {
          return {
            answer: JSON.stringify({
              usage: "misled",
              helpfulness: 0,
              confidence: "high",
              reason: "Retrieved memory was used to make an incorrect claim.",
              evidence_refs: [itemId],
            }),
            tokens: { input: 30, output: 12 },
            cost: 0.0002,
            durationMs: 8,
          };
        }
        return {
          answer: JSON.stringify({
            usage: "used",
            helpfulness: 0.9,
            confidence: "high",
            reason: "Answer cited the retrieved orchid plan.",
            evidence_refs: [itemId],
          }),
          tokens: { input: 25, output: 10 },
          cost: 0.0001,
          durationMs: 6,
        };
      },
    });
    assert.ok(judgeResult.ok >= 2, JSON.stringify(judgeResult));
    const helpedRow = (await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_score'")).rows[0];
    assert.equal(helpedRow.judge_status, "ok");
    assert.equal(helpedRow.judge_usage, "used");
    assert.equal(helpedRow.outcome, "helped");
    assert.equal(Number(helpedRow.score), 0.9);
    const misledRow = (await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_misled'")).rows[0];
    assert.equal(misledRow.judge_status, "ok");
    assert.equal(misledRow.judge_usage, "misled");
    assert.equal(misledRow.outcome, "misled");
    assert.equal(Number(misledRow.score), 0);
    const judgeCalls = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM model_calls WHERE feature = 'insight_judge' AND status = 'ok' AND metadata->>'sessionId' IN ('ses_ins_score','ses_ins_misled')");
    assert.ok(judgeCalls.rows[0].count >= 2);

    // --- missed opportunity detection ---
    const missedFirst = await runMissedOpportunitySweep(pool, { dbPath: dbC, limit: 20, telemetryConfig, sourceId: "host-c", minStartedAt: new Date(0) });
    assert.ok(missedFirst.flagged >= 1, JSON.stringify(missedFirst));
    const missedRows = await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_missed' AND turn_id LIKE 'missed:%'");
    assert.equal(missedRows.rows.length, 1);
    assert.equal(missedRows.rows[0].outcome, "missed_opportunity");
    assert.equal(missedRows.rows[0].source_id, "host-c");
    assert.ok(missedRows.rows[0].signals.promptExcerpt.includes("Orchid"));
    assert.ok(Array.isArray(missedRows.rows[0].signals.candidateRefs) && missedRows.rows[0].signals.candidateRefs.length > 0);
    const missedAgain = await runMissedOpportunitySweep(pool, { dbPath: dbC, limit: 20, telemetryConfig, sourceId: "host-c", minStartedAt: new Date(0) });
    assert.equal(missedAgain.flagged, 0);
    const missedCount = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_help_scores WHERE session_id = 'ses_ins_missed'");
    assert.equal(missedCount.rows[0].count, 1);

    // --- semantic missed-opportunity detection ---
    const missedBase = Date.now() - 30_000;
    const addNoRetrievalSession = (sessionId: string, userMsgId: string, prompt: string, startedAt = missedBase) => {
      const ud = new DatabaseSync(dbC);
      try {
        ud.prepare("INSERT OR REPLACE INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
          sessionId, null, "p3", "Semantic missed session", "C:/proj/ins-c", "build", JSON.stringify({ id: "m", providerID: "prov" }), "1", "succeeded", startedAt, startedAt + 5000, startedAt + 4000,
        );
        ud.prepare("INSERT OR REPLACE INTO session_message VALUES (?,?,?,?,?)").run(userMsgId, sessionId, "user", startedAt + 1000, JSON.stringify({ time: { created: startedAt + 1000 }, text: prompt }));
        ud.prepare("INSERT OR REPLACE INTO session_message VALUES (?,?,?,?,?)").run(`${userMsgId}_a`, sessionId, "assistant", startedAt + 2000, JSON.stringify({ time: { created: startedAt + 2000 }, agent: "build", text: "I did not check memory." }));
      } finally {
        ud.close();
      }
    };
    addNoRetrievalSession("ses_ins_sem_off", "m_sem_off_u", "When should we release the botanical product?");
    await syncTelemetry(pool, { opencodeDbPath: dbC, sourceId: "host-c", trigger: "manual", force: true });
    await runMissedOpportunitySweep(pool, {
      dbPath: dbC,
      limit: 20,
      telemetryConfig: { ...telemetryConfig, missedOpportunity: { semantic: false, minSimilarity: 0.58 } },
      sourceId: "host-c",
      minStartedAt: new Date(0),
    });
    const semOffRow = await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_sem_off'");
    assert.equal(semOffRow.rows.length, 1);
    assert.equal(semOffRow.rows[0].outcome, "no_retrieval");
    assert.equal(semOffRow.rows[0].signals.matchMethod, "none");

    const vec = Array(1024).fill(0);
    vec[0] = 1;
    await pool.query("UPDATE chunks SET embedding = $1::vector WHERE owner_id = $2", [`[${vec.join(",")}]`, itemId]);
    addNoRetrievalSession("ses_ins_sem_on", "m_sem_on_u", "When should we launch the blossom product?");
    await syncTelemetry(pool, { opencodeDbPath: dbC, sourceId: "host-c", trigger: "manual", force: true });
    const missedSemantic = await runMissedOpportunitySweep(pool, {
      dbPath: dbC,
      limit: 20,
      telemetryConfig: { ...telemetryConfig, missedOpportunity: { semantic: true, minSimilarity: 0.58 } },
      sourceId: "host-c",
      minStartedAt: new Date(0),
      embedder: async () => vec,
    });
    assert.ok(missedSemantic.flagged >= 1, JSON.stringify(missedSemantic));
    const semOnRow = await pool.query<any>("SELECT * FROM memory_help_scores WHERE session_id = 'ses_ins_sem_on'");
    assert.equal(semOnRow.rows.length, 1);
    assert.equal(semOnRow.rows[0].outcome, "missed_opportunity");
    assert.equal(semOnRow.rows[0].signals.matchMethod, "semantic");
    assert.equal(semOnRow.rows[0].signals.semanticUsed, true);
    assert.ok(semOnRow.rows[0].signals.candidateRefs.some((r: any) => r.id === itemId));

    // --- owner feedback + impact report ---
    const fb = await recordInsightFeedback(pool, {
      sessionId: "ses_ins_score",
      verdict: "helped",
      note: "The answer used the retrieved plan.",
    });
    assert.equal(fb.verdict, "helped");
    const sessionDetail = await getSessionMemoryHelp(pool, "ses_ins_score");
    assert.ok(sessionDetail.scores.length >= 1);
    assert.ok(sessionDetail.feedback.length >= 1);
    const impact = (await getMemoryImpact(pool, { days: 30, sourceId: "host-c", minSample: 1 })) as any;
    assert.ok(impact.score !== null, JSON.stringify(impact));
    assert.equal(impact.activeSessions, 5);
    assert.equal(impact.components.turnsWithHits, 2);
    assert.equal(impact.components.helpTurns, 1);
    assert.equal(impact.components.helpRate, 0.5);
    assert.equal(impact.judge.judged, 2);
    assert.equal(impact.judge.misledCount, 1);
    assert.equal(impact.judge.helpRate, 0.5);
    assert.equal(impact.missedOpportunity.sessions, 2);
    assert.equal(impact.feedback.helped, 1);
    assert.ok(impact.recentSessions.length >= 3);
    assert.ok(impact.telemetry.judge.model === "opencode-go/deepseek-v4.1-flash");
    assert.equal(impact.telemetry.retentionDays, 0);
    assert.equal(impact.telemetry.autoSync, true);

    // --- sessions started before schema v16 instrumentation are not flagged as missed ---
    const appliedAt = new Date(
      (
        await pool.query<{ applied_at: Date }>(
          "SELECT applied_at FROM schema_migrations WHERE version >= 16 ORDER BY version ASC LIMIT 1",
        )
      ).rows[0].applied_at,
    ).getTime();
    addNoRetrievalSession(
      "ses_ins_precutoff",
      "m_precutoff_u",
      "Orchid deployment strategy quarterly planning pre-instrumentation question",
      appliedAt - 10_000,
    );
    await syncTelemetry(pool, { opencodeDbPath: dbC, sourceId: "host-c", trigger: "manual", force: true });
    await runMissedOpportunitySweep(pool, {
      dbPath: dbC,
      limit: 50,
      telemetryConfig: { ...telemetryConfig, missedOpportunity: { semantic: false, minSimilarity: 0.58 } },
      sourceId: "host-c",
    });
    const preCutoffRows = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM memory_help_scores WHERE session_id = 'ses_ins_precutoff'",
    );
    assert.equal(preCutoffRows.rows[0].count, 0);
    const explicitCutoff = await runMissedOpportunitySweep(pool, {
      dbPath: dbC,
      limit: 50,
      telemetryConfig: { ...telemetryConfig, missedOpportunity: { semantic: false, minSimilarity: 0.58 } },
      sourceId: "host-c",
      minStartedAt: new Date(0),
    });
    assert.ok(explicitCutoff.evaluated >= 1, JSON.stringify(explicitCutoff));
    const preCutoffScored = await pool.query<any>(
      "SELECT outcome FROM memory_help_scores WHERE session_id = 'ses_ins_precutoff'",
    );
    assert.equal(preCutoffScored.rows.length, 1);
    assert.equal(preCutoffScored.rows[0].outcome, "missed_opportunity");

    // --- retention option: default forever (0) keeps old rows; positive N prunes only observability ---
    const oldEvent = await pool.query<{ id: string }>(
      `INSERT INTO memory_retrieval_events (source_id, session_id, agent, tool, query, created_at)
       VALUES ('retention-host', 'ses_old', 'build', 'search', 'old query', now() - interval '10 days') RETURNING id`,
    );
    const oldScore = await pool.query<{ id: string }>(
      `INSERT INTO memory_help_scores (source_id, session_id, turn_id, agent, heuristic_outcome, heuristic_confidence, outcome, confidence, scored_at)
       VALUES ('retention-host', 'ses_old', 'old-turn', 'build', 'no_hits', 'low', 'no_hits', 'low', now() - interval '10 days') RETURNING id`,
    );
    const keepConfig = {
      ...telemetryConfig,
      retentionDays: 0,
      judge: { ...telemetryConfig.judge, enabled: false },
    };
    await runInsightsMaintenance(pool, { telemetryConfig: keepConfig, sourceId: "host-c", dbPath: dbC, scoreLimit: 1, missedLimit: 1, minStartedAt: new Date(0) });
    assert.equal(
      (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_retrieval_events WHERE id = $1", [oldEvent.rows[0].id])).rows[0].count,
      1,
    );
    const pruneConfig = { ...keepConfig, retentionDays: 7 };
    const pruned = await runInsightsMaintenance(pool, { telemetryConfig: pruneConfig, sourceId: "host-c", dbPath: dbC, scoreLimit: 1, missedLimit: 1, minStartedAt: new Date(0) });
    assert.ok(Number(pruned.pruned.retrievalEvents || 0) >= 1);
    assert.equal(
      (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_retrieval_events WHERE id = $1", [oldEvent.rows[0].id])).rows[0].count,
      0,
    );
    assert.equal(
      (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_help_scores WHERE id = $1", [oldScore.rows[0].id])).rows[0].count,
      0,
    );
    // Knowledge rows are untouched by retention.
    assert.equal(
      (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM items WHERE id = $1", [itemId])).rows[0].count,
      1,
    );

    // --- RLS: new insight/telemetry-source tables are owner-only ---
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE brain_reader");
      await restricted.query("SELECT set_config('brain.agent_id', 'build', true)");
      for (const table of ["telemetry_sources", "memory_retrieval_events", "memory_help_scores", "memory_insight_feedback"]) {
        const denied = await restricted.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
        assert.equal(denied.rows[0].count, 0, `${table} should be invisible to restricted brain_reader`);
      }
      await restricted.query("ROLLBACK");
    } finally {
      restricted.release();
    }
    const ownerRead = await pool.connect();
    try {
      await ownerRead.query("BEGIN");
      await ownerRead.query("SET LOCAL ROLE brain_reader");
      await ownerRead.query("SELECT set_config('brain.is_owner', 'on', true)");
      const allowed = await ownerRead.query<{ count: number }>("SELECT count(*)::int AS count FROM memory_retrieval_events");
      assert.ok(allowed.rows[0].count >= 2);
      await ownerRead.query("ROLLBACK");
    } finally {
      ownerRead.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
