---
name: Wiki Compile
description: Compile or refresh interlinked Markdown wiki pages in the second brain from remembered items, handoffs, raw sources and certified ontology terms. Use when the user asks to compile, write up, file or update a topic/page in the wiki.
---

# Wiki Compile (LLM Wiki pattern)

You maintain the compiled wiki layer. The user curates sources and asks questions; you do the synthesis, linking and filing. Keep the wiki a **compounding artifact** — update existing pages instead of creating duplicates.

In Code Mode, call the memory tools as `tools.brain.<name>` (for example `tools.brain.context`); the shorthand names below map to those methods.

## Layers

- **Raw sources and items** live in the Second Brain (`tools.brain.search`, `tools.brain.context`, `tools.brain.recent`, `tools.brain.get`). Items, handoffs and sources are the evidence.
- **Governed definitions** live in the Ontology layer (`tools.brain.ontology_sources`, `ontology_search`, `ontology_describe`, `ontology_query`). They are not memory items: when a page explains a business term, certified calculation or live metric, cite the certified term id/version (for example `term trade-notional@v1`) and use the certified definition. Only `certified` terms are authoritative; drafts are auto-reviewed/certified or rejected by Council (or owner-routed by explicit rules) and are never usable by agents until certified. Never edit, certify or deprecate ontology rows from this skill.
- **Wiki pages** live in `tools.brain.page` (`pages` table) — Markdown, interlinked with `[[slug]]` wikilinks.
- **Schema** is this skill, the `second-brain` skill and the `ontology` skill.
- `wiki/index.md` and `wiki/log.md` are generated automatically by `brain export`; do not hand-edit them.

## Workflow

1. **Gather evidence.** For the requested topic:
   - `tools.brain.context(topic)` for graph-aware context and related items.
   - `tools.brain.search(query)` for specific claims/sources.
   - `tools.brain.recent()` to see existing pages and recent handoffs to avoid duplicates.
   - Read the important items with `tools.brain.get(id)` before writing about them.
   - For governed business definitions, certified calculations or live metrics, call `tools.brain.ontology_sources` / `ontology_search` / `ontology_describe`; cite the term id/version in the page and use `tools.brain.ontology_query` only for read-only SQL grounded in certified terms. Do not copy raw source rows into pages.
2. **Choose scope.**
   - `work` for project/technical/operational knowledge.
   - `research` for reading notes, literature and investigations.
   - Only use exportable scopes by default. Never compile personal/finance/health/owner-only material into a wiki page unless the user explicitly asks and you have write access; export will skip non-exportable scopes anyway.
3. **Write or update pages with `brain_page`.**
   - `slug`: stable lowercase-kebab id; reuse the existing slug when updating.
   - Structure: short definition/summary first, then key points, evidence/links, open questions.
   - Cite evidence: include item/source ids (short ids are fine) and pass `compiledFrom` with those ids.
   - Add `aliases` for alternate names/synonyms under which the page should be found.
   - Link related pages with `[[slug]]` and use consistent page names.
   - Keep claims grounded. If sources conflict, state the conflict with both ids and link a `contradicts` edge rather than silently picking one.
   - In full-auto, pages you write become `pending_review` drafts auto-reviewed by Council; approval publishes the page with `council_verified` only (never owner verification; live page stays unchanged until approval). If tool output says owner review (owner-routing rule/policy exclusion), report that. Owner verification remains separate (`brain verify <slug>`).
4. **File answers back.** If the user asked a good question, save the synthesized answer as a page so exploration compounds.
5. **Report** the pages created/updated (slug + id), evidence used, conflicts found, and any gaps needing a new source. The owner can run `node src/cli.ts export` (or `brain export`) to mirror exportable pages to the Markdown vault.

## Lint pass

After significant compilation, follow the `wiki-lint` skill: check contradictions, stale claims, orphan pages and claims lacking evidence.
