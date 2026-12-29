# Troubleshooting

## Setup and Docker

### `docker: command not found` / "Docker Compose is required"

Install Docker Desktop (Windows/macOS) or Docker Engine + Compose plugin (Linux). Verify `docker compose version` works in the same terminal where you run `brain setup`. On Linux, ensure your user can access the Docker socket (for example `sudo usermod -aG docker $USER`, then log out/in) or run Docker with appropriate permissions.

### Port 5546 already in use

Pass another host port:

```bash
brain setup --pg-port 5547
```

On an existing install, rerunning setup with `--pg-port` updates `<dataDir>/.env` and `brain.json` (the container port mapping changes; restart the stack with `docker compose ... up -d` or `brain upgrade`).

### Container starts but is never healthy

```bash
docker compose -f "<dataDir>/docker-compose.yml" --env-file "<dataDir>/.env" logs brain-pg
```

Common causes: not enough Docker memory/disk, image build blocked by network/proxy, or a stale volume from a different Postgres major version. The stack mounts a named volume (`second-brain-pgdata` by default) at `/var/lib/postgresql` for PostgreSQL 18.

### "Existing unmanaged Second Brain config found"

`brain.json` exists but was not created by this installer (no `setup-manifest.json`). If you want setup to back it up and take ownership, rerun with `--force`. Your original is copied into `<dataDir>/backups/setup-<timestamp>/`.

### Headless Linux / no Desktop app

Use `--gui off`. Everything except the Desktop panel is still installed: server plugin, CLI, skills, agents, and `AGENTS.md` policy. `--gui auto` skips the GUI when `opencode-desktop` is not found.

## OpenCode integration

### Tools `tools.brain.*` are missing in a session

1. Confirm `<dataDir>/app` (and the GUI path if enabled) appear in the `plugins` array of `<opencodeDir>/opencode.json` and the skills path in `skills`.
2. Run `brain doctor`; check the config path it reports matches the OpenCode config dir in use (`OPENCODE_CONFIG_DIR` changes it).
3. Restart OpenCode completely. In Desktop, reload/approve the plugin when prompted.
4. TUI/headless sessions do not need the GUI; only the server plugin path is required for tools.

### Desktop GUI does not show or shows stale UI

After `brain setup`/`brain upgrade` or any GUI change, reload the plugin in Desktop; custom plugins may require one-time hash approval again. Ensure `--gui on` (or `auto` with `opencode-desktop` available) was used and `<dataDir>/app/gui` is in `plugins`. The GUI calls the server plugin over RPC; if the server plugin is not loaded, the panel reports connection errors.

### `opencode` command not found during setup

Setup still works with explicit model flags (`--council-model`, etc.). `opencode models` is only used to suggest defaults. Ensure the OpenCode CLI is on `PATH` for automatic discovery and OpenCode Go credential detection.

## Models and providers

### OpenCode Go credentials unavailable

Sign in with `opencode auth login`, or set `OPENCODE_API_KEY` / `BRAIN_OPENCODE_GO_TOKEN`. Credentials are read at call time from the read-only OpenCode SQLite DB (`opencode.db` under `${XDG_DATA_HOME:-~/.local/share}/opencode`) or env vars. Tokens are never printed or stored in Postgres.

### Embeddings health check fails or search is lexical-only

- `brain models test embeddings` shows the exact provider error (sanitized).
- For custom providers, confirm the URL is a full OpenAI-compatible `/embeddings` endpoint, the model id is correct, and the server returns `data[i].embedding` arrays of exactly **1024** floats. A dimension mismatch is reported explicitly.
- If the API key env var is set in your shell but not visible to the OpenCode server process, store a fallback via `brain setup --embedding-api-key ...` or `brain models config --embeddings-custom-api-key ...` (0600 `brain.json`), or set the env var where OpenCode runs.
- After changing provider/model, run `brain models reembed --confirm`.
- Embedding failure does not break memory reads/writes; lexical/trigram/graph search continues until embeddings recover.

### System 1 triage

