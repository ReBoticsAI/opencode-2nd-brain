---
name: Wiki Lint
description: Audit the second brain and compiled wiki for contradictions, stale or unsupported claims, missing links, and consistency with certified ontology terms. Use when the user asks to lint/check memory or wiki health, or after compiling pages.
---

# Wiki Lint

Periodic health check for the Second Brain and compiled wiki. Keep it evidence-based and non-destructive: propose fixes, get confirmation for significant edits, and never silently overwrite history.

In Code Mode, call the memory tools as `tools.brain.<name>` (for example `tools.brain.context`); the shorthand names below map to those methods.

## Checks

1. **Contradictions.** Search or read relevant topics with `tools.brain.context` / `tools.brain.search`. Use `tools.brain.get(id)` to see existing edges. When two active items/pages disagree, create a `contradicts` edge with `tools.brain.link` and summarize the conflict with both ids. Do not silently pick a side.
2. **Stale / superseded claims.** Look for items/pages that reference old decisions or facts. If you find a clearly outdated item, propose `brain_revise` (with the corrected content + reason) or `brain_retract` (wrong/obsolete). Ask the user before retracting or revising unless they already asked you to apply fixes. In full-auto, agent retraction of active memory records an owner-confirmation request instead of removing it immediately.
3. **Orphan pages and missing links.** List pages with `brain_recent(types: ["page"])` and search for related pages; if a page is unreferenced or a concept lacks its own page, propose a `brain_page` update or link. Link related pages with `[[slug]]`.
4. **Unsupported claims.** Pages should cite item/source ids (`compiledFrom`). If a claim has no evidence in memory or sources, flag it with the item id and ask the user to add a source; do not invent citations.
5. **Missing cross-references / duplicates.** Search titles for near-duplicates and merge by revising one page and linking `relates_to`; avoid duplicate pages.
6. **Verification and aliases.** Flag important items/pages without owner verification, and suggest the owner verify confirmed ones (`brain verify <id|slug>`); Council approval adds `council_verified` only, which is not owner verification or independent evidence. Check that high-value concepts have aliases for likely alternate names/spellings, and suggest adding them with `tools.brain.revise` / `tools.brain.page`.
7. **Ontology consistency.** When items or pages make claims about governed business definitions, certified calculations or live metrics, verify them with `tools.brain.ontology_sources` / `ontology_search` / `ontology_describe`. If a claim contradicts a certified term or calculation, or cites a pending/draft term as authoritative, flag it with the term id/version and propose a memory/page correction. Never edit, certify or deprecate ontology rows from lint — those actions are owner-only via the Desktop Ontology tab or `brain ontology` CLI. Any live-data spot check must go through `tools.brain.ontology_query` with certified grounding terms and report SQL plus term versions.

## Output

Report findings grouped by severity: contradictions, stale, unsupported, orphans/links, duplicates. Each finding includes ids/slugs and a proposed action. Apply only changes the user confirms (or safe link additions).

The owner can also run mechanical checks via the CLI: `node src/cli.ts lint` and `node src/cli.ts export` (mirrors exportable wiki pages for human reading).
