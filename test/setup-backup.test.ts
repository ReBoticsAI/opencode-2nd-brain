import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_EMBEDDINGS_CONFIG,
  resolveEmbeddingsConfig,
  updateModelsConfig,
} from "../src/core/config.ts";
import { embeddingOverrideConfig } from "../src/core/model-providers.ts";
import {
  createBackup,
  readBackupManifest,
  restoreBackup,
  restoreBackupConfig,
  type CommandResult,
  type CommandRunner,
} from "../src/core/backup.ts";
import {
  mergeAgentsMd,
  mergeOpencodeConfig,
  parseModelList,
  removeAgentsBlock,
  removeFromOpencodeConfig,
  setupBrain,
} from "../src/core/setup.ts";
import {
  defaultDataDir,
  parseEnvFile,
  postgresUrlFromEnv,
  resolveAppPaths,
} from "../src/core/app-paths.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function ok(stdout = "", status = 0): CommandResult {
  return { status, stdout: Buffer.from(stdout), stderr: "" };
}

function setupExecFail(): { status: number; stdout: string; stderr: string } {
  return { status: 1, stdout: "", stderr: "" };
}

test("embeddings config supports custom OpenAI-compatible provider", () => {
  const defaults = resolveEmbeddingsConfig({});
  assert.equal(defaults.provider, "opencode-go");
  assert.equal(defaults.model, "qwen3-embedding-8b");
  assert.equal(defaults.dim, 1024);

  const custom = resolveEmbeddingsConfig({
    embeddings: {
      provider: "custom",
      customUrl: "https://embed.example.test/v1/embeddings",
      customModel: "embed-1024",
      customApiKeyEnv: "MY_EMBED_KEY",
      customHeaders: { "X-Tenant": "demo", "bad key": "ignored" },
    },
  });
  assert.equal(custom.provider, "custom");
  assert.equal(custom.model, "embed-1024");
  assert.equal(custom.customUrl, "https://embed.example.test/v1/embeddings");
  assert.equal(custom.customModel, "embed-1024");
  assert.equal(custom.customApiKeyEnv, "MY_EMBED_KEY");
  assert.deepEqual(custom.customHeaders, { "X-Tenant": "demo" });
  assert.equal(custom.dim, 1024);

  const overridden = embeddingOverrideConfig(custom, "custom", "other-model");
  assert.equal(overridden.model, "other-model");
  assert.equal(overridden.customModel, "other-model");
  assert.equal(overridden.goModel, DEFAULT_EMBEDDINGS_CONFIG.goModel);
});

