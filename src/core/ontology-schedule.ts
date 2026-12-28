// Scheduled ontology maintenance phase (schema v13).
//
// Runs at most once per interval per active ontology source (default 24h) and
// can react earlier when the source schema fingerprint changes. The schedule is
// owned by the server plugin, not by every idle dream session. Each run:
//   introspect -> schema fingerprint compare -> profile if stale -> compile
//   with ontology-builder at #max (`ontology.compileModel`, trigger scheduled).
// Compile drafts are auto-enqueued for Council by the compile pipeline.
// Single-flight uses a Postgres advisory lock plus per-source active-run check.

import type { Pool } from "pg";
import { BrainError, errorMessage } from "./errors.ts";
import { createNotification } from "./notifications.ts";
import { autonomousCouncilActive } from "./council-alerts.ts";
import { recordAudit } from "./memory.ts";
import { redactSecrets, sha256 } from "./text.ts";
import {
  compileOntologySource,
  introspectOntologySource,
  profileOntologySource,
  type CompileOptions,
  type CompileSummary,
} from "./ontology-catalog.ts";
import {
  loadOntologyConfig,
  loadOntologySource,
  sanitizeSourceError,
  withSourceClient,
  type OntologyConfig,
  type OntologySourceView,
} from "./ontology.ts";

const PROFILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ERROR_BACKOFF_MS = 60 * 60 * 1000;

export interface OntologyScheduleSourceResult {
  slug: string;
  action: "compiled" | "skipped_unchanged" | "skipped_active" | "skipped_backoff" | "skipped_not_due" | "error";
  schemaChanged: boolean;
  fingerprintShort: string | null;
  compileRunId?: string | null;
  created?: CompileSummary["created"];
  warnings?: string[];
  error?: string;
}

export interface OntologyScheduleResult {
  checked: number;
  compiled: number;
  skipped: number;
  errors: number;
  results: OntologyScheduleSourceResult[];
  locked?: boolean;
}

export interface OntologyScheduleOptions {
  config?: OntologyConfig;
  now?: Date;
  force?: boolean;
  forceCompile?: boolean;
  runner?: CompileOptions["runner"];
  /** Test hook: override source metadata fingerprint computation. */
  fingerprint?: (source: OntologySourceView) => Promise<string>;
  /** Optional filter for one source (tests or targeted manual runs). */
  sourceSlug?: string;
  limit?: number;
}

export async function computeSchemaFingerprint(source: OntologySourceView): Promise<string> {
  const schemas = source.allowedSchemas.length ? source.allowedSchemas : ["public"];
  const meta = await withSourceClient(source, 10_000, async (client) => {
    const tables = await client.query<any>(
      `SELECT n.nspname AS schema_name, c.relname AS table_name, c.relkind AS kind,
              COALESCE(obj_description(c.oid, 'pg_class'), '') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'v', 'm')
        ORDER BY n.nspname, c.relname`,
      [schemas],
    );
    const columns = await client.query<any>(
      `SELECT n.nspname AS schema_name, c.relname AS table_name, a.attname AS column_name,
              format_type(a.atttypid, a.atttypmod) AS data_type, a.attnotnull AS not_null,
              COALESCE(col_description(c.oid, a.attnum), '') AS comment
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'v', 'm')
        ORDER BY n.nspname, c.relname, a.attnum`,
      [schemas],
    );
    const constraints = await client.query<any>(
      `SELECT n.nspname AS schema_name, c.relname AS table_name, con.conname AS constraint_name,
              pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[]) AND con.contype IN ('p', 'f', 'u')
        ORDER BY n.nspname, c.relname, con.conname`,
      [schemas],
    );
    return { tables: tables.rows, columns: columns.rows, constraints: constraints.rows };
  });
  return sha256(JSON.stringify(meta));
}

interface ScheduleSourceRow {
  id: string;
  slug: string;
  status: string;
  schema_fingerprint: string | null;
  last_scheduled_compile_at: unknown;
  last_scheduled_check_at: unknown;
  metadata: Record<string, unknown> | null;
}

function toIsoDate(value: unknown): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

