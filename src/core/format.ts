import type {
  AnswerabilityResult,
  ContextBundle,
  EdgeView,
  Episode,
  GetResult,
  GraphExploreResult,
  GraphPathResult,
  Item,
  Page,
  RecentEntry,
  SearchHit,
} from "./memory.ts";
import type { OntologySearchHit, TermDetail } from "./ontology.ts";

function shortId(id: string): string {
  return id.slice(0, 8);
}

function dateOnly(iso: string | null | undefined): string {
  if (!iso) return "?";
  return iso.slice(0, 10);
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function verificationLabels(verified: boolean, tags: string[] | undefined | null): string[] {
  const set = new Set(Array.isArray(tags) ? tags.map(String) : []);
  if (verified) set.add("owner_verified");
  const labels: string[] = [];
  if (verified || set.has("owner_verified")) labels.push("verified");
  if (set.has("council_verified")) labels.push("council verified");
  return labels;
}

function verificationSuffix(verified: boolean, tags: string[] | undefined | null): string {
  const labels = verificationLabels(verified, tags);
  return labels.length ? `, ${labels.join(", ")}` : "";
}

function verificationTagsLine(verified: boolean, tags: string[] | undefined | null): string {
  const set = new Set(Array.isArray(tags) ? tags.map(String) : []);
  if (verified) set.add("owner_verified");
  const ordered = ["owner_verified", "council_verified"].filter((tag) => set.has(tag));
  return ordered.length ? `verification_tags: ${ordered.join(", ")}` : "verification_tags: (none)";
}

function formatOntologyLinkLines(links: Array<Record<string, any>> | undefined, withTarget = false): string[] {
  if (!Array.isArray(links) || links.length === 0) return [];
  const lines = ["Certified ontology links:"];
  for (const link of links.slice(0, 12)) {
    const version = link.version !== null && link.version !== undefined ? `@v${link.version}` : "";
    const target = withTarget ? ` -> ${String(link.targetKind ?? link.target_kind)}:${String(link.targetId ?? link.target_id)}` : "";
    const cert = link.certifiedBy ? `, certified by ${String(link.certifiedBy)}` : "";
    lines.push(
      `- [${String(link.ontologyKind ?? link.ontology_kind)}] ${String(link.slug ?? link.ontologyId ?? link.ontology_id)}${version} ${String(link.name ?? "")}${cert}${target}${link.relation ? ` (${String(link.relation)})` : ""}${link.note ? `: ${truncate(String(link.note), 140)}` : link.definition ? `: ${truncate(String(link.definition), 180)}` : ""}`,
    );
  }
  return lines;
}

export function formatSearchHits(hits: SearchHit[], query: string): string {
  if (hits.length === 0) return `No memories found for "${query}".`;
  const lines: string[] = [`Found ${hits.length} result(s) for "${query}":`];
  hits.forEach((hit, index) => {
    const kind = hit.kind ?? hit.ownerType;
    const labels = verificationLabels(hit.verified, hit.verificationTags);
    const meta = [
      `id: ${hit.ownerId}`,
      `scope: ${hit.scope}`,
      hit.matchedBy.length > 0 ? `via: ${hit.matchedBy.join(", ")}` : null,
      ...labels,
      hit.confidence !== null ? `conf ${hit.confidence.toFixed(2)}` : null,
      hit.updatedAt ? `updated ${dateOnly(hit.updatedAt)}` : null,
    ]
      .filter(Boolean)
      .join(" | ");
    lines.push(`${index + 1}. [${kind}${verificationSuffix(hit.verified, hit.verificationTags)}] ${hit.title}`);
    lines.push(`   ${hit.snippet}`);
    lines.push(`   ${meta}`);
  });
  return lines.join("\n");
}

export function formatEdges(edges: EdgeView[]): string {
  if (edges.length === 0) return "";
  return edges
    .map((edge) => {
      const arrow = edge.fromId === edge.toId ? "" : "";
      return `- ${edge.fromTitle} -[${edge.type}]-> ${edge.toTitle}${edge.note ? ` (${truncate(edge.note, 120)})` : ""}`;
    })
    .join("\n");
}

export function formatItem(item: Item, edges: EdgeView[] = []): string {
  const lines: string[] = [];
  lines.push(`# ${item.title}`);
  lines.push(`id: ${item.id}`);
  lines.push(
    `kind: ${item.kind} | scope: ${item.scopeSlug} | status: ${item.status} | sensitivity: ${item.sensitivity}`,
  );
  lines.push(
    `confidence: ${item.confidence.toFixed(2)} | importance: ${item.importance} | recorded: ${dateOnly(item.recordedAt)} | updated: ${dateOnly(item.updatedAt)}`,
  );
  lines.push(
    item.verified
      ? `verified: yes (by ${item.verifiedBy ?? "owner"}, ${dateOnly(item.lastVerifiedAt)})`
      : "verified: no",
  );
  lines.push(verificationTagsLine(item.verified, item.verificationTags));
  if (item.aliases.length > 0) lines.push(`aliases: ${item.aliases.join(", ")}`);
  if (item.validFrom || item.validTo) {
    lines.push(`valid: ${dateOnly(item.validFrom)} → ${dateOnly(item.validTo)}`);
  }
  if (Object.keys(item.attributes).length > 0) {
    lines.push(`attributes: ${JSON.stringify(item.attributes)}`);
  }
  if (item.summary) lines.push(`summary: ${truncate(item.summary, 300)}`);
  lines.push("");
  lines.push(item.body || "(no body)");
  if (edges.length > 0) {
    lines.push("");
    lines.push("Relationships:");
    lines.push(...edges.map((edge) => {
      const other = edge.fromId === item.id ? edge.toId : edge.fromId;
      const otherTitle = edge.fromId === item.id ? edge.toTitle : edge.fromTitle;
      const dir = edge.fromId === item.id ? "→" : "←";
      return `- ${dir} [${edge.type}] ${otherTitle} (${shortId(other)})${edge.note ? ` — ${truncate(edge.note, 100)}` : ""}`;
    }));
  }
  return lines.join("\n");
}

export function formatPage(page: Page): string {
  const lines = [
    `# ${page.title}`,
    `slug: ${page.slug} | scope: ${page.scopeSlug} | version: ${page.version} | updated: ${dateOnly(page.updatedAt)}`,
    page.verified
      ? `verified: yes (by ${page.verifiedBy ?? "owner"}, ${dateOnly(page.verifiedAt)})`
      : "verified: no",
    verificationTagsLine(page.verified, page.verificationTags),
  ];
  if (page.aliases.length > 0) lines.push(`aliases: ${page.aliases.join(", ")}`);
  if (page.pendingDraft) lines.push("pending_review_draft: yes (live page stays visible until approved)");
  lines.push("", page.body);
  return lines.join("\n");
}

export function formatGetResult(result: GetResult): string {
  if (result.type === "page") {
    const lines = [formatPage(result.page)];
    const linkLines = formatOntologyLinkLines(
      (result.ontologyLinks ?? []) as unknown as Array<Record<string, any>>,
    );
    if (linkLines.length) lines.push("", ...linkLines);
    return lines.join("\n");
  }
  if (result.type === "source") {
    return [
      `# Source: ${result.source.title}`,
      `id: ${result.source.id} | kind: ${result.source.kind} | scope: ${result.source.scopeSlug} | sensitivity: ${result.source.sensitivity}`,
      result.source.uri ? `uri: ${result.source.uri}` : null,
      "",
      result.body,
    ]
      .filter((line): line is string => line !== null)
      .join("\n");
  }
  const lines = [formatItem(result.item, result.edges)];
  const linkLines = formatOntologyLinkLines(
    (result.ontologyLinks ?? []) as unknown as Array<Record<string, any>>,
  );
  if (linkLines.length) lines.push("", ...linkLines);
  return lines.join("\n");
}

export function formatRecent(entries: RecentEntry[]): string {
  if (entries.length === 0) return "No recent memories.";
  return entries
    .map((entry) => {
      const date = entry.updatedAt.slice(0, 10);
      return `- [${entry.ownerType}/${entry.kind}${entry.verified ? ", verified" : ""}] ${entry.title} (${shortId(entry.ownerId)}, ${entry.scope}, ${date}) — ${truncate(entry.summary, 180)}`;
    })
    .join("\n");
}

function formatItemBlock(item: Item): string {
  const summary = truncate(item.summary || item.body || item.title, 180);
  const kindLabel = `${item.kind}${item.verified ? ", verified" : ""}`;
  return `- [${kindLabel}] ${item.title} (${shortId(item.id)}, ${item.scopeSlug}) — ${summary}`;
}

export function formatContext(bundle: ContextBundle): string {
  const lines: string[] = [`# Context: ${bundle.topic}`];
  const section = (title: string, items: Item[], formatter = formatItemBlock) => {
    if (items.length === 0) return;
    lines.push("", `## ${title}`);
    lines.push(...items.map(formatter));
  };
  section("Matches", bundle.matches);
  if (bundle.related.length > 0) {
    lines.push("", "## Related");
    lines.push(...bundle.related.map((item) => formatItemBlock(item)));
  }
  section("Decisions", bundle.decisions);
  section("Lessons", bundle.lessons);
  section("Observations", bundle.observations);
  section("Open tasks", bundle.tasks);
  if (bundle.pages.length > 0) {
    lines.push("", "## Pages");
    for (const page of bundle.pages) {
      lines.push(`- [page${page.verified ? ", verified" : ""}] ${page.title} (page:${page.slug}, ${page.scopeSlug}) — ${truncate(page.body, 180)}`);
    }
  }
  if (bundle.conflicts.length > 0) {
    lines.push("", "## Conflicts");
    for (const conflict of bundle.conflicts) {
      lines.push(`- ${conflict.fromTitle} ↔ ${conflict.toTitle}${conflict.note ? ` — ${conflict.note}` : ""}`);
    }
  }
  if (Array.isArray(bundle.ontologyLinks) && bundle.ontologyLinks.length > 0) {
    lines.push("", "## Certified ontology links");
    for (const link of bundle.ontologyLinks.slice(0, 12)) {
      const version = link.version !== null ? `@v${link.version}` : "";
      const cert = link.certifiedBy ? `, certified by ${link.certifiedBy}` : "";
      lines.push(
        `- [${link.ontologyKind}] ${link.slug}${version} ${link.name}${cert} → ${link.targetKind} "${link.targetTitle}" (${link.relation})${link.note ? `: ${truncate(link.note, 120)}` : link.definition ? `: ${truncate(link.definition, 160)}` : ""}`,
      );
    }
  }
  const og = bundle.ontologyGraph;
  if (og && (og.nodes.length > 0 || og.items.length > 0 || og.pages.length > 0)) {
    lines.push("", "## Related via certified ontology");
    for (const node of og.nodes.slice(0, 12)) {
      const version = node.version !== null ? `@v${node.version}` : "";
      const via = node.edgePath && node.edgePath.length ? ` via ${node.edgePath.join(" -> ")}` : "";
      lines.push(
        `- [ontology ${node.nodeKind}] ${node.name} (${node.slug}${version}, ${node.sourceSlug}, depth ${node.depth ?? 1}${via})${node.definition ? ` - ${truncate(node.definition, 160)}` : ""}`,
      );
    }
    for (const item of og.items.slice(0, 8)) {
      const via = item.edgePath && item.edgePath.length ? ` via ${item.edgePath.join(" -> ")}` : "";
      lines.push(`- [related ${item.kind}] ${item.title} (${shortId(item.id)}, ${item.scopeSlug}, depth ${item.depth ?? 2}${via})`);
    }
    for (const page of og.pages.slice(0, 8)) {
      const via = page.edgePath && page.edgePath.length ? ` via ${page.edgePath.join(" -> ")}` : "";
      lines.push(`- [related page] ${page.title} (page:${page.slug ?? shortId(page.id)}, ${page.scopeSlug}, depth ${page.depth ?? 2}${via})`);
    }
  }
  if (lines.length === 1) {
    lines.push("", "No context found.");
  }
  return lines.join("\n");
}

export function formatEpisode(episode: Episode): string {
  return [
    `# Handoff: ${episode.title}`,
    `id: ${episode.id} | scope: ${episode.scopeSlug} | ended: ${dateOnly(episode.endedAt)}`,
    "",
    episode.summary,
  ].join("\n");
}

export function formatItemList(items: Item[]): string {
  if (items.length === 0) return "(none)";
  return items.map(formatItemBlock).join("\n");
}

export function formatAnswerability(result: AnswerabilityResult): string {
  const lines: string[] = [];
  lines.push(`Answerable: ${result.answerable ? "YES" : "NO"}`);
  lines.push(
    `coverage: ${result.coverage.toFixed(2)} | term coverage: ${result.termCoverage.toFixed(2)} | semantic similarity: ${result.semanticSimilarity === null ? "n/a" : result.semanticSimilarity.toFixed(3)} | hits: ${result.hitCount}`,
  );
  lines.push(`matched terms: ${result.matchedTerms.join(", ") || "(none)"}`);
  lines.push(`missing terms: ${result.missingTerms.join(", ") || "(none)"}`);
  if (result.top.length > 0) {
    lines.push("Top hits:");
    for (const hit of result.top) {
      lines.push(
        `- [${hit.kind ?? hit.ownerType}${hit.verified ? ", verified" : ""}] ${hit.title} (${shortId(hit.ownerId)}, ${hit.scope}) — ${hit.snippet}`,
      );
    }
  }
  if (Array.isArray(result.ontologyLinks) && result.ontologyLinks.length > 0) {
    lines.push("Certified ontology links:");
    for (const link of result.ontologyLinks.slice(0, 8)) {
      const version = link.version !== null ? `@v${link.version}` : "";
      lines.push(
        `- [${link.ontologyKind}] ${link.slug}${version} ${link.name}${link.certifiedBy ? ` (certified by ${link.certifiedBy})` : ""} -> ${link.targetKind}:${shortId(link.targetId)}`,
      );
    }
  }
  const og = result.ontologyGraph;
  if (og && (og.nodes.length > 0 || og.items.length > 0 || og.pages.length > 0)) {
    lines.push("Related via certified ontology:");
    for (const node of og.nodes.slice(0, 8)) {
      const version = node.version !== null ? `@v${node.version}` : "";
      lines.push(`- [${node.nodeKind}] ${node.slug}${version} ${node.name} (${node.sourceSlug})`);
    }
    for (const item of og.items.slice(0, 6)) {
      lines.push(`- [${item.kind}] ${item.title} (${shortId(item.id)}, ${item.scopeSlug})`);
    }
    for (const page of og.pages.slice(0, 6)) {
      lines.push(`- [page] ${page.title} (page:${page.slug ?? shortId(page.id)}, ${page.scopeSlug})`);
    }
  }
  lines.push(`guidance: ${result.guidance}`);
  return lines.join("\n");
}

export function formatGraphExplore(result: GraphExploreResult): string {
  const lines: string[] = [
    `# Graph: ${result.from.title} (${shortId(result.from.id)}, ${result.from.scopeSlug})`,
    `Depth: ${result.depth}${result.edgeTypes.length > 0 ? ` | edge types: ${result.edgeTypes.join(", ")}` : ""} | related: ${result.related.length} | ontology: ${result.ontology?.nodes.length ?? 0}`,
  ];
  if (result.related.length === 0 && !(result.ontology?.nodes.length || result.ontology?.items.length || result.ontology?.pages.length)) {
    lines.push("", "No linked active items found within this depth.");
    return lines.join("\n");
  }
  for (const item of result.related) {
    const via = item.edgePath.length > 0 ? ` via ${item.edgePath.join(" -> ")}` : "";
    const block = formatItemBlock(item).replace(/^- /, "");
    lines.push(`- [depth ${item.depth}${via}] ${block}`);
  }
  if (result.ontology && (result.ontology.nodes.length || result.ontology.items.length || result.ontology.pages.length)) {
    lines.push("", "Related certified ontology:");
    for (const node of result.ontology.nodes) {
      const version = node.version !== null ? `@v${node.version}` : "";
      const via = node.edgePath && node.edgePath.length ? ` via ${node.edgePath.join(" -> ")}` : "";
      lines.push(
        `- [ontology ${node.nodeKind}] ${node.name} (${node.slug}${version}, ${node.sourceSlug}, depth ${node.depth ?? 1}${via})${node.definition ? ` - ${truncate(node.definition, 160)}` : ""}`,
      );
    }
    for (const item of result.ontology.items) {
      const via = item.edgePath && item.edgePath.length ? ` via ${item.edgePath.join(" -> ")}` : "";
      lines.push(`- [related ${item.kind}] ${item.title} (${shortId(item.id)}, ${item.scopeSlug}, depth ${item.depth ?? 2}${via})`);
    }
    for (const page of result.ontology.pages) {
      const via = page.edgePath && page.edgePath.length ? ` via ${page.edgePath.join(" -> ")}` : "";
      lines.push(`- [related page] ${page.title} (page:${page.slug ?? shortId(page.id)}, ${page.scopeSlug}, depth ${page.depth ?? 2}${via})`);
    }
  }
  return lines.join("\n");
}

export function formatGraphPath(result: GraphPathResult): string {
  const lines: string[] = [
    `# Path: ${result.from.title} (${shortId(result.from.id)}) -> ${result.to.title} (${shortId(result.to.id)})`,
  ];
  if (!result.found) {
    lines.push(
      `No path found within ${result.maxDepth} hop(s)${result.edgeTypes.length > 0 ? ` using ${result.edgeTypes.join(", ")}` : ""}.`,
    );
    return lines.join("\n");
  }
  lines.push(
    `Hops: ${Math.max(0, result.steps.length - 1)} | max depth: ${result.maxDepth}${result.edgeTypes.length > 0 ? ` | edge types: ${result.edgeTypes.join(", ")}` : ""}`,
  );
  result.steps.forEach((step, index) => {
    const verified = step.item?.verified ? ", verified" : "";
    const node = `[${step.nodeKind}${verified}] ${step.title} (${shortId(step.id)}, ${step.scopeSlug})`;
    if (index === 0) lines.push(`- ${node}`);
    else lines.push(`  -[${step.edgeLabel ?? "relates_to"}]-> ${node}`);
  });
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Ontology formatters
// ---------------------------------------------------------------------------

export function formatOntologySources(sources: Array<Record<string, unknown>>): string {
  if (sources.length === 0) {
    return "No certified ontology sources are available in your readable scopes.";
  }
  const lines = [`Certified ontology sources (${sources.length}):`];
  for (const s of sources) {
    lines.push(
      `- ${String(s.slug)} - ${String(s.name)} (${String(s.engine)}): ${Number(s.certifiedTermCount ?? 0)} certified term(s), ${Number(s.entityCount ?? 0)} entities; schemas: ${(Array.isArray(s.allowedSchemas) ? s.allowedSchemas : []).join(", ")}${s.description ? `; ${String(s.description)}` : ""}`,
    );
  }
  return lines.join("\n");
}

function formatDetailBody(detail: TermDetail): string[] {
  const lines: string[] = [];
  lines.push(`Term: ${detail.name} (${detail.slug}) [${detail.kind}] - id ${detail.id} - v${detail.version} - status ${detail.status}${detail.certifiedBy ? ` (certified by ${detail.certifiedBy})` : ""}`);
  lines.push(`Source: ${detail.sourceSlug} | scope: ${detail.scopeSlug} | sensitivity: ${detail.sensitivity}`);
  if (detail.definition) lines.push(`Definition: ${detail.definition}`);
  if (detail.aliases.length > 0) lines.push(`Aliases: ${detail.aliases.join(", ")}`);
  if (detail.columns.length > 0) {
    lines.push("Columns:");
    for (const col of detail.columns) {
      const sens = col.sensitivity !== undefined ? ` [sensitivity ${String(col.sensitivity)}]` : "";
      lines.push(`- ${String(col.entity)}.${String(col.column)} (${String(col.role)})${sens}${col.description ? `: ${String(col.description)}` : ""}`);
    }
  } else {
    lines.push("Columns: (no certified column mappings)");
  }
  if (detail.sqlAttributes.length > 0) {
    lines.push("SQL attributes:");
    for (const a of detail.sqlAttributes) {
      lines.push(`- ${String(a.name)} (${String(a.slug)}, v${String(a.version)}, ${String(a.status)}): ${String(a.sqlExpression)}${a.description ? ` - ${String(a.description)}` : ""}`);
    }
  }
  if (detail.joins.length > 0) {
    lines.push("Certified joins:");
    for (const j of detail.joins) {
      lines.push(`- ${String(j.leftEntity)}(${(j.leftColumns as string[]).join(", ")}) -> ${String(j.rightEntity)}(${(j.rightColumns as string[]).join(", ")}) [${String(j.joinType)}${j.isDefault ? ", default" : ""}]`);
    }
  }
  if (detail.links.length > 0) {
    lines.push("Linked memory:");
    for (const l of detail.links) {
      lines.push(`- ${String(l.targetKind)} ${String(l.targetId)} "${String(l.title)}" (${String(l.relation)})${l.note ? `: ${String(l.note)}` : ""}`);
    }
  }
  return lines;
}

export function formatOntologySearch(result: { hits: OntologySearchHit[]; query: string; includeDrafts: boolean }): string {
  if (result.hits.length === 0) {
    return `No certified ontology term matches "${result.query}". The concept is not certified in your readable scopes; do not guess its definition or query raw tables for it.`;
  }
  const lines = [`Found ${result.hits.length} certified ontology match(es) for "${result.query}":`];
  result.hits.forEach((hit, index) => {
    if (hit.kind === "term") {
      const term = hit as unknown as TermDetail & { termKind?: string };
      lines.push(`${index + 1}. [term ${hit.termKind ?? "entity"}] ${hit.name} (${hit.slug}@v${hit.version ?? 1}) - id ${hit.id} - source ${hit.sourceSlug}`);
      if (hit.definition) lines.push(`   ${hit.definition}`);
      if (hit.aliases && hit.aliases.length > 0) lines.push(`   aliases: ${hit.aliases.join(", ")}`);
      if (hit.columns && hit.columns.length > 0) {
        lines.push(`   columns: ${hit.columns.map((c) => `${c.entity}.${c.column} (${c.role})${c.description ? `: ${c.description}` : ""}`).join("; ")}`);
      }
      if (hit.sqlAttributes && hit.sqlAttributes.length > 0) {
        lines.push(`   calculations: ${hit.sqlAttributes.map((a) => `${a.name} = ${a.sqlExpression}`).join("; ")}`);
      }
      if (hit.joins && hit.joins.length > 0) {
        lines.push(`   joins: ${hit.joins.map((j) => `${j.leftEntity}(${(j.leftColumns as string[]).join(",")})->${j.rightEntity}(${(j.rightColumns as string[]).join(",")})`).join("; ")}`);
      }
      if (hit.links && hit.links.length > 0) {
        lines.push(`   linked memory: ${hit.links.map((l) => `${String(l.targetKind)}:${String(l.targetId)} "${String(l.title)}"`).join("; ")}`);
      }
      void term;
    } else if (hit.kind === "sql_attribute") {
      lines.push(`${index + 1}. [sql_attribute] ${hit.name} (${hit.slug}@v${hit.version ?? 1}) - id ${hit.id} - term ${hit.termId}`);
      if (hit.description) lines.push(`   ${hit.description}`);
      lines.push(`   SQL expression: ${hit.sqlExpression}`);
    } else if (hit.kind === "entity") {
      lines.push(`${index + 1}. [entity] ${hit.name} - id ${hit.id} - source ${hit.sourceSlug}${hit.definition ? ` - ${hit.definition}` : ""}`);
      lines.push(`   Use ontology_describe with this id for columns and certified mappings.`);
    } else {
      lines.push(`${index + 1}. [column] ${hit.name} - id ${hit.id} - source ${hit.sourceSlug}${hit.description ? ` - ${hit.description}` : ""}`);
    }
  });
  lines.push("Use ontology_describe with a term id or slug for complete column mappings, SQL expressions and joins.");
  return lines.join("\n");
}

export function formatOntologyDescribe(result: Record<string, unknown>): string {
  const kind = String(result.objectKind ?? "term");
  if (kind === "term") {
    return formatDetailBody(result as unknown as TermDetail).join("\n");
  }
  if (kind === "sql_attribute") {
    const attr = result.sqlAttribute as Record<string, unknown>;
    const lines = [
      `SQL attribute: ${String(attr.name)} (${String(attr.slug)}, v${String(attr.version)}, status ${String(attr.status)}) - id ${String(attr.id)}`,
      `Expression: ${String(attr.sqlExpression)}`,
      attr.description ? `Description: ${String(attr.description)}` : "",
      "",
      ...formatDetailBody(result.term as TermDetail),
    ].filter((line) => line !== "");
    return lines.join("\n");
  }
  if (kind === "entity") {
    const e = result.entity as Record<string, unknown>;
    const lines = [
      `Entity: ${String(e.qualifiedName)} (${String(e.entityType)}) - id ${String(e.id)} - source ${String(e.sourceSlug)}`,
      e.description ? `Description: ${String(e.description)}` : "",
      `Primary key: ${(Array.isArray(e.primaryKeyColumns) ? e.primaryKeyColumns : []).join(", ") || "(none)"} | row estimate: ${String(e.rowEstimate ?? "unknown")}`,
    ].filter(Boolean);
    if (Array.isArray(e.columns)) {
      lines.push("Columns:");
      for (const c of e.columns as Array<Record<string, unknown>>) {
        lines.push(`- ${String(c.columnName)} ${String(c.dataType)}${c.isPrimaryKey ? " PK" : ""}${c.isForeignKey ? " FK" : ""}${c.description ? `: ${String(c.description)}` : ""}`);
      }
    }
    if (Array.isArray(e.terms) && e.terms.length > 0) {
      lines.push("Terms mapped to this entity:");
      for (const t of e.terms as Array<Record<string, unknown>>) {
        lines.push(`- ${String(t.name)} (${String(t.slug)}, ${String(t.kind)}) - id ${String(t.id)}`);
      }
    }
    if (Array.isArray(e.joins) && e.joins.length > 0) {
      lines.push("Certified joins:");
      for (const j of e.joins as Array<Record<string, unknown>>) {
        lines.push(`- ${String(j.leftEntity)}(${(j.leftColumns as string[]).join(", ")}) -> ${String(j.rightEntity)}(${(j.rightColumns as string[]).join(", ")}) [${String(j.joinType)}]`);
      }
    }
    return lines.join("\n");
  }
  return JSON.stringify(result);
}
