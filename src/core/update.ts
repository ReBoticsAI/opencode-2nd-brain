// Self-update checks and updater for Second Brain.
//
// Checks the published npm version, detects whether this copy is a clean
// official git checkout or a setup-managed app directory, and performs the
// matching update when the owner explicitly confirms it. The running server
// keeps its already-loaded modules until OpenCode is restarted.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { BrainError, errorMessage } from "./errors.ts";

export const UPDATE_PACKAGE_NAME = "opencode-2nd-brain";
export const UPDATE_REPO_URL = "https://github.com/ReBoticsAI/opencode-2nd-brain";
export const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
export const UPDATE_ERROR_TTL_MS = 5 * 60 * 1000;
export const UPDATE_COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
export const UPDATE_FETCH_TIMEOUT_MS = 7 * 1000;

const OFFICIAL_GIT_REPO = "github.com/reboticsai/opencode-2nd-brain";

export type UpdateInstallKind = "git" | "managed" | "local";

export interface UpdateRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type UpdateCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number },
) => Promise<UpdateRunResult>;

export type UpdateFetch = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export interface UpdateManifest {
  format?: string;
  appVersion?: string;
  appDir?: string;
  dataDir?: string;
  opencodeDir?: string;
  configPath?: string;
  [key: string]: unknown;
}

export interface UpdateInstallInfo {
  kind: UpdateInstallKind;
  canUpdate: boolean;
  reason: string;
  root: string;
  manifest?: UpdateManifest | null;
}

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  installKind: UpdateInstallKind;
  canUpdate: boolean;
  reason: string;
  releaseUrl: string | null;
  npmUrl: string | null;
  checkedAt: string;
  cached: boolean;
  error?: string;
}

export interface UpdateCheckOptions {
  currentVersion: string;
  packageRoot?: string;
  force?: boolean;
  fetchImpl?: UpdateFetch;
  runCommand?: UpdateCommandRunner;
  now?: () => number;
}

export interface UpdateApplyOptions {
  currentVersion: string;
  confirm?: boolean;
  packageRoot?: string;
  fetchImpl?: UpdateFetch;
  runCommand?: UpdateCommandRunner;
  now?: () => number;
}

export interface UpdateApplyResult {
  updated: boolean;
  alreadyUpToDate: boolean;
  fromVersion: string;
  toVersion: string;
  installKind: UpdateInstallKind;
  restartRequired: boolean;
  message: string;
}

interface ParsedVersion {
  nums: [number, number, number];
  pre: string[];
}

