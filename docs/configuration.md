# Configuration, models, providers, privacy and autonomy

## Files and environment

| Path | Purpose |
|---|---|
| `<opencodeDir>/brain.json` | Primary Second Brain config (mode 0600). Contains `databaseUrl`, `embeddings`, `decisions`, `council`, `dreams`, and `ontology` settings. |
| `<dataDir>/.env` | Docker Compose database credentials (`POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD`, `SECOND_BRAIN_PG_PORT`, project name). Mode 0600. |
| `<dataDir>/docker-compose.yml` | Portable PostgreSQL 18 + pgvector + pgGraph stack copied by setup. |
| `<dataDir>/setup-manifest.json` | Installed paths, plugin/skills paths, models, and managed agent list. |
| `<opencodeDir>/opencode.json` | OpenCode config where setup adds `plugins` entries and the `skills` path. |
| `<opencodeDir>/AGENTS.md` | Global instructions; setup merges the managed block between `<!-- second-brain:global:v1 -->` and `<!-- /second-brain:global:v1 -->`. |
| `<opencodeDir>/agents/` | Hidden agent templates: `dreamer.md`, `ontology-builder.md`, `council-*.md`. |

Environment variables that override file settings (see `src/core/config.ts` for the full list):

- `BRAIN_CONFIG` - explicit `brain.json` path (default `<opencodeDir>/brain.json`; `OPENCODE_CONFIG_DIR` changes `<opencodeDir>`).
- `BRAIN_DATABASE_URL` / `DATABASE_URL` - database connection string.
- `BRAIN_DATA_DIR` - managed data directory.
- `BRAIN_EMBEDDINGS_PROVIDER` (`opencode-go`, `custom`, `local`), `BRAIN_EMBEDDINGS_GO_URL`, `BRAIN_EMBEDDINGS_GO_MODEL`, `BRAIN_EMBEDDINGS_CUSTOM_URL` (or `BRAIN_EMBEDDINGS_URL`), `BRAIN_EMBEDDINGS_CUSTOM_MODEL`, `BRAIN_EMBEDDINGS_API_KEY_ENV`, `BRAIN_EMBEDDINGS_API_KEY`.
- `BRAIN_DECISIONS_PROVIDER` (`opencode-go`, `local`), `BRAIN_DECISIONS_GO_URL`, `BRAIN_DECISIONS_GO_MODEL`, `BRAIN_DECISIONS_LOCAL_URL`, `BRAIN_DECISIONS_LOCAL_MODEL`.
- `BRAIN_OPENCODE_GO_TOKEN` / `OPENCODE_API_KEY` (OpenCode Go bearer token; normally read automatically from the local OpenCode credential store).
- `BRAIN_OPENCODE_DB` or `XDG_DATA_HOME` (read-only OpenCode SQLite DB location used for telemetry, Dreams mining, and OpenCode Go credentials; default `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db`).

### `brain.json` shape

```json
{
  "databaseUrl": "postgres://brain:<generated>@127.0.0.1:5546/brain",
  "embeddings": {
    "provider": "opencode-go | custom | local",
    "dim": 1024,
    "goUrl": "https://opencode.ai/inference/go/openai/v1/embeddings",
    "goModel": "qwen3-embedding-8b",
    "customUrl": "https://api.example.com/v1/embeddings",
    "customModel": "text-embedding-3-small",
    "customApiKeyEnv": "MY_EMBEDDINGS_KEY",
    "customApiKey": "(optional fallback; prefer env var)",
    "customHeaders": { "X-Tenant": "demo" },
    "localUrl": "http://127.0.0.1:8082/v1/embeddings",
    "localModel": "Qwen3-Embedding-0.6B-Q8_0.gguf"
  },
  "decisions": { "provider": "opencode-go", "model": "jev-1.16" },
  "council": { "...": "see Privacy and autonomy" },
  "dreams": { "enabled": true, "model": "opencode-go/deepseek-v4.1-flash#low" },
  "ontology": { "compileModel": "opencode-go/deepseek-v4.1-flash#max" }
}
```

