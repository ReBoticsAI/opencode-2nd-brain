---
name: Second Brain
description: Use the brain memory tools to recall scoped project/personal context and to save durable memories across sessions. Use when starting work on a project or person, when the user says "remember this", when a durable decision or lesson is made, or when handing off work to a future session. For governed business definitions, certified calculations or live relational data, use the ontology skill and ontology tools.
---

# Second Brain

The `brain` plugin gives you scoped, persistent memory shared across sessions and agents. Your access is determined by your agent id; scopes you have not been granted are invisible.

## Invocation

In Code Mode call the namespace methods with `tools.brain.*`: `context`, `search`, `get`, `graph`, `recent`, `answerable`, `remember`, `revise`, `retract`, `link`, `handoff`, `page`, plus the governed ontology tools `ontology_sources`, `ontology_search`, `ontology_describe`, `ontology_query`. If unsure of a signature, run `await search({ namespace: "brain" })`. The shorthand names below map to `tools.brain.<name>`.

### Ontology tools (governed definitions + live relational data)

- `tools.brain.ontology_sources({})` - list readable relational sources that have certified terms.
- `tools.brain.ontology_search({ query, source?, kinds?, limit? })` - find certified terms, SQL calculations, mapped columns and joins.
- `tools.brain.ontology_describe({ id?, term?, source? })` - full detail for a certified term, calculation or entity.
- `tools.brain.ontology_query({ source, sql, terms, maxRows? })` - run one read-only SELECT/WITH query grounded in certified term ids/slugs. The server restricts tables/columns to those terms plus certified joins, enforces limits and logs the attempt.

Use memory for prior decisions and context; use ontology tools for authoritative definitions and live metrics. If `ontology_search` finds no certified term, say so; do not guess or bypass the guard. Report SQL and term versions with data answers. See the `ontology` skill for the full workflow.

- `tools.brain.search({ query, scopes?, kinds?, limit? })` — hybrid search (lexical + semantic + graph). Start here before asking the user to repeat known context.
- `tools.brain.context({ topic, depth?, limit? })` — graph-aware bundle: matches, related items, decisions, lessons, observations, open tasks, pages, conflicts. Multi-hop expansion uses pgGraph. If it returns no matches for a verbose topic, retry simpler keywords or `tools.brain.recent` before assuming memory is empty.
- `tools.brain.graph({ from, to?, depth?, edgeTypes?, limit? })` — pgGraph traversal: neighborhood up to `depth` hops (1–5), or shortest path when `to` is supplied. Only active items, active edges and readable scopes are traversed.
- `tools.brain.get({ id })` — full item or compiled page (by id, page UUID, or page slug).
- `tools.brain.answerable({ question })` — check whether memory in your readable scopes covers a question. Returns answerable (yes/no), coverage, matched/missing terms and top hits. **Call this before answering factual questions about remembered concepts/metrics.** If `Answerable: NO`, tell the user the Second Brain lacks enough information; never invent facts or imply hidden memory exists.
- `tools.brain.remember({ kind, title, body?, scope, aliases?, sensitivity?, importance?, confidence?, links? })` - save durable memory. Kinds: `fact`, `preference`, `person`, `project`, `decision`, `lesson`, `research`, `observation`, `event`, `task`, `mental_model`, `note`. Add `aliases` for alternate names/spellings/synonyms. In full-auto, new writes briefly become `pending_review` and are auto-queued for autonomous Council review (`autoCouncil`/`councilRunId`); no owner action is needed unless tool output says owner review.
- `tools.brain.revise({ id, title?, body?, aliases?, reason? })` - supersede an item with corrected content; history is preserved. Never duplicate an item just to fix it. New revisions become pending drafts auto-reviewed by Council (the old item stays active until approval); owner verification remains separate and optional.
- `tools.brain.retract({ id, reason? })` - retire an item that is wrong or obsolete. In full-auto, an agent retraction of active memory records an owner-confirmation request instead of silently removing it.
- `tools.brain.link({ fromId, toId, type, note? })` — typed edges (`relates_to`, `part_of`, `depends_on`, `supports`, `contradicts`, `supersedes`, `derived_from`, `mentions`, `about`).
- `tools.brain.handoff({ summary, scope, title? })` — save a concise work/session handoff for future sessions.
- `tools.brain.recent({ scopes?, kinds?, types?, days?, limit? })` — list recent active memories, handoffs and pages in readable scopes.
- `tools.brain.page({ slug?, title, body, scope, sensitivity?, compiledFrom?, aliases? })` — create/update a compiled Markdown wiki page (see `wiki-compile` skill).

## Boundary: memory, not a mirror

Second Brain stores what we learned, decided, tried and why, plus where to find the details. It is not a copy of app data or code.

**Good memories**
- Decisions with rationale, including rejected options.
- Lessons and pitfalls, especially after failures or corrections.
- Experiment hypotheses, outcomes and negative results ("tried X, result Y, stopped because Z").
- Stable architecture/project facts, user preferences, people/context.
- Pointers to authoritative places: repo paths, files, reports, tables/schemas, dashboards, service names.
- State and next steps via handoffs, and compiled pages for learnings/indexes.

**Keep out of memory**
- Raw data or database rows, full tracker/status/URL/contact lists, or anything mirrored from an authoritative file/table. Point to the file, table or query instead.
- Code copies, configs, schemas, migrations, code snippets or diffs. Point to path/commit/PR.
- Full reports, documents, logs, CVs or transcripts. Summarize only the durable learning or decision and link to the artifact.
- Secrets, passwords, tokens, API keys or recovery codes. Store where the secret lives if useful.
- One-off chatter or details likely to be stale within days; say where to check them instead.

