// pgGraph Stage A read path: certified ontology_links surfaced alongside memory.
// Only certified ontology objects on active sources are exposed; pending,
// rejected or deprecated drafts never leak into context, answerability, or
// Council evidence. Scope/sensitivity uses the same policy as memory reads.

import type { Queryable } from "./db.ts";
import { canReadItem, type Access } from "./policy.ts";
import { redactSecrets } from "./text.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CertifiedOntologyKind = "term" | "sql_attribute" | "join";

export interface CertifiedOntologyLink {
  ontologyKind: CertifiedOntologyKind;
  ontologyId: string;
  termId: string | null;
  slug: string;
  name: string;
  definition: string;
  version: number | null;
  certifiedBy: string | null;
  sourceSlug: string;
  relation: string;
  note: string;
  scopeId: string;
  sensitivity: number;
  targetKind: "item" | "page";
  targetId: string;
}

export interface LinkedOntologyTarget {
  targetKind: "item" | "page";
  targetId: string;
}

function mapCertifiedLinkRow(row: any, targetKind: "item" | "page", targetId: string): CertifiedOntologyLink | null {
  if (row.ontology_kind === "term") {
    if (row.term_status !== "certified" || row.term_source_status !== "active") return null;
    const scopeId = String(row.term_scope_id ?? "");
    const sensitivity = Number(row.term_sensitivity ?? 0);
    const slug = String(row.term_slug ?? "");
    return {
      ontologyKind: "term",
      ontologyId: String(row.term_id),
      termId: String(row.term_id),
      slug,
      name: String(row.term_name ?? slug),
      definition: redactSecrets(String(row.term_definition ?? "")).slice(0, 800),
      version: row.term_version === null || row.term_version === undefined ? null : Number(row.term_version),
      certifiedBy: row.term_certified_by ?? null,
      sourceSlug: String(row.term_source_slug ?? ""),
      relation: String(row.relation ?? "rationale"),
      note: redactSecrets(String(row.note ?? "")).slice(0, 240),
      scopeId,
      sensitivity,
      targetKind,
      targetId,
    };
  }
  if (row.ontology_kind === "sql_attribute") {
    if (
      row.attr_status !== "certified" ||
      row.attr_term_status !== "certified" ||
      row.attr_source_status !== "active"
    ) {
      return null;
    }
    const scopeId = String(row.attr_term_scope_id ?? "");
    const sensitivity = Number(row.attr_term_sensitivity ?? 0);
    const slug = String(row.attr_slug ?? "");
    return {
      ontologyKind: "sql_attribute",
      ontologyId: String(row.attr_id),
      termId: row.attr_term_id ? String(row.attr_term_id) : null,
      slug,
      name: String(row.attr_name ?? slug),
      definition: redactSecrets(String(row.attr_definition ?? "")).slice(0, 800),
      version: row.attr_version === null || row.attr_version === undefined ? null : Number(row.attr_version),
      certifiedBy: row.attr_certified_by ?? null,
      sourceSlug: String(row.attr_source_slug ?? ""),
      relation: String(row.relation ?? "rationale"),
      note: redactSecrets(String(row.note ?? "")).slice(0, 240),
      scopeId,
      sensitivity,
      targetKind,
      targetId,
    };
  }
  if (row.ontology_kind === "join") {
    if (
      row.join_status !== "certified" ||
      row.join_source_status !== "active" ||
      !row.join_source_id ||
      row.left_entity_source_id !== row.join_source_id ||
      row.right_entity_source_id !== row.join_source_id ||
      row.left_entity_status !== "active" ||
      row.right_entity_status !== "active"
    ) {
      return null;
    }
    const scopeId = String(row.join_scope_id ?? "");
    const sourceSensitivity = Number(row.join_sensitivity ?? 0);
    const sensitivity = Math.max(
      sourceSensitivity,
      row.left_entity_sensitivity === null || row.left_entity_sensitivity === undefined
        ? sourceSensitivity
        : Number(row.left_entity_sensitivity),
      row.right_entity_sensitivity === null || row.right_entity_sensitivity === undefined
        ? sourceSensitivity
        : Number(row.right_entity_sensitivity),
    );
    const left = `${row.left_schema ?? "?"}.${row.left_table ?? "?"}`;
    const right = `${row.right_schema ?? "?"}.${row.right_table ?? "?"}`;
    const name = `${left} -> ${right}`;
    const columns = `${(row.left_columns ?? []).join(",")} = ${(row.right_columns ?? []).join(",")}`;
    const note = redactSecrets(String(row.note ?? "")).slice(0, 240);
    const description = redactSecrets(String(row.join_description ?? "")).slice(0, 800);
    return {
      ontologyKind: "join",
      ontologyId: String(row.join_id),
      termId: null,
      slug: `${left}->${right}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name,
      definition: description || columns,
      version: null,
      certifiedBy: row.join_certified_by ?? null,
      sourceSlug: String(row.join_source_slug ?? ""),
      relation: String(row.relation ?? "rationale"),
      note: note ? `${note} (${columns})` : columns,
      scopeId,
      sensitivity,
      targetKind,
      targetId,
    };
  }
  return null;
}

export async function listCertifiedOntologyLinksForTargets(
  db: Queryable,
  access: Access,
  targets: LinkedOntologyTarget[],
  options: { limitPerTarget?: number; maxTotal?: number } = {},
): Promise<CertifiedOntologyLink[]> {
  const byKey = new Map<string, LinkedOntologyTarget>();
  for (const target of targets) {
    if (!target?.targetId || !UUID_RE.test(target.targetId)) continue;
    if (target.targetKind !== "item" && target.targetKind !== "page") continue;
    byKey.set(`${target.targetKind}:${target.targetId}`, target);
  }
  const unique = Array.from(byKey.values());
  if (unique.length === 0) return [];
  const targetKinds = [...new Set(unique.map((t) => t.targetKind))];
  const targetIds = [...new Set(unique.map((t) => t.targetId))];
  const limitPerTarget = Math.min(Math.max(Math.round(Number(options.limitPerTarget ?? 6)) || 6, 1), 20);
  const maxTotal = Math.min(Math.max(Math.round(Number(options.maxTotal ?? 40)) || 40, 1), 120);
  let rows: any[] = [];
  try {
    const res = await db.query<any>(
      `SELECT l.id AS link_id, l.ontology_kind, l.ontology_id, l.target_kind, l.target_id,
              l.relation, l.note, l.created_at,
              t.id AS term_id, t.slug AS term_slug, t.name AS term_name, t.definition AS term_definition,
              t.version AS term_version, t.certified_by AS term_certified_by, t.status AS term_status,
              t.scope_id AS term_scope_id, t.sensitivity AS term_sensitivity,
              ts.slug AS term_source_slug, ts.status AS term_source_status,
              a.id AS attr_id, a.name AS attr_name, a.slug AS attr_slug, a.description AS attr_definition,
              a.version AS attr_version, a.certified_by AS attr_certified_by, a.status AS attr_status,
              at.id AS attr_term_id, at.slug AS attr_term_slug, at.name AS attr_term_name,
              at.status AS attr_term_status, at.certified_by AS attr_term_certified_by,
              at.scope_id AS attr_term_scope_id, at.sensitivity AS attr_term_sensitivity,
              ats.slug AS attr_source_slug, ats.status AS attr_source_status,
              j.id AS join_id, j.description AS join_description, j.certified_by AS join_certified_by,
              j.status AS join_status, j.left_columns, j.right_columns, j.source_id AS join_source_id,
              js.slug AS join_source_slug, js.status AS join_source_status,
              js.scope_id AS join_scope_id, js.sensitivity AS join_sensitivity,
              le.schema_name AS left_schema, le.table_name AS left_table,
              le.status AS left_entity_status, le.sensitivity AS left_entity_sensitivity,
              le.source_id AS left_entity_source_id,
              re.schema_name AS right_schema, re.table_name AS right_table,
              re.status AS right_entity_status, re.sensitivity AS right_entity_sensitivity,
              re.source_id AS right_entity_source_id
         FROM ontology_links l
         LEFT JOIN ontology_terms t ON l.ontology_kind = 'term' AND t.id = l.ontology_id
         LEFT JOIN ontology_sources ts ON ts.id = t.source_id
         LEFT JOIN ontology_sql_attributes a ON l.ontology_kind = 'sql_attribute' AND a.id = l.ontology_id
         LEFT JOIN ontology_terms at ON at.id = a.term_id
         LEFT JOIN ontology_sources ats ON ats.id = at.source_id
         LEFT JOIN ontology_joins j ON l.ontology_kind = 'join' AND j.id = l.ontology_id
         LEFT JOIN ontology_sources js ON js.id = j.source_id
         LEFT JOIN ontology_entities le ON le.id = j.left_entity_id
         LEFT JOIN ontology_entities re ON re.id = j.right_entity_id
        WHERE l.target_kind = ANY($1::text[]) AND l.target_id = ANY($2::uuid[])
          AND l.ontology_kind IN ('term', 'sql_attribute', 'join')
        ORDER BY
          CASE l.ontology_kind WHEN 'term' THEN 0 WHEN 'sql_attribute' THEN 1 ELSE 2 END,
          l.created_at ASC
        LIMIT $3`,
      [targetKinds, targetIds, maxTotal * 4],
    );
    rows = res.rows;
  } catch {
    return [];
  }
  const counts = new Map<string, number>();
  const out: CertifiedOntologyLink[] = [];
  for (const row of rows) {
    const targetKind = row.target_kind as "item" | "page";
    const targetId = String(row.target_id);
    const tkey = `${targetKind}:${targetId}`;
    if (!byKey.has(tkey)) continue;
    const link = mapCertifiedLinkRow(row, targetKind, targetId);
    if (!link) continue;
    if (!access.isOwner && !canReadItem(access, link.scopeId, link.sensitivity)) continue;
    const count = counts.get(tkey) ?? 0;
    if (count >= limitPerTarget) continue;
    counts.set(tkey, count + 1);
    out.push(link);
    if (out.length >= maxTotal) break;
  }
  return out;
}

export function ontologyLinkRef(link: CertifiedOntologyLink): string {
  const version = link.version !== null ? `@v${link.version}` : "";
  return `${link.ontologyKind}:${link.slug}${version}`;
}

export function ontologyLinkLabel(link: CertifiedOntologyLink): string {
  const cert = link.certifiedBy ? `, certified by ${link.certifiedBy}` : "";
  return `${link.ontologyKind}${link.sourceSlug ? ` in ${link.sourceSlug}` : ""}${cert}`;
}
