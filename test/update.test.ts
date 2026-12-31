import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyUpdate,
  checkForUpdate,
  compareVersions,
  detectInstallInfo,
  isNewerVersion,
  normalizeGitRemote,
  resetUpdateCache,
  resolveNpmInvocation,
  type UpdateCommandRunner,
  type UpdateFetch,
  type UpdateRunResult,
} from "../src/core/update.ts";
import { createBrainRpcHandlers } from "../src/rpc-handlers.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function okResult(stdout = ""): UpdateRunResult {
  return { status: 0, stdout, stderr: "" };
}

function mockFetch(version: string | (() => Promise<any>)): { fetchImpl: UpdateFetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl: UpdateFetch = async (url) => {
    calls.push(url);
    if (typeof version === "function") {
      const body = await version();
      return { ok: true, status: 200, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => ({ version, dist: { tarball: `https://example.invalid/${version}.tgz` } }) };
  };
  return { fetchImpl, calls };
}

function cleanGitRunner(extra?: (args: string[], cwd: string) => UpdateRunResult | undefined): UpdateCommandRunner {
  const calls: string[] = [];
  const runner: UpdateCommandRunner = async (command, args, options) => {
    calls.push(`${command} ${args.join(" ")} @ ${options.cwd}`);
    const custom = extra?.(args, options.cwd);
    if (custom) return custom;
    if (command === "git") {
      if (args[0] === "remote" && args[1] === "get-url" && args[2] === "origin") {
        return okResult("https://github.com/ReBoticsAI/opencode-2nd-brain.git\n");
      }
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref" && args[2] === "HEAD") {
        return okResult("main\n");
      }
      if (args[0] === "status" && args[1] === "--porcelain") return okResult("");
      if (args[0] === "pull") return okResult("Already up to date.\n");
    }
    return okResult("");
  };
  (runner as any).calls = calls;
  return runner;
}

test("update: version comparison and git remote normalization", () => {
  assert.ok(compareVersions("0.2.9", "0.2.8") > 0);
  assert.ok(compareVersions("0.2.10", "0.2.9") > 0);
  assert.equal(compareVersions("0.2.9", "0.2.9"), 0);
  assert.ok(compareVersions("0.2.9-beta.1", "0.2.9") < 0);
  assert.ok(compareVersions("0.2.9", "0.2.9-beta.1") > 0);
  assert.ok(compareVersions("1.0.0", "0.9.9") > 0);
  assert.equal(isNewerVersion("0.2.9", "0.2.8"), true);
  assert.equal(isNewerVersion("0.2.8", "0.2.8"), false);
  assert.equal(isNewerVersion("0.2.8", "0.2.9"), false);

  assert.equal(
    normalizeGitRemote("https://github.com/ReBoticsAI/opencode-2nd-brain.git"),
    "github.com/reboticsai/opencode-2nd-brain",
  );
  assert.equal(
    normalizeGitRemote("git@github.com:ReBoticsAI/opencode-2nd-brain.git"),
    "github.com/reboticsai/opencode-2nd-brain",
  );
  assert.equal(
    normalizeGitRemote("ssh://git@github.com/ReBoticsAI/opencode-2nd-brain"),
    "github.com/reboticsai/opencode-2nd-brain",
  );
});