The embedding vector dimension is fixed at **1024** in the database schema. Every provider must return 1024-dimension vectors; setup and `brain models test embeddings` report a dimension mismatch if not.

## Embeddings providers

### OpenCode Go (preferred)

- Default: `https://opencode.ai/inference/go/openai/v1/embeddings`, model `qwen3-embedding-8b`.
- Credentials are resolved at call time from `BRAIN_OPENCODE_GO_TOKEN`, `OPENCODE_API_KEY`, `BRAIN_OPENCODE_API_KEY`, or the active `opencode` OAuth credential in the read-only OpenCode SQLite database (`opencode auth login`). Tokens are never logged or stored in PostgreSQL.
- Requests send `{ model, input, dimensions: 1024, encoding_format: "float" }`.

### Custom (generic OpenAI-compatible)

Use any endpoint that accepts an OpenAI-style request:

```http
POST <customUrl>
Authorization: Bearer <api key>      (when configured)
Content-Type: application/json
X-Tenant: demo                      (optional customHeaders)

{"model":"text-embedding-3-small","input":["text one","text two"]}
```

and returns:

```json
{"data":[{"index":0,"embedding":[0.01, ... 1024 values ...]}]}
```

Configuration precedence for the API key: environment variable named by `customApiKeyEnv` (default `BRAIN_EMBEDDINGS_API_KEY`), then `embeddings.customApiKey` stored in `brain.json`. `Authorization` is omitted if no key is configured; custom headers from `embeddings.customHeaders` are sent (except overrides of `Content-Type`/`Authorization`).

Setup flags:

```bash
brain setup --embedding-provider custom \
  --embedding-url https://api.example.com/v1/embeddings \
  --embedding-model text-embedding-3-small \
  --embedding-api-key-env MY_EMBEDDINGS_KEY
```

Or update an existing install from the CLI:

```bash
brain models config \
  --embeddings-provider custom \
  --embeddings-custom-url https://api.example.com/v1/embeddings \
  --embeddings-custom-model text-embedding-3-small \
  --embeddings-custom-api-key-env MY_EMBEDDINGS_KEY \
  --embeddings-custom-headers '{"X-Tenant":"demo"}'
brain models test embeddings
brain models reembed --confirm     # after changing provider/model, rebuild vectors
```

In the Desktop GUI, Settings -> Second Brain -> Models lets you choose **Custom (OpenAI-compatible)**, enter the URL, model, and API key env var name, test, save, and re-embed. A literal fallback key can be stored via setup or `--embeddings-custom-api-key`; it is written to 0600 `brain.json` and never returned by status RPCs (only `apiKeyConfigured` is reported).

### Local (compatibility only)

The `local` provider is retained for compatibility with self-hosted OpenAI-compatible embedding servers (for example llama.cpp at `http://127.0.0.1:8082/v1/embeddings`). No local model runtime is bundled, downloaded, or started by setup, and `local` is not the default. It sends `{ model, input }` without `dimensions`.

### Degraded mode

If the embeddings provider is unreachable or returns wrong dimensions, writes still succeed (chunks may remain unembedded) and search falls back to full-text, trigram, and graph signals. Fix the provider, run `brain models test embeddings`, then `brain models reembed --confirm` to restore semantic search. Changing the provider or embedding model marks vector state stale; re-embedding clears and rebuilds memory chunk and ontology doc vectors.

## Decisions and System 1 triage

- OpenCode Go Jev (`jev-1.16`) is the default decisions provider when OpenCode Go credentials are available.
- `council.triageEnabled` is enabled by setup only when OpenCode Go Jev is available. If credentials are missing or expired, setup sets it to `false`; if the post-setup probe fails, setup also disables triage and writes `council.triageEnabled=false`. The system never simulates Jev with a chat model. Re-enable it with `brain council config --triage-enabled true` once `brain models test decisions` succeeds.
- A `local` decisions endpoint (`/v1/systemone`, for example `jev-style-2b-v4`) is a compatibility option only; there is no bundled local service. `brain models config --decisions-provider local --decisions-local-url ...` configures it; setting a non-OpenCode-Go provider disables triage.

