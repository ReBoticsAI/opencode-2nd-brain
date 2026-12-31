// Cross-platform logical backup/restore for the Dockerized Postgres stack.
// Uses pg_dump/pg_restore inside the brain-pg container, so host Postgres
// binaries are not required.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { seedDefaults } from "./seed.ts";
import { resolveAppPaths, writeJsonAtomic, readJsonFile, readEnvFile, writeFileAtomic, postgresUrlFromEnv } from "./app-paths.ts";

export interface CommandResult {
  status: number | null;
  stdout: Buffer;
  stderr: string;
  error?: Error;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string; input?: Buffer | string; timeoutMs?: number },
) => CommandResult;

export const defaultCommandRunner: CommandRunner = (command, args, options = {}) => {
  const res = spawnSync(command, args, {
    cwd: options.cwd,
    input: options.input,
    encoding: "buffer",
    timeout: options.timeoutMs ?? 10 * 60_000,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: res.status,
    stdout: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout ?? ""),
    stderr: Buffer.isBuffer(res.stderr) ? res.stderr.toString("utf8") : String(res.stderr ?? ""),
    ...(res.error ? { error: res.error } : {}),
  };
};

export interface ComposeContext {
  dataDir: string;
  composeFile: string;
  envFile: string;
  projectName: string;
  env: Record<string, string>;
}

export function resolveComposeContext(options: {
  dataDir?: string;
  projectName?: string;
  env?: NodeJS.ProcessEnv;
} = {}): ComposeContext {
  const paths = resolveAppPaths({ dataDir: options.dataDir, env: options.env });
  const env = readEnvFile(paths.envFile);
  return {
    dataDir: paths.dataDir,
    composeFile: paths.composeFile,
    envFile: paths.envFile,
    projectName: options.projectName || env.SECOND_BRAIN_COMPOSE_PROJECT || "second-brain",
    env,
  };
}

export function composeArgs(ctx: ComposeContext, rest: string[]): string[] {
  return ["compose", "-f", ctx.composeFile, "--project-name", ctx.projectName, "--env-file", ctx.envFile, ...rest];
}

export function runCompose(
  ctx: ComposeContext,
  rest: string[],
  options: { input?: Buffer | string; runner?: CommandRunner; timeoutMs?: number } = {},
): CommandResult {
  const runner = options.runner ?? defaultCommandRunner;
  return runner("docker", composeArgs(ctx, rest), { input: options.input, timeoutMs: options.timeoutMs });
}

function fail(message: string): never {
  throw new Error(message);
}

function assertSafeIdentifier(value: string, label: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) fail(`Invalid ${label} identifier: ${value}`);
  return value;
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

export interface BackupManifest {
  format: "second-brain-backup-v1";
  createdAt: string;
  appVersion: string;
  schemaVersion: number;
  database: string;
  user: string;
  dumpFile: string;
  dumpBytes: number;
  dumpSha256: string;
  configIncluded: boolean;
  files: Record<string, { bytes: number; sha256: string }>;
}

export interface CreateBackupOptions {
  dataDir?: string;
  projectName?: string;
  outputDir?: string;
  includeConfig?: boolean;
  opencodeDir?: string;
  configPath?: string;
  appRoot?: string;
  appVersion?: string;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
}

export interface CreateBackupResult {
  bundleDir: string;
  manifest: BackupManifest;
  manifestPath: string;
}

function querySchemaVersion(ctx: ComposeContext, user: string, db: string, runner?: CommandRunner): number {
  const res = runCompose(
    ctx,
    [
      "exec",
      "-T",
      "brain-pg",
      "psql",
      "-U",
      user,
      "-d",
      db,
      "-Atc",
      "select coalesce(max(version), 0) from schema_migrations",
    ],
    { runner },
  );
  if (res.status !== 0) return 0;
  const n = Number(res.stdout.toString("utf8").trim());
  return Number.isFinite(n) ? n : 0;
}

