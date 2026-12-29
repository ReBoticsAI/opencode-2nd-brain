import type { Pool } from "pg";
import { loadConfig } from "./config.ts";
import { resolveTelemetrySourceId } from "./telemetry.ts";

/**
 * Stable identity for this OpenCode host in the shared brain database.
 * Matches the telemetry source_id so host-local work can be traced back to the
 * machine whose OpenCode SQLite database owns the session.
 */
export function resolveLocalSourceId(explicit?: string): string {
  if (explicit?.trim()) return resolveTelemetrySourceId(explicit);
  try {
    return resolveTelemetrySourceId(loadConfig().telemetry.sourceId);
  } catch {
    return resolveTelemetrySourceId();
  }
}

/** True when telemetry metadata says this OpenCode session belongs to another host. */
export async function sessionOwnedByOtherSource(
  pool: Pool,
  sessionId: string,
  localSourceId: string,
): Promise<boolean> {
  try {
    const res = await pool.query<{ source_id: string }>(
      "SELECT DISTINCT source_id FROM telemetry_sessions WHERE session_id = $1",
      [sessionId],
    );
    return res.rows.some((row) => row.source_id && row.source_id !== localSourceId);
  } catch {
    return false;
  }
}