test("updateModelsConfig persists custom embeddings and validates URLs", () => {
  const dir = tempDir("brain-cfg-");
  const cfgPath = join(dir, "brain.json");
  try {
    writeFileSync(cfgPath, JSON.stringify({ databaseUrl: "postgres://example/db" }), "utf8");
    const result = updateModelsConfig(
      {
        embeddingsProvider: "custom",
        embeddingsCustomUrl: "https://embed.example.test/v1/embeddings",
        embeddingsCustomModel: "embed-1024",
        embeddingsCustomApiKeyEnv: "MY_EMBED_KEY",
        embeddingsCustomApiKey: "test-key",
        embeddingsCustomHeaders: { "X-Tenant": "demo" },
      },
      cfgPath,
    );
    assert.equal(result.embeddings.provider, "custom");
    assert.equal(result.embeddings.model, "embed-1024");
    const saved = JSON.parse(readFileSync(cfgPath, "utf8"));
    assert.equal(saved.embeddings.provider, "custom");
    assert.equal(saved.embeddings.customUrl, "https://embed.example.test/v1/embeddings");
    assert.equal(saved.embeddings.customModel, "embed-1024");
    assert.equal(saved.embeddings.customApiKeyEnv, "MY_EMBED_KEY");
    assert.equal(saved.embeddings.customApiKey, "test-key");
    assert.deepEqual(saved.embeddings.customHeaders, { "X-Tenant": "demo" });
    assert.equal(saved.embeddings.dim, 1024);

    assert.throws(
      () => updateModelsConfig({ embeddingsCustomUrl: "ftp://bad.example" }, cfgPath),
      /http/i,
    );
    assert.throws(
      () => updateModelsConfig({ embeddingsCustomApiKeyEnv: "not a var!" }, cfgPath),
      /environment variable/i,
    );
    assert.throws(
      () => updateModelsConfig({ embeddingsProvider: "bogus" as never }, cfgPath),
      /opencode-go/i,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opencode config/AGENTS.md merge and remove are idempotent", () => {
  const merged = mergeOpencodeConfig(
    { plugins: ["/other/plugin"], skills: "/old/skills", theme: "dark" },
    { pluginPaths: ["/app", "/app/gui"], skillsPath: "/app/skills" },
  );
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.config.plugins, ["/other/plugin", "/app", "/app/gui"]);
  assert.deepEqual(merged.config.skills, ["/old/skills", "/app/skills"]);
  assert.equal(merged.config.theme, "dark");
  const again = mergeOpencodeConfig(merged.config, {
    pluginPaths: ["/app", "/app/gui"],
    skillsPath: "/app/skills",
  });
  assert.equal(again.changed, false);

  const removed = removeFromOpencodeConfig(merged.config, ["/app/gui"]);
  assert.equal(removed.changed, true);
  assert.deepEqual(removed.config.plugins, ["/other/plugin", "/app"]);
  const removedAll = removeFromOpencodeConfig({ plugins: ["/app"], skills: ["/app/skills"] }, [
    "/app",
    "/app/skills",
  ]);
  assert.equal("plugins" in removedAll.config, false);
  assert.equal("skills" in removedAll.config, false);

  const original = "# Personal notes\n\nKeep me.\n";
  const withBlock = mergeAgentsMd(original, "## Second Brain\n\nRule one.\n", "\n");
  assert.ok(withBlock.startsWith("# Personal notes"));
  assert.ok(withBlock.includes("<!-- second-brain:global:v1 -->"));
  const updated = mergeAgentsMd(withBlock, "## Second Brain\n\nRule two.\n", "\n");
  assert.equal(updated.includes("Rule one"), false);
  assert.ok(updated.includes("Rule two"));
  assert.equal((updated.match(/<!-- second-brain:global:v1 -->/g) ?? []).length, 1);
  assert.equal((updated.match(/<!-- \/second-brain:global:v1 -->/g) ?? []).length, 1);
  const stripped = removeAgentsBlock(updated);
  assert.ok(stripped.includes("Keep me."));
  assert.equal(stripped.includes("second-brain"), false);
  assert.equal(removeAgentsBlock(stripped), stripped);
});

test("shipped observability guidance stays in AGENTS template, skill and env example", () => {
  const template = readFileSync(join(process.cwd(), "deploy", "AGENTS.global.md"), "utf8");
  assert.match(template, /Memory observability/);
  assert.match(template, /memory-judge/);
  assert.match(template, /brain telemetry impact/);
  const skill = readFileSync(join(process.cwd(), "skills", "second-brain", "SKILL.md"), "utf8");
  assert.match(skill, /Observability and feedback/);
  assert.match(skill, /brain telemetry feedback/);
  const envExample = readFileSync(join(process.cwd(), "deploy", ".env.example"), "utf8");
  assert.match(envExample, /BRAIN_TELEMETRY_RETENTION_DAYS/);
  assert.match(envExample, /BRAIN_INSIGHT_JUDGE_ENABLED/);
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});

test("parseModelList handles ANSI output and variants", () => {
  const models = parseModelList(
    [
      "\u001b[32mopencode-go/deepseek-v4.1-flash#max\u001b[0m",
      "  opencode-go/qwen3-embedding-8b  ",
      "anthropic/claude-sonnet-4.5",
      "not a model line",
      "opencode-go/deepseek-v4.1-flash#max",
    ].join("\n"),
  );
  assert.deepEqual(models, [
    "opencode-go/deepseek-v4.1-flash#max",
    "opencode-go/qwen3-embedding-8b",
    "anthropic/claude-sonnet-4.5",
  ]);
});

test("setup dry-run plans a custom-embeddings install without writing files", async () => {
  const root = tempDir("brain-setup-");
  const opencodeDir = join(root, "opencode");
  const dataDir = join(root, "data");
  try {
    const result = await setupBrain({
      dryRun: true,
      nonInteractive: true,
      yes: true,
      gui: "off",
      opencodeDir,
      dataDir,
      configPath: join(opencodeDir, "brain.json"),
      packageRoot: process.cwd(),
      councilModel: "opencode-go/model-a#max",
      dreamsModel: "opencode-go/model-a#low",
      ontologyModel: "opencode-go/model-b",
      embeddingProvider: "custom",
      embeddingUrl: "https://embed.example.test/v1/embeddings",
      embeddingModel: "embed-1024",
      embeddingApiKeyEnv: "MY_EMBED_KEY",
      triage: false,
      verifyModels: false,
      exec: () => setupExecFail(),
      log: () => undefined,
      env: {},
    });
    assert.equal(result.dryRun, true);
    assert.equal(result.appInstalled, false);
    assert.equal(result.guiEnabled, false);
    assert.equal(result.councilModel, "opencode-go/model-a#max");
    assert.equal(result.dreamsModel, "opencode-go/model-a#low");
    assert.equal(result.ontologyModel, "opencode-go/model-b");
    assert.equal(result.embeddingsProvider, "custom");
    assert.equal(result.embeddingsModel, "embed-1024");
    assert.equal(result.triageEnabled, false);
    assert.ok(result.actions.some((a) => a.includes("docker-compose.yml")));
    assert.ok(result.warnings.some((w) => /unmanaged config/i.test(w)) === false);
    assert.equal(existsSync(dataDir), false);
    assert.equal(existsSync(opencodeDir), false);
    assert.ok(!result.databaseUrlMasked.includes("undefined"));
    assert.ok(result.databaseUrlMasked.includes(":***@127.0.0.1:5546/brain"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setup dry-run rejects incomplete custom embeddings settings", async () => {
  const root = tempDir("brain-setup-bad-");
  try {
    await assert.rejects(
      setupBrain({
        dryRun: true,
        nonInteractive: true,
        yes: true,
        opencodeDir: join(root, "opencode"),
        dataDir: join(root, "data"),
        configPath: join(root, "opencode", "brain.json"),
        packageRoot: process.cwd(),
        councilModel: "opencode-go/model-a",
        dreamsModel: "opencode-go/model-a",
        ontologyModel: "opencode-go/model-a",
        embeddingProvider: "custom",
        embeddingModel: "",
        embeddingUrl: "",
        triage: false,
        verifyModels: false,
        exec: () => setupExecFail(),
        log: () => undefined,
        env: {},
      }),
      /Custom embeddings require/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("app paths are platform-aware and env parsing handles quotes", () => {
  const home = join(tmpdir(), "fake-home");
  assert.equal(defaultDataDir({ home, platform: "win32", env: { LOCALAPPDATA: "C:\\Local" } }), join("C:\\Local", "second-brain"));
  assert.equal(
    defaultDataDir({ home, platform: "darwin", env: {} }),
    join(home, "Library", "Application Support", "second-brain"),
  );
  assert.equal(defaultDataDir({ home, platform: "linux", env: { XDG_DATA_HOME: "/x" } }), join("/x", "second-brain"));
  assert.equal(defaultDataDir({ home, platform: "linux", env: {} }), join(home, ".local", "share", "second-brain"));

  const env = parseEnvFile('# comment\nPOSTGRES_USER=brain\nPOSTGRES_PASSWORD="p@ss word"\nQUOTED=\'single\'\nEMPTY=\n');
  assert.equal(env.POSTGRES_USER, "brain");
  assert.equal(env.POSTGRES_PASSWORD, "p@ss word");
  assert.equal(env.QUOTED, "single");
  const url = postgresUrlFromEnv({ POSTGRES_USER: "u", POSTGRES_PASSWORD: "p@ss/word", POSTGRES_DB: "db" }, 5546);
  assert.equal(url, "postgres://u:p%40ss%2Fword@127.0.0.1:5546/db");
  const paths = resolveAppPaths({ home, platform: "linux", env: { OPENCODE_CONFIG_DIR: "/cfg" }, dataDir: "/data" });
  assert.equal(paths.configPath, join("/cfg", "brain.json"));
  assert.equal(paths.envFile, join("/data", ".env"));
});

function fakeComposeDataDir(root: string): { dataDir: string; opencodeDir: string; configPath: string } {
  const dataDir = join(root, "data");
  const opencodeDir = join(root, "opencode");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(opencodeDir, "agents"), { recursive: true });
  writeFileSync(join(dataDir, "docker-compose.yml"), "services: {}\n", "utf8");
  writeFileSync(join(dataDir, ".env"), "POSTGRES_USER=brain\nPOSTGRES_DB=brain\nPOSTGRES_PASSWORD=secret\n", "utf8");
  const configPath = join(opencodeDir, "brain.json");
  writeFileSync(configPath, JSON.stringify({ databaseUrl: "postgres://brain:secret@127.0.0.1:5546/brain" }), "utf8");
  writeFileSync(join(opencodeDir, "opencode.json"), JSON.stringify({ plugins: ["/app"] }), "utf8");
  writeFileSync(join(opencodeDir, "AGENTS.md"), "# Notes\n", "utf8");
  writeFileSync(join(opencodeDir, "agents", "dreamer.md"), "---\ndescription: test\n---\n", "utf8");
  writeFileSync(join(opencodeDir, "agents", "other.md"), "keep", "utf8");
  return { dataDir, opencodeDir, configPath };
}

function backupRunner(state: { schemaVersion: number; calls: string[][]; inputs?: string[]; dump?: Buffer }): CommandRunner {
  return (command, args, options) => {
    state.calls.push([command, ...args]);
    if (options?.input) state.inputs?.push(String(options.input));
    if (args.includes("pg_dump")) {
      return { status: 0, stdout: state.dump ?? Buffer.from("PGDMP-fake-dump"), stderr: "" };
    }
    if (args.includes("psql") && args.some((a) => a.includes("schema_migrations"))) {
      return ok(`${state.schemaVersion}\n`);
    }
    if (args.includes("psql") && args.some((a) => a.includes("DROP DATABASE IF EXISTS"))) {
      state.schemaVersion = 0;
      return ok();
    }
    if (args.includes("pg_restore")) {
      assert.ok(options?.input && Buffer.isBuffer(options.input));
      state.schemaVersion = 15;
      return ok();
    }
    if (command === "docker" && args.includes("up")) return ok();
    return ok();
  };
}

test("backup create includes manifest/checksums and config when requested", async () => {
  const root = tempDir("brain-backup-");
  try {
    const { dataDir, opencodeDir, configPath } = fakeComposeDataDir(root);
    const state = { schemaVersion: 15, calls: [] as string[][] };
    const result = await createBackup({
      dataDir,
      outputDir: join(root, "out"),
      includeConfig: true,
      opencodeDir,
      configPath,
      runner: backupRunner(state),
      appVersion: "9.9.9",
      env: {},
    });
    assert.equal(result.manifest.format, "second-brain-backup-v1");
    assert.equal(result.manifest.appVersion, "9.9.9");
    assert.equal(result.manifest.schemaVersion, 15);
    assert.equal(result.manifest.configIncluded, true);
    assert.equal(result.manifest.dumpBytes, Buffer.byteLength("PGDMP-fake-dump"));
    const expectedSha = createHash("sha256").update("PGDMP-fake-dump").digest("hex");
    assert.equal(result.manifest.dumpSha256, expectedSha);
    assert.ok(existsSync(join(result.bundleDir, "manifest.json")));
    assert.ok(existsSync(join(result.bundleDir, "SHA256SUMS")));
    assert.ok(existsSync(join(result.bundleDir, "config", "brain.json")));
    assert.ok(existsSync(join(result.bundleDir, "config", "agents", "dreamer.md")));
    assert.equal(existsSync(join(result.bundleDir, "config", "agents", "other.md")), false);
    assert.ok(existsSync(join(result.bundleDir, "brain.dump")));
    assert.equal(result.manifest.dumpFile, "brain.dump");

    const verified = readBackupManifest(result.bundleDir);
    assert.equal(verified.schemaVersion, 15);

    // Tampering is detected via checksum verification.
    writeFileSync(join(result.bundleDir, "brain.dump"), "tampered", "utf8");
    assert.throws(() => readBackupManifest(result.bundleDir), /Checksum mismatch/i);

    // Without includeConfig, no config files are stored.
    const noConfig = await createBackup({
      dataDir,
      outputDir: join(root, "out2"),
      includeConfig: false,
      runner: backupRunner({ schemaVersion: 15, calls: [] }),
      env: {},
    });
    assert.equal(noConfig.manifest.configIncluded, false);
    assert.equal(existsSync(join(noConfig.bundleDir, "config")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup restore verifies, rejects non-empty targets without force, and restores with force", async () => {
  const root = tempDir("brain-restore-");
  try {
    const { dataDir, opencodeDir, configPath } = fakeComposeDataDir(root);
    const created = await createBackup({
      dataDir,
      outputDir: join(root, "out"),
      includeConfig: true,
      opencodeDir,
      configPath,
      runner: backupRunner({ schemaVersion: 15, calls: [] }),
      env: {},
    });

    // Empty target: no reset needed. Cluster roles must be created before pg_restore
    // so ACL entries and RLS policies (which reference brain_reader) can be replayed.
    const state = { schemaVersion: 0, calls: [] as string[][], inputs: [] as string[] };
    const restored = await restoreBackup(created.bundleDir, {
      dataDir,
      runner: backupRunner(state),
      skipMigrate: true,
      appRoot: join(root, "app-without-sql"),
      env: {},
    });
    assert.equal(restored.schemaVersion, 15);
    assert.equal(restored.restoredFiles, created.manifest.files ? Object.keys(created.manifest.files).length : 0);
    assert.ok(state.calls.some((c) => c.includes("pg_restore")));
    const roleSql = state.inputs.find((sql) => sql.includes("CREATE ROLE brain_reader")) ?? "";
    assert.ok(roleSql.includes("CREATE ROLE brain_graph_reader"));
    assert.ok(roleSql.startsWith("DO $") && roleSql.trimEnd().endsWith("$;"));
    assert.ok(roleSql.includes("CREATE ROLE brain NOLOGIN"));
    const restoreCall = state.calls.find((c) => c.includes("pg_restore"))!;
    assert.ok(restoreCall.includes("--no-owner"));
    assert.equal(restoreCall.includes("--no-privileges"), false);
    const restoreIndex = state.calls.findIndex((c) => c.includes("pg_restore"));
    const rolesIndex = state.calls.findIndex((c) => c.includes("psql") && c.includes("postgres"));
    assert.ok(rolesIndex >= 0 && rolesIndex < restoreIndex, "roles are prepared before pg_restore");
    assert.equal(state.calls.some((c) => c.some((a) => a.includes("DROP DATABASE IF EXISTS"))), false);

    // Non-empty target without --force fails before touching the database.
    const busy = { schemaVersion: 15, calls: [] as string[][] };
    await assert.rejects(
      restoreBackup(created.bundleDir, {
        dataDir,
        runner: backupRunner(busy),
        skipMigrate: true,
        appRoot: join(root, "app-without-sql"),
        env: {},
      }),
      /already contains schema version 15/i,
    );
    assert.equal(busy.calls.some((c) => c.includes("pg_restore")), false);

    // With --force the database is reset and restored.
    const forced = { schemaVersion: 15, calls: [] as string[][] };
    const forcedResult = await restoreBackup(created.bundleDir, {
      dataDir,
      force: true,
      runner: backupRunner(forced),
      skipMigrate: true,
      appRoot: join(root, "app-without-sql"),
      env: {},
    });
    assert.equal(forcedResult.schemaVersion, 15);
    assert.ok(forced.calls.some((c) => c.some((a) => a.includes("DROP DATABASE IF EXISTS"))));
    assert.ok(forcedResult.preRestoreBackupDir && existsSync(join(forcedResult.preRestoreBackupDir, "brain.dump")));
    assert.ok(forced.calls.some((c) => c.includes("pg_dump")));

    // Config restore keeps pre-restore copies and only installs managed agents.
    const targetDir = join(root, "target-opencode");
    mkdirSync(join(targetDir, "agents"), { recursive: true });
    writeFileSync(join(targetDir, "brain.json"), "old", "utf8");
    writeFileSync(join(targetDir, "agents", "other.md"), "keep", "utf8");
    const count = restoreBackupConfig(created.bundleDir, targetDir);
    assert.ok(count >= 4);
    assert.equal(readFileSync(join(targetDir, "brain.json.pre-restore"), "utf8"), "old");
    assert.ok(readFileSync(join(targetDir, "brain.json"), "utf8").includes("databaseUrl"));
    assert.equal(readFileSync(join(targetDir, "agents", "other.md"), "utf8"), "keep");
    assert.ok(restoreBackupConfig(created.bundleDir, targetDir) >= 4);
    assert.equal(readFileSync(join(targetDir, "brain.json.pre-restore"), "utf8"), readFileSync(join(targetDir, "brain.json"), "utf8"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup create rejects unsafe database identifiers and missing credentials", async () => {
  const root = tempDir("brain-backup-bad-");
  try {
    const { dataDir } = fakeComposeDataDir(root);
    writeFileSync(
      join(dataDir, ".env"),
      'POSTGRES_USER=brain\nPOSTGRES_DB="bad db"\nPOSTGRES_PASSWORD=secret\n',
      "utf8",
    );
    await assert.rejects(
      createBackup({
        dataDir,
        outputDir: join(root, "out"),
        runner: backupRunner({ schemaVersion: 15, calls: [] }),
        env: {},
      }),
      /Invalid database name/i,
    );
    writeFileSync(join(dataDir, ".env"), "POSTGRES_USER=brain\nPOSTGRES_DB=brain\n", "utf8");
    await assert.rejects(
      createBackup({
        dataDir,
        outputDir: join(root, "out"),
        runner: backupRunner({ schemaVersion: 15, calls: [] }),
        env: {},
      }),
      /Missing database credentials/i,
    );
    writeFileSync(join(dataDir, ".env"), "POSTGRES_USER=brain\nPOSTGRES_DB=brain\nPOSTGRES_PASSWORD=secret\n", "utf8");
    rmSync(join(dataDir, "docker-compose.yml"));
    await assert.rejects(
      createBackup({
        dataDir,
        outputDir: join(root, "out"),
        runner: backupRunner({ schemaVersion: 15, calls: [] }),
        env: {},
      }),
      /Compose file not found/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