Triage requires OpenCode Go Jev (`jev-1.16`). If credentials are missing or the setup probe fails, setup writes `council.triageEnabled=false`. Check with `brain models test decisions`; if Jev becomes reachable, re-enable with `brain council config --triage-enabled true`. Do not point `decisions` at a chat model; the decisions API requires typed probabilities (`noul`/`choice`/`score`).

### Custom embeddings provider key stored in brain.json

`embeddings.customApiKey` is stored in plain text in `brain.json` (mode 0600) only when you choose to store a fallback key. Prefer `customApiKeyEnv` with an environment variable. `brain models status` reports only `apiKeyConfigured`, never the key.

## Database and tests

### `BRAIN_TEST_DATABASE_URL is required`

The integration suite needs a disposable PostgreSQL 18 database with pgvector and pgGraph. Start one with:

```bash
npm run test:db:up
export BRAIN_TEST_DATABASE_URL=postgres://brain:brain@127.0.0.1:5547/brain_test
npm test
npm run test:db:down
```

PowerShell: `$env:BRAIN_TEST_DATABASE_URL = "postgres://brain:brain@127.0.0.1:5547/brain_test"`.

The tests drop/recreate the schema and force the database name to `brain_test`. Do not point `BRAIN_TEST_DATABASE_URL` at a cluster where `brain_test` is a database you care about.

### `brain doctor` reports missing RLS or pgGraph

Make sure migrations ran (`brain migrate`) and the stack uses the bundled pgGraph-enabled image (`shared_preload_libraries=graph`). Run `deploy/scripts/pggraph-setup.sql` via `brain restore` (it runs automatically) or manually inside the container if the projection is corrupt:

```bash
docker compose -f "<dataDir>/docker-compose.yml" --env-file "<dataDir>/.env" exec -T brain-pg \
  psql -U brain -d brain -v ON_ERROR_STOP=1 < deploy/scripts/pggraph-setup.sql
```

### Hourly graph maintenance fails with pgGraph diagnostic `PG007`

`PG007` means `graph.run_scheduled_maintenance()` hit `graph.maintenance_memory_mb` (default 256 MB) while ingesting a backlog of `graph._sync_log` rows. `deploy/scripts/graph-maintenance.sh` raises the session limit to 512 MB with `PGOPTIONS`. If the backlog is large or stuck (for example after a long failure loop), run `brain migrate` (schema 18 fixes ontology projection refresh churn) or `brain graph rebuild` to rebuild the projection and advance the sync watermark.

### Database connection refused

Check the container is running and the port from `.env` matches `brain.json` (`SECOND_BRAIN_PG_PORT`, default 5546). `brain setup --pg-port` updates both. If you changed `.env` manually, update `databaseUrl` in `brain.json` or rerun `brain upgrade`.

## Backup and restore

### `Target database already contains schema version N`

A restore refuses to overwrite a non-empty database unless `--force` is passed. With `--force`, a fresh pre-restore safety backup is created under `<dataDir>/backups/` first. Verify that snapshot before proceeding.

### `Checksum mismatch` on restore/verify

The bundle was modified or truncated. Do not restore it; use another copy. Re-run `brain backup verify <bundle>` on the original/off-machine copy.

### Restore fails at `pg_restore`

Confirm the bundle was produced by this package (`manifest.json` format `second-brain-backup-v1`) and that the Docker container is healthy. Restoring a dump from a newer PostgreSQL major version into an older server is not supported; this package pins PostgreSQL 18.

### Restored config points at the old database password

`--restore-config` copies the bundle's `brain.json` including its original `databaseUrl`. Prefer `brain setup --restore <bundle> --yes` on a new machine (which regenerates credentials and rewrites `databaseUrl`), or edit `databaseUrl` in `brain.json` after `--restore-config`.

## Windows-specific notes

- Paths in `opencode.json` use Windows separators; setup preserves and deduplicates them case-insensitively where it checks for existing GUI paths.
- File mode bits (0600) are best-effort on Windows; protect `%LOCALAPPDATA%\second-brain` and `%USERPROFILE%\.config\opencode\brain.json` with appropriate NTFS permissions if other users share the machine.
- If `npm` is only available as `npm.cmd`, setup handles this automatically; run `brain setup` from a normal PowerShell/CMD prompt rather than a restricted environment where `npm` is blocked.
## Telemetry and Memory Impact