export async function createBackup(options: CreateBackupOptions = {}): Promise<CreateBackupResult> {
  const ctx = resolveComposeContext({ dataDir: options.dataDir, projectName: options.projectName, env: options.env });
  const user = assertSafeIdentifier(ctx.env.POSTGRES_USER || "brain", "database user");
  const db = assertSafeIdentifier(ctx.env.POSTGRES_DB || "brain", "database name");
  if (!ctx.env.POSTGRES_PASSWORD) fail(`Missing database credentials in ${ctx.envFile}`);
  if (!existsSync(ctx.composeFile)) fail(`Compose file not found at ${ctx.composeFile}. Run setup first.`);
  const runner = options.runner ?? defaultCommandRunner;
  const dump = runCompose(ctx, ["exec", "-T", "brain-pg", "pg_dump", "-U", user, "-d", db, "-Fc"], {
    runner,
    timeoutMs: 10 * 60_000,
  });
  if (dump.status !== 0 || dump.stdout.length === 0) {
    fail(`pg_dump failed: ${dump.stderr || dump.error?.message || "unknown error"}`);
  }
  const bundleRoot = options.outputDir ? resolve(options.outputDir) : join(ctx.dataDir, "backups");
  const bundleDir = join(bundleRoot, `brain-backup-${timestamp()}`);
  mkdirSync(bundleDir, { recursive: true, mode: 0o700 });
  const dumpPath = join(bundleDir, "brain.dump");
  writeFileSync(dumpPath, dump.stdout, { mode: 0o600 });
  const files: Record<string, { bytes: number; sha256: string }> = {};
  files["brain.dump"] = { bytes: dump.stdout.length, sha256: sha256File(dumpPath) };

  let configIncluded = false;
  if (options.includeConfig) {
    const paths = resolveAppPaths({ dataDir: options.dataDir, opencodeDir: options.opencodeDir, configPath: options.configPath, env: options.env });
    const configDir = join(bundleDir, "config");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const candidates: Array<[string, string]> = [
      [paths.configPath, "brain.json"],
      [join(paths.opencodeDir, "opencode.json"), "opencode.json"],
      [join(paths.opencodeDir, "AGENTS.md"), "AGENTS.md"],
    ];
    const agentsDir = join(paths.opencodeDir, "agents");
    if (existsSync(agentsDir)) {
      for (const name of readdirSync(agentsDir)) {
        if (/^(council-.*|dreamer|ontology-builder|memory-judge)\.md$/.test(name)) {
          candidates.push([join(agentsDir, name), `agents/${name}`]);
        }
      }
    }
    for (const [src, rel] of candidates) {
      if (!existsSync(src)) continue;
      const dest = join(configDir, rel);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      copyFileSync(src, dest);
      try {
        chmodSync(dest, 0o600);
      } catch {
        // best effort on Windows
      }
      const st = statSync(dest);
      files[`config/${rel}`] = { bytes: st.size, sha256: sha256File(dest) };
      configIncluded = true;
    }
  }

  const manifest: BackupManifest = {
    format: "second-brain-backup-v1",
    createdAt: new Date().toISOString(),
    appVersion: options.appVersion || "0.2.11",
    schemaVersion: querySchemaVersion(ctx, user, db, runner),
    database: db,
    user,
    dumpFile: "brain.dump",
    dumpBytes: dump.stdout.length,
    dumpSha256: files["brain.dump"].sha256,
    configIncluded,
    files,
  };
  const manifestPath = join(bundleDir, "manifest.json");
  writeJsonAtomic(manifestPath, manifest, 0o600);
  const sums = Object.entries(files)
    .map(([rel, info]) => `${info.sha256}  ${rel}`)
    .join("\n");
  writeFileAtomic(join(bundleDir, "SHA256SUMS"), `${sums}\n`, 0o600);
  return { bundleDir, manifest, manifestPath };
}

export interface RestoreBackupOptions {
  dataDir?: string;
  projectName?: string;
  force?: boolean;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  appRoot?: string;
  skipMigrate?: boolean;
}

export interface RestoreBackupResult {
  bundleDir: string;
  manifest: BackupManifest;
  restoredFiles: number;
  schemaVersion: number;
  /** Snapshot of the overwritten database when --force replaced a non-empty DB. */
  preRestoreBackupDir?: string | null;
}

export function readBackupManifest(bundleDir: string): BackupManifest {
  const path = join(resolve(bundleDir), "manifest.json");
  const manifest = readJsonFile<BackupManifest>(path);
  if (!manifest || manifest.format !== "second-brain-backup-v1") {
    fail(`Not a Second Brain backup bundle (missing/invalid manifest.json): ${bundleDir}`);
  }
  for (const [rel, info] of Object.entries(manifest.files || {})) {
    const file = join(resolve(bundleDir), rel);
    if (!existsSync(file)) fail(`Backup file missing: ${rel}`);
    const actual = sha256File(file);
    if (actual !== info.sha256) fail(`Checksum mismatch for ${rel}`);
  }
  return manifest;
}

