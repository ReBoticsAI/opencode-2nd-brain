// Cross-platform installer and OpenCode wiring for Second Brain.
// Manages a stable app directory, Docker Compose Postgres stack, brain.json,
// OpenCode plugin/skills paths, agent templates and global AGENTS.md block.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer as createNetServer } from "node:net";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { seedDefaults } from "./seed.ts";
import { checkEmbeddingHealth } from "./embed.ts";
import { loadConfig, DEFAULT_COUNCIL_CONFIG, DEFAULT_DECISIONS_CONFIG, DEFAULT_DREAMS_CONFIG, DEFAULT_EMBEDDINGS_CONFIG, DEFAULT_TELEMETRY_CONFIG } from "./config.ts";
import { describeOpenCodeGoCredential } from "./model-providers.ts";
import { testDecisionProvider } from "./decisions.ts";
import { restoreBackup } from "./backup.ts";
import {
  readEnvFile,
  readJsonFile,
  resolveAppPaths,
  writeFileAtomic,
  writeJsonAtomic,
  postgresUrlFromEnv,
} from "./app-paths.ts";

export const AGENTS_BLOCK_START = "<!-- second-brain:global:v1 -->";
export const AGENTS_BLOCK_END = "<!-- /second-brain:global:v1 -->";

export interface SetupExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export type SetupExec = (
  command: string,
  args: string[],
  options?: { cwd?: string; input?: string | Buffer; timeoutMs?: number },
) => SetupExecResult;

