// In-process automatic telemetry sync scheduler.
// Durable state lives in Postgres (telemetry_sources / telemetry_sync_runs);
// timers only trigger sweeps. Missing local OpenCode DB is skipped quietly.
import { existsSync } from "node:fs";
import type { Pool } from "pg";
import { loadConfig, DEFAULT_TELEMETRY_CONFIG, type TelemetryConfig } from "./config.ts";
import { errorMessage } from "./errors.ts";
import { resolveOpenCodeDbPath } from "./opencode.ts";
import { redactSecrets } from "./text.ts";
import { resolveTelemetrySourceId, syncTelemetry, type TelemetryTrigger } from "./telemetry.ts";

export interface TelemetrySchedulerOptions {
  config?: TelemetryConfig;
  syncFn?: typeof syncTelemetry;
  opencodeDbPath?: string;
  sourceId?: string;
  startupDelayMs?: number;
  intervalMs?: number;
  idleDelayMs?: number;
  minGapMs?: number;
  /** Called after each tick (used for insights scoring/judge/missed-opportunity maintenance). */
  onTick?: () => Promise<void>;
  logger?: (message: string) => void;
  now?: () => number;
}

export interface TelemetrySchedulerHandle {
  stop(): Promise<void>;
  tick(): Promise<void>;
  requestIdleSync(): void;
}

function loadTelemetryConfigSafe(): TelemetryConfig {
  try {
    return loadConfig().telemetry;
  } catch {
    return DEFAULT_TELEMETRY_CONFIG;
  }
}

export function startTelemetryScheduler(
  pool: Pool,
  options: TelemetrySchedulerOptions = {},
): TelemetrySchedulerHandle {
  const config = options.config ?? loadTelemetryConfigSafe();
  const syncFn = options.syncFn ?? syncTelemetry;
  const logger = options.logger ?? ((message: string) => console.warn(message));
  const now = options.now ?? Date.now;
  const sourceId = resolveTelemetrySourceId(options.sourceId ?? config.sourceId, options.opencodeDbPath);
  const intervalMs = Math.max(1_000, Math.floor(options.intervalMs ?? config.syncIntervalMs));
  const idleDelayMs = Math.max(0, Math.floor(options.idleDelayMs ?? config.idleSyncDelayMs));
  const minGapMs = Math.max(0, Math.floor(options.minGapMs ?? config.minIdleSyncGapMs));
  const startupDelayMs = Math.max(0, Math.floor(options.startupDelayMs ?? 12_000));

  let stopped = false;
  let running = false;
  let current: Promise<void> | null = null;
  let lastAutoRunAt = 0;
  let lastNoDbWarnAt = 0;
  let lastErrorWarnAt = 0;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const warnError = (label: string, error: unknown): void => {
    const t = now();
    if (t - lastErrorWarnAt < 60_000) return;
    lastErrorWarnAt = t;
    logger(`[brain] ${label}: ${redactSecrets(errorMessage(error)).slice(0, 240)}`);
  };

  const localDbExists = (): boolean => existsSync(resolveOpenCodeDbPath(options.opencodeDbPath));

  const runSync = async (trigger: TelemetryTrigger): Promise<void> => {
    if (!config.enabled || !config.autoSync) return;
    if (!localDbExists()) {
      const t = now();
      if (t - lastNoDbWarnAt >= 3_600_000) {
        lastNoDbWarnAt = t;
        logger("[brain] telemetry auto-sync skipped: local OpenCode database not found on this host");
      }
      return;
    }
    lastAutoRunAt = now();
    const result = await syncFn(pool, {
      opencodeDbPath: options.opencodeDbPath,
      sourceId,
      trigger,
      force: false,
    });
    if (result.changed) {
      logger(
        `[brain] telemetry ${trigger} sync: ${result.sessions} sessions, ${result.messages} messages, ${result.toolCalls} tool calls (source ${result.sourceId})`,
      );
    }
  };

  const runOnce = async (trigger: "auto" | "idle"): Promise<void> => {
    if (stopped || running) return;
    running = true;
    current = (async () => {
      try {
        if (config.enabled) {
          try {
            await runSync(trigger);
          } catch (error) {
            warnError("telemetry auto-sync warning", error);
          }
          if (options.onTick) {
            try {
              await options.onTick();
            } catch (error) {
              warnError("insights maintenance warning", error);
            }
          }
        }
      } finally {
        running = false;
        current = null;
      }
    })();
    await current;
  };

  const tick = async (): Promise<void> => {
    await runOnce("auto");
  };

  const requestIdleSync = (): void => {
    if (stopped || !config.enabled || !config.autoSync) return;
    if (idleTimer) clearTimeout(idleTimer);
    const t = now();
    const remainingGap = lastAutoRunAt > 0 ? Math.max(0, minGapMs - (t - lastAutoRunAt)) : 0;
    const delay = Math.max(idleDelayMs, remainingGap);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void runOnce("idle");
    }, delay);
    idleTimer.unref?.();
  };

  if (config.enabled) {
    if (config.autoSync && config.syncOnStartup) {
      startupTimer = setTimeout(() => {
        startupTimer = null;
        void runOnce("auto");
      }, startupDelayMs);
      startupTimer.unref?.();
    }
    intervalTimer = setInterval(() => {
      void runOnce("auto");
    }, intervalMs);
    intervalTimer.unref?.();
  }

  return {
    tick,
    requestIdleSync,
    async stop(): Promise<void> {
      stopped = true;
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (intervalTimer) {
        clearInterval(intervalTimer);
        intervalTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (current) await current.catch(() => undefined);
    },
  };
}
