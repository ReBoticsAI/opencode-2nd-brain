# Second Brain for OpenCode

**`opencode-2nd-brain`** (CLI: `brain`) is a MIT-licensed, self-hosted persistent memory system for [OpenCode](https://opencode.ai). It gives agents scoped long-term memory, a governed ontology layer, knowledge-graph traversal, Dreams session mining, and an autonomous review Council - all backed by PostgreSQL 18 with pgvector and pgGraph.

- **Scoped memory with real enforcement** - grants per agent, sensitivity levels, row-level security for the `brain_reader` role, pending-review queues, and secret redaction.
- **Hybrid retrieval** - semantic embeddings plus full-text, trigram, and pgGraph graph signals; graceful lexical/graph fallback when embeddings are unavailable.
- **Governed ontology** - sources, certified terms, SQL attributes, joins, and guarded read-only SQL queries with audit logging.
- **Autonomous Review Council** - reviewer seats, policy gates, System 1 triage (OpenCode Go Jev when available), revision loop, curated notes, retries, circuit breaker, and budget alerts. **Privacy default is off** - see [Privacy and autonomy](docs/configuration.md#privacy-and-autonomy).
- **Dreams** - idle session mining that proposes memory candidates through the review queue.
- **Works everywhere OpenCode runs** - a server plugin exposes `tools.brain.*` in Code Mode, plus skills, slash commands, hidden agent templates, and a full CLI. OpenCode Desktop additionally gets an optional native `gui/` panel.
- **One-command setup** - `brain setup` installs the package into a managed app directory, starts the portable Docker Compose database stack, writes `brain.json`, wires OpenCode config, skills, agent templates, and `AGENTS.md`, runs migrations, and verifies providers.
- **Backup and recovery** - `brain backup create`, `brain backup restore`, and `brain setup --restore` for off-machine disaster recovery.
- **No bundled model runtime** - setup selects the OpenCode models you already have access to. OpenCode Go is preferred automatically for embeddings and triage; a generic OpenAI-compatible embeddings provider is supported.

## How Second Brain compares

There are a lot of "memory for AI agents" projects, and several are much lighter to try. This section is a quick, honest map of where Second Brain fits. It reflects public documentation in December 2026; these projects move quickly, so check their repositories for current features and licenses.

| Project | Best fit | Storage and retrieval | Interfaces / integration | Notable trade-offs | License |
|---|---|---|---|---|---|
| **Second Brain** (this repo) | OpenCode-native memory with multi-agent governance | PostgreSQL 18 + pgvector + pgGraph in Docker; semantic + full-text + trigram + graph retrieval | OpenCode server plugin (`tools.brain.*`, hooks, commands), CLI, skills, hidden agents, optional Desktop GUI | Scoped grants and sensitivity enforced by RLS, governed ontology layer, autonomous Review Council, audited backups/restore; heavier Docker/Postgres operations than embedded stores | MIT |
| [**Mind**](https://github.com/GabrielMartinMoran/mind) | Lightweight single-user local memory across coding agents | SQLite (`mind.db`); FTS5 full-text + optional OpenAI/OpenRouter embeddings | CLI, MCP server, HTTP API, local web UI | Spaces, tags, links, checkpoints, tiers and memory lifecycle; simple single-user store, not a multi-agent access-control or ontology/Council system | MIT |
| [**opencode-mem**](https://github.com/tickernelz/opencode-mem) | Native OpenCode plugin with automatic capture and local vectors | Embedded Turso/libSQL vector database; local CPU embedding models or OpenAI-compatible embeddings | OpenCode plugin, `memory` tool, local web UI, Markdown vault, backup/sync | Idle-time auto-capture, user profile, dedupe/dreaming consolidation, `<private>` tags and optional encryption; OpenCode-focused rather than cross-agent governance | MIT |
| [**claude-mem**](https://github.com/thedotmack/claude-mem) | Automatic session recall across many coding agents | Local SQLite plus AI-compressed session observations; optional cloud sync | Lifecycle hooks, MCP search tools, worker/viewer; supports Claude Code, Codex, Cursor, OpenCode and more | Very low-effort capture, timeline index and on-demand retrieval; Claude Code-first, and not a scoped multi-agent governance layer | Apache-2.0 |
| [**agentmemory**](https://github.com/rohitg00/agentmemory) | One local memory server shared across many agent tools | Local server + SQLite FTS5; optional graph index and local/remote embeddings | Native plugins and hooks + MCP + REST; includes an OpenCode plugin | Keyless BM25 works out of the box, many MCP tools and a viewer; broader cross-agent coverage, not OpenCode-specific | Apache-2.0 |
| [**Mem0**](https://github.com/mem0ai/mem0) | Adding a memory layer to apps and agent frameworks | Extracted facts in a vector store (and graph variant); Python/TypeScript SDKs; self-hosted server or hosted platform | SDK/API and MCP (OpenMemory) | General-purpose memory infrastructure with hosted features; integration is via SDK/API rather than an OpenCode-native plugin | Apache-2.0 |
| [**Basic Memory**](https://github.com/basicmachines-co/basic-memory) | Human-editable Markdown knowledge base shared with agents | Markdown files + SQLite index; full-text and optional semantic search with a knowledge graph | MCP-native (Claude, Codex, Cursor, and other MCP clients) | Plain files and wikilinks you can edit yourself, optional paid cloud sync; note/knowledge-base oriented, without automatic coding-session hooks, grants/RLS or a review Council | AGPL-3.0 |

**Quick guide:**

- **Want the lightest OpenCode setup with no Docker or Postgres?** Look at [opencode-mem](https://github.com/tickernelz/opencode-mem), [Mind](https://github.com/GabrielMartinMoran/mind), [claude-mem](https://github.com/thedotmack/claude-mem), or [agentmemory](https://github.com/rohitg00/agentmemory). They store memory in SQLite/libSQL/local files and are much faster to install.
- **Want one memory shared across many agent tools via MCP?** claude-mem, agentmemory, Mind, Basic Memory, and Mem0 all cover multiple clients. Second Brain is intentionally OpenCode-native today.
- **Want human-readable Markdown/Obsidian-style notes?** Basic Memory (and Mind's optional Markdown autosync) are built around readable files.
- **Want governed memory for multiple agents on one OpenCode install?** Second Brain is the different one here: PostgreSQL with RLS-enforced scope/sensitivity grants, a certified ontology layer over relational data, pgGraph traversal, an autonomous Review Council with audit/cost controls, and checksummed backup/restore.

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
4. Copies the package into a managed app directory (for example `~/.local/share/second-brain/app` on Linux) and installs production dependencies there.
5. Generates database credentials in `<dataDir>/.env` (mode 0600), copies the portable Compose stack, builds/starts the PostgreSQL 18 + pgvector + pgGraph container, waits for health, and runs migrations + default seed.
6. Writes `<opencodeDir>/brain.json` (0600), adding the server plugin (and optionally the Desktop GUI plugin) to `opencode.json`, adding the skills path, installing hidden agent templates, and merging a fenced Second Brain block into `AGENTS.md`.
7. Records a setup manifest for safe upgrades/uninstalls and probes embeddings/triage, reporting warnings without failing setup if a provider is temporarily unavailable.
8. Prints an explicit **privacy-off** Council notice.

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