### Telemetry is stale or auto-sync is not running

Auto-sync is enabled by default and runs on plugin startup (delayed ~12s), every 15 minutes, and after session idle. Check:

```bash
brain telemetry sources
brain telemetry config --json
brain telemetry sync --force
brain doctor
```

On a headless host without a local OpenCode SQLite DB, auto-sync skips quietly (expected). "Unchanged" syncs are normal when the OpenCode DB fingerprint has not changed. Verify `BRAIN_OPENCODE_DB` / `XDG_DATA_HOME` if OpenCode stores its DB elsewhere.

### Memory Help Score is n/a or judge coverage is low

The score needs at least 3 active sessions and 3 turns with retrieval hits by default. Judge coverage fills asynchronously via the scheduler (daily cap `telemetry.judge.maxCallsPerDay=200`, concurrency 1); judge rows can be pending briefly. Judge failures fall back to deterministic scoring and show under `judge.error`; `brain telemetry rescore` re-runs maintenance and pending judge jobs. If the hidden `memory-judge.md` agent or headless `opencode` CLI is unavailable, judge rows are skipped/error and deterministic fields remain valid.

### Judge privacy / disabling or restricting it

The judge sends bounded, redacted excerpts of the question, final answer, and top returned refs to `opencode-go/deepseek-v4.1-flash` (default effort) by default. Restrict or disable:

```bash
brain telemetry config --judge-exclude-scopes personal,finance,health --judge-max-sensitivity 3
brain telemetry config --judge-enabled false
```

Every judge call is visible under `brain telemetry calls --days 7 --group-by feature` as `insight_judge`.

### Missed opportunities look noisy

Lexical/trigram + semantic matching is a suggestion, not proof; review `brain telemetry miss --days 7` candidate refs. Semantic matching uses the active embedding provider (`telemetry.missedOpportunity.semantic=true` by default, threshold 0.58; tune with `brain telemetry config --missed-min-similarity 0.65` or disable with `--missed-semantic false`). If embeddings are unavailable or stale, lexical matches remain. Tighten prompts/AGENTS/skills when the same agents repeatedly skip memory, or add eval cases for recurring failures. Missed-opportunity rows are owner-only and idempotent per session/first message.

### Retention: where did my insight rows go?

Only when you explicitly set `telemetry.retentionDays > 0` do old observability rows prune (retrieval events, scores, feedback, sync runs). Default is `0` = keep forever. Memory items/pages/sources/ontology/Council data are never pruned by this setting.
### Installed skills, docs, or AGENTS.md look stale after upgrade

`brain upgrade` replaces managed app files under `<dataDir>/app` (including `skills/`, `docs/`, and `deploy/` templates), refreshes hidden agent templates such as `memory-judge.md`, and rewrites the fenced Second Brain block in `<opencodeDir>/AGENTS.md` from the latest `deploy/AGENTS.global.md` (content outside the markers is preserved). If you maintain an unmanaged/manual install (for example a source checkout referenced directly as a plugin), update that checkout and refresh its skills, docs, and AGENTS.md yourself, then restart or reload OpenCode.
### Earlier decisions in a long-lived session were never mined

Normal Dreams digests are bounded and sample across the whole session, but a very long session may still contain more history than one digest can represent. Mine all prompts/replies explicitly:

```bash
brain dreams run --session <sessionId> --full
```

Full mode runs the dreamer over chronological segments of the redacted session and dedupes candidates; results appear in Review/Council like any other dream. Candidates remain pending/reviewable until approved. Completed runs record a `coveredThroughMs` cursor so later automatic dreams only process newer entries; use `--all` (or an explicit manual run) to deliberately re-mine already covered history. If pgGraph graph tools fail with a `weight sync` error on schema <17, run `brain migrate` (schema 17 re-registers the memory edge without the incompatible numeric weight column and rebuilds the graph projection).
