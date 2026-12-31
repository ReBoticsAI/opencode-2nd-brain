# Development and testing

## Requirements

- Node.js 24 LTS or newer - the source/tests rely on native TypeScript type stripping and `node:sqlite`. (Published runtime code is compiled JS in `dist/`.)
- Docker with Compose v2 for the integration test database.
- `.ts` sources run directly with Node during development and tests. `npm run build` compiles `src/` into `dist/` (plus SQL migrations) for npm packaging and managed installs, because Node does not type-strip TypeScript files inside `node_modules`. `npm pack`/`npm publish` run the build automatically via `prepack`.

## Repository layout

```
src/            server plugin, CLI, RPC, core library, migrations
gui/            optional OpenCode Desktop GUI plugin (folder plugin)
skills/         global skills copied into the managed app
deploy/         Docker Compose stack, Postgres image Dockerfile, pgGraph setup SQL, agent templates, AGENTS block
evals/          eval case examples and format docs
test/           node:test suites
docs/           user and operator documentation
bin/            brain CLI entry
```

## Local development

```bash
npm install
npm run typecheck
node --check gui/init.ts          # GUI TS syntax check (Node type stripping compatible)
npm run build                     # compile dist/ for bin/brain.mjs or local setup
npm run test:unit                 # fast unit tests, no database needed
```

### Integration tests

The full suite in `test/core.test.ts` exercises the database, pgvector, pgGraph, RLS, RPC, Council, Dreams, ontology, telemetry, and CLI paths. It requires a disposable PostgreSQL 18 database with pgvector and pgGraph and a superuser connection string in `BRAIN_TEST_DATABASE_URL`.

```bash
npm run test:db:up
# Linux/macOS
export BRAIN_TEST_DATABASE_URL=postgres://brain:brain@127.0.0.1:5547/brain_test
# Windows PowerShell
$env:BRAIN_TEST_DATABASE_URL = "postgres://brain:brain@127.0.0.1:5547/brain_test"

npm test
npm run test:db:down
```

Notes:

- The test database service is the `brain-pg-test` profile in `deploy/docker-compose.yml`; it uses the same local `pg-image` build.
- The tests drop and recreate the schema inside `brain_test`. The URL pathname is forced to `/brain_test` so a misconfigured URL cannot wipe another database on the same server.
- Tests set deterministic local embeddings/decisions endpoints (`127.0.0.1:9`) and a temporary `brain.json`; they do not call external model providers except through local mock HTTP servers inside tests.
- `test/setup-backup.test.ts` covers setup helpers/dry-run planning and backup/restore with a fake Docker command runner (including checksum tampering and pre-restore safety backups).

## CI

`.github/workflows/ci.yml` runs on Ubuntu:

1. `npm ci`, typecheck, `node --check gui/init.ts`, unit tests.
2. Builds `deploy/pg-image` locally, starts a disposable container, waits for health, and runs `npm test` with `BRAIN_TEST_DATABASE_URL`.
3. Runs an `npm pack` smoke check: packs the package, installs the tarball into a temporary prefix, verifies `brain help`, runs `brain setup --dry-run --json` against temporary directories, and checks that the expected runtime assets (`gui/plugin.toml`, `deploy/pg-image/Dockerfile`) are included.

## Packaging and release

- Package name: `opencode-2nd-brain`; CLI bin: `brain` (via `bin/brain.mjs` -> `dist/cli.js`).
- The published package exports compiled `dist/index.js` (server plugin entry) and `dist/rpc.js`, and includes `dist`, `gui`, `bin`, `deploy`, `skills`, `evals`, `docs`, `README.md`, `LICENSE` (not tests, not `src`, not node_modules).
- Managed installs copy the package payload (`dist`, `gui`, `bin`, `deploy`, `skills`, `docs`, `README.md`, `LICENSE`, and package manifests) into `<dataDir>/app` and install production dependencies there; OpenCode loads the compiled server plugin, while `gui/init.ts` remains a folder plugin loaded by Desktop outside `node_modules`. `brain upgrade` replaces that payload (including installed skills/docs) and rewrites the managed `AGENTS.md` block from `deploy/AGENTS.global.md`.
- Before running setup from a source checkout, run `npm run build`; published tarballs already include `dist`.
- `npm pack --dry-run` should list the runtime assets and migrations under `dist/core/migrations`.
- `.github/workflows/release.yml` triggers on `v*` tags: runs checks, publishes the pg image to GHCR (`ghcr.io/<owner>/second-brain-pg:<version>` and `:latest`), and publishes the npm package with provenance via npm Trusted Publishing (GitHub OIDC; no long-lived token). The npm package settings must have a Trusted Publisher for repository `ReBoticsAI/opencode-2nd-brain` and workflow `release.yml` with `npm publish` allowed.
- To publish from a workstation instead: `npm login`, `npm publish --access public --provenance` (or `npm publish --access public`), and optionally `docker build -t ghcr.io/<owner>/second-brain-pg:1.2.1 deploy/pg-image && docker push ...`.
- Keep behavior in sync across README, docs, skills, `deploy/AGENTS.global.md`, `deploy/.env.example`, and agent templates; setup/upgrade copies package `skills/`/`docs/` and rewrites the managed `AGENTS.md` block on upgrade.
- Update the version in `package.json`, `package-lock.json`, `gui/package.json` (metadata only), `gui/plugin.toml`, `src/rpc-handlers.ts` (`BRAIN_VERSION`), `src/core/setup.ts` (`appVersion`), `src/core/backup.ts`, and version references in `README.md`/`docs/development.md` when cutting a release.

## Manual clean-machine smoke test

With Docker available and a fresh temporary HOME/profile:

```bash
npm pack
npm install -g ./opencode-2nd-brain-0.2.11.tgz
brain setup --dry-run --yes \
  --council-model opencode-go/deepseek-v4.1-flash#max \
  --dreams-model opencode-go/deepseek-v4.1-flash#low \
  --ontology-model opencode-go/deepseek-v4.1-flash#max \
  --embedding-provider custom \
  --embedding-url https://embed.example.invalid/v1/embeddings \
  --embedding-model embed-1024 \
  --triage no --gui off
brain setup --yes ...   # real run in the temp HOME with an isolated --pg-port
brain doctor
brain backup create --include-config
brain backup verify <bundle>
brain uninstall --yes
```

Do not run setup against your personal profile when validating packaging; use a separate machine, container, or temporary OS user so your real `~/.config/opencode` and Docker volumes are untouched.

## Code style

- TypeScript strict mode, ESM only (`.ts` import extensions), `verbatimModuleSyntax` and `erasableSyntaxOnly` (no enums/namespaces/parameter properties).
- No new runtime dependencies without a clear need; keep setup/backup logic Node-built-ins + existing `pg` dependency.
- Never log or persist secrets; reuse `redactSecrets` / `sanitizeProviderError` for provider errors.
- User-facing docs and CLI messages should avoid personal paths or machine names.
