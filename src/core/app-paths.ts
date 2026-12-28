// Cross-platform locations and small filesystem helpers for installer/backup.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface AppPaths {
  home: string;
  opencodeDir: string;
  dataDir: string;
  appDir: string;
  configPath: string;
  envFile: string;
  composeFile: string;
}

export interface PathOptions {
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  opencodeDir?: string;
  dataDir?: string;
  configPath?: string;
}

export function defaultDataDir(options: PathOptions = {}): string {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || join(home, "AppData", "Local");
    return join(base, "second-brain");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "second-brain");
  }
  const base = env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(base, "second-brain");
}

export function defaultOpencodeDir(options: PathOptions = {}): string {
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  return options.opencodeDir || env.OPENCODE_CONFIG_DIR || join(home, ".config", "opencode");
}

export function resolveAppPaths(options: PathOptions = {}): AppPaths {
  const env = options.env ?? process.env;
  const opencodeDir = defaultOpencodeDir(options);
  const dataDir = options.dataDir || env.BRAIN_DATA_DIR || defaultDataDir(options);
  return {
    home: options.home ?? homedir(),
    opencodeDir,
    dataDir,
    appDir: join(dataDir, "app"),
    configPath: options.configPath || env.BRAIN_CONFIG || join(opencodeDir, "brain.json"),
    envFile: join(dataDir, ".env"),
    composeFile: join(dataDir, "docker-compose.yml"),
  };
}

export function readJsonFile<T = unknown>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export function writeFileAtomic(path: string, data: string | Buffer, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, data, { encoding: typeof data === "string" ? "utf8" : undefined, mode: mode ?? 0o600 });
  try {
    renameSync(temp, path);
  } catch {
    writeFileSync(path, data, { encoding: typeof data === "string" ? "utf8" : undefined, mode: mode ?? 0o600 });
    try {
      unlinkSync(temp);
    } catch {
      // ignore
    }
  }
  if (mode !== undefined) {
    try {
      chmodSync(path, mode);
    } catch {
      // Windows permissions are best effort
    }
  }
}

export function writeJsonAtomic(path: string, value: unknown, mode = 0o600): void {
  writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function readEnvFile(path: string): Record<string, string> {
  try {
    if (!existsSync(path)) return {};
    return parseEnvFile(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export function postgresUrlFromEnv(env: Record<string, string>, overridePort?: string | number): string {
  const user = encodeURIComponent(env.POSTGRES_USER || "brain");
  const password = encodeURIComponent(env.POSTGRES_PASSWORD || "");
  const db = encodeURIComponent(env.POSTGRES_DB || "brain");
  const port = String(overridePort ?? env.SECOND_BRAIN_PG_PORT ?? "5546");
  return `postgres://${user}:${password}@127.0.0.1:${port}/${db}`;
}
