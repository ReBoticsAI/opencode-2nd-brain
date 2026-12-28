// Read-only access helpers for the local OpenCode SQLite database.
// Second Brain never writes to this DB; telemetry and session mining only read it
// from the Windows CLI. Content/tokens never leave the machine except for the
// compact mining digest sent to the OpenCode miner agent (through OpenCode itself).

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BrainError } from "./errors.ts";

export interface OpenCodeModel {
  id: string;
  providerID: string;
  variant: string;
}

export function resolveOpenCodeDbPath(explicit?: string): string {
  const explicitPath = explicit?.trim() || process.env.BRAIN_OPENCODE_DB?.trim();
  if (explicitPath) return explicitPath;
  const dataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share");
  return join(dataHome, "opencode", "opencode.db");
}

export function openOpenCodeReadOnly(explicit?: string): {
  db: DatabaseSync;
  path: string;
  bytes: number;
} {
  const path = resolveOpenCodeDbPath(explicit);
  if (!existsSync(path)) {
    throw new BrainError(
      "config",
      `OpenCode database not found: ${path}. Pass --db <path> or set BRAIN_OPENCODE_DB.`,
    );
  }
  const bytes = statSync(path).size;
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch (error) {
    throw new BrainError("db", `Cannot open OpenCode database ${path}: ${(error as Error).message}`);
  }
  return { db, path, bytes };
}

export function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseModel(raw: unknown): OpenCodeModel {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { id: raw.trim(), providerID: "", variant: "" };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { id: "", providerID: "", variant: "" };
  }
  const obj = value as Record<string, unknown>;
  return {
    id: String(obj.id ?? "").trim(),
    providerID: String(obj.providerID ?? obj.provider ?? "").trim(),
    variant: String(obj.variant ?? "").trim(),
  };
}

export function isoFromMs(value: unknown): string | null {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function utcDayFromMs(value: unknown): string {
  const iso = isoFromMs(value);
  if (iso) return iso.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

export function modelLabel(model: Pick<OpenCodeModel, "id" | "providerID" | "variant">): string {
  const provider = model.providerID ? `${model.providerID}/` : "";
  return `${provider}${model.id || "(unknown)"}${model.variant ? `#${model.variant}` : ""}`;
}
