# Installation and operating guide

## Prerequisites

1. **Node.js 24 LTS or newer.** Check with `node --version`.
2. **Docker** with Compose v2:
   - Windows: Docker Desktop (WSL 2 backend recommended).
   - macOS: Docker Desktop (Apple Silicon or Intel).
   - Linux: Docker Engine plus the `docker compose` plugin; make sure your user can run `docker` without interactive sudo (for example, membership in the `docker` group) or run the CLI with the required permissions. The setup stack is portable Compose and does not use systemd, `/mnt/...` mounts, or host Postgres binaries.
3. **OpenCode** installed and signed in (`opencode auth login` if you use OpenCode Go).
4. **Network access** for npm and for the container image layers (`pgvector/pgvector:pg18` and `ghcr.io/evokoa/pggraph:pg18-1.2.1`).

## Install

```bash
# One-off
npx opencode-2nd-brain setup

# Or install globally
npm install -g opencode-2nd-brain
brain setup
```

`brain setup` copies the package (including `dist/`, `gui/`, `deploy/`, `skills/`, `docs/`, `README.md`, and `LICENSE`) into a managed app directory under the data dir, installs production dependencies there, and never modifies the npm package cache. Upgrades replace the managed copy, including installed skills, docs, and agent templates, and rewrite the managed `AGENTS.md` block from the latest template.

### Data directory

