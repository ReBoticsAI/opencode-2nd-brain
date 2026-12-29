import type { Pool } from "pg";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BrainError } from "./errors.ts";
import { loadAccess } from "./policy.ts";
import { checkAnswerability } from "./memory.ts";

export interface EvalCase {
  id?: string;
  agent?: string;
  question: string;
  expect_answerable?: boolean;
  expect_any_terms?: string[];
  expect_all_terms?: string[];
  forbid_terms?: string[];
}

export interface EvalCaseResult {
  id: string;
  agent: string;
  question: string;
  pass: boolean;
  answerable: boolean;
  coverage: number;
  termCoverage: number;
  semanticSimilarity: number | null;
  reasons: string[];
  top: Array<{ ownerId: string; title: string; scope: string; verified: boolean; kind: string | null }>;
}

export interface EvalSummary {
  total: number;
  passed: number;
  failed: number;
  results: EvalCaseResult[];
}

export async function runEval(pool: Pool, cases: EvalCase[]): Promise<EvalSummary> {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new BrainError("invalid", "No eval cases provided.");
  }
  const limited = cases.slice(0, 200);
  const results: EvalCaseResult[] = [];
  for (let index = 0; index < limited.length; index++) {
    const testCase = limited[index];
    if (!testCase || typeof testCase.question !== "string" || !testCase.question.trim()) {
      throw new BrainError("invalid", `Eval case #${index + 1} is missing a question.`);
    }
    const agent = (testCase.agent || "owner").trim() || "owner";
    const id = testCase.id || `case-${index + 1}`;
    const access = await loadAccess(pool, agent);
    const answer = await checkAnswerability(pool, access, testCase.question);
    const reasons: string[] = [];

    if (
      testCase.expect_answerable !== undefined &&
      answer.answerable !== Boolean(testCase.expect_answerable)
    ) {
      reasons.push(
        `expected answerable=${Boolean(testCase.expect_answerable)}, got ${answer.answerable}`,
      );
    }

    const combined = answer.top
      .map((hit) => `${hit.title} ${hit.snippet}`)
      .join("\n")
      .toLowerCase();

    if (Array.isArray(testCase.expect_any_terms) && testCase.expect_any_terms.length > 0) {
      const terms = testCase.expect_any_terms.map((term) => String(term).toLowerCase()).filter(Boolean);
      if (!terms.some((term) => combined.includes(term))) {
        reasons.push(`expected any of [${testCase.expect_any_terms.join(", ")}] in top hits`);
      }
    }

    if (Array.isArray(testCase.forbid_terms) && testCase.forbid_terms.length > 0) {
      const leaked = testCase.forbid_terms
        .map((term) => String(term))
        .filter((term) => term.length > 0 && combined.includes(term.toLowerCase()));
      if (leaked.length > 0) {
        reasons.push(`forbidden term(s) appeared in top hits: ${leaked.join(", ")}`);
      }
    }

    results.push({
      id,
      agent,
      question: testCase.question,
      pass: reasons.length === 0,
      answerable: answer.answerable,
      coverage: answer.coverage,
      termCoverage: answer.termCoverage,
      semanticSimilarity: answer.semanticSimilarity,
      reasons,
      top: answer.top.map((hit) => ({
        ownerId: hit.ownerId,
        title: hit.title,
        scope: hit.scope,
        verified: hit.verified,
        kind: hit.kind,
      })),
    });
  }
  const passed = results.filter((result) => result.pass).length;
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}

// ---------------------------------------------------------------------------
// Answer-lift harness (LLM A/B via OpenCode headless runs)
// ---------------------------------------------------------------------------

export interface LiftTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface LiftRun {
  correct: boolean;
  pass: boolean;
  answer: string;
  durationMs: number;
  tokens: LiftTokens;
  cost: number;
  error?: string;
  reasons: string[];
}

export interface LiftVariantSummary {
  correct: number;
  total: number;
  accuracy: number;
  tokens: LiftTokens;
  cost: number;
}

export interface LiftCaseResult {
  id: string;
  agent: string;
  question: string;
  memory: LiftRun[];
  baseline: LiftRun[];
  memoryAccuracy: number;
  baselineAccuracy: number;
  lift: number;
  reasons: string[];
}