function parseVersion(raw: string): ParsedVersion | null {
  const match = String(raw || "")
    .trim()
    .replace(/^v/i, "")
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    nums: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

/** Semver comparison for release versions; returns -1, 0 or 1. Invalid semver falls back to a string compare. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    const sa = String(a || "").trim();
    const sb = String(b || "").trim();
    return sa === sb ? 0 : sa < sb ? -1 : 1;
  }
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const length = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < length; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

export function normalizeGitRemote(url: string): string {
  let value = String(url || "").trim();
  if (/^git@github\.com:/i.test(value)) {
    value = `https://github.com/${value.slice("git@github.com:".length)}`;
  } else if (/^ssh:\/\/git@github\.com\//i.test(value)) {
    value = `https://github.com/${value.slice("ssh://git@github.com/".length)}`;
  }
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function defaultPackageRoot(): string {
  // dist/core/update.js -> package root; src/core/update.ts -> package root.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function normalizePathForCompare(value: string): string {
  const resolved = resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function samePath(a: string, b: string): boolean {
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

export const runUpdateCommand: UpdateCommandRunner = (command, args, options) =>
  new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    const append = (chunk: Buffer | string, which: "out" | "err") => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      if (which === "out") stdout = (stdout + text).slice(-64 * 1024);
      else stderr = (stderr + text).slice(-64 * 1024);
    };
    const finish = (result: UpdateRunResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolvePromise({ status: null, stdout, stderr, error: errorMessage(error) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish({
        status: null,
        stdout,
        stderr,
        error: `timed out after ${Math.round(options.timeoutMs / 1000)}s`,
      });
    }, Math.max(1000, options.timeoutMs));
    timer.unref?.();
    child.stdout?.on("data", (chunk) => append(chunk, "out"));
    child.stderr?.on("data", (chunk) => append(chunk, "err"));
    child.on("error", (error) => finish({ status: null, stdout, stderr, error: errorMessage(error) }));
    child.on("close", (code, signal) =>
      finish({
        status: code,
        stdout,
        stderr,
        ...(signal ? { error: `terminated by signal ${signal}` } : {}),
      }),
    );
  });

export interface NpmResolutionOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
}

export function resolveNpmInvocation(
  name: "npm" | "npx",
  options: NpmResolutionOptions = {},
): { command: string; argsPrefix: string[] } {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const paths = platform === "win32"
    ? {
        join: (...parts: string[]) => win32.normalize(win32.join(...parts)),
        dirname: (value: string) => win32.dirname(value),
        delimiter: win32.delimiter,
      }
    : {
        join: (...parts: string[]) => join(...parts),
        dirname: (value: string) => dirname(value),
        delimiter: process.platform === "win32" ? ";" : ":",
      };
  const binDir = paths.dirname(execPath);
  const besideExec = [
    paths.join(binDir, "node_modules", "npm", "bin", `${name}-cli.js`),
    paths.join(binDir, "..", "lib", "node_modules", "npm", "bin", `${name}-cli.js`),
    paths.join(binDir, "..", "libexec", "lib", "node_modules", "npm", "bin", `${name}-cli.js`),
  ];
  const besideCli = besideExec.find((candidate) => exists(candidate));
  if (besideCli) return { command: execPath, argsPrefix: [besideCli] };
  if (platform !== "win32") return { command: name, argsPrefix: [] };

  // OpenCode Desktop runs plugins inside a bundled CLI binary such as
  // ...\rune-opencode.stable\cli\<ver>\opencode-cli.exe, so process.execPath is
  // not Node and has no npm tree beside it. Locate a real Node.js/npm install
  // from PATH or standard Windows locations instead.
  const rawPath = env.PATH ?? env.Path ?? env.path ?? "";
  const pathDirs = rawPath
    .split(paths.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  const extraDirs = [
    env.ProgramFiles ? paths.join(env.ProgramFiles, "nodejs") : "",
    env["ProgramFiles(x86)"] ? paths.join(env["ProgramFiles(x86)"], "nodejs") : "",
    env.NVM_SYMLINK || "",
    env.NVM_BIN || "",
    env.LOCALAPPDATA ? paths.join(env.LOCALAPPDATA, "Programs", "nodejs") : "",
    env.APPDATA ? paths.join(env.APPDATA, "npm") : "",
  ].filter(Boolean);
  const dirs = [...new Set([...pathDirs, ...extraDirs])];
  for (const dir of dirs) {
    const nodeExe = paths.join(dir, "node.exe");
    const cli = paths.join(dir, "node_modules", "npm", "bin", `${name}-cli.js`);
    if (exists(nodeExe) && exists(cli)) return { command: nodeExe, argsPrefix: [cli] };
  }
  const nodeExe = dirs.map((dir) => paths.join(dir, "node.exe")).find((candidate) => exists(candidate));
  const cli = dirs
    .flatMap((dir) => [
      paths.join(dir, "node_modules", "npm", "bin", `${name}-cli.js`),
      paths.join(dir, "lib", "node_modules", "npm", "bin", `${name}-cli.js`),
    ])
    .find((candidate) => exists(candidate));
  if (nodeExe && cli) return { command: nodeExe, argsPrefix: [cli] };
  throw new Error(
    `Could not locate Node.js/${name} CLI for self-update (process executable: ${execPath}). Install Node.js or update Second Brain manually.`,
  );
}

function npmInvocation(name: "npm" | "npx"): { command: string; argsPrefix: string[] } {
  return resolveNpmInvocation(name);
}

export async function fetchLatestNpmVersion(
  fetchImpl: UpdateFetch = fetch as unknown as UpdateFetch,
  timeoutMs = UPDATE_FETCH_TIMEOUT_MS,
): Promise<{ version: string; tarball: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  timer.unref?.();
  try {
    const url = `https://registry.npmjs.org/${UPDATE_PACKAGE_NAME}/latest`;
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": `${UPDATE_PACKAGE_NAME}/update-check`,
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);
    const body = await response.json();
    const version = typeof body?.version === "string" ? body.version.trim() : "";
    if (!version || !parseVersion(version)) throw new Error("npm registry returned an invalid version");
    return {
      version,
      tarball: typeof body?.dist?.tarball === "string" ? body.dist.tarball : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

function readManifest(manifestPath: string): UpdateManifest | null {
  try {
    if (!existsSync(manifestPath)) return null;
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as UpdateManifest) : null;
  } catch {
    return null;
  }
}

function readInstalledVersion(root: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return typeof parsed?.version === "string" ? parsed.version.trim() : null;
  } catch {
    return null;
  }
}

export async function detectInstallInfo(
  packageRoot: string = defaultPackageRoot(),
  runCommand: UpdateCommandRunner = runUpdateCommand,
): Promise<UpdateInstallInfo> {
  const root = resolve(packageRoot);
  const run = (args: string[], timeoutMs = 15_000) =>
    runCommand("git", args, { cwd: root, timeoutMs });

  if (existsSync(join(root, ".git"))) {
    const remote = await run(["remote", "get-url", "origin"]);
    if (remote.error || remote.status !== 0) {
      return {
        kind: "git",
        canUpdate: false,
        reason: "This git checkout has no readable origin remote.",
        root,
      };
    }
    if (normalizeGitRemote(remote.stdout.trim()) !== OFFICIAL_GIT_REPO) {
      return {
        kind: "git",
        canUpdate: false,
        reason: `This git checkout does not track ${UPDATE_REPO_URL}.`,
        root,
      };
    }
    const branch = await run(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch.error || branch.status !== 0 || branch.stdout.trim() !== "main") {
      return {
        kind: "git",
        canUpdate: false,
        reason: "This git checkout is not on the main branch.",
        root,
      };
    }
    const status = await run(["status", "--porcelain"]);
    if (status.error || status.status !== 0) {
      return {
        kind: "git",
        canUpdate: false,
        reason: "Could not inspect the git working tree.",
        root,
      };
    }
    if (status.stdout.trim()) {
      return {
        kind: "git",
        canUpdate: false,
        reason: "This git checkout has uncommitted changes. Commit or stash them before updating.",
        root,
      };
    }
    return { kind: "git", canUpdate: true, reason: "", root };
  }

  const manifestPath = join(dirname(root), "setup-manifest.json");
  const manifest = readManifest(manifestPath);
  if (manifest?.appDir && samePath(String(manifest.appDir), root)) {
    return { kind: "managed", canUpdate: true, reason: "", root, manifest };
  }

  return {
    kind: "local",
    canUpdate: false,
    reason: "This copy of Second Brain is not a managed install or a clean official git checkout. Update it manually.",
    root,
  };
}

interface CachedStatus {
  key: string;
  at: number;
  ttlMs: number;
  value: UpdateStatus;
}

let statusCache: CachedStatus | null = null;

export function resetUpdateCache(): void {
  statusCache = null;
}

function publicCheckResult(
  currentVersion: string,
  latestVersion: string | null,
  install: UpdateInstallInfo,
  checkedAtMs: number,
  cached: boolean,
  error?: string,
): UpdateStatus {
  const updateAvailable = Boolean(latestVersion && isNewerVersion(latestVersion, currentVersion));
  return {
    currentVersion,
    latestVersion,
    updateAvailable,
    installKind: install.kind,
    canUpdate: install.canUpdate,
    reason: install.reason,
    releaseUrl: latestVersion ? `${UPDATE_REPO_URL}/releases/tag/v${latestVersion.replace(/^v/i, "")}` : null,
    npmUrl: latestVersion ? `https://www.npmjs.com/package/${UPDATE_PACKAGE_NAME}/v/${latestVersion.replace(/^v/i, "")}` : null,
    checkedAt: new Date(checkedAtMs).toISOString(),
    cached,
    ...(error ? { error } : {}),
  };
}

export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateStatus> {
  const currentVersion = String(options.currentVersion || "").trim();
  if (!currentVersion) throw new BrainError("invalid", "Current version is required.");
  const root = resolve(options.packageRoot || defaultPackageRoot());
  const now = options.now ?? Date.now;
  const key = `${currentVersion}|${root}`;
  if (!options.force && statusCache && statusCache.key === key) {
    const age = now() - statusCache.at;
    if (age >= 0 && age < statusCache.ttlMs) {
      return { ...statusCache.value, cached: true };
    }
  }

  const install = await detectInstallInfo(root, options.runCommand ?? runUpdateCommand);
  let latestVersion: string | null = null;
  let error = "";
  try {
    latestVersion = (await fetchLatestNpmVersion(options.fetchImpl)).version;
  } catch (fetchError) {
    error = `Update check failed: ${errorMessage(fetchError)}`;
  }
  const at = now();
  const status = publicCheckResult(currentVersion, latestVersion, install, at, false, error);
  statusCache = {
    key,
    at,
    ttlMs: error ? UPDATE_ERROR_TTL_MS : UPDATE_CHECK_TTL_MS,
    value: status,
  };
  return status;
}

function commandFailure(label: string, result: UpdateRunResult): string {
  const detail = (result.stderr || result.stdout || result.error || "").trim().replace(/\s+/g, " ").slice(-500);
  return `${label} failed${detail ? `: ${detail}` : ""}`;
}

async function requireCommand(
  label: string,
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number },
  runCommand: UpdateCommandRunner,
): Promise<UpdateRunResult> {
  const result = await runCommand(command, args, {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs ?? UPDATE_COMMAND_TIMEOUT_MS,
  });
  if (result.status !== 0) throw new BrainError("conflict", commandFailure(label, result));
  return result;
}

export async function applyUpdate(options: UpdateApplyOptions): Promise<UpdateApplyResult> {
  if (options.confirm !== true) throw new BrainError("invalid", "Confirm the update before applying it.");
  const currentVersion = String(options.currentVersion || "").trim();
  if (!currentVersion) throw new BrainError("invalid", "Current version is required.");
  const root = resolve(options.packageRoot || defaultPackageRoot());
  const runCommand = options.runCommand ?? runUpdateCommand;

  let latest: { version: string; tarball: string | null };
  try {
    latest = await fetchLatestNpmVersion(options.fetchImpl);
  } catch (error) {
    throw new BrainError("conflict", `Update check failed: ${errorMessage(error)}`);
  }
  if (!isNewerVersion(latest.version, currentVersion)) {
    return {
      updated: false,
      alreadyUpToDate: true,
      fromVersion: currentVersion,
      toVersion: currentVersion,
      installKind: "local",
      restartRequired: false,
      message: `Second Brain v${currentVersion} is already up to date.`,
    };
  }

  const install = await detectInstallInfo(root, runCommand);
  if (!install.canUpdate) throw new BrainError("conflict", install.reason);
  if (install.kind === "local") throw new BrainError("conflict", install.reason);

  let installedVersion = latest.version;
  if (install.kind === "git") {
    await requireCommand("git pull --ff-only", "git", ["pull", "--ff-only"], { cwd: root }, runCommand);
    let npm: { command: string; argsPrefix: string[] };
    try {
      npm = npmInvocation("npm");
    } catch (error) {
      throw new BrainError("conflict", errorMessage(error));
    }
    await requireCommand(
      "npm ci",
      npm.command,
      [...npm.argsPrefix, "ci", "--no-audit", "--no-fund"],
      { cwd: root, timeoutMs: UPDATE_COMMAND_TIMEOUT_MS * 2 },
      runCommand,
    );
    await requireCommand(
      "npm run build",
      npm.command,
      [...npm.argsPrefix, "run", "build"],
      { cwd: root, timeoutMs: UPDATE_COMMAND_TIMEOUT_MS },
      runCommand,
    );
    if (!existsSync(join(root, "dist", "index.js"))) {
      throw new BrainError("conflict", "Build finished but dist/index.js is missing.");
    }
    installedVersion = readInstalledVersion(root) || latest.version;
  } else {
    let npx: { command: string; argsPrefix: string[] };
    try {
      npx = npmInvocation("npx");
    } catch (error) {
      throw new BrainError("conflict", errorMessage(error));
    }
    const args = [...npx.argsPrefix, "--yes", `${UPDATE_PACKAGE_NAME}@latest`, "upgrade"];
    if (install.manifest?.dataDir) args.push("--data-dir", String(install.manifest.dataDir));
    if (install.manifest?.opencodeDir) args.push("--opencode-dir", String(install.manifest.opencodeDir));
    if (install.manifest?.configPath) args.push("--config", String(install.manifest.configPath));
    await requireCommand(
      "Second Brain upgrade",
      npx.command,
      args,
      { cwd: dirname(root), timeoutMs: UPDATE_COMMAND_TIMEOUT_MS * 2 },
      runCommand,
    );
    installedVersion = readInstalledVersion(root) || latest.version;
  }

  if (isNewerVersion(latest.version, installedVersion)) {
    throw new BrainError(
      "conflict",
      `Updated files report v${installedVersion}, but the latest published version is v${latest.version}. Try updating again.`,
    );
  }
  resetUpdateCache();
  return {
    updated: true,
    alreadyUpToDate: false,
    fromVersion: currentVersion,
    toVersion: installedVersion,
    installKind: install.kind,
    restartRequired: true,
    message:
      install.kind === "git"
        ? `Pulled and built Second Brain v${installedVersion}. Restart OpenCode to load it.`
        : `Upgraded Second Brain to v${installedVersion}. Restart OpenCode to load it.`,
  };
}
