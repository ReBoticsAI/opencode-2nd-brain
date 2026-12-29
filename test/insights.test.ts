import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TELEMETRY_CONFIG,
  resolveTelemetryConfig,
  updateTelemetryConfig,
} from "../src/core/config.ts";
import {
  applyJudgeVerdict,
  buildJudgePrompt,
  detectCitations,
  detectFollowupTools,
  detectOverlap,
  evaluateDeterministicTurn,
  formatMemoryImpact,
  parseJudgeVerdict,
  refsFromContextBundle,
  refsFromGetResult,
  refsFromSearchHits,
  type RetrievalRef,
} from "../src/core/insights.ts";
import { opencodeDbFingerprint, resolveTelemetrySourceId } from "../src/core/telemetry.ts";
import { startTelemetryScheduler } from "../src/core/telemetry-schedule.ts";

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test("telemetry config: defaults, env overrides and update persistence", () => {
  withEnv(
    {
      BRAIN_TELEMETRY_ENABLED: undefined,
      BRAIN_TELEMETRY_AUTO_SYNC: undefined,
      BRAIN_TELEMETRY_SYNC_ON_STARTUP: undefined,
      BRAIN_TELEMETRY_SYNC_INTERVAL_MS: undefined,
      BRAIN_TELEMETRY_IDLE_SYNC_DELAY_MS: undefined,
      BRAIN_TELEMETRY_MIN_IDLE_GAP_MS: undefined,
      BRAIN_TELEMETRY_SOURCE_ID: undefined,
      BRAIN_TELEMETRY_RETENTION_DAYS: undefined,
      BRAIN_INSIGHT_JUDGE_ENABLED: undefined,
      BRAIN_INSIGHT_JUDGE_MODEL: undefined,
      BRAIN_INSIGHT_JUDGE_AGENT: undefined,
      BRAIN_INSIGHT_JUDGE_MODE: undefined,
      BRAIN_INSIGHT_JUDGE_TIMEOUT_MS: undefined,
      BRAIN_INSIGHT_JUDGE_MAX_CALLS_PER_DAY: undefined,
      BRAIN_INSIGHT_JUDGE_MAX_SENSITIVITY: undefined,
      BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES: undefined,
    },
    () => {
      const def = resolveTelemetryConfig({});
      assert.equal(def.enabled, true);
      assert.equal(def.autoSync, true);
      assert.equal(def.syncOnStartup, true);
      assert.equal(def.syncIntervalMs, 900_000);
      assert.equal(def.idleSyncDelayMs, 5_000);
      assert.equal(def.minIdleSyncGapMs, 60_000);
      assert.equal(def.sourceId, "");
      assert.equal(def.retentionDays, 0);
      assert.equal(def.judge.enabled, true);
      assert.equal(def.judge.model, "opencode-go/deepseek-v4.1-flash");
      assert.equal(def.judge.agent, "memory-judge");
      assert.equal(def.judge.mode, "all");
      assert.equal(def.judge.timeoutMs, 60_000);
      assert.equal(def.judge.maxCallsPerDay, 200);
      assert.equal(def.judge.maxSensitivity, 4);
      assert.deepEqual(def.judge.excludeScopes, []);
      assert.equal(def.missedOpportunity.semantic, true);
      assert.equal(def.missedOpportunity.minSimilarity, 0.58);

      const env = resolveTelemetryConfig({});
      assert.equal(env.retentionDays, 0);
    },
  );

  withEnv(
    {
      BRAIN_TELEMETRY_AUTO_SYNC: "false",
      BRAIN_TELEMETRY_SYNC_INTERVAL_MS: "120000",
      BRAIN_TELEMETRY_RETENTION_DAYS: "45",
      BRAIN_INSIGHT_JUDGE_ENABLED: "false",
      BRAIN_INSIGHT_JUDGE_MODEL: "opencode-go/model-x",
      BRAIN_INSIGHT_JUDGE_MODE: "ambiguous",
      BRAIN_INSIGHT_JUDGE_MAX_CALLS_PER_DAY: "0",
      BRAIN_INSIGHT_JUDGE_EXCLUDE_SCOPES: "Personal, finance,bad scope",
      BRAIN_INSIGHTS_MISSED_SEMANTIC: "false",
      BRAIN_INSIGHTS_MISSED_MIN_SIMILARITY: "0.72",
    },
    () => {
      const env = resolveTelemetryConfig({});
      assert.equal(env.autoSync, false);
      assert.equal(env.syncIntervalMs, 120_000);
      assert.equal(env.retentionDays, 45);
      assert.equal(env.judge.enabled, false);
      assert.equal(env.judge.model, "opencode-go/model-x");
      assert.equal(env.judge.mode, "ambiguous");
      assert.equal(env.judge.maxCallsPerDay, 0);
      assert.deepEqual(env.judge.excludeScopes, ["personal", "finance"]);
      assert.equal(env.missedOpportunity.semantic, false);
      assert.equal(env.missedOpportunity.minSimilarity, 0.72);
    },
  );

  const dir = mkdtempSync(join(tmpdir(), "brain-telemetry-cfg-"));
  const cfg = join(dir, "brain.json");
  try {
    writeFileSync(cfg, JSON.stringify({ databaseUrl: "postgres://example/db", other: true }, null, 2), "utf8");
    const updated = updateTelemetryConfig(
      {
        autoSync: false,
        syncIntervalMs: 300_000,
        retentionDays: 0,
        judge: { mode: "ambiguous", maxCallsPerDay: 50, excludeScopes: ["personal", "health"] },
        missedOpportunity: { semantic: false, minSimilarity: 0.66 },
      },
      cfg,
    );
    assert.equal(updated.autoSync, false);
    assert.equal(updated.syncIntervalMs, 300_000);
    assert.equal(updated.retentionDays, 0);
    assert.equal(updated.judge.mode, "ambiguous");
    assert.equal(updated.judge.maxCallsPerDay, 50);
    assert.deepEqual(updated.judge.excludeScopes, ["personal", "health"]);
    assert.equal(updated.missedOpportunity.semantic, false);
    assert.equal(updated.missedOpportunity.minSimilarity, 0.66);
    const saved = JSON.parse(readFileSync(cfg, "utf8"));
    assert.equal(saved.other, true);
    assert.equal(saved.telemetry.retentionDays, 0);
    assert.equal(saved.telemetry.judge.model, DEFAULT_TELEMETRY_CONFIG.judge.model);
    assert.equal(saved.telemetry.missedOpportunity.semantic, false);
    assert.equal(saved.telemetry.missedOpportunity.minSimilarity, 0.66);
    assert.throws(() => updateTelemetryConfig({ syncIntervalMs: 1000 }, cfg), /between/i);
    assert.throws(() => updateTelemetryConfig({ retentionDays: -1 }, cfg), /between/i);
    assert.throws(() => updateTelemetryConfig({ judge: { mode: "bogus" as never } }, cfg), /all.*ambiguous/i);
    assert.throws(() => updateTelemetryConfig({ sourceId: "bad id!" }, cfg), /sourceId/i);
    assert.throws(() => updateTelemetryConfig({ missedOpportunity: { minSimilarity: 0.1 } }, cfg), /between 0.3 and 0.95/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("judge verdict parser and effective-outcome mapping", () => {
  const verdict = parseJudgeVerdict(
    '```json\n{"usage":"used","helpfulness":1.4,"confidence":"high","reason":"Cited the retrieved decision.","evidence_refs":["abc"]}\n```',
  );
  assert.equal(verdict.usage, "used");
  assert.equal(verdict.helpfulness, 1);
  assert.equal(verdict.confidence, "high");
  assert.equal(verdict.reason, "Cited the retrieved decision.");
  assert.deepEqual(verdict.evidenceRefs, ["abc"]);

  assert.throws(() => parseJudgeVerdict("not json"), /JSON/i);
  assert.throws(() => parseJudgeVerdict('{"usage":"maybe","helpfulness":0.5}'), /usage/i);
  assert.throws(() => parseJudgeVerdict('{"usage":"used","helpfulness":"x"}'), /helpfulness/i);

  const heuristic = { outcome: "retrieved_unused", score: 0, confidence: "medium" as const };
  assert.deepEqual(applyJudgeVerdict(heuristic, { usage: "used", helpfulness: 0.85, confidence: "high", reason: "", evidenceRefs: [] }), {
    outcome: "helped",
    score: 0.85,
    confidence: "high",
  });
  assert.equal(
    applyJudgeVerdict(heuristic, { usage: "partial", helpfulness: 0.4, confidence: "medium", reason: "", evidenceRefs: [] }).outcome,
    "retrieved_unused",
  );
  assert.deepEqual(applyJudgeVerdict({ outcome: "helped", score: 0.75, confidence: "medium" }, { usage: "misled", helpfulness: 0, confidence: "high", reason: "", evidenceRefs: [] }), {
    outcome: "misled",
    score: 0,
    confidence: "high",
  });
  assert.deepEqual(applyJudgeVerdict(heuristic, { usage: "unknown", helpfulness: 0.5, confidence: "low", reason: "", evidenceRefs: [] }), heuristic);
});

test("deterministic signals: citations, overlap, follow-up tools and outcomes", () => {
  const refs: RetrievalRef[] = [
    { kind: "item", id: "11111111-1111-4111-8111-111111111111", title: "Orchid deployment strategy quarterly planning", slug: "orchid-strategy", scope: "work", sensitivity: 1 },
    { kind: "item", id: "22222222-2222-4222-8222-222222222222", title: "Postgres migration checklist", scope: "work", sensitivity: 1 },
  ];
  assert.deepEqual(detectCitations(`See 11111111-1111-4111-8111-111111111111 for details.`, refs), [
    { kind: "item", id: "11111111-1111-4111-8111-111111111111", via: "id" },
  ]);
  assert.equal(detectCitations("Short ref 22222222", refs)[0]?.via, "short_id");
  assert.equal(detectCitations("See the Orchid deployment strategy quarterly planning doc.", refs)[0]?.via, "title");
  assert.equal(detectCitations("Check orchid-strategy for details.", refs)[0]?.via, "slug");
  assert.equal(detectCitations("No reference here.", refs).length, 0);

  const overlap = detectOverlap(
    "We should use blue-green rollout with canary verification.",
    "What should we use for deployment?",
    [{ ref: refs[0], text: "Orchid deployment strategy: blue-green rollout with canary verification and rollback plan." }],
  );
  assert.equal(overlap.positive, true);
  assert.ok(overlap.terms.includes("blue-green"));
  const excluded = detectOverlap(
    "The deployment strategy matters.",
    "What about the deployment strategy?",
    [{ ref: refs[0], text: "deployment strategy only" }],
  );
  assert.equal(excluded.positive, false);

  const followups = detectFollowupTools(
    [
      { messageId: "m", name: "read", inputText: '{"path":"docs/orchid-strategy.md"}', createdAt: new Date().toISOString() },
      { messageId: "m", name: "other", inputText: "unrelated", createdAt: new Date().toISOString() },
    ],
    refs,
  );
  assert.equal(followups.length, 1);
  assert.equal(followups[0].matchedOn, "slug");
  assert.equal(followups[0].tool, "read");

  const hitEvent = { id: 1, query: "orchid", hitCount: 1, allowed: true, errorCode: null, refs: [refs[0]] };
  const tools = [{ messageId: "m", name: "read", inputText: "orchid-strategy", createdAt: new Date().toISOString() }];
  const helped = evaluateDeterministicTurn({
    events: [hitEvent],
    answerText: "See 11111111-1111-4111-8111-111111111111.",
    promptText: "What is the orchid plan?",
    refTexts: [{ ref: refs[0], text: "Orchid deployment strategy blue-green rollout." }],
    tools: [],
  });
  assert.equal(helped.outcome, "helped");
  assert.equal(helped.score, 1);
  assert.equal(helped.confidence, "high");

  const unused = evaluateDeterministicTurn({
    events: [hitEvent],
    answerText: "Something unrelated about widgets and sprockets.",
    promptText: "What is the orchid plan?",
    refTexts: [{ ref: refs[0], text: "Orchid deployment strategy blue-green rollout." }],
    tools: [],
  });
  assert.equal(unused.outcome, "retrieved_unused");
  assert.equal(unused.score, 0);

  const noHits = evaluateDeterministicTurn({
    events: [{ id: 2, query: "missing", hitCount: 0, allowed: true, errorCode: null, refs: [] }],
    answerText: "I could not find that in memory.",
    promptText: "Anything?",
    refTexts: [],
    tools: [],
  });
  assert.equal(noHits.outcome, "no_hits");
  assert.deepEqual(noHits.zeroHitQueries, ["missing"]);

  const error = evaluateDeterministicTurn({
    events: [{ id: 3, query: "secret", hitCount: 0, allowed: false, errorCode: "forbidden", refs: [] }],
    answerText: "",
    promptText: "secret",
    refTexts: [],
    tools: [],
  });
  assert.equal(error.outcome, "error");
});

test("retrieval ref extractors and judge prompt contain bounded redacted excerpts", () => {
  const hits = refsFromSearchHits([
    { ownerId: "id-1", ownerType: "item", title: "Alpha", scope: "work", snippet: "x", score: 0.9, matchedBy: ["lexical"], sensitivity: 1, verified: true },
  ]);
  assert.equal(hits[0].id, "id-1");
  assert.equal(hits[0].kind, "item");
  assert.equal(hits[0].sensitivity, 1);

  const ctx = refsFromContextBundle({
    matches: [{ id: "item-1", title: "Alpha", scopeSlug: "work", sensitivity: 2 }],
    decisions: [{ id: "item-2", title: "Beta", scopeSlug: "work", sensitivity: 1 }],
    pages: [{ id: "page-1", slug: "alpha", title: "Alpha page", scopeSlug: "work", sensitivity: 1 }],
  });
  assert.deepEqual(ctx.map((r) => `${r.kind}:${r.id}`), ["item:item-1", "item:item-2", "page:page-1"]);

  const got = refsFromGetResult({ type: "item", item: { id: "item-1", title: "Alpha", scopeSlug: "work", sensitivity: 1 } });
  assert.equal(got[0].id, "item-1");

  const prompt = buildJudgePrompt({
    question: "Question with sk-abcdefghijklmnopqrstuvwxyz123456",
    answer: "Answer cites 11111111-1111-4111-8111-111111111111",
    refs: [{ ref: { kind: "item", id: "11111111-1111-4111-8111-111111111111", title: "T" }, text: "x".repeat(2000) }],
    signals: { citedRefs: [], overlapTerms: [], followupTools: [] },
  });
  assert.ok(prompt.includes("Return only the JSON object"));
  assert.ok(!prompt.includes("sk-abcdefghijklmnopqrstuvwxyz123456"));
  assert.ok(prompt.length < 10_000);
});

test("telemetry source id and fingerprint helpers", () => {
  const source = resolveTelemetrySourceId(undefined, "C:/tmp/opencode.db");
  assert.match(source, /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);
  assert.equal(resolveTelemetrySourceId("my-host", "C:/tmp/opencode.db"), "my-host");
  assert.equal(
    resolveTelemetrySourceId("bad id!", "C:/tmp/opencode.db"),
    source,
  );
  assert.equal(opencodeDbFingerprint("C:/definitely/missing/opencode.db"), null);
});

test("formatMemoryImpact renders key score components", () => {
  const text = formatMemoryImpact({
    filters: { days: 7 },
    score: 72,
    deterministicScore: 68,
    sampleWarning: null,
    components: { activeSessions: 4, sessionsWithRetrieval: 3, adoptionRate: 0.75, retrievalEvents: 10, hitEvents: 8, retrievalSuccessRate: 0.8, turnsWithHits: 4, helpTurns: 2, helpRate: 0.5 },
    judge: { eligible: 4, judged: 3, coverage: 0.75, helpRate: 0.66, agreement: 0.66, misledCount: 0, pending: 1, error: 0 },
    missedOpportunity: { sessions: 1, rate: 0.25 },
    outcomes: { helped: 2, retrieved_unused: 2, misled: 0, no_hits: 0, error: 0, missed_opportunity: 1 },
    zeroHitQueries: [{ query: "nothing", count: 1 }],
    unusedRefs: [],
    byAgent: [],
  });
  assert.ok(text.includes("Memory Help Score: 72/100"));
  assert.ok(text.includes("judge: 3/4 judged"));
  assert.ok(text.includes("missed opportunities: 1"));
});

test("telemetry scheduler: tick runs auto sync + onTick; idle trigger debounces; disabled skips sync", async () => {
  const dir = mkdtempSync(join(tmpdir(), "brain-sched-"));
  const dummyDb = join(dir, "opencode.db");
  writeFileSync(dummyDb, "placeholder", "utf8");
  try {
    const calls: Array<{ trigger?: string; sourceId?: string }> = [];
    let ticks = 0;
    const cfg = {
      ...DEFAULT_TELEMETRY_CONFIG,
      autoSync: true,
      syncOnStartup: false,
      syncIntervalMs: 3_600_000,
      idleSyncDelayMs: 1,
      minIdleSyncGapMs: 0,
      sourceId: "sched-test",
    };
    const handle = startTelemetryScheduler({} as any, {
      config: cfg,
      opencodeDbPath: dummyDb,
      sourceId: "sched-test",
      startupDelayMs: 3_600_000,
      intervalMs: 3_600_000,
      idleDelayMs: 1,
      minGapMs: 0,
      logger: () => undefined,
      syncFn: async (_pool: any, opts: any) => {
        calls.push({ trigger: opts.trigger, sourceId: opts.sourceId });
        return {
          syncId: 1, syncedAt: new Date().toISOString(), sourceId: opts.sourceId, trigger: opts.trigger, changed: true,
          sourceDb: dummyDb, sourceBytes: 0, durationMs: 1, sessions: 1, topLevelSessions: 1, subagentSessions: 0,
          messages: 0, userMessages: 0, assistantMessages: 0, toolCalls: 0, tokensInput: 0, tokensOutput: 0,
          tokensReasoning: 0, tokensCacheRead: 0, tokensCacheWrite: 0, cost: 0,
        };
      },
      onTick: async () => { ticks += 1; },
    });
    await handle.tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].trigger, "auto");
    assert.equal(calls[0].sourceId, "sched-test");
    assert.equal(ticks, 1);
    handle.requestIdleSync();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(calls.some((c) => c.trigger === "idle"));
    await handle.stop();

    const before = calls.length;
    const disabled = startTelemetryScheduler({} as any, {
      config: { ...cfg, enabled: false },
      opencodeDbPath: dummyDb,
      startupDelayMs: 3_600_000,
      intervalMs: 3_600_000,
      logger: () => undefined,
      syncFn: async () => { calls.push({ trigger: "should-not-run" }); return {} as any; },
      onTick: async () => { ticks += 1; },
    });
    await disabled.tick();
    disabled.requestIdleSync();
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(calls.length, before);
    await disabled.stop();

    const beforeMissing = calls.length;
    const missing = startTelemetryScheduler({} as any, {
      config: cfg,
      opencodeDbPath: join(dir, "missing.db"),
      sourceId: "sched-test",
      startupDelayMs: 3_600_000,
      intervalMs: 3_600_000,
      idleDelayMs: 0,
      minGapMs: 0,
      logger: () => undefined,
      syncFn: async () => { calls.push({ trigger: "no-db" }); return {} as any; },
      onTick: async () => { ticks += 1; },
    });
    await missing.tick();
    assert.equal(calls.length, beforeMissing);
    await missing.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