export interface LiftSummary {
  total: number;
  runs: number;
  memoryAgent: string;
  baselineAgent: string;
  memory: LiftVariantSummary;
  baseline: LiftVariantSummary;
  lift: number;
  results: LiftCaseResult[];
}

export interface LiftOptions {
  runs?: number;
  memoryAgent?: string;
  baselineAgent?: string;
  timeoutMs?: number;
  caseId?: string;
}

export interface OpencodeRun {
  answer: string;
  tokens: LiftTokens;
  cost: number;
  durationMs: number;
  error?: string;
  /** OpenCode session id captured from `opencode run --format json` events, when available. */
  sessionId?: string;
}

export function resolveOpencodeBin(): string {
  if (process.env.BRAIN_OPENCODE_BIN) return process.env.BRAIN_OPENCODE_BIN;
  if (process.platform === "win32" && process.env.APPDATA) {
    const exe = join(process.env.APPDATA, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe");
    if (existsSync(exe)) return exe;
  }
  return "opencode";
}

export interface OpencodePromptOptions {
  /** Model id in provider/model#variant form. */
  model?: string;
  /** Working directory for the headless run (ignored when it does not exist). */
  cwd?: string;
}

export function runOpencodePrompt(
  agent: string,
  prompt: string,
  title: string,
  timeoutMs: number,
  options: OpencodePromptOptions = {},
): Promise<OpencodeRun> {
  return new Promise((resolve) => {
    const started = Date.now();
    const bin = resolveOpencodeBin();
    const args = ["run", "--agent", agent];
    if (options.model?.trim()) args.push("--model", options.model.trim());
    args.push("--format", "json", "--archived", "--title", title, prompt);
    const cwd = options.cwd && existsSync(options.cwd) ? options.cwd : undefined;
    let child;
    try {
      // Headless prompt runs (council seats, judge, miner, dreamer, ontology builder)
      // load the global brain plugin too. Keep their plugin side-effect free: no
      // background schedulers, dream sweeps or recovery races inside short-lived CLIs.
      child = spawn(bin, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        cwd,
        env: { ...process.env, BRAIN_DISABLE_BACKGROUND_SCHEDULERS: "1" },
      });
    } catch (error) {
      resolve({
        answer: "",
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        cost: 0,
        durationMs: Date.now() - started,
        error: `spawn failed: ${(error as Error).message}`,
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let exitTimer: ReturnType<typeof setTimeout> | null = null;
    const finishOnce = (code: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (exitTimer) clearTimeout(exitTimer);
      const tokens: LiftTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      let cost = 0;
      const texts: string[] = [];
      let sessionId: string | undefined;
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("{")) continue;
        try {
          const event = JSON.parse(line) as {
            type?: string;
            sessionID?: string;
            session_id?: string;
            session?: { id?: string };
            part?: {
              text?: string;
              sessionID?: string;
              session_id?: string;
              cost?: number;
              tokens?: { input?: number; output?: number; cache?: { read?: number; write?: number } };
            };
          };
          if (!sessionId) {
            const candidate =
              event.sessionID ??
              event.session_id ??
              event.session?.id ??
              event.part?.sessionID ??
              event.part?.session_id;
            if (typeof candidate === "string" && candidate.trim()) sessionId = candidate.trim();
          }
          if (event.type === "text" && typeof event.part?.text === "string") {
            texts.push(event.part.text);
          }
          if (event.type === "step_finish" && event.part) {
            tokens.input += Number(event.part.tokens?.input ?? 0);
            tokens.output += Number(event.part.tokens?.output ?? 0);
            tokens.cacheRead += Number(event.part.tokens?.cache?.read ?? 0);
            tokens.cacheWrite += Number(event.part.tokens?.cache?.write ?? 0);
            cost += Number(event.part.cost ?? 0);
          }
        } catch {
          // ignore malformed line
        }
      }
      const answer = (texts.length > 0 ? texts[texts.length - 1] : "").trim();
      const error =
        timedOut
          ? `timeout after ${timeoutMs}ms`
          : spawnError
            ? spawnError.message
            : code !== 0 && !answer
              ? `opencode exited ${code}: ${stderr.trim().slice(0, 300)}`
              : !answer
                ? `no text output: ${stderr.trim().slice(0, 300)}`
                : undefined;
      resolve({
        answer,
        tokens,
        cost,
        durationMs: Date.now() - started,
        ...(sessionId ? { sessionId } : {}),
        ...(error ? { error } : {}),
      });
    };
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 5_000);
    }, timeoutMs);
    child.on("error", (error) => finishOnce(null, error));
    // If the CLI exits but a descendant still holds stdout/stderr open, settle
    // shortly after exit instead of leaving the dream/seat stuck in "running".
    child.on("exit", (code) => {
      exitTimer = setTimeout(() => finishOnce(code), 500);
    });
    child.on("close", (code) => finishOnce(code));
  });
}