test("update: git checkout check reports available update and caches result", async () => {
  resetUpdateCache();
  const root = tempDir("brain-update-git-");
  mkdirSync(join(root, ".git"));
  const runner = cleanGitRunner();
  const { fetchImpl, calls } = mockFetch("0.2.9");
  const now = () => 1_800_000_000_000;
  try {
    const first = await checkForUpdate({
      currentVersion: "0.2.8",
      packageRoot: root,
      runCommand: runner,
      fetchImpl,
      now,
      force: true,
    });
    assert.equal(first.latestVersion, "0.2.9");
    assert.equal(first.updateAvailable, true);
    assert.equal(first.canUpdate, true);
    assert.equal(first.installKind, "git");
    assert.equal(first.reason, "");
    assert.equal(first.releaseUrl, "https://github.com/ReBoticsAI/opencode-2nd-brain/releases/tag/v0.2.9");
    assert.equal(first.error, undefined);
    assert.equal(first.cached, false);
    assert.equal(calls.length, 1);

    const second = await checkForUpdate({
      currentVersion: "0.2.8",
      packageRoot: root,
      runCommand: runner,
      fetchImpl,
      now: () => 1_800_000_010_000,
    });
    assert.equal(second.updateAvailable, true);
    assert.equal(second.cached, true);
    assert.equal(calls.length, 1, "cached check must not re-fetch the registry");

    const forced = await checkForUpdate({
      currentVersion: "0.2.8",
      packageRoot: root,
      runCommand: runner,
      fetchImpl,
      now,
      force: true,
    });
    assert.equal(forced.cached, false);
    assert.equal(calls.length, 2);
  } finally {
    resetUpdateCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test("update: up-to-date and fetch failure responses", async () => {
  resetUpdateCache();
  const root = tempDir("brain-update-current-");
  const runner = cleanGitRunner();
  try {
    const upToDate = await checkForUpdate({
      currentVersion: "0.2.9",
      packageRoot: root,
      runCommand: runner,
      fetchImpl: mockFetch("0.2.9").fetchImpl,
      force: true,
    });
    assert.equal(upToDate.updateAvailable, false);
    assert.equal(upToDate.latestVersion, "0.2.9");
    assert.equal(upToDate.error, undefined);

    const failed = await checkForUpdate({
      currentVersion: "0.2.8",
      packageRoot: root,
      runCommand: runner,
      fetchImpl: async () => {
        throw new Error("offline");
      },
      force: true,
    });
    assert.equal(failed.updateAvailable, false);
    assert.equal(failed.latestVersion, null);
    assert.match(String(failed.error), /offline/);
  } finally {
    resetUpdateCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test("update: install detection covers managed, local and invalid git checkouts", async () => {
  const dataDir = tempDir("brain-update-managed-");
  const root = tempDir("brain-update-local-");
  const appDir = join(dataDir, "app");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "opencode-2nd-brain", version: "0.2.8" }));
  writeFileSync(
    join(dataDir, "setup-manifest.json"),
    JSON.stringify({
      format: "second-brain-setup-v1",
      appVersion: "0.2.8",
      appDir,
      dataDir,
      opencodeDir: join(dataDir, "opencode"),
      configPath: join(dataDir, "opencode", "brain.json"),
    }),
  );
  try {
    const managed = await detectInstallInfo(appDir);
    assert.equal(managed.kind, "managed");
    assert.equal(managed.canUpdate, true);
    assert.equal(managed.reason, "");
    assert.equal(managed.manifest?.dataDir, dataDir);

    const local = await detectInstallInfo(root);
    assert.equal(local.kind, "local");
    assert.equal(local.canUpdate, false);
    assert.match(local.reason, /not a managed install/i);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }

  const gitRoot = tempDir("brain-update-git-check-");
  mkdirSync(join(gitRoot, ".git"));
  try {
    const dirty = await detectInstallInfo(
      gitRoot,
      cleanGitRunner((args) => (args[0] === "status" ? okResult(" M src/index.ts\n") : undefined)),
    );
    assert.equal(dirty.kind, "git");
    assert.equal(dirty.canUpdate, false);
    assert.match(dirty.reason, /uncommitted changes/i);

    const foreign = await detectInstallInfo(
      gitRoot,
      cleanGitRunner((args) =>
        args[0] === "remote" ? okResult("https://github.com/example/fork.git\n") : undefined,
      ),
    );
    assert.equal(foreign.canUpdate, false);
    assert.match(foreign.reason, /does not track/i);

    const branch = await detectInstallInfo(
      gitRoot,
      cleanGitRunner((args) => (args[0] === "rev-parse" ? okResult("feature\n") : undefined)),
    );
    assert.equal(branch.canUpdate, false);
    assert.match(branch.reason, /main branch/i);
  } finally {
    rmSync(gitRoot, { recursive: true, force: true });
  }
});

test("update: git apply pulls, installs, builds and reports installed version", async () => {
  resetUpdateCache();
  const root = tempDir("brain-update-apply-git-");
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "opencode-2nd-brain", version: "0.2.8" }));
  writeFileSync(join(root, "package-lock.json"), "{}");
  const commands: string[] = [];
  const runner: UpdateCommandRunner = async (command, args, options) => {
    commands.push(`${command} ${args.join(" ")}`);
    if (command === "git") {
      if (args[0] === "remote") return okResult("https://github.com/ReBoticsAI/opencode-2nd-brain.git\n");
      if (args[0] === "rev-parse") return okResult("main\n");
      if (args[0] === "status") return okResult("");
      if (args[0] === "pull") {
        writeFileSync(join(root, "package.json"), JSON.stringify({ name: "opencode-2nd-brain", version: "0.2.9" }));
        return okResult("Fast-forward\n");
      }
    }
    if (args.some((arg) => arg.endsWith("npm-cli.js"))) {
      const sub = args[args.length - 1] === "build" ? "build" : "ci";
      if (sub === "build") {
        mkdirSync(join(root, "dist"), { recursive: true });
        writeFileSync(join(root, "dist", "index.js"), "// built\n");
      }
      return okResult(`${sub} ok\n`);
    }
    return { status: 1, stdout: "", stderr: `unexpected command in test: ${command} ${args.join(" ")} @ ${options.cwd}` };
  };
  const { fetchImpl } = mockFetch("0.2.9");
  try {
    const result = await applyUpdate({
      currentVersion: "0.2.8",
      confirm: true,
      packageRoot: root,
      runCommand: runner,
      fetchImpl,
    });
    assert.equal(result.updated, true);
    assert.equal(result.alreadyUpToDate, false);
    assert.equal(result.fromVersion, "0.2.8");
    assert.equal(result.toVersion, "0.2.9");
    assert.equal(result.installKind, "git");
    assert.equal(result.restartRequired, true);
    assert.ok(commands.some((line) => line === "git pull --ff-only"));
    assert.ok(commands.some((line) => /npm-cli\.js ci --no-audit --no-fund$/.test(line)));
    assert.ok(commands.some((line) => /npm-cli\.js run build$/.test(line)));
  } finally {
    resetUpdateCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test("update: Windows Desktop CLI resolves system Node/npm when opencode-cli.exe is process.execPath", () => {
  const execPath = "C:\\Users\\dane\\AppData\\Roaming\\rune-opencode.stable\\cli\\2.7.0-x64-c03b5d19a6ea\\opencode-cli.exe";
  const nodeExe = "C:\\Program Files\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const npxCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js";
  const env = {
    Path: "C:\\Windows\\System32;C:\\Program Files\\nodejs",
    ProgramFiles: "C:\\Program Files",
  };
  const exists = (candidate: string) =>
    candidate === nodeExe || candidate === npmCli || candidate === npxCli;
  assert.deepEqual(
    resolveNpmInvocation("npm", { platform: "win32", execPath, env, exists }),
    { command: nodeExe, argsPrefix: [npmCli] },
  );
  assert.deepEqual(
    resolveNpmInvocation("npx", { platform: "win32", execPath, env, exists }),
    { command: nodeExe, argsPrefix: [npxCli] },
  );
  assert.throws(
    () =>
      resolveNpmInvocation("npm", {
        platform: "win32",
        execPath,
        env: { Path: "C:\\Windows\\System32" },
        exists: () => false,
      }),
    /Could not locate Node\.js\/npm CLI for self-update/,
  );
});

test("update: managed apply runs the published upgrade with manifest paths", async () => {
  resetUpdateCache();
  const dataDir = tempDir("brain-update-apply-managed-");
  const appDir = join(dataDir, "app");
  const manifestPath = join(dataDir, "setup-manifest.json");
  const opencodeDir = join(dataDir, "opencode");
  const configPath = join(opencodeDir, "brain.json");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "opencode-2nd-brain", version: "0.2.8" }));
  writeFileSync(
    manifestPath,
    JSON.stringify({
      format: "second-brain-setup-v1",
      appVersion: "0.2.8",
      appDir,
      dataDir,
      opencodeDir,
      configPath,
    }),
  );
  const commands: string[] = [];
  const runner: UpdateCommandRunner = async (_command, args) => {
    commands.push(args.join(" "));
    if (args.includes("upgrade")) {
      writeFileSync(join(appDir, "package.json"), JSON.stringify({ name: "opencode-2nd-brain", version: "0.2.9" }));
      writeFileSync(manifestPath, JSON.stringify({ format: "second-brain-setup-v1", appVersion: "0.2.9", appDir, dataDir }));
      return okResult("Upgrade complete\n");
    }
    return { status: 1, stdout: "", stderr: "unexpected command" };
  };
  try {
    const result = await applyUpdate({
      currentVersion: "0.2.8",
      confirm: true,
      packageRoot: appDir,
      runCommand: runner,
      fetchImpl: mockFetch("0.2.9").fetchImpl,
    });
    assert.equal(result.updated, true);
    assert.equal(result.installKind, "managed");
    assert.equal(result.toVersion, "0.2.9");
    assert.equal(result.restartRequired, true);
    const line = commands.find((cmd) => cmd.includes("upgrade")) || "";
    assert.match(line, /opencode-2nd-brain@latest upgrade/);
    assert.match(line, /--data-dir/);
    assert.ok(line.includes(dataDir));
    assert.match(line, /--opencode-dir/);
    assert.ok(line.includes(opencodeDir));
    assert.match(line, /--config/);
    assert.ok(line.includes(configPath));
  } finally {
    resetUpdateCache();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("update: apply rejects missing confirmation, dirty checkout and up-to-date requests", async () => {
  resetUpdateCache();
  const root = tempDir("brain-update-reject-");
  mkdirSync(join(root, ".git"));
  const { fetchImpl } = mockFetch("0.2.9");
  try {
    await assert.rejects(
      () => applyUpdate({ currentVersion: "0.2.8", packageRoot: root, runCommand: cleanGitRunner(), fetchImpl }),
      /Confirm the update/,
    );
    await assert.rejects(
      () =>
        applyUpdate({
          currentVersion: "0.2.8",
          confirm: true,
          packageRoot: root,
          runCommand: cleanGitRunner((args) => (args[0] === "status" ? okResult("?? dirty.txt\n") : undefined)),
          fetchImpl,
        }),
      /uncommitted changes/i,
    );
    const already = await applyUpdate({
      currentVersion: "0.2.9",
      confirm: true,
      packageRoot: root,
      runCommand: cleanGitRunner(),
      fetchImpl,
    });
    assert.equal(already.updated, false);
    assert.equal(already.alreadyUpToDate, true);
    assert.equal(already.toVersion, "0.2.9");
  } finally {
    resetUpdateCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test("update: RPC handlers expose status and require confirm to apply", async () => {
  let statusCalls = 0;
  let applyCalls = 0;
  const handlers = createBrainRpcHandlers(
    () => {
      throw new Error("update RPC must not need a database pool");
    },
    {
      checkForUpdate: async (options) => {
        statusCalls++;
        return {
          currentVersion: options.currentVersion,
          latestVersion: "9.9.9",
          updateAvailable: true,
          installKind: "git",
          canUpdate: true,
          reason: "",
          releaseUrl: "https://github.com/ReBoticsAI/opencode-2nd-brain/releases/tag/v9.9.9",
          npmUrl: "https://www.npmjs.com/package/opencode-2nd-brain/v/9.9.9",
          checkedAt: new Date(0).toISOString(),
          cached: false,
        };
      },
      applyUpdate: async (options) => {
        applyCalls++;
        return {
          updated: true,
          alreadyUpToDate: false,
          fromVersion: options.currentVersion,
          toVersion: "9.9.9",
          installKind: "git",
          restartRequired: true,
          message: "updated",
        };
      },
    },
  ) as unknown as Record<string, (input: any, context: any) => Promise<any>>;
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

  const status = await handlers["update.status"]({}, context("update.status"));
  assert.equal(statusCalls, 1);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.latestVersion, "9.9.9");

  const rejected = await handlers["update.apply"]({}, context("update.apply"));
  assert.equal(rejected.__rpcError, true);
  assert.equal(rejected.type, "invalid");
  assert.equal(applyCalls, 0);

  const applied = await handlers["update.apply"]({ confirm: true }, context("update.apply"));
  assert.equal(applyCalls, 1);
  assert.equal(applied.updated, true);
  assert.equal(applied.toVersion, "9.9.9");
});
