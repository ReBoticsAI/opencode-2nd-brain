---
name: Brain Consolidate
description: Consolidate recent handoffs and memories into durable observations, lessons, decisions and refreshed mental models, with evidence links and contradiction checks. Use when the user asks to consolidate/dream/reflect on recent work or after a batch of sessions.
---

# Brain Consolidate

Turn recent raw memories and session handoffs into higher-level, evidence-backed knowledge, without fabricating or duplicating.

## Hierarchy

- **Items**: facts, preferences, events, decisions, lessons, research findings, tasks (evidence).
- **Observations** (`kind: observation`): durable beliefs/patterns synthesized from multiple items. Ground each in evidence using `brain_link(fromId, toId, "derived_from")` from the observation to its supporting items/handoffs, and mention short ids in the body.
- **Mental models** (`kind: mental_model`): pinned, always-briefed answers to standing questions (e.g. "Owner profile", "Current priorities", "How we deploy"). Keep concise; refresh with `tools.brain.revise` only when they are the same question and supersede the old version.
- **Pages** (`tools.brain.page`): compiled wiki pages, handled by the `wiki-compile` skill.
- **Ontology terms and calculations** are governed definitions in their own layer (`tools.brain.ontology_sources` / `ontology_search` / `ontology_describe`), not memories. Do not copy a definition into an item; if a consolidated learning references one, cite the certified term id/version in the body or attributes. Never edit, certify or deprecate ontology rows from consolidation.

## Workflow

1. **Review recent input.** Call `brain_recent({ limit: 30, days: 14, types: ["item", "episode"] })` and pick the scope(s) you are consolidating (usually `work` or `research`; personal only with grants). Read important items with `brain_search` / `brain_get`.
2. **Find patterns worth keeping.** Look for:
   - a decision repeated across sessions → a `decision` item or observation;
   - a pitfall/correction → `lesson` (check for duplicates first with `brain_search`);
   - an evolving preference/fact → updated `observation` or superseding item via `brain_revise` on the existing item;
   - an open thread/next step → `task` or `brain_handoff`;
   - a standing question → refresh a `mental_model`.
3. **Check before writing.** `brain_search` for near-duplicates. Prefer updating/superseding existing items over creating duplicates. If evidence is thin, skip; do not invent. Writes that pass scope access become `pending_review` and are auto-queued for autonomous Council review.
4. **Write with provenance and aliases.** Observations/lessons include evidence ids or quotes and confidence; link to source items with `brain_link(type: "derived_from")`. Add `aliases` for alternate names/spellings. Use `brain_remember` for new items and `brain_revise` for corrections. New/revised items are auto-reviewed by Council (`council_verified` only); owner verification stays separate (`brain verify <id>`). Prefer already-verified evidence when conflicting.
5. **Flag contradictions.** If recent items conflict, create `contradicts` links and note them for the owner instead of resolving silently.
6. **Respect write routing.** Writes briefly queue as `pending_review` for autonomous Council review; if the tool output says owner review (an owner-routing rule or policy exclusion matched), report that. Never bypass scope access.
7. **Report** briefly: consolidated items (ids), evidence links, contradictions, which items are still pending/owner-routed (if any), which could use optional owner verification, and what was skipped.

## Cadence

Run at the end of a workday or after several sessions. Quality over volume: a few grounded, linked observations beat many speculative ones. Keep mental models short so the session briefing stays compact.
