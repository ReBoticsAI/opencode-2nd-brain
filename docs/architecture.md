# Architecture

## Components

| Component | Location | Role |
|---|---|---|
| Server plugin | `src/index.ts`, `src/rpc.ts`, `src/rpc-handlers.ts` | OpenCode plugin entry loaded from `<dataDir>/app`. Registers `tools.brain.*` Code Mode tools, session hooks (briefing, write gateway, `/init` augmentation, `/second-brain-init`), slash commands, and background schedulers (Dreams, Council sweep, ontology schedule). |
| Core library | `src/core/` | Database access, migrations, scopes/grants/RLS policy, memory CRUD + hybrid search, graph/ontology, embeddings/decisions/model providers, Dreams, Council, notifications, telemetry, eval, setup, backup. |
| CLI | `src/cli.ts`, `bin/brain.mjs` | `brain` command for setup/upgrade/uninstall, health, memory operations, models, Council, Dreams, ontology, backups, evals. |
| Desktop GUI (optional) | `gui/` | Native OpenCode Desktop panel (`plugin.toml`, `init.ts`) that talks only to the server plugin over server RPC (`gui/RPC.md`). Never opens PostgreSQL or `opencode.db` directly. |
| Skills | `skills/` | `second-brain`, `brain-consolidate`, `wiki-compile`, `wiki-lint`, `ontology` - loaded globally via the `skills` path in `opencode.json`, copied into `<dataDir>/app/skills` and refreshed on upgrade. |
| Agent templates | `deploy/opencode-agents/` | Hidden `dreamer`, `ontology-builder`, `memory-judge`, and `council-*` agents with tools denied; installed/refreshed under `<opencodeDir>/agents/` and invoked headlessly for structured JSON generations. |
| Global policy | `deploy/AGENTS.global.md` | Managed block merged into `<opencodeDir>/AGENTS.md` and refreshed on setup/upgrade; explains the memory boundary, workflow, Council semantics, observability/feedback rules, and scope fencing. |
| Database stack | `deploy/docker-compose.yml`, `deploy/pg-image/`, `deploy/scripts/pggraph-setup.sql` | PostgreSQL 18 + pgvector + pg_trgm + pgGraph 1.2.1 in a portable Docker Compose stack. |
| Evals | `evals/` | Deterministic retrieval/answerability harness examples and answer-lift A/B runner format. |
| Insights | `src/core/insights.ts`, `src/core/telemetry-schedule.ts`, `deploy/opencode-agents/memory-judge.md` | Automatic multi-source telemetry sync, retrieval event capture, deterministic + LLM-judge memory-help scoring, missed-opportunity detection, owner feedback, retention and impact reports. |

## Data flow

```
OpenCode session (TUI/Desktop/CLI)
  -> server plugin (tools.brain.* / hooks)
     -> policy (loadAccess, requireScope) + secret redaction
     -> Postgres (items, chunks, edges, pages, review queues, audit_log, ...)
     -> embeddings provider (OpenCode Go or custom OpenAI-compatible; local compatibility)
     -> pgGraph projection (combined memory + certified ontology graph)
     -> RLS role brain_reader for scoped, sensitivity-aware reads
```

- **Writes** run through the write gateway: agent writes may become `pending_review` (or be queued for autonomous Council review in full-auto mode); owner writes are active unless sensitive/forced to review. Secret redaction applies before persistence and model calls.
- **Ontology** adds sources, catalog introspection/profiling, compile runs, terms/joins/SQL attributes with certification gates, and a SQL guard that only allows audited read-only `SELECT` queries. Certified ontology links surface in graph/context/answerability and in pgGraph.
- **Council** loads candidates from the database, runs policy prechecks deterministically, optionally runs Jev triage (disabled when unavailable), invokes the four reviewer agents + Chairman via OpenCode sessions, applies auto-policy thresholds/budgets/circuit breaker, routes owner-routing matches to the owner, and records audit/model-call/calibration data. Revisions can be requested and fed back through `/btw`; curated decision notes are created for owner review or auto-activated per policy.
- **Dreams** mine eligible idle OpenCode sessions from the read-only OpenCode SQLite DB, send bounded digests to the hidden dreamer agent, and queue validated candidates through the same review/Council path. Normal digests sample across the whole session (first/latest plus evenly spaced entries) and completed runs persist a `coveredThroughMs` cursor so later automatic dreams resume where they left off; a compaction hook queues an immediate capture checkpoint before context compaction; `brain dreams run --session <id> --full` splits the remaining redacted history into chronological bounded segments so long-lived sessions are mined end to end.
- **Insights** record every brain retrieval tool call (owner-only, bounded refs), score turns locally and asynchronously through the hidden `memory-judge` agent (OpenCode Go `deepseek-v4.1-flash`, default effort; bounded redacted excerpts; recorded in `model_calls`), detect missed memory opportunities, and expose a judge-aware Memory Help Score via CLI/RPC/GUI. Telemetry auto-sync runs on startup, interval and idle; multiple hosts are isolated by `source_id`.
- **Embeddings** are optional at runtime: chunks store `vector(1024)`; if a provider is unreachable, search falls back to full-text/trigram/graph and a re-embed restores semantic results. Provider/model changes are tracked in embedding state rows.

## Database schema

- 19 migrations (schema version 19) in `src/core/migrations/`.
- Core tables: scopes, agents, grants, items, item_versions, item_aliases, chunks, edges, episodes, pages, sources, audit_log, review-related tables, graph projection tables, ontology tables, telemetry/model-call ledger, notifications, Council runs/revisions/curation/feedback, Dreams runs/jobs.
- Row-level security: 45 tables/views enforce grants and sensitivity through `brain_can_read`, with `brain_reader` used for agent-scoped reads. `brain doctor` verifies RLS coverage and `graph` extension health. Observability tables (`telemetry_*`, `memory_retrieval_events`, `memory_help_scores`, `memory_insight_feedback`) are owner-only.
- pgGraph: registered tables/edges rebuilt by `deploy/scripts/pggraph-setup.sql` (re-run after logical restores because relation OIDs change).

## Install layout

- Managed app: `<dataDir>/app` (package files including `skills/` and `docs/` + production `node_modules`; refreshed on upgrade).
- Stack files: `<dataDir>/docker-compose.yml`, `<dataDir>/pg-image/`, `<dataDir>/scripts/`.
- Runtime state: `<dataDir>/.env`, `<dataDir>/backups/`, `<dataDir>/setup-manifest.json`.
- OpenCode wiring: `<opencodeDir>/brain.json`, `<opencodeDir>/opencode.json`, `<opencodeDir>/AGENTS.md` (managed block refreshed on upgrade), `<opencodeDir>/agents/` (hidden templates refreshed on upgrade).

## Design constraints

- Runtime uses Node built-ins and npm dependencies only; no shell/PowerShell/systemd dependency in setup/backup (external `docker`, `npm`, and optionally `opencode` commands are invoked with argument arrays via `spawnSync`).
- No bundled model runtime, no downloaded models, no local inference requirement. The `local` provider exists only for compatibility with user-hosted endpoints.
- The Desktop GUI folder is optional; the server plugin, CLI, skills, and agents are the complete product for TUI/CLI/headless use.
- Personal configuration, tokens, and database contents are never shipped with or read statically by the package; everything is user-local and created at setup time.