export const defaultSetupExec: SetupExec = (command, args, options = {}) => {
  const res = spawnSync(command, args, {
    cwd: options.cwd,
    input: options.input,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: res.status,
    stdout: String(res.stdout ?? ""),
    stderr: String(res.stderr ?? ""),
    ...(res.error ? { error: res.error } : {}),
  };
};

export type SetupPrompt = (question: string, defaultValue?: string) => Promise<string>;

export interface SetupOptions {
  dryRun?: boolean;
  yes?: boolean;
  nonInteractive?: boolean;
  force?: boolean;
  upgrade?: boolean;
  gui?: "auto" | "on" | "off";
  opencodeDir?: string;
  dataDir?: string;
  configPath?: string;
  packageRoot?: string;
  projectName?: string;
  pgPort?: number;
  skipDeps?: boolean;
  skipDocker?: boolean;
  verifyModels?: boolean;
  restore?: string;
  restoreForce?: boolean;
  env?: NodeJS.ProcessEnv;
  exec?: SetupExec;
  prompt?: SetupPrompt;
  log?: (message: string) => void;
  // Non-interactive selections / overrides.
  councilModel?: string;
  dreamsModel?: string;
  ontologyModel?: string;
  embeddingProvider?: "opencode-go" | "custom" | "local";
  embeddingModel?: string;
  embeddingUrl?: string;
  embeddingApiKeyEnv?: string;
  embeddingApiKey?: string;
  decisionsProvider?: "opencode-go" | "local";
  decisionsModel?: string;
  triage?: boolean;
}

export interface SetupResult {
  dryRun: boolean;
  paths: ReturnType<typeof resolveAppPaths>;
  backupDir: string;
  appInstalled: boolean;
  guiEnabled: boolean;
  councilModel: string;
  dreamsModel: string;
  ontologyModel: string;
  embeddingsProvider: string;
  embeddingsModel: string;
  triageEnabled: boolean;
  actions: string[];
  warnings: string[];
  databaseUrlMasked: string;
  manifestPath: string;
}

interface ExistingBrainConfig {
  databaseUrl?: string;
  embeddings?: Record<string, unknown>;
  decisions?: Record<string, unknown>;
  council?: Record<string, any>;
  dreams?: Record<string, any>;
  ontology?: Record<string, any>;
  [key: string]: unknown;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function randomPassword(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

function packageRootDefault(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function pathIsInside(child: string, parent: string): boolean {
  const c = resolve(child).toLowerCase();
  const p = resolve(parent).toLowerCase();
  return c === p || c.startsWith(p + "\\") || c.startsWith(p + "/");
}

function copyPackageFiles(packageRoot: string, appDir: string, log: (m: string) => void, dryRun: boolean): void {
  const entries = ["package.json", "package-lock.json", "dist", "gui", "bin", "deploy", "skills", "docs", "README.md", "LICENSE"];
  if (!dryRun && !existsSync(join(packageRoot, "dist", "index.js"))) {
    throw new Error(`Package runtime not found at ${join(packageRoot, "dist")}. This is a source checkout: run "npm run build" (or install from the published npm package) and retry.`);
  }
  if (dryRun) {
    log(`[dry-run] copy package files from ${packageRoot} to ${appDir}`);
    return;
  }
  mkdirSync(appDir, { recursive: true });
  for (const entry of entries) {
    const src = join(packageRoot, entry);
    if (!existsSync(src)) continue;
    const dest = join(appDir, entry);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true, force: true });
  }
}

function composeContext(dataDir: string, projectName: string): { composeFile: string; envFile: string; dataDir: string; projectName: string } {
  return {
    dataDir,
    composeFile: join(dataDir, "docker-compose.yml"),
    envFile: join(dataDir, ".env"),
    projectName,
  };
}

function composeExec(
  ctx: { composeFile: string; envFile: string; projectName: string },
  args: string[],
  exec: SetupExec,
  options: { input?: string | Buffer; timeoutMs?: number } = {},
): SetupExecResult {
  return exec(
    "docker",
    ["compose", "-f", ctx.composeFile, "--project-name", ctx.projectName, "--env-file", ctx.envFile, ...args],
    options,
  );
}

function backupExistingFile(src: string, backupDir: string, label?: string): void {
  if (!existsSync(src)) return;
  const dest = join(backupDir, label || src.replace(/[:\\/]+/g, "_"));
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

export function mergeOpencodeConfig(
  existing: Record<string, unknown>,
  input: { pluginPaths: string[]; skillsPath: string },
): { config: Record<string, unknown>; changed: boolean } {
  const next: Record<string, unknown> = { ...(existing || {}) };
  const pluginsRaw = Array.isArray(next.plugins) ? next.plugins.map(String) : [];
  const plugins = [...pluginsRaw];
  let changed = false;
  for (const plugin of input.pluginPaths) {
    if (plugin && !plugins.includes(plugin)) {
      plugins.push(plugin);
      changed = true;
    }
  }
  if (plugins.length > 0) next.plugins = plugins;
  const skillsRaw = Array.isArray(next.skills)
    ? next.skills.map(String)
    : typeof next.skills === "string" && next.skills.trim()
      ? [next.skills.trim()]
      : [];
  const skills = [...skillsRaw];
  if (input.skillsPath && !skills.includes(input.skillsPath)) {
    skills.push(input.skillsPath);
    changed = true;
  }
  if (skills.length > 0) next.skills = skills;
  return { config: next, changed };
}

export function removeFromOpencodeConfig(
  existing: Record<string, unknown>,
  pathsToRemove: string[],
): { config: Record<string, unknown>; changed: boolean } {
  const next: Record<string, unknown> = { ...(existing || {}) };
  const remove = new Set(pathsToRemove.filter(Boolean));
  let changed = false;
  for (const key of ["plugins", "skills"] as const) {
    const raw = Array.isArray(next[key]) ? (next[key] as unknown[]).map(String) : [];
    const filtered = raw.filter((item) => !remove.has(item));
    if (filtered.length !== raw.length) {
      changed = true;
      if (filtered.length > 0) next[key] = filtered;
      else delete next[key];
    }
  }
  return { config: next, changed };
}

export function mergeAgentsMd(existing: string, template: string, eol = "\n"): string {
  const block = `${AGENTS_BLOCK_START}${eol}${template.trim().replace(/\r\n/g, "\n").split("\n").join(eol)}${eol}${AGENTS_BLOCK_END}`;
  const normalized = existing.replace(/\r\n/g, "\n");
  const start = normalized.indexOf(AGENTS_BLOCK_START);
  const end = normalized.indexOf(AGENTS_BLOCK_END);
  let out: string;
  if (start >= 0 && end > start) {
    const before = normalized.slice(0, start);
    const after = normalized.slice(end + AGENTS_BLOCK_END.length);
    out = `${before}${block.replace(/\n/g, eol)}${after}`;
  } else if (normalized.trim()) {
    out = `${existing.replace(/\s+$/, "")}${eol}${eol}${block}`;
  } else {
    out = block;
  }
  return out.replace(/\r\n/g, eol);
}

export function removeAgentsBlock(existing: string): string {
  const start = existing.indexOf(AGENTS_BLOCK_START);
  const end = existing.indexOf(AGENTS_BLOCK_END);
  if (start < 0 || end < start) return existing;
  const before = existing.slice(0, start).replace(/\s+$/, "");
  const after = existing.slice(end + AGENTS_BLOCK_END.length).replace(/^\s+/, "");
  return [before, after].filter(Boolean).join("\n\n") + (before || after ? "\n" : "");
}

async function ask(prompt: SetupPrompt | undefined, question: string, defaultValue = ""): Promise<string> {
  if (!prompt) return defaultValue;
  const answer = (await prompt(question, defaultValue)).trim();
  return answer || defaultValue;
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createNetServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    try {
      server.listen(port, "127.0.0.1");
    } catch {
      resolve(false);
    }
  });
}

async function findFreePort(start: number, attempts = 50): Promise<number> {
  for (let port = start; port < start + attempts; port++) {
    if (await portIsFree(port)) return port;
  }
  return start;
}

function hasCommand(command: string, exec: SetupExec, platform = process.platform): boolean {
  const res = exec(platform === "win32" ? "where" : "which", [command]);
  return res.status === 0;
}

export function parseModelList(output: string): string[] {
  const out: string[] = [];
  for (const line of String(output || "").split(/\r?\n/)) {
    const cleaned = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
    const match = cleaned.match(/(?:^|\s)([A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:#/-]*)/);
    if (!match) continue;
    const model = match[1].replace(/[.,;:]+$/, "");
    if (!out.includes(model)) out.push(model);
  }
  return out;
}

function listAvailableModels(exec: SetupExec): string[] {
  const res = exec("opencode", ["models"], { timeoutMs: 20_000 });
  if (res.status !== 0) return [];
  return parseModelList(res.stdout);
}

function pickDefault(candidates: string[], fallback: string): string {
  return candidates[0] || fallback;
}

function validateModelName(value: string, label: string): string {
  const trimmed = String(value || "").trim();
  if (!trimmed || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:#[A-Za-z0-9._-]+)?$/.test(trimmed)) {
    throw new Error(`${label} must be a provider/model id (optionally #variant), for example opencode-go/deepseek-v4.1-flash#max.`);
  }
  return trimmed;
}

function validateHttpUrl(value: string, label: string): string {
  const trimmed = String(value || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch {
    throw new Error(`${label} must be an http(s) URL.`);
  }
  return trimmed;
}

function maskDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return url.replace(/:\/\/([^:]+):([^@]+)@/, "://$1:***@");
  }
}

function writeEnvFile(path: string, values: Record<string, string>, dryRun: boolean, log: (m: string) => void): void {
  const body = Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n";
  if (dryRun) {
    log(`[dry-run] write ${path} (POSTGRES_USER/DB/PORT, generated password)`);
    return;
  }
  writeFileAtomic(path, body, 0o600);
}

function buildBrainConfig(options: {
  existing: ExistingBrainConfig;
  databaseUrl: string;
  councilModel: string;
  dreamsModel: string;
  ontologyModel: string;
  embeddings: Record<string, unknown>;
  triageEnabled: boolean;
}): Record<string, unknown> {
  const { existing } = options;
  const existingCouncil = existing.council && typeof existing.council === "object" ? existing.council : {};
  const seats = {
    ...DEFAULT_COUNCIL_CONFIG.seats,
    ...(existingCouncil.seats && typeof existingCouncil.seats === "object" ? existingCouncil.seats : {}),
    evidenceAuditor: options.councilModel,
    skepticArchivist: options.councilModel,
    domainData: options.councilModel,
    privacyScope: options.councilModel,
    chairman: options.councilModel,
  };
  const council = {
    ...DEFAULT_COUNCIL_CONFIG,
    ...existingCouncil,
    enabled: true,
    mode: "auto",
    seats,
    triageEnabled: options.triageEnabled,
    auto: { ...DEFAULT_COUNCIL_CONFIG.auto, ...(existingCouncil.auto || {}) },
    curation: { ...DEFAULT_COUNCIL_CONFIG.curation, ...(existingCouncil.curation || {}) },
    revision: { ...DEFAULT_COUNCIL_CONFIG.revision, ...(existingCouncil.revision || {}) },
    ownerPolish: { ...DEFAULT_COUNCIL_CONFIG.ownerPolish, ...(existingCouncil.ownerPolish || {}) },
    ownerRouting: { ...DEFAULT_COUNCIL_CONFIG.ownerRouting, ...(existingCouncil.ownerRouting || {}) },
    resilience: { ...DEFAULT_COUNCIL_CONFIG.resilience, ...(existingCouncil.resilience || {}) },
    reconsideration: { ...DEFAULT_COUNCIL_CONFIG.reconsideration, ...(existingCouncil.reconsideration || {}) },
  };
  const existingDreams = existing.dreams && typeof existing.dreams === "object" ? existing.dreams : {};
  const dreams = { ...DEFAULT_DREAMS_CONFIG, ...existingDreams, enabled: true, model: options.dreamsModel };
  const existingOntology = existing.ontology && typeof existing.ontology === "object" ? existing.ontology : {};
  const ontology = {
    scheduledEnabled: true,
    scheduleIntervalHours: 24,
    scheduleOnSchemaChange: true,
    ...existingOntology,
    compileModel: options.ontologyModel,
  };
  const existingDecisions = existing.decisions && typeof existing.decisions === "object" ? existing.decisions : {};
  const decisions = { ...DEFAULT_DECISIONS_CONFIG, ...existingDecisions };
  const existingTelemetry: Record<string, any> = existing.telemetry && typeof existing.telemetry === "object" ? (existing.telemetry as Record<string, any>) : {};
  const existingJudge: Record<string, any> = existingTelemetry.judge && typeof existingTelemetry.judge === "object" ? existingTelemetry.judge : {};
  const existingMissed: Record<string, any> = existingTelemetry.missedOpportunity && typeof existingTelemetry.missedOpportunity === "object" ? existingTelemetry.missedOpportunity : {};
  const telemetry = {
    ...DEFAULT_TELEMETRY_CONFIG,
    ...existingTelemetry,
    judge: { ...DEFAULT_TELEMETRY_CONFIG.judge, ...existingJudge },
    missedOpportunity: { ...DEFAULT_TELEMETRY_CONFIG.missedOpportunity, ...existingMissed },
  };
  const emb = { ...DEFAULT_EMBEDDINGS_CONFIG, ...options.embeddings };
  return {
    ...existing,
    databaseUrl: options.databaseUrl,
    embeddings: {
      provider: emb.provider,
      dim: 1024,
      localUrl: emb.localUrl,
      localModel: emb.localModel,
      goUrl: emb.goUrl,
      goModel: emb.goModel,
      customUrl: emb.customUrl,
      customModel: emb.customModel,
      customApiKeyEnv: emb.customApiKeyEnv,
      ...(emb.customApiKey ? { customApiKey: emb.customApiKey } : {}),
      ...(emb.customHeaders && Object.keys(emb.customHeaders).length ? { customHeaders: emb.customHeaders } : {}),
    },
    decisions,
    council,
    dreams,
    ontology,
    telemetry,
  };
}

export async function setupBrain(options: SetupOptions = {}): Promise<SetupResult> {
  const env = options.env ?? process.env;
  const exec = options.exec ?? defaultSetupExec;
  const log = options.log ?? ((m: string) => console.log(m));
  const dryRun = options.dryRun === true;
  const packageRoot = resolve(options.packageRoot || packageRootDefault());
  const paths = resolveAppPaths({
    opencodeDir: options.opencodeDir,
    dataDir: options.dataDir,
    configPath: options.configPath,
    env,
  });
  const projectName = options.projectName || env.SECOND_BRAIN_COMPOSE_PROJECT || "second-brain";
  const backupDir = join(paths.dataDir, "backups", `setup-${timestamp()}`);
  const actions: string[] = [];
  const warnings: string[] = [];
  const action = (message: string) => {
    actions.push(message);
    log(dryRun ? `[dry-run] ${message}` : message);
  };

  const manifestPath = join(paths.dataDir, "setup-manifest.json");
  const existingManifest = readJsonFile<Record<string, unknown>>(manifestPath);
  let existingConfig = readJsonFile<ExistingBrainConfig>(paths.configPath) || {};
  if (existsSync(paths.configPath) && !existingManifest && !options.force && !dryRun) {
    throw new Error(
      `Existing unmanaged Second Brain config found at ${paths.configPath}. Re-run with --force to back it up and take ownership.`,
    );
  }
  if (existsSync(paths.configPath) && !existingManifest && !options.force && dryRun) {
    warnings.push(`Existing unmanaged config at ${paths.configPath}; a real run needs --force to back it up and take ownership.`);
  }
  if (existsSync(paths.configPath) && !dryRun) backupExistingFile(paths.configPath, backupDir, "brain.json");

  // Off-machine recovery: when no local brain.json exists yet, seed settings
  // (models, council policy, custom embeddings) from the backup bundle while
  // always using the freshly generated database URL.
  if (options.restore && Object.keys(existingConfig).length === 0) {
    const bundled = readJsonFile<ExistingBrainConfig>(join(resolve(options.restore), "config", "brain.json"));
    if (bundled) {
      existingConfig = { ...bundled };
      delete existingConfig.databaseUrl;
      action("seed settings from backup config/brain.json (database URL regenerated)");
    }
  }

  const opencodeJsonPath = join(paths.opencodeDir, "opencode.json");
  const existingOpencodeEarly = readJsonFile<Record<string, unknown>>(opencodeJsonPath) || {};
  const existingPlugins = Array.isArray(existingOpencodeEarly.plugins)
    ? existingOpencodeEarly.plugins.map(String)
    : [];
  const guiPluginPath = join(paths.appDir, "gui");
  const guiAlreadyConfigured =
    existingManifest?.guiEnabled === true ||
    existingPlugins.some((plugin) => resolve(plugin).toLowerCase() === resolve(guiPluginPath).toLowerCase());
  const guiSetting = options.gui || "auto";
  const guiEnabled =
    guiSetting === "on" ||
    (guiSetting === "auto" &&
      (guiAlreadyConfigured || hasCommand("opencode-desktop", exec, process.platform)));
  const goCredential = describeOpenCodeGoCredential();
  const availableModels = dryRun || options.upgrade ? [] : listAvailableModels(exec);
  const existingSeat = existingConfig.council?.seats?.chairman;
  const defaultCouncilModel = goCredential.available
    ? existingSeat || "opencode-go/deepseek-v4.1-flash#max"
    : existingSeat || pickDefault(availableModels, "opencode-go/deepseek-v4.1-flash#max");
  const interactive = !options.nonInteractive && !options.yes && !options.upgrade && Boolean(options.prompt);
  const modelListHint = availableModels.length
    ? `\n  Available: ${availableModels.slice(0, 12).join(", ")}${availableModels.length > 12 ? `, ... (${availableModels.length} total)` : ""}`
    : "";
  let councilModel = options.councilModel || defaultCouncilModel;
  if (interactive && !options.councilModel) {
    councilModel = await ask(options.prompt, `OpenCode model for Council reviewers/Chairman${modelListHint}`, defaultCouncilModel);
  }
  councilModel = validateModelName(councilModel, "Council model");
  const defaultDreams = existingConfig.dreams?.model || (goCredential.available ? "opencode-go/deepseek-v4.1-flash#low" : councilModel);
  let dreamsModel = options.dreamsModel || defaultDreams;
  if (interactive && !options.dreamsModel) {
    dreamsModel = await ask(options.prompt, `OpenCode model for Dreams${modelListHint}`, defaultDreams);
  }
  dreamsModel = validateModelName(dreamsModel, "Dreams model");
  const defaultOntology = existingConfig.ontology?.compileModel || councilModel;
  let ontologyModel = options.ontologyModel || defaultOntology;
  if (interactive && !options.ontologyModel) {
    ontologyModel = await ask(options.prompt, `OpenCode model for ontology compile${modelListHint}`, defaultOntology);
  }
  ontologyModel = validateModelName(ontologyModel, "Ontology model");

  // Embeddings provider selection (OpenCode Go default when available, generic custom otherwise).
  const existingEmb = existingConfig.embeddings || {};
  let embeddingProvider: "opencode-go" | "custom" | "local" =
    options.embeddingProvider ||
    (existingEmb.provider === "custom" || existingEmb.provider === "local" || existingEmb.provider === "opencode-go"
      ? (existingEmb.provider as "opencode-go" | "custom" | "local")
      : goCredential.available
        ? "opencode-go"
        : "custom");
  if (interactive && !options.embeddingProvider) {
    const chosen = await ask(options.prompt, "Embeddings provider (opencode-go or custom)", embeddingProvider);
    embeddingProvider = chosen === "custom" ? "custom" : chosen === "local" ? "local" : "opencode-go";
  }
  let embeddings: Record<string, unknown> = { ...DEFAULT_EMBEDDINGS_CONFIG, ...existingEmb, provider: embeddingProvider, dim: 1024 };
  let embeddingModel = "";
  if (embeddingProvider === "custom") {
    let customUrl = options.embeddingUrl || String(existingEmb.customUrl || "");
    let customModel = options.embeddingModel || String(existingEmb.customModel || "");
    if (interactive && !customUrl) customUrl = await ask(options.prompt, "Custom embeddings endpoint URL (OpenAI-compatible /embeddings)", customUrl);
    if (interactive && !customModel) customModel = await ask(options.prompt, "Custom embeddings model", customModel);
    if (!customUrl || !customModel) {
      throw new Error("Custom embeddings require --embedding-url and --embedding-model (or interactive answers).");
    }
    const apiKeyEnv =
      options.embeddingApiKeyEnv ||
      String(existingEmb.customApiKeyEnv || "BRAIN_EMBEDDINGS_API_KEY");
    let apiKey = options.embeddingApiKey;
    if (interactive && !apiKey) {
      const entered = await ask(options.prompt, `Custom embeddings API key (stored in 0600 brain.json; blank to use env ${apiKeyEnv})`, "");
      if (entered) apiKey = entered;
    }
    embeddings = {
      ...embeddings,
      provider: "custom",
      customUrl: customUrl ? validateHttpUrl(customUrl, "Embeddings URL") : "",
      customModel,
      customApiKeyEnv: apiKeyEnv,
      ...(apiKey ? { customApiKey: apiKey } : {}),
    };
    embeddingModel = customModel;
  } else if (embeddingProvider === "local") {
    const localModel = options.embeddingModel || String(existingEmb.localModel || DEFAULT_EMBEDDINGS_CONFIG.localModel);
    embeddings = { ...embeddings, provider: "local", localModel };
    embeddingModel = localModel;
  } else {
    const goModel = options.embeddingModel || String(existingEmb.goModel || DEFAULT_EMBEDDINGS_CONFIG.goModel) || "qwen3-embedding-8b";
    embeddings = { ...embeddings, provider: "opencode-go", goModel };
    embeddingModel = goModel;
  }
  if (embeddingProvider === "custom" && embeddings.customUrl) validateHttpUrl(String(embeddings.customUrl), "Embeddings URL");

  const triageDefault =
    options.triage !== undefined
      ? options.triage
      : existingConfig.council?.triageEnabled !== undefined
        ? existingConfig.council.triageEnabled !== false && goCredential.available
        : goCredential.available;
  let triageEnabled = triageDefault;
  if (interactive && options.triage === undefined && goCredential.available) {
    const ans = await ask(options.prompt, "Enable System 1 triage with OpenCode Go Jev? (yes/no)", "yes");
    triageEnabled = !/^n/i.test(ans);
  }
  const decisions = {
    ...DEFAULT_DECISIONS_CONFIG,
    ...(existingConfig.decisions || {}),
    ...(options.decisionsProvider ? { provider: options.decisionsProvider } : {}),
    ...(options.decisionsModel ? { model: options.decisionsModel, goModel: options.decisionsModel } : {}),
  };
  if (options.decisionsProvider && options.decisionsProvider !== "opencode-go") triageEnabled = false;

  if (dryRun) {
    action(`install app files to ${paths.appDir} (package root ${packageRoot})`);
  } else {
    if (!existsSync(paths.dataDir)) mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(paths.dataDir, { recursive: true });
    if (resolve(packageRoot) !== resolve(paths.appDir)) {
      copyPackageFiles(packageRoot, paths.appDir, log, false);
    }
    copyFileSync(join(packageRoot, "deploy", "docker-compose.yml"), join(paths.dataDir, "docker-compose.yml"));
    const pgImageSrc = join(packageRoot, "deploy", "pg-image");
    const pgImageDest = join(paths.dataDir, "pg-image");
    if (existsSync(pgImageSrc)) cpSync(pgImageSrc, pgImageDest, { recursive: true, force: true });
    const scriptSrc = join(packageRoot, "deploy", "scripts");
    if (existsSync(scriptSrc)) cpSync(scriptSrc, join(paths.dataDir, "scripts"), { recursive: true, force: true });
    mkdirSync(join(paths.dataDir, "backups"), { recursive: true, mode: 0o700 });
    actions.push(`installed app files in ${paths.appDir}`);
  }

  // Install production dependencies in the managed app dir when needed.
  if (!dryRun && resolve(packageRoot) !== resolve(paths.appDir) && !options.skipDeps) {
    const hasModules = existsSync(join(paths.appDir, "node_modules", "pg"));
    if (!hasModules) {
      action("install production npm dependencies in managed app directory");
      const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
      const install = exec(npmCommand, ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: paths.appDir, timeoutMs: 5 * 60_000 });
      if (install.status !== 0) {
        throw new Error(`npm install failed in ${paths.appDir}: ${install.stderr || install.stdout || install.error?.message}`);
      }
    }
  }

  // Database env file (preserve existing credentials/volume unless initial setup).
  const existingEnv = readEnvFile(paths.envFile);
  const pgUser = existingEnv.POSTGRES_USER || "brain";
  const pgDb = existingEnv.POSTGRES_DB || "brain";
  const pgPassword = existingEnv.POSTGRES_PASSWORD || randomPassword();
  let pgPort = String(options.pgPort ?? existingEnv.SECOND_BRAIN_PG_PORT ?? "5546");
  if (!dryRun && options.pgPort === undefined && !existingEnv.SECOND_BRAIN_PG_PORT && !existsSync(paths.envFile)) {
    const wantedPort = Number(pgPort);
    if (Number.isFinite(wantedPort) && wantedPort > 0 && !(await portIsFree(wantedPort))) {
      const freePort = await findFreePort(wantedPort + 1);
      if (freePort !== wantedPort) {
        warnings.push(`Port ${wantedPort} is already in use; using ${freePort} for PostgreSQL.`);
        pgPort = String(freePort);
      }
    }
  }
  const envValues: Record<string, string> = {
    ...existingEnv,
    POSTGRES_USER: pgUser,
    POSTGRES_DB: pgDb,
    POSTGRES_PASSWORD: pgPassword,
    SECOND_BRAIN_PG_PORT: pgPort,
    SECOND_BRAIN_COMPOSE_PROJECT: projectName,
  };
  if (!existsSync(paths.envFile)) {
    writeEnvFile(paths.envFile, envValues, dryRun, log);
    action(`generated database credentials at ${paths.envFile}`);
  } else if (options.pgPort !== undefined && existingEnv.SECOND_BRAIN_PG_PORT !== pgPort) {
    writeEnvFile(paths.envFile, envValues, dryRun, log);
    action(`updated database port in ${paths.envFile}`);
  }
  const databaseUrl = postgresUrlFromEnv(envValues, pgPort);
  const ctx = composeContext(paths.dataDir, projectName);

  if (!dryRun) {
    const dockerCheck = exec("docker", ["compose", "version"], { timeoutMs: 20_000 });
    if (dockerCheck.status !== 0) {
      throw new Error("Docker Compose is required. Install Docker Desktop (Windows/macOS) or Docker Engine + Compose plugin (Linux) and retry.");
    }
    if (!options.skipDocker) {
      action(`start database stack (project ${projectName}, port ${pgPort})`);
      const up = composeExec(ctx, ["up", "-d", "--build"], exec, { timeoutMs: 15 * 60_000 });
      if (up.status !== 0) {
        throw new Error(`docker compose up failed: ${up.stderr || up.stdout || up.error?.message}`);
      }
      let healthy = false;
      for (let i = 0; i < 60; i++) {
        const ping = composeExec(ctx, ["exec", "-T", "brain-pg", "pg_isready", "-U", pgUser, "-d", pgDb], exec);
        if (ping.status === 0) {
          healthy = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!healthy) throw new Error("Database container did not become ready. Check `docker compose logs brain-pg`.");
    }
  } else {
    action(`start Docker Compose stack (${paths.dataDir}/docker-compose.yml, project ${projectName}, port ${pgPort})`);
  }

  let brainJson: Record<string, unknown>;
  if (options.restore) {
    if (!dryRun) {
      action(`restore database backup from ${options.restore}`);
      const restored = await restoreBackup(options.restore, {
        dataDir: paths.dataDir,
        projectName,
        force: options.restoreForce === true || options.force === true,
        appRoot: paths.appDir,
        env,
      });
      actions.push(`restored backup (schema ${restored.schemaVersion})`);
    } else {
      action(`restore database backup from ${options.restore}`);
    }
    brainJson = buildBrainConfig({
      existing: existingConfig,
      databaseUrl,
      councilModel,
      dreamsModel,
      ontologyModel,
      embeddings,
      triageEnabled,
    });
  } else {
    if (!dryRun) {
      action("run database migrations and seed defaults");
      const pool = new Pool({ connectionString: databaseUrl });
      try {
        await migrate(pool);
        await seedDefaults(pool);
      } finally {
        await pool.end().catch(() => undefined);
      }
    } else {
      action("run migrations and seed default scopes/grants");
    }
    brainJson = buildBrainConfig({
      existing: existingConfig,
      databaseUrl,
      councilModel,
      dreamsModel,
      ontologyModel,
      embeddings,
      triageEnabled,
    });
  }
  if (options.decisionsProvider || options.decisionsModel) {
    const b = brainJson as Record<string, any>;
    b.decisions = { ...(b.decisions || {}), ...decisions };
  }
  if (!dryRun) {
    if (existsSync(paths.configPath)) backupExistingFile(paths.configPath, backupDir, "brain.before-setup.json");
    writeJsonAtomic(paths.configPath, brainJson, 0o600);
    actions.push(`wrote ${paths.configPath}`);
  } else {
    action(`write ${paths.configPath}`);
  }

  // OpenCode wiring.
  const agentsMdPath = join(paths.opencodeDir, "AGENTS.md");
  const agentsDir = join(paths.opencodeDir, "agents");
  const pluginPaths = [paths.appDir, ...(guiEnabled ? [guiPluginPath] : [])];
  const installedAgents: string[] = [];
  const templatePath = join(paths.appDir, "deploy", "AGENTS.global.md");
  const fallbackTemplatePath = join(packageRoot, "deploy", "AGENTS.global.md");
  const agentsTemplate = existsSync(templatePath) ? readFileSync(templatePath, "utf8") : existsSync(fallbackTemplatePath) ? readFileSync(fallbackTemplatePath, "utf8") : "";
  if (!dryRun) {
    const existingOpencode = readJsonFile<Record<string, unknown>>(opencodeJsonPath) || {};
    if (existsSync(opencodeJsonPath)) backupExistingFile(opencodeJsonPath, backupDir, "opencode.json");
    const merged = mergeOpencodeConfig(existingOpencode, { pluginPaths, skillsPath: join(paths.appDir, "skills") });
    let nextOpencode = merged.config;
    let opencodeChanged = merged.changed;
    if (guiSetting === "off" || !guiEnabled) {
      const removed = removeFromOpencodeConfig(nextOpencode, [guiPluginPath]);
      nextOpencode = removed.config;
      opencodeChanged = opencodeChanged || removed.changed;
    }
    writeJsonAtomic(opencodeJsonPath, nextOpencode, 0o600);
    actions.push(`updated ${opencodeJsonPath} (plugins + skills path${opencodeChanged ? "" : ", unchanged"})`);
    const existingAgents = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, "utf8") : "";
    if (existingAgents) backupExistingFile(agentsMdPath, backupDir, "AGENTS.md");
    const eol = existingAgents.includes("\r\n") ? "\r\n" : "\n";
    writeFileAtomic(agentsMdPath, mergeAgentsMd(existingAgents, agentsTemplate, eol), 0o600);
    actions.push(`merged Second Brain block into ${agentsMdPath}`);
    mkdirSync(agentsDir, { recursive: true });
    const templateDir = join(paths.appDir, "deploy", "opencode-agents");
    if (existsSync(templateDir)) {
      for (const name of readdirSync(templateDir)) {
        if (!/^(council-.*|dreamer|ontology-builder|memory-judge)\.md$/.test(name)) continue;
        const dest = join(agentsDir, name);
        if (existsSync(dest)) backupExistingFile(dest, backupDir, `agents_${name}`);
        copyFileSync(join(templateDir, name), dest);
        installedAgents.push(name);
      }
    }
    actions.push(`installed agent templates: ${installedAgents.join(", ") || "none"}`);
  } else {
    action(`merge ${opencodeJsonPath} with plugin paths [${pluginPaths.join(", ")}] and skills path`);
    action(`merge managed block into ${agentsMdPath}`);
    action(`copy hidden agent templates into ${agentsDir}`);
  }

  if (!dryRun) {
    writeJsonAtomic(
      manifestPath,
      {
        format: "second-brain-setup-v1",
        installedAt: new Date().toISOString(),
        appVersion: "0.2.10",
        appDir: paths.appDir,
        opencodeDir: paths.opencodeDir,
        configPath: paths.configPath,
        dataDir: paths.dataDir,
        projectName,
        guiEnabled,
        councilModel,
        dreamsModel,
        ontologyModel,
        embeddingsProvider: embeddingProvider,
        embeddingsModel: embeddingModel,
        triageEnabled,
        pluginPaths,
        skillsPath: join(paths.appDir, "skills"),
        installedAgents,
      },
      0o600,
    );
    actions.push(`wrote ${manifestPath}`);
  }

  // Best-effort provider probes (require the written config + running DB).
  if (!dryRun && options.verifyModels !== false) {
    const previousConfig = process.env.BRAIN_CONFIG;
    process.env.BRAIN_CONFIG = paths.configPath;
    const disableTriage = (reason: string) => {
      if (!triageEnabled) return;
      triageEnabled = false;
      warnings.push(`${reason}; System 1 triage disabled (council.triageEnabled=false).`);
      const saved = readJsonFile<Record<string, any>>(paths.configPath);
      if (saved) {
        saved.council = { ...(saved.council && typeof saved.council === "object" ? saved.council : {}), triageEnabled: false };
        writeJsonAtomic(paths.configPath, saved, 0o600);
      }
      const manifest = readJsonFile<Record<string, any>>(manifestPath);
      if (manifest) {
        manifest.triageEnabled = false;
        writeJsonAtomic(manifestPath, manifest, 0o600);
      }
    };
    try {
      const cfg = loadConfig();
      const health = await checkEmbeddingHealth(cfg);
      if (!health.ok) warnings.push(`Embeddings health check failed: ${health.detail}`);
      if (triageEnabled && (options.decisionsProvider ?? "opencode-go") === "opencode-go") {
        try {
          const dec = await testDecisionProvider(cfg, { timeoutMs: 15_000 });
          if (!dec.ok) disableTriage(`System 1 triage check failed: ${dec.error ?? "unknown error"}`);
        } catch (error) {
          disableTriage(`System 1 triage check failed: ${(error as Error).message}`);
        }
      }
    } catch (error) {
      warnings.push(`Model check failed: ${(error as Error).message}`);
    } finally {
      if (previousConfig === undefined) delete process.env.BRAIN_CONFIG;
      else process.env.BRAIN_CONFIG = previousConfig;
    }
  }

  return {
    dryRun,
    paths,
    backupDir,
    appInstalled: !dryRun,
    guiEnabled,
    councilModel,
    dreamsModel,
    ontologyModel,
    embeddingsProvider: embeddingProvider,
    embeddingsModel: embeddingModel,
    triageEnabled,
    actions,
    warnings,
    databaseUrlMasked: maskDatabaseUrl(databaseUrl),
    manifestPath,
  };
}

export async function uninstallBrain(options: {
  opencodeDir?: string;
  dataDir?: string;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  log?: (m: string) => void;
} = {}): Promise<{ removedPlugins: number; removedAgents: string[]; changedConfig: boolean }> {
  const log = options.log ?? ((m: string) => console.log(m));
  const paths = resolveAppPaths({ opencodeDir: options.opencodeDir, dataDir: options.dataDir, configPath: options.configPath, env: options.env });
  const manifest = readJsonFile<Record<string, any>>(join(paths.dataDir, "setup-manifest.json"));
  const pluginPaths = Array.isArray(manifest?.pluginPaths) ? manifest.pluginPaths : [paths.appDir, join(paths.appDir, "gui")];
  const opencodeJsonPath = join(paths.opencodeDir, "opencode.json");
  const existing = readJsonFile<Record<string, unknown>>(opencodeJsonPath) || {};
  const removed = removeFromOpencodeConfig(existing, [...pluginPaths, join(paths.appDir, "skills")]);
  if (removed.changed) {
    writeJsonAtomic(opencodeJsonPath, removed.config, 0o600);
    log(`updated ${opencodeJsonPath}`);
  }
  const agentsMdPath = join(paths.opencodeDir, "AGENTS.md");
  if (existsSync(agentsMdPath)) {
    const existingMd = readFileSync(agentsMdPath, "utf8");
    const nextMd = removeAgentsBlock(existingMd);
    if (nextMd !== existingMd) {
      writeFileAtomic(agentsMdPath, nextMd, 0o600);
      log(`removed Second Brain block from ${agentsMdPath}`);
    }
  }
  const removedAgents: string[] = [];
  const agentsDir = join(paths.opencodeDir, "agents");
  const names = Array.isArray(manifest?.installedAgents)
    ? manifest.installedAgents.map(String)
    : ["dreamer.md", "ontology-builder.md", "memory-judge.md", "council-chairman.md", "council-evidence-auditor.md", "council-skeptic-archivist.md", "council-domain-data.md", "council-privacy-scope.md", "council-reviser.md"];
  for (const name of names) {
    const dest = join(agentsDir, name);
    if (existsSync(dest)) {
      try {
        rmSync(dest, { force: true });
        removedAgents.push(name);
      } catch {
        // ignore
      }
    }
  }
  if (removedAgents.length) log(`removed managed agent templates: ${removedAgents.join(", ")}`);
  log(`Data, brain.json, backups and Docker volumes were left intact under ${paths.dataDir} / ${paths.configPath}.`);
  return { removedPlugins: pluginPaths.length, removedAgents, changedConfig: removed.changed };
}