`brain models status`, `brain models test decisions`, and `brain doctor` report provider availability; the GUI Models page shows the same.

## Dreams, Council, and ontology models

- `dreams.model` - OpenCode model for the hidden `dreamer` agent (OpenCode Go models).
- `ontology.compileModel` - OpenCode model for the hidden `ontology-builder` agent.
- `council.seats.*` - models for `evidenceAuditor`, `skepticArchivist`, `domainData`, `privacyScope`, and `chairman`. Setup defaults all five to the selected Council model; edit `brain.json` or use the GUI to customize per seat.

Model ids use `provider/model` with an optional `#variant` (for example `opencode-go/deepseek-v4.1-flash#max`).

## Privacy and autonomy

**Autonomous Council defaults are privacy-off:**

- `council.enabled: true`, `council.mode: "auto"`.
- `council.auto.allowedScopes: []` (empty means all scopes) and `council.auto.maxSensitivity: 4` (all sensitivity levels) are eligible for Council review and automatic policy decisions.
- `council.ownerRouting.enabled: true` with `rules: []` - no owner-routing exclusions are configured by default.
- Agent writes in full-auto mode become `pending_review` briefly and are queued for Council review; approved content becomes searchable. Council approval adds `council_verified`, never `owner_verified`.
- Secrets matching redaction patterns (bearer tokens, API keys, passwords, private keys, and similar patterns) are redacted before model calls and storage where applicable. Redaction is best-effort; **do not store secrets in memory**.
- Sensitivity 4 content is still sent to the configured model provider when eligible. If content must not leave your machine/provider, configure owner routing or scope limits.

Setup prints an explicit notice summarizing this. To restrict model exposure, configure owner-routing rules in `council.ownerRouting.rules` (for example:

```json
{
  "id": "owner-private",
  "enabled": true,
  "scopes": ["personal", "finance", "health", "owner-only"],
  "reason": "Private scopes stay with the owner"
}
```

or `{"minSensitivity": 3, "reason": "Sensitive content goes to the owner"}`, or restrict `council.auto.categories`) and/or narrow `council.auto.allowedScopes` (for example `["work", "research"]`). Owner-routed writes return `writeGate=owner_review` and are not sent to Council models. Use `brain council config ...` or edit `brain.json`, then `brain council status --json` to verify.

Other Council defaults worth reviewing in [docs/architecture.md](architecture.md): per-seat timeouts, max concurrency 1, hourly auto cap 100, daily model cost cap $10, revision loop enabled (max 3 rounds, 25/hour by default), retries/circuit breaker, and curated notes. Defaults live in `DEFAULT_COUNCIL_CONFIG` in `src/core/config.ts`; set limits appropriate for your cost tolerance.

## Embeddings / model CLI quick reference

```bash
brain models status [--json]
brain models test embeddings [--provider opencode-go|custom|local] [--model M]
brain models test decisions [--provider opencode-go|local] [--model M]
brain models config --embeddings-provider ... --embeddings-model M [--embeddings-custom-url ...] [--reembed]
brain models reembed --confirm
```

## Optional baseline agent for `brain eval-lift`

`brain eval-lift` compares a memory-enabled agent with a memoryless baseline agent. Create `~/.config/opencode/agents/baseline.md` if it does not exist:

```markdown
---
description: Memoryless baseline for Second Brain answer-lift evals. No tools.
mode: primary
hidden: true
permissions:
  - action: "*"
    resource: "*"
    effect: deny
---

Answer the user's question from your own knowledge only. Do not call tools and do not claim to have memory access.
```
