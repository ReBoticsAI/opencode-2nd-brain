import type { Pool, PoolClient } from "pg";
import { BrainError } from "./errors.ts";
import type { Queryable } from "./db.ts";

export const OWNER_AGENT_ID = "owner";

export interface ScopeInfo {
  id: string;
  slug: string;
  name: string;
  description: string;
  defaultSensitivity: number;
  exportable: boolean;
}

export interface GrantInfo {
  scope: ScopeInfo;
  canRead: boolean;
  canWrite: boolean;
  requireReview: boolean;
  maxSensitivity: number;
}

export interface Access {
  agentId: string;
  isOwner: boolean;
  grants: GrantInfo[];
}

interface ScopeRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  default_sensitivity: number;
  exportable: boolean;
}

function mapScope(row: ScopeRow): ScopeInfo {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    defaultSensitivity: row.default_sensitivity,
    exportable: row.exportable,
  };
}

export async function listScopes(db: Queryable): Promise<ScopeInfo[]> {
  const result = await db.query<ScopeRow>(
    "SELECT id, slug, name, description, default_sensitivity, exportable FROM scopes ORDER BY slug",
  );
  return result.rows.map(mapScope);
}

export async function findScope(db: Queryable, slug: string): Promise<ScopeInfo | null> {
  const result = await db.query<ScopeRow>(
    "SELECT id, slug, name, description, default_sensitivity, exportable FROM scopes WHERE slug = $1",
    [slug],
  );
  const row = result.rows[0];
  return row ? mapScope(row) : null;
}

export async function requireScope(db: Queryable, slug: string): Promise<ScopeInfo> {
  const scope = await findScope(db, slug);
  if (!scope) throw new BrainError("invalid", `Unknown scope: ${slug}`);
  return scope;
}

export async function loadAccess(db: Queryable, agentId: string): Promise<Access> {
  if (!agentId) {
    return { agentId: "", isOwner: false, grants: [] };
  }
  if (agentId === OWNER_AGENT_ID) {
    const scopes = await listScopes(db);
    return {
      agentId,
      isOwner: true,
      grants: scopes.map((scope) => ({
        scope,
        canRead: true,
        canWrite: true,
        requireReview: false,
        maxSensitivity: 4,
      })),
    };
  }

  const result = await db.query<ScopeRow & {
    can_read: boolean;
    can_write: boolean;
    require_review: boolean;
    max_sensitivity: number;
  }>(
    `SELECT s.id, s.slug, s.name, s.description, s.default_sensitivity, s.exportable,
            g.can_read, g.can_write, g.require_review, g.max_sensitivity
       FROM grants g
       JOIN scopes s ON s.id = g.scope_id
      WHERE g.agent_id = $1
        AND (g.can_read OR g.can_write)
      ORDER BY s.slug`,
    [agentId],
  );

  return {
    agentId,
    isOwner: false,
    grants: result.rows.map((row) => ({
      scope: mapScope(row),
      canRead: row.can_read,
      canWrite: row.can_write,
      requireReview: row.require_review,
      maxSensitivity: row.max_sensitivity,
    })),
  };
}

export function ownerAccess(agentId = OWNER_AGENT_ID): Omit<Access, "grants"> & { grants: GrantInfo[] } {
  // Only suitable for callers that do not need scope resolution (tests). Prefer loadAccess(db, OWNER_AGENT_ID).
  return { agentId, isOwner: true, grants: [] };
}

export function readGrants(access: Access): GrantInfo[] {
  return access.grants.filter((grant) => grant.canRead);
}

export function writeGrants(access: Access): GrantInfo[] {
  return access.grants.filter((grant) => grant.canWrite);
}

export function grantForScope(access: Access, scopeId: string): GrantInfo | undefined {
  return access.grants.find((grant) => grant.scope.id === scopeId);
}

export function canReadItem(
  access: Access,
  scopeId: string,
  sensitivity: number,
): boolean {
  if (access.isOwner) return true;
  const grant = grantForScope(access, scopeId);
  return Boolean(grant && grant.canRead && sensitivity <= grant.maxSensitivity);
}

export function canWriteItem(
  access: Access,
  scopeId: string,
  sensitivity: number,
): boolean {
  if (access.isOwner) return true;
  const grant = grantForScope(access, scopeId);
  return Boolean(grant && grant.canWrite && sensitivity <= grant.maxSensitivity);
}

export function assertCanRead(
  access: Access,
  scopeId: string,
  sensitivity: number,
): void {
  if (!canReadItem(access, scopeId, sensitivity)) {
    // Do not reveal whether the item exists in a scope the caller cannot read.
    throw new BrainError("not_found", "Not found.");
  }
}

export function assertCanWrite(
  access: Access,
  scopeId: string,
  sensitivity: number,
): void {
  if (!canWriteItem(access, scopeId, sensitivity)) {
    throw new BrainError("forbidden", "Not permitted.");
  }
}

export function reviewRequired(
  access: Access,
  scopeId: string,
  sensitivity: number,
): boolean {
  if (access.isOwner) return false;
  const grant = grantForScope(access, scopeId);
  if (!grant) return true;
  return grant.requireReview || sensitivity >= 3;
}

export interface AccessFilterArrays {
  scopeIds: string[];
  maxSensitivities: number[];
}

/**
 * Arrays suitable for: EXISTS (SELECT 1 FROM unnest($1::uuid[], $2::smallint[]) AS a(scope_id, max_sens)
 *                              WHERE a.scope_id = c.scope_id AND c.sensitivity <= a.max_sens)
 */
export function readFilterArrays(access: Access): AccessFilterArrays {
  const scopeIds: string[] = [];
  const maxSensitivities: number[] = [];
  for (const grant of access.grants) {
    if (!grant.canRead) continue;
    scopeIds.push(grant.scope.id);
    maxSensitivities.push(grant.maxSensitivity);
  }
  return { scopeIds, maxSensitivities };
}

export function describeAccess(access: Access): string {
  if (access.isOwner) return "owner (all scopes)";
  if (access.grants.length === 0) return "no scopes";
  return access.grants
    .map((grant) => {
      const bits = [grant.canRead ? "r" : "", grant.canWrite ? "w" : ""].filter(Boolean).join("");
      return `${grant.scope.slug}(${bits || "-"}${grant.requireReview ? ",review" : ""})`;
    })
    .join(", ");
}

export type AccessDb = Pool | PoolClient | Queryable;