async function setScheduleState(
  pool: Pool,
  sourceId: string,
  patch: {
    schemaFingerprint?: string | null;
    lastScheduledCompileAt?: boolean;
    lastScheduledCheckAt?: boolean;
    scheduler: Record<string, unknown>;
  },
): Promise<void> {
  const sets: string[] = ["metadata = metadata || $2::jsonb", "updated_at = now()"];
  if (patch.schemaFingerprint !== undefined) sets.push("schema_fingerprint = $3");
  if (patch.lastScheduledCompileAt) sets.push("last_scheduled_compile_at = now()");
  if (patch.lastScheduledCheckAt) sets.push("last_scheduled_check_at = now()");
  const params: unknown[] = [
    sourceId,
    JSON.stringify({ scheduler: patch.scheduler }),
  ];
  if (patch.schemaFingerprint !== undefined) params.push(patch.schemaFingerprint);
  await pool.query(`UPDATE ontology_sources SET ${sets.join(", ")} WHERE id = $1`, params);
}

export async function sweepOntologySchedule(
  pool: Pool,
  options: OntologyScheduleOptions = {},
): Promise<OntologyScheduleResult> {
  const cfg = options.config ?? loadOntologyConfig();
  const out: OntologyScheduleResult = { checked: 0, compiled: 0, skipped: 0, errors: 0, results: [] };
  if (!cfg.scheduledEnabled && !options.force) {
    return { ...out, locked: false };
  }
  const now = options.now ?? new Date();
  const intervalMs = Math.max(1, cfg.scheduleIntervalHours) * 60 * 60 * 1000;
  const fpFn = options.fingerprint ?? computeSchemaFingerprint;

  // Global single-flight across scheduler instances.
  let lockClient;
  try {
    lockClient = await pool.connect();
  } catch (error) {
    out.errors += 1;
    out.results.push({
      slug: "*",
      action: "error",
      schemaChanged: false,
      fingerprintShort: null,
      error: `lock connection failed: ${sanitizeSourceError(error)}`,
    });
    return out;
  }
  let locked = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext('brain_ontology_scheduler')) AS locked",
    );
    locked = Boolean(lockRes.rows[0]?.locked);
    if (!locked) return { ...out, locked: true };

    const sources = await pool.query<ScheduleSourceRow>(
      `SELECT id, slug, status, schema_fingerprint, last_scheduled_compile_at, last_scheduled_check_at, metadata
         FROM ontology_sources
        WHERE status = 'active' AND ($1::text IS NULL OR slug = $1)
        ORDER BY slug`,
      [options.sourceSlug?.trim() || null],
    );
    const limit = Math.min(Math.max(Math.round(Number(options.limit ?? 25)) || 25, 1), 100);
    for (const row of sources.rows.slice(0, limit)) {
      out.checked += 1;
      let source: OntologySourceView;
      try {
        source = await loadOntologySource(pool, row.id);
      } catch (error) {
        out.errors += 1;
        out.results.push({
          slug: row.slug,
          action: "error",
          schemaChanged: false,
          fingerprintShort: null,
          error: sanitizeSourceError(error),
        });
        continue;
      }
      const lastCheck = toIsoDate(row.last_scheduled_check_at);
      const dueByInterval = !lastCheck || now.getTime() - lastCheck.getTime() >= intervalMs;
      const meta = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
      const prevScheduler = meta.scheduler && typeof meta.scheduler === "object" ? (meta.scheduler as Record<string, unknown>) : {};
      if (!options.force && !dueByInterval && !cfg.scheduleOnSchemaChange) {
        out.skipped += 1;
        out.results.push({
          slug: source.slug,
          action: "skipped_not_due",
          schemaChanged: false,
          fingerprintShort: null,
        });
        continue;
      }

      let fingerprint: string;
      try {
        fingerprint = await fpFn(source);
      } catch (error) {
        const message = sanitizeSourceError(error);
        out.errors += 1;
        out.results.push({
          slug: source.slug,
          action: "error",
          schemaChanged: false,
          fingerprintShort: null,
          error: message,
        });
        await setScheduleState(pool, source.id, {
          lastScheduledCheckAt: true,
          scheduler: {
            ...prevScheduler,
            lastCheckAt: now.toISOString(),
            lastResult: "error",
            lastError: message.slice(0, 300),
          },
        }).catch(() => undefined);
        await recordAudit(pool, {
          agentId: "council",
          action: "ontology_schedule_run",
          scopeSlug: source.scopeSlug,
          allowed: false,
          detail: { sourceId: source.id, slug: source.slug, result: "error", error: message.slice(0, 200) },
        }).catch(() => undefined);
        continue;
      }
      const schemaChanged = Boolean(row.schema_fingerprint && row.schema_fingerprint !== fingerprint);
      const firstFingerprint = !row.schema_fingerprint;
      if (!options.force && !dueByInterval && !schemaChanged) {
        out.skipped += 1;
        out.results.push({
          slug: source.slug,
          action: "skipped_not_due",
          schemaChanged: false,
          fingerprintShort: fingerprint.slice(0, 12),
        });
        continue;
      }

      // Per-source single-flight: never start while a compile is queued/running.
      const activeCompile = await pool.query<{ id: string }>(
        "SELECT id FROM ontology_compile_runs WHERE source_id = $1 AND status IN ('queued','running') LIMIT 1",
        [source.id],
      );
      if (activeCompile.rows[0]) {
        out.skipped += 1;
        out.results.push({
          slug: source.slug,
          action: "skipped_active",
          schemaChanged,
          fingerprintShort: fingerprint.slice(0, 12),
          compileRunId: activeCompile.rows[0].id,
        });
        continue;
      }

      const lastRunRes = await pool.query<any>(
        `SELECT id, status, finished_at, error FROM ontology_compile_runs
          WHERE source_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [source.id],
      );
      const lastRun = lastRunRes.rows[0];
      const lastRunFinished = toIsoDate(lastRun?.finished_at);
      const inErrorBackoff =
        lastRun?.status === "error" &&
        lastRunFinished !== null &&
        now.getTime() - lastRunFinished.getTime() < ERROR_BACKOFF_MS;
      if (inErrorBackoff && !options.force) {
        out.skipped += 1;
        out.results.push({
          slug: source.slug,
          action: "skipped_backoff",
          schemaChanged,
          fingerprintShort: fingerprint.slice(0, 12),
          compileRunId: lastRun?.id ?? null,
        });
        continue;
      }
      const lastRunSucceeded =
        lastRun && ["succeeded", "needs_review", "no_candidates"].includes(String(lastRun.status));
      const unchanged = row.schema_fingerprint === fingerprint;
      const skipCompile =
        !options.force &&
        !options.forceCompile &&
        !schemaChanged &&
        unchanged &&
        lastRunSucceeded;
      if (skipCompile) {
        // Unchanged schema and no pending drafts: do not burn #max tokens.
        await setScheduleState(pool, source.id, {
          schemaFingerprint: fingerprint,
          lastScheduledCheckAt: true,
          scheduler: {
            ...prevScheduler,
            lastCheckAt: now.toISOString(),
            lastResult: "skipped_unchanged",
            lastFingerprint: fingerprint.slice(0, 16),
            lastRunId: lastRun?.id ?? null,
          },
        }).catch(() => undefined);
        await recordAudit(pool, {
          agentId: "council",
          action: "ontology_schedule_run",
          scopeSlug: source.scopeSlug,
          allowed: true,
          detail: {
            sourceId: source.id,
            slug: source.slug,
            result: "skipped_unchanged",
            schemaChanged: false,
            lastRunId: lastRun?.id ?? null,
          },
        }).catch(() => undefined);
        out.skipped += 1;
        out.results.push({
          slug: source.slug,
          action: "skipped_unchanged",
          schemaChanged: false,
          fingerprintShort: fingerprint.slice(0, 12),
          compileRunId: lastRun?.id ?? null,
        });
        continue;
      }

      const warnings: string[] = [];
      const lastIntrospected = toIsoDate(source.lastIntrospectedAt);
      if (
        schemaChanged ||
        firstFingerprint ||
        !lastIntrospected ||
        Number(source.entityCount ?? 0) === 0
      ) {
        try {
          await introspectOntologySource(pool, source.slug, "council");
        } catch (error) {
          const message = sanitizeSourceError(error);
          warnings.push(`introspect: ${message}`);
        }
      }
      const lastProfiled = toIsoDate(source.lastProfiledAt);
      const profileStale =
        !lastProfiled ||
        schemaChanged ||
        firstFingerprint ||
        now.getTime() - lastProfiled.getTime() > PROFILE_MAX_AGE_MS;
      if (profileStale) {
        try {
          await profileOntologySource(pool, source.slug, { actor: "council" });
        } catch (error) {
          warnings.push(`profile: ${sanitizeSourceError(error)}`);
        }
      }

      try {
        const compiled = await compileOntologySource(pool, source.slug, {
          trigger: "scheduled",
          model: cfg.compileModel,
          actor: "council",
          runner: options.runner,
          force: Boolean(schemaChanged || options.forceCompile),
        });
        const runRecord = compiled.run && typeof compiled.run === "object" ? compiled.run : {};
        const runId = typeof runRecord.id === "string" ? runRecord.id : null;
        const runStatus = String(runRecord.status ?? "unknown");
        await setScheduleState(pool, source.id, {
          schemaFingerprint: fingerprint,
          lastScheduledCompileAt: true,
          lastScheduledCheckAt: true,
          scheduler: {
            ...prevScheduler,
            lastCheckAt: now.toISOString(),
            lastScheduledCompileAt: now.toISOString(),
            lastResult: runStatus,
            lastRunId: runId,
            lastModel: cfg.compileModel,
            lastFingerprint: fingerprint.slice(0, 16),
            schemaChanged,
            ...(compiled.warnings.length ? { lastWarnings: compiled.warnings.slice(0, 5) } : {}),
          },
        }).catch(() => undefined);
        const createdTotal =
          compiled.created.terms +
          compiled.created.sqlAttributes +
          compiled.created.joins +
          compiled.created.columnDescriptions;
        if (createdTotal === 0 && !autonomousCouncilActive()) {
          await createNotification(pool, {
            kind: "ontology_compile",
            title: `Scheduled ontology compile: ${source.slug} (${runStatus})`,
            body: `${source.name}: no new candidates from the scheduled ${cfg.compileModel} compile.`,
            scopeSlug: source.scopeSlug,
            deepLink: { view: "ontology", tab: "ontology", source: source.slug },
            dedupeKey: `ontology_schedule:${runId ?? `${source.id}:${now.toISOString()}`}`,
            priority: 3,
            payload: {
              runId,
              sourceSlug: source.slug,
              trigger: "scheduled",
              schemaChanged,
              model: cfg.compileModel,
              created: compiled.created,
              skipped: compiled.skipped,
            },
          }).catch(() => undefined);
        }
        await recordAudit(pool, {
          agentId: "council",
          action: "ontology_schedule_run",
          scopeSlug: source.scopeSlug,
          allowed: true,
          detail: {
            sourceId: source.id,
            slug: source.slug,
            result: runStatus,
            runId,
            model: cfg.compileModel,
            schemaChanged,
            created: compiled.created,
            skipped: compiled.skipped,
            warnings: [...warnings, ...compiled.warnings].slice(0, 6),
          },
        }).catch(() => undefined);
        out.compiled += 1;
        out.results.push({
          slug: source.slug,
          action: "compiled",
          schemaChanged,
          fingerprintShort: fingerprint.slice(0, 12),
          compileRunId: runId,
          created: compiled.created,
          warnings: [...warnings, ...compiled.warnings],
        });
      } catch (error) {
        const conflict = error instanceof BrainError && error.code === "conflict";
        if (conflict) {
          out.skipped += 1;
          out.results.push({
            slug: source.slug,
            action: "skipped_active",
            schemaChanged,
            fingerprintShort: fingerprint.slice(0, 12),
            error: redactSecrets(errorMessage(error)),
          });
          continue;
        }
        const message = sanitizeSourceError(error);
        out.errors += 1;
        out.results.push({
          slug: source.slug,
          action: "error",
          schemaChanged,
          fingerprintShort: fingerprint.slice(0, 12),
          warnings,
          error: message,
        });
        await setScheduleState(pool, source.id, {
          lastScheduledCheckAt: true,
          scheduler: {
            ...prevScheduler,
            lastCheckAt: now.toISOString(),
            lastResult: "error",
            lastError: message.slice(0, 300),
            schemaChanged,
          },
        }).catch(() => undefined);
        await recordAudit(pool, {
          agentId: "council",
          action: "ontology_schedule_run",
          scopeSlug: source.scopeSlug,
          allowed: false,
          detail: {
            sourceId: source.id,
            slug: source.slug,
            result: "error",
            schemaChanged,
            error: message.slice(0, 200),
            warnings: warnings.slice(0, 4),
          },
        }).catch(() => undefined);
      }
    }
    return out;
  } finally {
    if (locked) {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext('brain_ontology_scheduler'))").catch(() => undefined);
    }
    lockClient.release();
  }
}

export function startOntologyScheduler(
  pool: Pool,
  options: OntologyScheduleOptions & { pollMs?: number } = {},
): () => Promise<void> {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const tick = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      await sweepOntologySchedule(pool, options);
    } catch (error) {
      console.error(`[brain] ontology schedule warning: ${redactSecrets(errorMessage(error)).slice(0, 240)}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const envPoll = Number(process.env.BRAIN_ONTOLOGY_SCHEDULE_POLL_MS ?? 0);
  const pollMs = Math.min(
    Math.max(Math.floor(Number(options.pollMs ?? envPoll ?? 900_000)) || 900_000, 30_000),
    3_600_000,
  );
  timer = setInterval(() => {
    void tick();
  }, pollMs);
  timer.unref?.();
  return async () => {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
