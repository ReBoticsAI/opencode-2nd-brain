# Security policy

## Reporting a vulnerability

Please report security issues privately to the repository maintainers (for example, via GitHub Security Advisories) rather than opening a public issue with exploit details. Include the affected version, reproduction steps, and impact. Do not include real secrets or personal memory data in reports.

## Security model and defaults

- **Local-first credentials**: database credentials are generated randomly at setup and stored in `<dataDir>/.env` (mode 0600). OpenCode Go credentials are read at call time from environment variables or the local OpenCode credential store; they are never written to PostgreSQL or logged.
- **Config files**: `brain.json` is written with mode 0600 and may contain the database URL and an optional custom embeddings fallback key. Protect it accordingly. Prefer environment variables for API keys (`embeddings.customApiKeyEnv`).
- **Backups**: `brain.dump` contains all memory, audit, and telemetry data. Bundles created with `--include-config` also contain `brain.json`, `opencode.json`, `AGENTS.md`, and agent templates, which may include secrets. Store and transfer bundles encrypted and access-controlled.
- **Redaction**: secret-like patterns (bearer tokens, API keys, passwords, private keys, and similar) are redacted from stored text and provider errors where implemented. Redaction is best-effort; do not store secrets in memory and avoid putting secrets in prompts sent to models.
- **Agent access control**: the database enforces scope/sensitivity grants through RLS with the `brain_reader` role; `brain doctor` checks RLS coverage. The SQL guard allows audited read-only `SELECT` only. Application-level checks (`requireScope`, write gateway) sit above RLS.
- **Privacy-off Council default**: by default the autonomous Council can send all scopes and sensitivity levels (up to 4) of eligible writes and ontology drafts to the configured model provider. This is intentional and surfaced during setup; configure `council.ownerRouting.rules` or narrow `council.auto.allowedScopes` to restrict it. Council approval never substitutes for explicit owner verification.
- **Memory judge**: enabled by default on scored retrieval turns, using `opencode-go/deepseek-v4.1-flash` at default effort with bounded, redacted excerpts (question, final answer, top retrieved refs). It respects `telemetry.judge.maxSensitivity` (default 4) and `excludeScopes` (default empty); recommend excluding personal/finance/health scopes if desired. Every call is recorded in `model_calls` (`insight_judge`), capped daily (`maxCallsPerDay=200`), and can be disabled with `judge.enabled=false`. Insights and telemetry tables are owner-only under RLS; no raw assistant answers are stored (hash/refs/signals only), and observability retention defaults to forever (`retentionDays=0`).
- **Prompt-injection boundaries**: session digests, memory content, and catalog metadata are treated as untrusted data by hidden agents (no tools; strict JSON outputs). Model outputs are validated before any database change; Council auto-actions are gated by deterministic policy checks and recorded in the audit log.
- **Local compatibility providers**: the `local` embeddings/decisions provider options are compatibility settings only. No local model server is bundled. Pointing them at untrusted endpoints is equivalent to sending data to that endpoint.

## Operator checklist

- Keep Docker, Node.js, and OpenCode updated.
- Review `telemetry.judge.excludeScopes`/`maxSensitivity` and `brain telemetry impact` as telemetry accumulates; set `telemetry.retentionDays` only if observability tables grow too large.
- Restrict access to `<dataDir>`, `<opencodeDir>/brain.json`, Docker volumes, and backup bundles.
- Keep at least one recent backup off-machine and test restores periodically.
- Review `council.status`, `audit`, and model-call telemetry after enabling autonomous modes.
- Rotate the database password by updating `.env` and `brain.json` (or rerunning setup into a fresh volume), and rotate custom embeddings keys.
