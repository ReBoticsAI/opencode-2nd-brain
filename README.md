# Second Brain for OpenCode

**`opencode-2nd-brain`** (CLI: `brain`) is a MIT-licensed, self-hosted persistent memory system for [OpenCode](https://opencode.ai). It gives agents scoped long-term memory, a governed ontology layer, knowledge-graph traversal, Dreams session mining, and an autonomous review Council - all backed by PostgreSQL 18 with pgvector and pgGraph.

## TL;DR

Second Brain is a governed memory loop, not just a store: agent writes (plus Dream-mined candidates) are scope/sensitivity checked and secret-redacted, then held as `pending_review`. In full-auto mode the Review Council runs deterministic prechecks, optional System 1 triage, four specialist reviewers and a Chairman to approve, reject, escalate, or request changes. `needs_changes` triggers a `/btw`-style revision and re-review; approved items become active, searchable, and tagged `council_verified`. Later sessions retrieve memories via `brain.*` tools, logging retrieval events. Telemetry sync, deterministic scoring, and an async memory judge classify whether memories were used, partial, ignored, or misled. Results feed the Memory Help Score and Analytics so you can tune or revise content - the judge does not edit memories itself. Dreams keeps proposing new candidates through the same loop.

- **Scoped memory with real enforcement** - grants per agent, sensitivity levels, row-level security for the `brain_reader` role, pending-review queues, and secret redaction.
- **Hybrid retrieval** - semantic embeddings plus full-text, trigram, and pgGraph graph signals; graceful lexical/graph fallback when embeddings are unavailable.
- **Governed ontology** - sources, certified terms, SQL attributes, joins, and guarded read-only SQL queries with audit logging.
- **Autonomous Review Council** - reviewer seats, policy gates, System 1 triage (OpenCode Go Jev when available), revision loop, curated notes, retries, circuit breaker, and budget alerts. **Privacy default is off** - see [Privacy and autonomy](docs/configuration.md#privacy-and-autonomy).
- **Dreams** - idle session mining that proposes memory candidates through the review queue.
- **Works everywhere OpenCode runs** - a server plugin exposes `tools.brain.*` in Code Mode, plus skills, slash commands, hidden agent templates, and a full CLI. OpenCode Desktop additionally gets an optional native `gui/` panel.
- **One-command setup** - `brain setup` installs the package into a managed app directory, starts the portable Docker Compose database stack, writes `brain.json`, wires OpenCode config, skills, agent templates, and `AGENTS.md`, runs migrations, and verifies providers.
- **In-app Desktop updates** - the Second Brain GUI shows an update pill at the bottom of the left sidebar when a newer npm release is available; clicking it updates a managed install or clean official git checkout, then asks for an OpenCode restart.
- **Backup and recovery** - `brain backup create`, `brain backup restore`, and `brain setup --restore` for off-machine disaster recovery.
- **Built-in observability** - automatic multi-source OpenCode session telemetry, retrieval audit, model/cost ledger, owner feedback, missed-opportunity detection, and a judge-aware **Memory Help Score** (default judge `opencode-go/deepseek-v4.1-flash` at default effort with bounded, redacted excerpts; configurable or disable with `judge.enabled=false`).
- **No bundled model runtime** - setup selects the OpenCode models you already have access to. OpenCode Go is preferred automatically for embeddings and triage; a generic OpenAI-compatible embeddings provider is supported.

## How Second Brain compares

There are many "memory for AI agents" projects, and several are much lighter to try than Second Brain. This section is a detailed, honest map of the landscape and where Second Brain fits. It reflects public documentation in December 2026; these projects move quickly, so check their repositories for current features, pricing, and licenses. "Not documented" below means we did not find a first-class feature in the project's public docs - it is not a code audit.

### Landscape at a glance

| Project | Best fit | Storage and retrieval | Interfaces / integration | Notable trade-offs | License |
|---|---|---|---|---|---|
| **Second Brain** (this repo) | OpenCode-native memory with multi-agent governance | PostgreSQL 18 + pgvector + pgGraph in Docker; semantic + full-text + trigram + graph retrieval | OpenCode server plugin (`tools.brain.*`, hooks, commands), CLI, skills, hidden agents, optional Desktop GUI | Scoped grants and sensitivity enforced by RLS, governed ontology layer, autonomous Review Council, audited backups/restore; heavier Docker/Postgres operations than embedded stores | MIT |
| [**Mind**](https://github.com/GabrielMartinMoran/mind) | Lightweight single-user local memory across coding agents | SQLite (`mind.db`); FTS5 full-text + optional OpenAI/OpenRouter embeddings | CLI, MCP server, HTTP API, local web UI | Spaces, tags, links, checkpoints, tiers and memory lifecycle; simple single-user store, not a multi-agent access-control or ontology/Council system | MIT |
| [**opencode-mem**](https://github.com/tickernelz/opencode-mem) | Native OpenCode plugin with automatic capture and local vectors | Embedded Turso/libSQL vector database; local CPU embedding models or OpenAI-compatible embeddings | OpenCode plugin, `memory` tool, local web UI, Markdown vault, backup/sync | Idle-time auto-capture, user profile, dedupe/dreaming consolidation, `<private>` tags and optional encryption; OpenCode-focused rather than cross-agent governance | MIT |
| [**claude-mem**](https://github.com/thedotmack/claude-mem) | Automatic session recall across many coding agents | Local SQLite plus AI-compressed session observations; opt-in cloud sync | Lifecycle hooks, MCP search tools, worker/viewer; Claude Code, Codex, Cursor, OpenCode and more | Very low-effort capture, timeline index and on-demand retrieval; Claude Code-first, and not a scoped multi-agent governance layer | Apache-2.0 |
| [**agentmemory**](https://github.com/rohitg00/agentmemory) | One local memory server shared across many agent tools | Local server + SQLite FTS5; optional graph index and local/remote embeddings | Native plugins and hooks + MCP + REST; includes an OpenCode plugin | Keyless BM25 works out of the box, many MCP tools and a viewer; broader cross-agent coverage, not OpenCode-specific | Apache-2.0 |
| [**Mem0**](https://github.com/mem0ai/mem0) | Adding a memory layer to apps and agent frameworks | Extracted facts in a vector store (and graph variant); Python/TypeScript SDKs; self-hosted server or hosted platform | SDK/API and MCP (OpenMemory) | General-purpose memory infrastructure with hosted features; integration is via SDK/API rather than an OpenCode-native plugin | Apache-2.0 |
| [**Basic Memory**](https://github.com/basicmachines-co/basic-memory) | Human-editable Markdown knowledge base shared with agents | Markdown files + SQLite index; full-text and optional semantic search with a knowledge graph | MCP-native (Claude, Codex, Cursor, and other MCP clients) | Plain files and wikilinks you can edit yourself, optional paid cloud sync; note/knowledge-base oriented, without automatic coding-session hooks, grants/RLS or a review Council | AGPL-3.0 |

**Traction snapshot** (GitHub stars, 28 Dec 2026): claude-mem ~124k, Mem0 ~71k, agentmemory ~31k, Basic Memory ~5.1k, opencode-mem ~2.0k, Mind ~211. Stars change and are context for why people mention these projects, not a quality ranking.

### Capability matrix

Legend: **●** first-class/default capability in public docs · **◐** partial, optional, or integration-dependent · **○** not documented as a first-class feature or not a focus.

| Capability | Second Brain | Mind | opencode-mem | claude-mem | agentmemory | Mem0 | Basic Memory |
|---|---|---|---|---|---|---|---|
| Embedded store, no database server or Docker required | ○ | ● | ● | ● | ● | ◐ | ● |
| MCP / cross-agent client support | ○ | ● | ○ | ● | ● | ● | ● |
| Native OpenCode plugin / tools | ● | ◐ | ● | ◐ | ◐ | ○ | ○ |
| Native OpenCode Desktop GUI panel | ● | ○ | ○ | ○ | ○ | ○ | ○ |
| Automatic session capture / hooks | ◐ | ○ | ● | ● | ● | ○ | ○ |
| Per-agent scopes + sensitivity grants enforced by the database (RLS) | ● | ○ | ○ | ○ | ○ | ○ | ○ |
| Owner review queue + autonomous review/Council workflow | ● | ○ | ○ | ○ | ○ | ○ | ○ |
| Certified ontology + guarded read-only SQL over relational sources | ● | ○ | ○ | ○ | ○ | ○ | ○ |
| Graph-aware retrieval (pgGraph, graph index, wikilinks) | ● | ◐ | ○ | ○ | ◐ | ◐ | ◐ |
| Audit trail + model-call cost ledger | ● | ○ | ○ | ○ | ○ | ○ | ○ |
| Verified backup + restore + fresh-machine recovery | ● | ○ | ◐ | ◐ | ○ | ○ | ◐ |

### What Second Brain has that the others don't

Based on the public documentation above, these are the capabilities that are unique to Second Brain in this group, or that no other project documents as a first-class feature:

1. **Multi-agent authorization enforced in the database.** Second Brain has first-class scopes, agents, and grants (`can_read`, `can_write`, `can_review`, per-grant sensitivity ceilings 1-4) with default deny. The `brain_reader` role is constrained by row-level security across 45 tables/views, so a restricted client or agent sees only rows inside its grants and sensitivity ceiling; owner-only operational tables are invisible. `brain doctor` verifies RLS coverage. The other projects here are primarily single-user local stores or shared memory servers keyed by project/user; none documents DB-enforced per-agent scope and sensitivity grants. Mem0's hosted platform has tenancy keys/API keys for applications, which is a different model from per-agent RLS over a shared local store.

2. **A review and adjudication pipeline, not just storage.** Agent writes can become `pending_review` until approved. In full-auto mode, the Autonomous Review Council queues eligible writes and ontology drafts for four reviewer seats plus a Chairman, with optional Jev System 1 triage, deterministic policy gates, owner-routing rules, a `/btw` revision loop, curated decision notes, reconsideration only when genuinely new evidence appears, retries, a circuit breaker, hourly/daily cost caps, a model-call ledger, notifications, and an audit trail. Owner verification and Council approval are tracked separately (`owner_verified` vs `council_verified`). The alternatives either capture memories automatically or rely on agent skills to curate them; none documents an adjudication layer with policy, budget, revision, and audit controls.

3. **A governed ontology layer over live relational data.** Second Brain can register relational sources, introspect and profile their catalogs, compile draft terms, joins, and SQL attributes, and require certification before terms become visible to agents. A SQL guard allows only audited read-only `SELECT` queries with validation, and certified ontology links feed graph, context, and answerability. Other projects here have memory graphs, wikilink graphs, or temporal fact graphs; none documents certified business definitions over relational sources with a read-only SQL guard and audit.

4. **PostgreSQL + pgGraph as one combined memory and ontology graph.** Memory items, pages, edges, and certified ontology nodes/links are projected into one pgGraph graph for multi-hop traversal, shortest paths, and graph-aware retrieval, alongside pgvector (1024-dim), full-text, and trigram search in PostgreSQL 18. The alternatives use SQLite/libSQL, local vector files, or hosted vector/graph stores; none offers this combined Postgres + pgGraph projection with ontology-aware traversal.

5. **A fuller data-quality and lifecycle model.** Beyond add/search, Second Brain has aliases, separate owner verification and Council certification, answerability checks before answering, handoff episodes, compiled wiki pages with compile/lint skills, Markdown export, an eval harness (`brain eval`, `brain eval-lift`), session telemetry, model-call cost accounting, and a comprehensive audit log. Other projects have useful subsets - checkpoints, tiers, links, summaries, dedupe, auto-compression - but not this combined gate, verification, and audit model.

6. **Deep OpenCode integration.** Second Brain ships a server plugin exposing `tools.brain.*` in Code Mode, session briefing/context hooks, a write gateway, `/init` augmentation, slash commands, five skills, hidden agents (`dreamer`, `ontology-builder`, `memory-judge`, `council-*`), an optional native OpenCode Desktop GUI panel over server RPC, and a full CLI. claude-mem and agentmemory have broad multi-agent support; Mind, Basic Memory, and Mem0 are MCP/SDK-based. opencode-mem is also OpenCode-native, with its own strengths (local vector DB, idle auto-capture, web UI, Markdown vault, backup/sync), but it does not have Second Brain's scope/RLS layer, ontology, or Council.

7. **Recovery and operations as a first-class feature.** Second Brain has one-command cross-platform setup/upgrade/uninstall, a portable Docker Compose stack, `brain doctor`, checksummed logical backup/restore, an automatic pre-restore safety backup when `--force` replaces a database, cluster-role recovery for fresh machines, `brain setup --restore`, and schema/RLS/pgGraph verification. Other projects may offer export, sync, or cloud backup (opencode-mem export/sync, claude-mem and Basic Memory cloud sync, Mind autosync); none documents a checksummed restore and fresh-machine recovery flow with RLS and pgGraph re-verification.

**One honest overlap:** automatic capture. claude-mem, agentmemory, and opencode-mem capture sessions through hooks or idle jobs and surface memories automatically; Second Brain's Dreams feature also mines idle OpenCode sessions, but proposals go through the review/Council queue rather than becoming active automatically. If automatic capture is all you want and you do not want Docker or review gates, the lighter tools are a better fit.

### Where other projects are ahead

- **Install friction:** Mind, opencode-mem, claude-mem, agentmemory, Basic Memory, and Mem0's library mode do not require Docker or a PostgreSQL server. Second Brain does.
- **Cross-agent reach:** Mind, claude-mem, agentmemory, Mem0, and Basic Memory work across many agents via MCP, SDKs, or hooks. Second Brain 0.2.13 is intentionally OpenCode-native and does not ship an MCP server.
- **Communities and benchmarks:** claude-mem, Mem0, and agentmemory have much larger communities; several projects publish benchmark numbers or polished comparisons. Second Brain ships a deterministic eval harness and answer-lift runner, but does not yet publish a public benchmark leaderboard.
- **Plain-file ownership:** Basic Memory is Markdown-first, and Mind/opencode-mem offer optional Markdown vaults/autosync. Second Brain's primary store is PostgreSQL; pages can be exported to Markdown, but the database is the source of truth.
- **Hosted/cloud convenience:** Mem0 Platform, claude-mem Cloud Sync, and Basic Memory Cloud offer managed sync. Second Brain is self-hosted on your machine by design.

### When to choose what

- **Want zero-friction note-taking inside OpenCode without Docker?** Use **opencode-mem**.
- **Want lightweight local memory across Claude Code, Codex, Cursor, OpenCode, and other MCP clients?** Look at **Mind**, **claude-mem**, **agentmemory**, or **Basic Memory**.
- **Want a hosted/self-hosted memory API for your own app or agent framework?** Use **Mem0**.
- **Want human-editable Markdown files and wikilinks as the source of truth?** Use **Basic Memory** (or Mind's optional autosync).
- **Want OpenCode-native multi-agent memory with database-enforced scopes and sensitivity, a governed ontology and SQL guard, pgGraph traversal, an autonomous Review Council, audit/cost controls, and verified backup/restore?** That is the specific gap **Second Brain** is built for.

Also not compared: [jaemk/mind](https://github.com/jaemk/mind) is a package manager that installs skills, agents, rules and commands from git repos into agent homes - it is not a memory system, though it is complementary to any of the projects above (including Second Brain's skills and agent templates).

## Requirements

| Requirement | Notes |
|---|---|
| **Node.js 24 LTS or newer** | Uses built-in TypeScript type stripping and `node:sqlite`. Node 24 is required for source/tests and recommended for the CLI. |
| **Docker** | Docker Desktop on Windows/macOS, or Docker Engine + Compose plugin on Linux. |
| **OpenCode** | Installed and signed in. Desktop GUI is optional; the core works in TUI/CLI/headless sessions. |
| **Network** | Needed to pull npm packages and the PostgreSQL/pgvector/pgGraph image layers on first setup. |

## Quick start

```bash
npx opencode-2nd-brain setup
# or
npm install -g opencode-2nd-brain
brain setup
```

Then:

1. Restart or reload OpenCode (for Desktop, approve/reload the plugin when prompted; see [Installation](docs/install.md#opencode-desktop-gui)).
2. Run `brain doctor` and confirm the schema version, RLS count, pgGraph, models, and database checks are green.
3. Optionally seed your owner profile with `brain onboard`.

### What `brain setup` does

1. Resolves cross-platform paths and detects an existing managed install, OpenCode config dir, Desktop app, and Docker Compose.
2. Lets you select available OpenCode models for the Council seats, Dreams, and ontology compile (or pass them as flags; `--yes` accepts defaults).
3. Selects embeddings: **OpenCode Go** `qwen3-embedding-8b` when credentials work, otherwise prompts for a **custom OpenAI-compatible** `/embeddings` endpoint (1024 dimensions required). Triages with OpenCode Go `jev-1.16` only when available; otherwise sets `council.triageEnabled=false`.
4. Copies the package into a managed app directory (for example `~/.local/share/second-brain/app` on Linux) - including `gui/`, `deploy/`, `skills/`, and `docs/` - and installs production dependencies there.
5. Generates database credentials in `<dataDir>/.env` (mode 0600), copies the portable Compose stack, builds/starts the PostgreSQL 18 + pgvector + pgGraph container, waits for health, and runs migrations + default seed.
6. Writes `<opencodeDir>/brain.json` (0600), adding the server plugin (and optionally the Desktop GUI plugin) to `opencode.json`, adding the skills path, installing/refreshing hidden agent templates, and merging a fenced Second Brain policy block into `AGENTS.md` from the packaged `deploy/AGENTS.global.md` template.
7. Records a setup manifest for safe upgrades/uninstalls and probes embeddings/triage, reporting warnings without failing setup if a provider is temporarily unavailable.
8. Prints an explicit **privacy-off** Council notice.

`brain upgrade` refreshes managed app files (including installed skills, docs, and agent templates), rewrites the managed `AGENTS.md` block with the current template, and preserves your settings.

Use `brain setup --dry-run` to see the plan without writing anything.

### Non-interactive example

```bash
brain setup --yes \
  --council-model opencode-go/deepseek-v4.1-flash#max \
  --dreams-model opencode-go/deepseek-v4.1-flash#low \
  --ontology-model opencode-go/deepseek-v4.1-flash#max \
  --embedding-provider custom \
  --embedding-url https://api.example.com/v1/embeddings \
  --embedding-model text-embedding-3-small \
  --embedding-api-key-env MY_EMBEDDINGS_KEY \
  --triage no \
  --gui off
```

Run `brain help` for the full flag list, including `--gui auto|on|off`, `--pg-port`, `--opencode-dir`, `--data-dir`, `--restore`, and `--json`.

## Privacy and autonomy

**Default: privacy off.** The autonomous Council processes all scopes and sensitivity levels (up to 4) of agent writes and ontology drafts unless you configure otherwise. Secrets are redacted before model calls; sensitivity 4 content is still sent to your configured model provider when eligible.

To restrict what can reach models, add `ownerRouting` rules in `brain.json` (for example route `personal`, `finance`, `health`, `owner-only`, or `minSensitivity: 3` to owner review) or narrow `council.auto.allowedScopes`. See [Privacy and autonomy](docs/configuration.md#privacy-and-autonomy); configure restrictions with `brain council config --auto-scopes work,research` or `--owner-routing-rules '[...]'` / by editing `brain.json`.

## Desktop GUI vs TUI / CLI / headless

- **TUI, CLI, headless** - always installed: server plugin (`tools.brain.*`), skills, hidden agent templates, `AGENTS.md` policy block, slash commands (`/init`, `/second-brain-init`), background schedulers, and the `brain` CLI.
- **OpenCode Desktop** - `--gui auto` (default) enables the bundled `gui/` panel when an `opencode-desktop` command is found or the GUI was previously wired. Use `--gui on` to force it or `--gui off` for headless installs. After installing or upgrading, reload the plugin in Desktop; custom plugins may require one-time hash approval again.

## Backup and restore

```bash
# On the running installation (writes to <dataDir>/backups/brain-backup-<timestamp>/)
brain backup create --include-config
brain backup verify <bundle-dir>

# Copy the bundle directory off-machine (external drive, object storage, rclone, etc.)

# Restore into an empty database (refuses non-empty targets unless --force)
brain backup restore <bundle-dir>

# Full recovery on a new machine: install stack + restore DB + seed settings from bundle
brain setup --restore <bundle-dir> --yes
```

`--force` replaces an existing database only after taking an automatic pre-restore logical backup. `--include-config` stores `brain.json`, `opencode.json`, `AGENTS.md`, and managed agent templates under `config/` in the bundle - these can contain secrets, so protect the bundle accordingly. See [Backup and restore](docs/backup-restore.md).

## Telemetry and memory impact

After setup, the server plugin keeps OpenCode analytics fresh automatically: it reads the local OpenCode SQLite database in read-only mode on startup, every 15 minutes, and shortly after sessions go idle (multi-source safe via advisory locking; missing local OpenCode DB is skipped quietly on headless hosts). No message text, prompts, or tool payloads are stored in telemetry tables.

Retrieval tools also record owner-only events (returned refs, hit count, latency, agent/session/message ids) and score each turn with deterministic signals (citations, content overlap, follow-up tool use). An asynchronous LLM judge runs by default on scored retrieval turns using `opencode-go/deepseek-v4.1-flash` at default effort, sending only bounded, redacted excerpts to estimate `used | partial | ignored | misled`; every call is recorded in the model-call ledger and can be capped or disabled. Missed-opportunity detection flags sessions that never consulted memory even though the agent had readable matches, using lexical/trigram and semantic vector matching (semantic enabled by default with the active embedding model and 0.58 cosine threshold; configurable via `telemetry.missedOpportunity`).

```bash
brain telemetry summary --days 7        # session/model/tool usage + auto-sync state
brain telemetry impact --days 7         # Memory Help Score, judge coverage, outcomes, missed opportunities
brain telemetry session <sessionId>     # per-turn signals, judge verdict and feedback
brain telemetry feedback <sessionId> helped|not_helped [--turn id] [--note "..."]
brain telemetry miss [--days 7]         # missed-memory-opportunity samples
brain telemetry rescore [--session id]  # recompute scores / run pending judge + missed maintenance
brain telemetry sources                 # per-source sync status and errors
brain telemetry config --retention-days 0 --judge-enabled true
```

The judge-aware **Memory Help Score (0-100, heuristic)** is `0.60 * helpRate + 0.25 * retrievalSuccessRate + 0.15 * adoptionRate` (judge verdict when available, deterministic signals otherwise), with sample-size warnings, deterministic-only comparison, judge coverage/agreement/misled counts and per-agent breakdowns. Causal validation stays with `brain eval-lift`. Observability retention is **forever by default** (`telemetry.retentionDays=0`); set a positive number of days later to prune only telemetry/insight rows - memory data is never touched. The Desktop GUI Analytics tab shows the same Memory Impact panel with owner feedback buttons.

## Multi-host setups

One Postgres brain can serve multiple OpenCode hosts (for example a Linux hub plus Windows Desktop) while keeping host-local session work isolated:

- Run the **same package version** with exactly one plugin load per host (do not also load a second/dev copy).
- Point both `brain.json` files at the shared `databaseUrl`; give each host a unique stable `telemetry.sourceId` (for example `hub` and `desktop-1`). Each local OpenCode SQLite database must be synced by exactly one source ID.
- Telemetry primary/unique keys include `source_id` (schema 19). Dreams claim/recover only runs for sessions present in the local OpenCode SQLite DB; memory scoring, judged turns, missed-opportunity sweeps, Council `/btw` revisions and owner polish only process sessions owned by the local source; background schedulers start once per process and are disabled in headless `opencode run` children.
- Memory items, pages, ontology, Council reviews, notifications and the graph remain shared across hosts.
- Run migrations once against the shared database and restart each host's OpenCode server after updating.

## Configuration locations

| Item | Windows | macOS | Linux |
|---|---|---|---|
| Data dir (`.env`, compose stack, backups, managed app) | `%LOCALAPPDATA%\second-brain` | `~/Library/Application Support/second-brain` | `${XDG_DATA_HOME:-~/.local/share}/second-brain` |
| OpenCode config dir | `%USERPROFILE%\.config\opencode` (or `OPENCODE_CONFIG_DIR`) | `~/.config/opencode` (or `OPENCODE_CONFIG_DIR`) | `~/.config/opencode` (or `OPENCODE_CONFIG_DIR`) |
| Primary config | `<opencodeDir>/brain.json` | same | same |
| Database URL (default) | `postgres://brain:<generated>@127.0.0.1:5546/brain` | same | same |

Override with `--data-dir`, `--opencode-dir`, `--config`, `BRAIN_DATA_DIR`, `BRAIN_CONFIG`, `OPENCODE_CONFIG_DIR`, or `BRAIN_DATABASE_URL`.

## CLI overview

| Area | Commands |
|---|---|
| Setup / health | `setup`, `upgrade`, `uninstall`, `init`, `migrate`, `status`, `doctor` |
| Telemetry & insights | `telemetry sync`, `telemetry summary`, `telemetry impact`, `telemetry session`, `telemetry feedback`, `telemetry rescore`, `telemetry miss`, `telemetry sources`, `telemetry config`, `telemetry calls`, `telemetry backfill` |
| Models | `models status`, `models test embeddings\|decisions`, `models config`, `models reembed` |
| Memory | `remember`, `search`, `get`, `context`, `graph status\|rebuild\|explore\|path`, `revise`, `retract`, `verify`, `unverify`, `answerable`, `handoff`, `recent`, `source-add`, `page-save`, `export` |
| Review | `review list\|show\|approve\|reject\|approve-all\|reject-all\|interactive`, `polish`, `lint`, `audit` |
| Council | `council status\|config\|run\|list\|show\|retry\|cancel\|restore\|revisions\|revision\|calibration\|curate\|sweep` |
| Dreams / ontology | `dreams ...`, `ontology ...`, `embed`, `telemetry ...` |
| Backups | `backup create\|list\|verify\|restore`, `restore` |
| Evals | `eval`, `eval-lift` |

Run `brain help` for usage details.

## Documentation

- [Installation and operating guide](docs/install.md)
- [Configuration, models, providers, privacy and autonomy](docs/configuration.md)
- [Backup and restore](docs/backup-restore.md)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Development and testing](docs/development.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Development and testing

```bash
npm install
npm run typecheck
node --check gui/init.ts
npm run build              # compile runtime dist/ for bin/brain.mjs or local setup
npm run test:unit          # no database required

# Full integration suite against a disposable Postgres 18 + pgvector + pgGraph:
npm run test:db:up
# Linux/macOS: export BRAIN_TEST_DATABASE_URL=postgres://brain:brain@127.0.0.1:5547/brain_test
# PowerShell:  $env:BRAIN_TEST_DATABASE_URL = "postgres://brain:brain@127.0.0.1:5547/brain_test"
npm test
npm run test:db:down
```

The integration tests drop and recreate the `brain_test` schema; the database name is forced to `brain_test` so a misconfigured URL cannot wipe a live database. See [Development](docs/development.md).

## License

[MIT](LICENSE)