| Platform | Default data dir |
|---|---|
| Windows | `%LOCALAPPDATA%\second-brain` |
| macOS | `~/Library/Application Support/second-brain` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/second-brain` |

Override with `--data-dir <path>` or `BRAIN_DATA_DIR`.

### OpenCode config directory

Default: `~/.config/opencode` (`%USERPROFILE%\.config\opencode` on Windows). Override with `--opencode-dir <path>` or `OPENCODE_CONFIG_DIR`.

## Setup flow in detail

1. **Detection** - checks for an existing managed manifest, an unmanaged `brain.json`, Docker Compose, and (optionally) the Desktop app.
2. **Model selection** - lists models from `opencode models` when available and prompts for:
   - Council reviewer/Chairman model (one model for all five seats by default; can be customized later in `brain.json` or the GUI),
   - Dreams model,
   - Ontology compile model,
   - Embeddings provider (`opencode-go` preferred when OpenCode Go credentials are present, otherwise `custom`; `local` is a compatibility option only),
   - Custom embeddings URL/model/API key (if custom),
   - System 1 triage (`yes` only when OpenCode Go Jev is available; otherwise disabled automatically).
3. **Package install** - copies the package into `<dataDir>/app` (including `gui/`, `deploy/`, `skills/`, and `docs/`), copies `docker-compose.yml`, `pg-image/`, and `scripts/`, and runs `npm install --omit=dev` if dependencies are not present yet.
4. **Database bootstrap** - generates a random password and `<dataDir>/.env` (mode 0600) if missing, starts `docker compose -f <dataDir>/docker-compose.yml --project-name <project> up -d --build`, waits for `pg_isready`, then runs migrations and default scope/agent/grant seeding.
5. **Config write** - writes `<opencodeDir>/brain.json` (0600). Existing file contents are backed up under `<dataDir>/backups/setup-<timestamp>/` before overwrite.
6. **OpenCode wiring**:
   - `opencode.json`: adds `<dataDir>/app` (and `<dataDir>/app/gui` when enabled) to `plugins` and `<dataDir>/app/skills` to `skills`, preserving all other keys and entries; removes the GUI entry when `--gui off`/headless.
   - `AGENTS.md`: merges the managed block between `<!-- second-brain:global:v1 -->` and `<!-- /second-brain:global:v1 -->`, replacing an older block in place with the latest packaged `deploy/AGENTS.global.md` template (including observability guidance) while preserving surrounding content and line endings.
   - `agents/`: installs/refreshes hidden agent templates (`dreamer.md`, `ontology-builder.md`, `memory-judge.md`, `council-*.md`), backing up any conflicting files. Unrelated agent files are left untouched.
   - `skills/` and `docs/`: copied with the package into `<dataDir>/app/skills` and `<dataDir>/app/docs`, so upgrades refresh installed skills and reference docs.
7. **Manifest** - writes `<dataDir>/setup-manifest.json` with installed paths, plugin paths, skills path, models, and agent list for safe upgrades/uninstalls.
8. **Provider probes** - checks embeddings health with the written config and, when OpenCode Go triage is enabled, runs a System 1 test. Failures are reported as warnings; the install still succeeds and lexical/graph retrieval works without embeddings.

### Setup flags

| Flag | Meaning |
|---|---|
| `--yes` | Non-interactive; accept defaults/flags. |
| `--dry-run` | Print the plan and validate arguments without writing files or starting Docker. |
| `--gui auto\|on\|off` | Desktop GUI plugin registration. `auto` enables when `opencode-desktop` is found or previously configured. |
| `--force` | Take ownership of an existing unmanaged `brain.json` (it is backed up first). |
| `--restore <dir>` | Recover from a backup bundle created by `brain backup create` (implies database restore instead of fresh migrate/seed). |
| `--restore-force` | Allow restoring over an existing database during `--restore`. |
| `--opencode-dir <dir>` | OpenCode config directory. |
| `--data-dir <dir>` | Managed data directory. |
| `--config <file>` | Explicit `brain.json` path. |
| `--package-root <dir>` | Package source root to copy from (defaults to this package). |
| `--project-name <name>` | Docker Compose project name (default `second-brain`). |
| `--pg-port <port>` | Host port for PostgreSQL (default `5546`). Use another port if 5546 is busy. |
| `--no-deps` / `--skip-deps` | Skip installing production npm dependencies in the managed app dir. |
| `--no-docker` / `--skip-docker` | Skip starting the Compose stack (advanced; database must already be reachable at the generated URL). |
| `--no-verify` | Skip post-setup provider probes. |
| `--council-model <provider/model[#variant]>` | Model for all five Council seats. |
| `--dreams-model <provider/model[#variant]>` | Model for Dreams. |
| `--ontology-model <provider/model[#variant]>` | Model for ontology compile. |
| `--embedding-provider opencode-go\|custom\|local` | Embeddings provider. |
| `--embedding-model <model>` | Embedding model id (for custom, the endpoint's model id). |
| `--embedding-url <url>` | Custom OpenAI-compatible `/embeddings` URL. |
| `--embedding-api-key-env <NAME>` | Environment variable consulted for the custom API key. |
| `--embedding-api-key <key>` | Store a fallback API key in `brain.json` (mode 0600). Prefer the env var. |
| `--triage yes\|no` | Enable/disable System 1 triage (disabled automatically when OpenCode Go Jev is unavailable). |
| `--decisions-provider opencode-go\|local` | Optional decisions provider override. |
| `--decisions-model <model>` | Optional decisions model override. |
| `--json` | Print the setup result as JSON (logs suppressed). |

Environment overrides recognized by the runtime config: `BRAIN_DATABASE_URL`, `BRAIN_CONFIG`, `BRAIN_EMBEDDINGS_PROVIDER`, `BRAIN_EMBEDDINGS_CUSTOM_URL`, `BRAIN_EMBEDDINGS_CUSTOM_MODEL`, `BRAIN_EMBEDDINGS_API_KEY_ENV`, `BRAIN_EMBEDDINGS_API_KEY`, `BRAIN_EMBEDDINGS_GO_URL`, `BRAIN_EMBEDDINGS_GO_MODEL`, `BRAIN_EMBEDDINGS_API_KEY`, and others listed in [Configuration](configuration.md).

## OpenCode Desktop GUI

The Desktop GUI plugin lives in the package's `gui/` folder (`plugin.toml`, `init.ts`, icons, `RPC.md`). It is a local folder plugin and must be registered as its own entry in `opencode.json` `plugins` (`<dataDir>/app/gui`), separate from the server plugin (`<dataDir>/app`).

After `brain setup` or `brain upgrade`:

1. Restart or reload the Desktop app.
2. If prompted that the plugin changed, approve/reload it (custom plugins may require one-time hash approval again after an upgrade).
3. Open the Second Brain workspace tab or the Settings -> Second Brain page.

With `--gui off`, the GUI folder is still copied into the managed app directory but is not registered; TUI/CLI/headless sessions use the server plugin directly.

## Upgrade

```bash
npm install -g opencode-2nd-brain@latest
brain upgrade
```

`brain upgrade` re-runs setup in upgrade mode: it preserves your models, embedding provider, triage setting, Council policy, telemetry settings, and database credentials; replaces managed app files (including `skills/`, `docs/`, and agent templates); refreshes Compose/image files; starts the stack when needed; re-runs migrations + seed; and re-applies OpenCode wiring, including rewriting the managed `AGENTS.md` block with the current template. Backups of changed config files are placed in `<dataDir>/backups/setup-<timestamp>/`. Run `brain doctor` afterwards.

In OpenCode Desktop, the GUI also checks for newer npm releases and shows a compact **2nd Brain - Update Available** pill at the bottom of the left sidebar (`sidebar.footer`). The running server version is shown at the bottom of the Second Brain panel's navigation rail as **2nd Brain vX.Y.Z**. Clicking the pill confirms, then updates a setup-managed install (running the latest `opencode-2nd-brain upgrade` with the manifest paths) or a clean official git checkout on `main` (`git pull --ff-only`, `npm ci`, `npm run build`). Other local copies are reported as needing a manual update. Fully quit and reopen OpenCode Desktop after the update so the new server plugin and GUI load; custom GUI plugins may need one-time approval again. You can still update from the CLI with the commands above at any time.

## Uninstall

```bash
brain uninstall --yes
```

This removes the server/GUI plugin paths and skills path from `opencode.json`, removes the managed agent template files, and strips the fenced Second Brain block from `AGENTS.md`. It intentionally keeps:

- `<opencodeDir>/brain.json` (your settings and any stored custom embeddings key),
- `<dataDir>` including `.env`, backups, managed app files, and `setup-manifest.json`,
- the Docker volume (`second-brain-pgdata` by default).

To remove everything permanently:

```bash
# Stop and remove containers/network for the stack (volume is kept by default)
docker compose -f "<dataDir>/docker-compose.yml" --env-file "<dataDir>/.env" down
# Permanently delete the database volume (double-check the name first!)
docker volume rm second-brain-pgdata
# Then delete the data dir and brain.json manually if desired
```

## Verifying the install

```bash
brain status
brain doctor
```

`brain doctor` checks config, database connectivity, schema version (19), 45-table RLS coverage, pgvector/pgGraph, embedding state, decisions/triage, telemetry auto-sync/judge config, and model providers. Warnings about unavailable embeddings mean semantic search is degraded until a provider is reachable; lexical and graph retrieval still function. Setup also prints the memory-judge notice (enabled by default, `opencode-go/deepseek-v4.1-flash` default effort, bounded/redacted excerpts) and writes a `telemetry` block with defaults; observability retention defaults to `0` (forever).