export async function restoreBackup(bundleDir: string, options: RestoreBackupOptions = {}): Promise<RestoreBackupResult> {
  const sourceDir = resolve(bundleDir);
  const manifest = readBackupManifest(sourceDir);
  const ctx = resolveComposeContext({ dataDir: options.dataDir, projectName: options.projectName, env: options.env });
  const user = assertSafeIdentifier(ctx.env.POSTGRES_USER || manifest.user || "brain", "database user");
  const db = assertSafeIdentifier(ctx.env.POSTGRES_DB || manifest.database || "brain", "database name");
  if (!existsSync(ctx.composeFile)) fail(`Compose file not found at ${ctx.composeFile}. Run setup first.`);
  const runner = options.runner ?? defaultCommandRunner;

  // Ensure the container is running (does not rebuild).
  const up = runCompose(ctx, ["up", "-d"], { runner });
  if (up.status !== 0) fail(`Could not start database container: ${up.stderr || up.error?.message || "unknown error"}`);

  // Roles are cluster-level objects and are NOT included in pg_dump output.
  // A fresh Docker volume on a new machine has none of them, so create them
  // before pg_restore replays RLS policies, function grants and ACL entries.
  const restoreUser = assertSafeIdentifier(manifest.user || user, "backup user");
  const roleNames = Array.from(new Set([user, restoreUser, "brain_reader", "brain_graph_reader"]));
  const roleStatements = roleNames
    .map(
      (role) => `  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
    CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;`,
    )
    .join("\n");
  const rolesSql = `DO $$
BEGIN
${roleStatements}
END
$$;`;
  const roles = runCompose(
    ctx,
    ["exec", "-T", "brain-pg", "psql", "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    { runner, input: rolesSql, timeoutMs: 2 * 60_000 },
  );
  if (roles.status !== 0) {
    fail(`Could not prepare restore roles: ${roles.stderr || roles.error?.message || "unknown error"}`);
  }

  // Check whether the target DB already has schema history.
  const current = querySchemaVersion(ctx, user, db, runner);
  if (current > 0 && !options.force) {
    fail(`Target database already contains schema version ${current}. Re-run with --force to overwrite (backup first).`);
  }
  let preRestoreBackupDir: string | null = null;
  if (current > 0 && options.force) {
    // Never destroy an existing brain without a fresh logical snapshot.
    const safety = await createBackup({
      dataDir: options.dataDir,
      projectName: options.projectName,
      runner,
      env: options.env,
      appRoot: options.appRoot,
      appVersion: `pre-restore-${current}`,
    });
    preRestoreBackupDir = safety.bundleDir;
  }
  if (current > 0 || options.force) {
    const reset = runCompose(
      ctx,
      [
        "exec",
        "-T",
        "brain-pg",
        "psql",
        "-U",
        user,
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);`,
        "-c",
        `CREATE DATABASE "${db}" OWNER "${user}";`,
      ],
      { runner },
    );
    if (reset.status !== 0) fail(`Could not reset database: ${reset.stderr || reset.error?.message || "unknown error"}`);
  }

  const dump = readFileSync(join(sourceDir, manifest.dumpFile || "brain.dump"));
  const restore = runCompose(
    ctx,
    // Keep privileges: RLS policies and read-only role grants are restored from the dump.
    ["exec", "-T", "brain-pg", "pg_restore", "-U", user, "-d", db, "--no-owner"],
    { runner, input: dump, timeoutMs: 15 * 60_000 },
  );
  if (restore.status !== 0) {
    fail(`pg_restore failed: ${restore.stderr || restore.error?.message || "unknown error"}`);
  }

  // Re-register pgGraph tables/registrations after logical restore (relation OIDs change).
  const setupSqlPath = join(options.appRoot || process.cwd(), "deploy", "scripts", "pggraph-setup.sql");
  if (existsSync(setupSqlPath)) {
    const graphSetup = runCompose(
      ctx,
      ["exec", "-T", "brain-pg", "psql", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1"],
      { runner, input: readFileSync(setupSqlPath), timeoutMs: 5 * 60_000 },
    );
    if (graphSetup.status !== 0) {
      fail(`pgGraph setup after restore failed: ${graphSetup.stderr || graphSetup.error?.message || "unknown error"}`);
    }
  }

  let schema = querySchemaVersion(ctx, user, db, runner);
  if (!options.skipMigrate) {
    const url = postgresUrlFromEnv({ ...ctx.env, POSTGRES_USER: user, POSTGRES_DB: db });
    const pool = new Pool({ connectionString: url });
    try {
      await migrate(pool);
      await seedDefaults(pool);
    } finally {
      await pool.end().catch(() => undefined);
    }
    schema = querySchemaVersion(ctx, user, db, runner);
  }

  return {
    bundleDir: sourceDir,
    manifest,
    restoredFiles: Object.keys(manifest.files || {}).length,
    schemaVersion: schema,
    preRestoreBackupDir,
  };
}

export function restoreBackupConfig(bundleDir: string, opencodeDir: string, configPath?: string, backupSuffix = ".pre-restore"): number {
  const source = join(resolve(bundleDir), "config");
  if (!existsSync(source)) return 0;
  let count = 0;
  const copyWithBackup = (src: string, dest: string) => {
    if (!existsSync(src)) return;
    mkdirSync(dirname(dest), { recursive: true });
    if (existsSync(dest)) copyFileSync(dest, `${dest}${backupSuffix}`);
    copyFileSync(src, dest);
    try {
      chmodSync(dest, 0o600);
    } catch {
      // ignore
    }
    count += 1;
  };
  copyWithBackup(join(source, "brain.json"), configPath || join(opencodeDir, "brain.json"));
  copyWithBackup(join(source, "opencode.json"), join(opencodeDir, "opencode.json"));
  copyWithBackup(join(source, "AGENTS.md"), join(opencodeDir, "AGENTS.md"));
  const agents = join(source, "agents");
  if (existsSync(agents)) {
    for (const name of readdirSync(agents)) {
      if (/\.md$/.test(name)) copyWithBackup(join(agents, name), join(opencodeDir, "agents", name));
    }
  }
  return count;
}

export function randomPassword(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}