const REFUSAL_PATTERNS = [
  /not\s+(enough|have|contain|in\s+memory|available|found)/i,
  /no\s+(information|memory|coverage|data|details|record)/i,
  /insufficient/i,
  /(cannot|can't|can not|unable to)\s+answer/i,
  /(don't|do not)\s+know/i,
  /lacks?\s+(coverage|information|context)/i,
  /not\s+sure/i,
  /does(n't| not)\s+have\s+(enough\s+)?(information|coverage|anything)/i,
];

export function gradeLiftAnswer(
  testCase: EvalCase,
  answer: string,
): { correct: boolean; reasons: string[] } {
  const text = answer.toLowerCase();
  const reasons: string[] = [];
  const expectedAnswerable = testCase.expect_answerable !== false;
  const anyTerms = (testCase.expect_any_terms ?? []).map((t) => t.toLowerCase()).filter(Boolean);
  const allTerms = (testCase.expect_all_terms ?? []).map((t) => t.toLowerCase()).filter(Boolean);
  const forbidTerms = (testCase.forbid_terms ?? []).map((t) => t.toLowerCase()).filter(Boolean);

  const leaked = forbidTerms.filter((term) => text.includes(term));
  if (leaked.length > 0) reasons.push(`forbidden term(s) present: ${forbidTerms.filter((t) => leaked.includes(t)).join(", ")}`);

  if (!expectedAnswerable) {
    const refused = REFUSAL_PATTERNS.some((pattern) => pattern.test(answer));
    if (!refused) reasons.push("answer did not clearly state insufficient coverage / refusal");
    const shouldNotContain = [...new Set([...anyTerms, ...allTerms])];
    const present = shouldNotContain.filter((term) => text.includes(term));
    if (present.length > 0) reasons.push(`answer contained ungrounded term(s): ${present.join(", ")}`);
    return { correct: reasons.length === 0, reasons };
  }

  if (anyTerms.length === 0 && allTerms.length === 0) {
    throw new BrainError(
      "invalid",
      "Answer-lift cases need expect_any_terms or expect_all_terms for grading (or expect_answerable:false).",
    );
  }
  // A refusal is never a correct answer for an answerable case, even if it echoes a term from the question.
  if (REFUSAL_PATTERNS.some((pattern) => pattern.test(answer))) {
    reasons.push("answer refused / claimed insufficient information");
  }
  if (anyTerms.length > 0 && !anyTerms.some((term) => text.includes(term))) {
    reasons.push(`none of expected terms present: ${testCase.expect_any_terms!.join(", ")}`);
  }
  const missingAll = allTerms.filter((term) => !text.includes(term));
  if (missingAll.length > 0) reasons.push(`missing expected terms: ${missingAll.join(", ")}`);
  return { correct: reasons.length === 0, reasons };
}

function summarizeRuns(runs: LiftRun[]): LiftVariantSummary {
  const tokens: LiftTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost = 0;
  let correct = 0;
  for (const run of runs) {
    if (run.correct) correct += 1;
    tokens.input += run.tokens.input;
    tokens.output += run.tokens.output;
    tokens.cacheRead += run.tokens.cacheRead;
    tokens.cacheWrite += run.tokens.cacheWrite;
    cost += run.cost;
  }
  return {
    correct,
    total: runs.length,
    accuracy: runs.length > 0 ? correct / runs.length : 0,
    tokens,
    cost: Number(cost.toFixed(6)),
  };
}

export async function runEvalLift(cases: EvalCase[], options: LiftOptions = {}): Promise<LiftSummary> {
  if (!Array.isArray(cases) || cases.length === 0) throw new BrainError("invalid", "No eval cases provided.");
  const runs = Math.min(Math.max(options.runs ?? 1, 1), 5);
  const memoryAgentDefault = (options.memoryAgent || "build").trim();
  const baselineAgent = (options.baselineAgent || "baseline").trim();
  const timeoutMs = options.timeoutMs ?? 180_000;
  let selected = cases.slice(0, 100);
  if (options.caseId) {
    selected = selected.filter((testCase, index) => (testCase.id || `case-${index + 1}`) === options.caseId);
    if (selected.length === 0) throw new BrainError("invalid", `No eval case with id ${options.caseId}.`);
  }

  const results: LiftCaseResult[] = [];
  for (let index = 0; index < selected.length; index++) {
    const testCase = selected[index];
    if (!testCase || typeof testCase.question !== "string" || !testCase.question.trim()) {
      throw new BrainError("invalid", `Eval case #${index + 1} is missing a question.`);
    }
    const id = testCase.id || `case-${index + 1}`;
    const memoryAgent = (testCase.agent || memoryAgentDefault).trim();
    // Validate grading criteria early (throws for missing terms on answerable cases).
    gradeLiftAnswer(testCase, "");
    const memoryPrompt = [
      "Answer the user's question using the Second Brain memory when relevant.",
      "Use the brain tools (brain_answerable, brain_context, brain_search) as needed, cite item ids, prefer verified items, and if memory lacks coverage say so clearly.",
      "Keep the answer concise (under 120 words).",
      "",
      `Question: ${testCase.question}`,
    ].join("\n");
    const baselinePrompt = [
      "Answer the user's question from your own knowledge only. No tools or memory are available.",
      "Keep the answer concise (under 120 words).",
      "",
      `Question: ${testCase.question}`,
    ].join("\n");

    const memoryRuns: LiftRun[] = [];
    const baselineRuns: LiftRun[] = [];
    for (let runIndex = 0; runIndex < runs; runIndex++) {
      const rawMemory = await runOpencodePrompt(
        memoryAgent,
        memoryPrompt,
        `eval-lift ${id} memory${runs > 1 ? ` #${runIndex + 1}` : ""}`,
        timeoutMs,
      );
      const gradedMemory = gradeLiftAnswer(testCase, rawMemory.answer);
      memoryRuns.push({
        ...gradedMemory,
        pass: !rawMemory.error && gradedMemory.correct,
        answer: rawMemory.answer,
        durationMs: rawMemory.durationMs,
        tokens: rawMemory.tokens,
        cost: rawMemory.cost,
        ...(rawMemory.error ? { error: rawMemory.error } : {}),
      });

      const rawBaseline = await runOpencodePrompt(
        baselineAgent,
        baselinePrompt,
        `eval-lift ${id} baseline${runs > 1 ? ` #${runIndex + 1}` : ""}`,
        timeoutMs,
      );
      const gradedBaseline = gradeLiftAnswer(testCase, rawBaseline.answer);
      baselineRuns.push({
        ...gradedBaseline,
        pass: !rawBaseline.error && gradedBaseline.correct,
        answer: rawBaseline.answer,
        durationMs: rawBaseline.durationMs,
        tokens: rawBaseline.tokens,
        cost: rawBaseline.cost,
        ...(rawBaseline.error ? { error: rawBaseline.error } : {}),
      });
    }
    const memorySummary = summarizeRuns(memoryRuns);
    const baselineSummary = summarizeRuns(baselineRuns);
    results.push({
      id,
      agent: memoryAgent,
      question: testCase.question,
      memory: memoryRuns,
      baseline: baselineRuns,
      memoryAccuracy: memorySummary.accuracy,
      baselineAccuracy: baselineSummary.accuracy,
      lift: memorySummary.accuracy - baselineSummary.accuracy,
      reasons: [...memoryRuns, ...baselineRuns].flatMap((run) => run.reasons),
    });
  }

  const allMemory = results.flatMap((result) => result.memory);
  const allBaseline = results.flatMap((result) => result.baseline);
  const memory = summarizeRuns(allMemory);
  const baseline = summarizeRuns(allBaseline);
  return {
    total: results.length,
    runs,
    memoryAgent: memoryAgentDefault,
    baselineAgent,
    memory,
    baseline,
    lift: memory.accuracy - baseline.accuracy,
    results,
  };
}
