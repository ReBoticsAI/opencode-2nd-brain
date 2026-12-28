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
