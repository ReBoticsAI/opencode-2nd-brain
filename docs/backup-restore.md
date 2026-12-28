# Backup and restore

Second Brain backups are self-contained directories that work on Windows, macOS, and Linux. They use `pg_dump`/`pg_restore` **inside the `brain-pg` Docker container**, so no host PostgreSQL client tools are required.

## Create a backup

```bash
brain backup create [--output <dir>] [--include-config] [--json]
```

- By default the bundle is written to `<dataDir>/backups/brain-backup-<UTC timestamp>/`.
- `--output <dir>` writes bundles under `<dir>` instead.
- `--include-config` also stores `brain.json`, `opencode.json`, `AGENTS.md`, and managed agent templates under `config/` inside the bundle.
- `--json` prints the bundle path, manifest, and checksums as JSON.

Bundle layout:

```
brain-backup-20261228T210038Z/
  brain.dump        # custom-format pg_dump (schema + data, includes pgvector/pgGraph tables)
  manifest.json     # format, createdAt, appVersion, schemaVersion, database/user, dump sha256, file list
  SHA256SUMS        # sha256sum-compatible checksums for brain.dump and any config files
  config/           # only with --include-config: brain.json, opencode.json, AGENTS.md, agents/*.md
```

Verify a bundle at any time (checks manifest format and every file checksum):

```bash
brain backup verify <bundle-dir>
```

List local bundles:

```bash
brain backup list
```

### Security of backup bundles

- `brain.dump` contains all memory data, audit logs, and telemetry ledger rows. Treat it as sensitive.
- `--include-config` adds `brain.json` (database password, possibly a stored custom embeddings API key), `opencode.json` (may contain unrelated MCP tokens if your config has them), and agent/AGENTS files. Store config-included bundles encrypted and access-controlled.
- Bundles are written with mode 0600 on POSIX where supported; directory permissions are best-effort on Windows.
- **Copy bundles off-machine** after creation (external drive, NAS, object storage, rclone, restic, etc.) - a backup on the same disk is not disaster recovery.

## Restore into an existing installation

```bash
brain backup restore <bundle-dir> [--force] [--restore-config] [--json]
# alias:
brain restore <bundle-dir> [--force] [--restore-config]
```

Behavior:

1. Verifies `manifest.json` and all checksums before touching the database.
2. Ensures the Compose stack is running (`docker compose up -d`; does not rebuild the image).
3. Refuses to overwrite a database that already has a schema (schema version > 0) unless `--force` is passed.
4. Ensures the cluster-level `brain_reader` and `brain_graph_reader` roles exist (roles are not included in `pg_dump` output, so this is what makes restore work on a brand-new Docker volume/machine). With `--force`, first creates an automatic **pre-restore safety backup** under `<dataDir>/backups/` using the current database, then drops and recreates the target database, and restores the dump with `pg_restore --no-owner` (keeping RLS policies and read-only role grants/ACLs from the dump).
5. Runs `deploy/scripts/pggraph-setup.sql` to re-register pgGraph tables/edges and rebuild its derived projection (relation OIDs change after a logical restore).
6. Runs pending migrations and seed defaults.
7. Reports the resulting schema version. `--restore-config` additionally copies config files from the bundle into the OpenCode config dir, keeping existing files as `*.pre-restore`; unrelated agent files are left untouched.

The database name and user are read from `<dataDir>/.env`, not from the dump, so a restored database uses your current stack credentials. `--restore-config` overwrites `brain.json` with the bundle's config (including its old `databaseUrl`), so only use it when the credentials match or you intend to edit `brain.json` afterwards. Prefer `brain setup --restore` for new-machine recovery.

## New-machine recovery with `brain setup --restore`

```bash
# Install Node.js, Docker, and OpenCode first. Copy the backup bundle to the new machine.
npx opencode-2nd-brain setup --restore <bundle-dir> --yes
# or if models/settings should be chosen interactively:
npx opencode-2nd-brain setup --restore <bundle-dir>
```

What happens:

1. Setup installs the managed app, generates fresh `<dataDir>/.env` credentials, writes the portable Compose stack, and starts the database container.
2. If the bundle contains `config/brain.json` and no local `brain.json` exists yet, setup seeds model choices, Council policy, and custom embeddings settings from it, but **always regenerates `databaseUrl`** to match the new stack credentials.
3. The database is restored (schema version from bundle), pgGraph is re-registered, and migrations/seed are applied.
4. Setup writes `brain.json`, wires OpenCode config/skills/agents/AGENTS.md, probes providers, and prints the privacy notice.
5. Run `brain doctor` to confirm schema, RLS, pgGraph, and model health; reload OpenCode.

If the bundle does not include config, setup uses defaults/flags to write a new `brain.json`; the restored memory data, ontology, Council history, and audit logs are intact in the database.

## Off-machine recovery checklist

1. Keep at least one recent bundle off the host (and ideally one off-site).
2. Record your chosen models and any custom embeddings settings in your own secrets manager (or use `--include-config` with an encrypted bundle).
3. On a new machine: install prerequisites, run `brain setup --restore <bundle> --yes`, then `brain doctor`.
4. Reload OpenCode and confirm `tools.brain.context` / `tools.brain.search` return restored memories with your agent grants.
5. Verify embeddings: if the embeddings provider changed (for example new API key or model), run `brain models test embeddings` and `brain models reembed --confirm`.
6. Re-create off-machine backup scheduling for the new host.

## Recovery drill (recommended)

Periodically verify that a backup actually restores:

```bash
brain backup verify <bundle>
brain backup restore <bundle> --force    # on a test install, or use a separate --data-dir/--pg-port
brain doctor
```

Use a separate `--data-dir` and `--pg-port` (or a separate machine) so a drill never risks live data. The test suite also exercises create/verify/restore with a fake Docker runner and checksum tampering, and the integration tests exercise schema/migration restores.

## Notes and limitations

- Logical dump/restore is portable across machines and architectures; PostgreSQL major version must be compatible (this package uses PostgreSQL 18).
- The Docker named volume (`second-brain-pgdata` by default) is separate from logical backups. Removing the container does not remove the volume; `docker compose down -v` does - use caution.
- `brain restore` does not stop OpenCode or prevent concurrent writes; for busy installations, stop OpenCode or run restore when idle so writes are not lost mid-restore.
- Backups include memory data only, not the OpenCode session SQLite database (`opencode.db`). Dreams/telemetry can re-read sessions when available; back up `opencode.db` separately if you need it.
