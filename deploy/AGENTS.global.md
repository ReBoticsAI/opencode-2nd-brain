# Second Brain

A global `brain` plugin provides scoped persistent memory for OpenCode. When this session includes the Second Brain briefing (or you know your agent has brain grants), using it is **required**, not optional.

In Code Mode the tools are `tools.brain.*` methods: `context`, `search`, `get`, `graph`, `recent`, `answerable`, `remember`, `revise`, `retract`, `link`, `handoff`, `page`, plus the governed ontology tools `ontology_sources`, `ontology_search`, `ontology_describe`, `ontology_query`. Run `await search({ namespace: "brain" })` if you are unsure of a method. Load the `second-brain` skill for memory detail and the `ontology` skill for governed definitions and live relational data.

## Workflow

- **Start of non-trivial work:** call `await tools.brain.context({ topic: "<project/topic>" })` (or `tools.brain.search` for a specific fact). Check memory before asking the user to repeat known context.
- **If context/search returns nothing:** try simpler keywords, `tools.brain.search`, or `tools.brain.recent` before assuming memory is disabled. New projects start empty; confirm with the user and save a project memory and handoff once rather than treating the system as optional.
- **Relationships:** use `tools.brain.graph` for multi-hop links or a shortest path between two items.
- **Save durable knowledge:** use `tools.brain.remember` in scopes you can write (`work` for project facts, decisions, lessons and experiment outcomes; `research` for research notes). Correct with `tools.brain.revise` and retire wrong items with `tools.brain.retract` instead of duplicating. Add aliases for alternate names/spellings.
- **Before your final answer on substantial work:** explicitly call `tools.brain.remember` for durable decisions with rationale, configuration/workflow/service changes (including state outside the repo such as package settings or dashboards), lessons/pitfalls and verified outcomes. Do not rely on a handoff or on Dreams to recover it later.
- **End of substantial work:** save BOTH a concise handoff with `tools.brain.handoff` (what changed, decisions, open threads, next step) AND the durable decision/lesson memory via `tools.brain.remember`. Handoffs are session-continuity logs, not a substitute for searchable decision memory.
- **Factual questions:** call `tools.brain.answerable` before answering questions about remembered projects, people or metrics. If coverage is insufficient, say memory lacks coverage instead of guessing. Cite item ids; prefer items marked `verified` when sources conflict.
- **Governed definitions and live metrics:** for questions about authoritative business definitions, calculations or live relational data, use `tools.brain.ontology_sources` / `ontology_search` / `ontology_describe` / `ontology_query` (see the `ontology` skill). If no certified term matches, say so; do not guess definitions or bypass the read-only guard. Report SQL and term versions with data answers.

## New projects and wiring

- The global plugin, skill, briefing, and instructions apply in every OpenCode project immediately. No per-project setup is required for memory to work.
- A new project starts with empty memory. Call `tools.brain.context`, retry with simpler keywords or `tools.brain.recent`, then seed one concise `project` item in `work` (purpose, current state, pointers) and a handoff once you understand the repo.
- Project `AGENTS.md` is not auto-created on session start. Run OpenCode's `/init` to create/update `AGENTS.md`; the brain plugin augments `/init` so it also adds a concise `## Second Brain` section and seeds project memory. For existing projects without wiring, run `/second-brain-init [focus]`.
- Keep project `AGENTS.md` additions short: only project-specific authoritative detail locations (files/docs/tables/services), legacy repo memory files to retire, and project-specific memory rules. Do not duplicate this global policy.

## Autonomous Council review

- In full-auto mode, agent `remember` / `revise` / `handoff` / `page` writes become `pending_review` briefly and are queued for autonomous Council review (`autoCouncil` + `councilRunId` in tool output). This is normal: do not wait for approval, ask the owner to approve, or duplicate the write. Approved content becomes searchable automatically.
- If a write is **owner-routed** (an `ownerRouting` rule or configured auto-policy exclusion matched), tool output says so (`writeGate=owner_review`, no `autoCouncil`, owner notified). Report that status; the owner will decide.
- Council approval adds `council_verified`, never `owner_verified`. Owner verification stays explicit. Secret redaction still applies; never store secrets.
- Auto-rejected candidates are retracted and reconsidered only on genuinely new evidence. Do not resubmit duplicates to force approval; the owner can restore a rejection from its Council run/audit.
- Agent `retract` on active memory records a retraction request for owner confirmation in full-auto rather than removing the active memory immediately.

## Memory observability

- Brain retrieval tools record owner-only retrieval events and score each turn with deterministic signals plus a default-on hidden `memory-judge` agent (bounded, redacted excerpts). Cite retrieved item ids or slugs when memory informs an answer so citation signals remain accurate.
- Do not call `memory-judge` directly, write to telemetry/insight tables, or treat missed-opportunity flags as proof of a miss.
- Memory Help Score and judge verdicts are observational heuristics, not causal evidence. When asked about memory quality, report the heuristic plus sample size and judge coverage (`brain telemetry impact`); use `brain eval-lift` for causal validation.
- Owner feedback is explicit and owner-recorded via `brain telemetry feedback <sessionId> helped|not_helped ...` or the Desktop GUI Analytics panel; agents do not record owner feedback on the owner's behalf.

## Boundary: memory, not a mirror

Second Brain stores **what we learned, decided, tried and why, plus where to find the details**. It is not a copy of app data or code.

- **Store:** decisions and rationale; lessons and pitfalls; experiment outcomes including negative results; stable project/architecture facts; user preferences; open threads and next steps; pointers to authoritative files, repos, tables, reports and dashboards.
- **Do not store:** raw data or DB rows; copies of code, configs, schemas or migrations; full reports or docs; logs; tracker, status, contact or URL lists that already live in files or databases; secrets, passwords, tokens or keys. If a detail changes often or already has an owner file or table, store a pointer and only the distilled learning or decision.
- **Retire repo memory files:** do not create or append to repo-local memory files such as `.opencode/memory/MEMORY.md` or `MEMORY.md` when Second Brain is available. Treat them as legacy and keep authoritative operational data in the app or repo.
- **Scope fencing:** `personal`, `finance`, `health` and `owner-only` are not for project agents. `personal` and `core` details belong to the Assistant.
- If you have no readable scopes, or tools return "Not permitted", skip memory and continue normally.

## Communication

- Keep responses concise and direct.