If a project has a legacy repo memory file (for example `.opencode/memory/MEMORY.md`), do not append to it when Second Brain is available. Migrate only durable lessons/decisions/pointers and leave operational data in the repo.

## New projects and `/init`

- Second Brain is global: the plugin, skill, briefing and global instructions work in any new project immediately, with no per-project config. A new project just starts with empty memory; call `tools.brain.context`, retry with simpler keywords or `tools.brain.recent`, then seed a concise `project` item in `work` and a handoff once you understand the repo.
- Project `AGENTS.md` is not auto-created at session start. Run OpenCode's built-in `/init` (guided `AGENTS.md` setup); the brain plugin augments that prompt with a required `## Second Brain` section (authoritative detail locations, legacy memory files to retire, boundary) and project-memory seeding.
- For existing projects or memory-only wiring, run `/second-brain-init [focus]` (registered by this plugin). It walks the same flow: add a compact `## Second Brain` section to `AGENTS.md`, query/seed project memory in `work`, and report ids.
- Do not duplicate the global policy in project `AGENTS.md`; keep only project-specific pointers and rules.

## Workflow

1. **Recall first.** For any non-trivial task, call `tools.brain.context` on the project/topic or `tools.brain.search` first. If nothing matches, try simpler keywords or `tools.brain.recent`; for a genuinely new project, say memory is empty and save a project item plus handoff once. Read full items with `tools.brain.get` only when needed.
2. **Cite ids.** When memory informs an answer or decision, mention the item id (or short form) so the user can verify and correct it.
3. **Save durable knowledge, not chatter, data or code.** Use the boundary above. Prefer pointers over copies. Before your final answer on substantial work, call `tools.brain.remember` for durable decisions with rationale, workflow/config/service changes (including external state not captured in the repo), lessons and verified outcomes ? don't leave this to Dreams.
4. **Answerability first.** For factual questions about remembered projects/people/metrics, call `tools.brain.answerable` before answering. If `Answerable: NO`, say memory has insufficient coverage and name missing terms if helpful; do not guess. If YES, answer from top hits, cite ids, and mention gaps.
5. **Verification.** Items/pages marked `verified` were certified by the owner and should be preferred when sources conflict. Council approval sets `council_verified` only; it is not owner verification and remains non-independent evidence. You cannot certify; owner verification is explicit (`brain verify <id|slug>`).
6. **Aliases.** Store alternate names/spellings/synonyms via `aliases` so future recall works for the user's phrasing, not just the original title.
7. **Respect scopes.**
   - Coding/project/technical memory -> `work`.
   - Reading notes, sources, investigations -> `research`.
   - Personal profile/preferences/people -> `core` / `personal` (assistant agent only unless the owner grants more).
   - Sensitive scopes (`personal`, `finance`, `health`, `owner-only`) require explicit grants. Agent writes briefly become `pending_review` and are queued for autonomous Council review; only an explicit owner-routing rule or configured policy exclusion routes a write to the owner (`writeGate=owner_review`).
   - Never attempt to bypass scopes or probe for hidden data.
8. **No secrets.** Never store passwords, API keys, tokens or recovery codes. Store where the secret lives instead ("in Bitwarden under X").
9. **Correct, don't duplicate.** Use `tools.brain.revise` for changes and `tools.brain.retract` for wrong/obsolete items; prefer `contradicts` edges when two sources disagree.
10. **Handoff and remember at the end of substantial work.** Save a short `tools.brain.handoff` into the project's scope for continuity, AND call `tools.brain.remember` for the durable decision/lesson/configuration facts. A handoff alone is not searchable durable memory; do not let either live only in the transcript.

## Observability and feedback

- Every retrieval tool call is recorded owner-only and each turn is scored with deterministic signals (citations, content overlap, follow-up tool use) plus a default-on LLM judge (`opencode-go/deepseek-v4.1-flash`, bounded/redacted excerpts) run as the hidden `memory-judge` agent. Cite item ids/slugs when memory informs an answer so citations remain detectable.
- Missed-opportunity detection evaluates only post-v16 sessions with zero retrievals using lexical/trigram plus semantic matching; flags are advisory review suggestions, not proof of a miss.
- Owner-facing commands: `brain telemetry impact`, `brain telemetry session <id>`, `brain telemetry miss`, `brain telemetry feedback <id> helped|not_helped`, and `brain telemetry config`. The Desktop GUI Analytics tab shows the same Memory Impact panel with feedback buttons.
- Do not call `memory-judge` directly or write telemetry/insight tables. Memory Help Score is a heuristic, not causal evidence; use `brain eval-lift` for causal A/B validation.

## Notes

- Memory writes redact credential-like patterns automatically, but do not rely on that: avoid pasting secrets.
- Pending-review items are not searchable until Council or the owner approves them. In auto mode routine agent writes resolve automatically (tool output shows `autoCouncil`/`councilRunId`); do not wait or ask the owner to approve unless the tool says owner review. Rejected candidates are retracted and only reconsidered by Council on new evidence.
- For personal/finance/health content, answer only what was asked and avoid exposing unrelated private details.
- Bulk imports should save distilled pages/items and pointers, not file dumps. Run `node src/cli.ts embed` if many items were written faster than the embedding server could catch up.
