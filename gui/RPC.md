# Second Brain GUI plugin — RPC shapes

The GUI half (`gui/init.ts`, contract `1.22`, capability `server-rpc`) talks to the server plugin
only through `Server.RpcAsync("brain", method, input)`. It never reads files, Postgres, SQLite or the
network directly. This file records the JSON shapes the GUI sends and the response fields it reads.
The GUI normalizes camelCase and snake_case and tolerates a few wrapper shapes. The calls and
normalizers were reconciled against the completed `src/rpc.ts` / `src/rpc-handlers.ts` contract
(91 methods, including the RPC-only `health` method, which the GUI does not call).

All inputs are plain JSON objects. Omitted optional keys are not sent (except `{}` for methods with no
input). Errors should use a non-2xx status with `{ "error": "message" }` or `{ "error": { "message": "..." } }`.

## Meta / overview

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `meta` | `{}` | `{ scopes: [{ slug, name?, description?, sensitivity?, exportable? }], agents: [{ id, name?, kind? }], schemaVersion?, name?, version? }` |
| `overview` | `{}` | `{ stats: { items, active, pending_review?, pages, sources, episodes, edges, embedded_chunks?, chunks?, verified_items?, verified_pages? }, recentItems: [item summary], recentEpisodes: [episode summary], scopeCounts: [{ slug, name?, items }], recentAudit? }` |

`overview.stats.pending_review` is memory items only; the header's pending count comes from
`notifications.list.pendingReviewCount` (items + handoff episodes).

`update.status` checks the latest published npm version (cached on the server for 6 hours; errors for
5 minutes; `{ force: true }` bypasses the cache) and returns `{ currentVersion, latestVersion,
updateAvailable, installKind, canUpdate, reason, releaseUrl, npmUrl, checkedAt, cached, error? }`.
`installKind` is `git` (clean official `ReBoticsAI/opencode-2nd-brain` checkout on `main`), `managed`
(a `brain setup` app directory with a matching `setup-manifest.json` beside it), or `local` (manual
updates only). `update.apply` requires `{ confirm: true }`: for `git` it runs `git pull --ff-only`,
`npm ci --no-audit --no-fund`, and `npm run build`; for `managed` it runs the latest npm package's
`upgrade` with the manifest's data/opencode/config paths. It returns `{ updated, alreadyUpToDate,
fromVersion, toVersion, installKind, restartRequired, message }`; the changed files only take effect
after OpenCode restarts.

## Memory items

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `items.list` | `{ q?, scope?, kind?, status?, verified?: boolean, sensitivity?: 1..4, limit?, offset? }` | `{ items: [Item], total?, count? }` (or a bare array) |
| `items.get` | `{ id }` | `{ item: Item, edges: [Edge], revisions: [Revision], supersedes?, old?, ontologyLinks?: [CertifiedOntologyLink], ontologyGraph?: OntologyGraph, polish?: OwnerPolishRequest \| null }` (the GUI shows the first `old`/`supersedes` item in the history chain) |
| `items.remember` | `{ kind, title, body?, scope, aliases?: string[], sensitivity?, importance?, confidence? }` | `{ item: Item, reviewRequired?, embedded?, chunks? }` |
| `items.revise` | `{ id, title?, body?, aliases?: string[], reason?, sensitivity?, importance?, confidence? }` | `{ item: Item, supersededId? }` (new active item id is `item.id`) |
| `items.retract` | `{ id, reason? }` | `{ item? }` |
| `items.verify` | `{ id, verified: true }` | `{ item? }` (backend verifies by id; `verified` is sent for symmetry) |
| `items.unverify` | `{ id, verified: false }` | `{ item? }` |

`Item` fields read: `id, kind, scopeSlug (or scope), title, body, summary, attributes, metadata, aliases,
sensitivity, status, confidence, importance, validFrom, validTo, recordedAt, updatedAt, lastVerifiedAt,
createdBy, supersededBy, verified, verifiedBy, verificationTags`. Snake_case (`scope_slug`, `updated_at`, ...) is accepted.
`verificationTags` contains `owner_verified` and/or `council_verified` (both remain visible when both apply);
`verified` stays the compatibility boolean for `owner_verified`; Council approval adds only `council_verified`.

`Edge` fields read: `id, fromId/from_id, toId/to_id, fromTitle/from_title, toTitle/to_title, type, note, weight, status`.
`Revision` fields read: `version, changedBy/changed_by, changeReason/change_reason, createdAt/created_at, title, status, verified`.

Note: `items.list.verified` is sent as a JSON boolean; `sensitivity` (exact match 1..4) is an optional
filter needed by the Memory view. Both should be optional in the RPC schema.

## Pages

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `pages.list` | `{ q?, scope?, limit? }` | `{ pages: [Page] }` |
| `pages.get` | `{ id }` (id or slug) | `{ page: Page, backlinks: [{ slug, title?, scope?, verified? }], pendingDraft?: PageDraft \| null, ontologyLinks?: [CertifiedOntologyLink], ontologyGraph?: OntologyGraph, polish?: OwnerPolishRequest \| null }` |
| `pages.save` | `{ slug?, title, body, scope, sensitivity?, aliases?, compiledFrom? }` | `{ page: Page }` (or a bare Page). Existing page matched by `slug`; edit sends the page's current slug. |
| `pages.verify` | `{ id, slug?, idOrSlug? }` (no `verified` field in the schema) | `{ item?, verified? }` |
| `pages.unverify` | `{ id, slug?, idOrSlug? }` (no `verified` field in the schema) | `{ item?, verified? }` |

`Page` fields read: `id, slug, title, body, scopeSlug/scope, sensitivity, status, version, compiledFrom/compiled_from,
createdAt/created_at, updatedAt/updated_at, aliases, verified, verifiedBy/verified_by, verifiedAt/verified_at,
verificationTags, metadata, createdBy, excerpt?, pendingDraft?, polish?, ontologyLinks?`.
`PageDraft` fields: `id, pageId, slug, title, body, scopeId, scopeSlug, sensitivity, compiledFrom, aliases, baseVersion,
metadata, createdBy, origin, status, councilRunId, error, approvedAt, rejectedAt, createdAt, updatedAt`.
`CertifiedOntologyLink` fields: `ontologyKind (term|sql_attribute|join), ontologyId, termId, slug, name, definition,
version, certifiedBy, sourceSlug, relation, note, scopeId, sensitivity, targetKind, targetId`.
`OntologyGraph` fields: `{ nodes: [{ id, nodeKey, nodeKind, ontologyKind, ontologyId, termId, slug, name, definition,
sourceSlug, scopeSlug, version, certifiedBy, depth, edgePath }], items: [{ id, title, kind, scopeSlug, depth, edgePath }],
pages: [{ id, title, slug, kind: "page", scopeSlug, depth, edgePath }] }` (bounded certified ontology graph expansion;
pending/draft ontology never included).

## Sources

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `sources.list` | `{ q?, scope?, limit? }` | `{ sources: [Source] }` |
| `sources.get` | `{ id }` | `{ source: Source, body?, chunks?: [{ text }] }` (if no `body`, GUI joins `chunks[].text`) |
| `sources.add` | `{ title, text, scope, kind?, uri?, sensitivity? }` | `{ source: Source, embedded?, chunks? }` |

`Source` fields read: `id, kind, uri, title, scopeSlug/scope, sensitivity, retrievedAt/retrieved_at, metadata, chars?, excerpt?`.
`text` is the source content (matches `SaveSourceInput.text` in `src/core/memory.ts`).

## Episodes

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `episodes.list` | `{ status?, scope?, q?, limit? }` | `{ episodes: [Episode] }` |
| `episodes.get` | `{ id }` | `{ episode: Episode, body?, polish?: OwnerPolishRequest \| null }` |

`Episode` fields read: `id, title, summary, body?/content?, sessionId/session_id, agentId/agent_id, directory, scopeSlug/scope,
sensitivity, status, startedAt/started_at, endedAt/ended_at, metadata, createdBy/created_by`.

## Review

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `review.list` | `{}` (optionally `{ kind?, scope? }`) | `{ items: [Item], episodes: [Episode], pages: [PageDraft], counts: { items, episodes, pages, total } }` |
| `review.show` | `{ kind: "item" \| "episode" \| "page" \| "wiki_page", id }` | `{ kind: "item", item, edges?, revisions?, supersedes?, old?, ontologyLinks?, polish? }`, `{ kind: "episode", episode, old? }`, or `{ kind: "page", draft: PageDraft, page: Page \| null, runs? }` (`old` = shadowed/superseded version, when any) |
| `review.approve` | `{ kind: "item" \| "episode" \| "page" \| "wiki_page", id }` | `{ item?/episode?/draft?/page?, counts?: { items, episodes, pages, total } }`; owner approval adds `owner_verified`; approving a page draft swaps/creates the live page and rebuilds chunks/embeddings |
| `review.reject` | `{ kind: "item" \| "episode" \| "page" \| "wiki_page", id, reason? }` | `{ counts? }`; rejecting a page draft leaves the live page untouched |
| `review.bulkDecide` | `{ decision: "approve" \| "reject", entries: [{ kind: "item" \| "episode" \| "page" \| "wiki_page", id }], reason? }` | `{ decision, results: [{ kind, id, ok, error? }], counts, notifications }` — owner bulk approve/reject (max 100 entries) using the same per-target audit/notification behavior as `review.approve`/`review.reject`; partial failures are returned per entry |
| `review.revise` | `{ kind: "item" \| "episode" \| "page" \| "wiki_page", id, title?, body?, aliases?, reason? }` | `{ item?/episode?/draft? }`; page draft edit touches only `page_drafts` and cancels active revision requests |
| `polish.list` | `{ targetKind?, targetId?, status?, limit? }` | `{ requests: [OwnerPolishRequest] }` (newest first; owner-only editorial polish history) |
| `polish.show` | `{ id }` | `{ request: OwnerPolishRequest }` |
| `review.resolveCouncilSummary` | `{ id, decision: "approve" \| "reject", reason? }` | `{ decision, summary, target: { kind, id, status, changed }, counts, notifications }` — one owner decision for a pending Council review summary plus its reviewed draft: `approve` saves the summary AND approves the pending item/episode target (active/searchable); `reject` discards the summary AND rejects the pending target (retracted). If the target is already in the matching state, only the summary is resolved; conflicting target states return `conflict` with a hint to use Show draft. Both records keep their normal audit rows/decision events. |

`review.revise` edits the pending draft only (no approval). For `kind: "episode"`, `body` is the
episode's `summary` text. If `review.list` returns `counts`, the GUI uses `counts.total` for the Review
badge; otherwise it counts `items.length + episodes.length`.

After approve/reject the GUI refreshes `notifications.list`, marks matching unread notifications read,
and marks review-related notifications read when `pendingReviewCount` reaches 0.

## Graph

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `graph.data` | `{ scope?, nodeType?: all\|memory\|pages\|ontology, kind?, edgeTypes?, includeOntology?: boolean, limit? }` | Combined graph payload. `nodes: [{ id, title, kind, nodeType: item\|page\|ontology, ontologyKind?, ontologyId?, nodeKind?, slug?, name?, definition?, sourceSlug?, version?, certifiedBy?, termId?, scopeSlug/scope, sensitivity, importance, verified, status }]`; `edges: [{ id, fromId/from_id, toId/to_id, type, edgeKind: memory\|ontology\|ontology_link, note, weight, status }]`; `counts: { nodes, edges, totalNodes, totalEdges, items, pages, ontologyNodes, ontologyEdges, ontologyLinks }`. Ontology is included by default (certified active-source terms/attributes/joins and links to active items/pages only); `nodeType:"memory"` or `includeOntology:false` opts out. |
| `graph.explore` | `{ id: item uuid or item:\|page:\|term:\|sql_attribute:\|join: ref, depth?: 1..5, limit?: 1..25, includeOntology?: boolean }` | `{ from: GraphPathEndpoint, depth, edgeTypes, includeOntology, related: [Item & { depth, edgePath }], items: [same + edgeType], ontology: OntologyGraph }`; ontology defaults on (`includeOntology:false` memory-only). |
| `graph.path` | `{ from, to (item uuid or item:/page:/term:/sql_attribute:/join: ref), maxDepth?: 1..12, includeOntology?: boolean, edgeTypes? }` | `{ from: GraphPathEndpoint, to: GraphPathEndpoint, found, maxDepth, edgeTypes, includeOntology, steps, path, rawSteps }`; each step has `nodeType (item\|page\|ontology), nodeKind, id, title, scopeSlug, edgeLabel/edgeType`, plus item/page/ontology summary fields. Ontology edges default on. |

## Ontology

All methods are owner-only (`rpc("ontology.*", input)`); the GUI never receives source connection URLs.

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `ontology.overview` | `{}` | `{ schemaVersion, sources: [OntologySource], totals: { entities, columns, terms, certified_terms, pending_terms, sql_attributes, certified_sql_attributes, pending_sql_attributes, joins, certified_joins, pending_joins, search_docs, queries, compile_runs }, pendingReview, recentCompileRuns, recentQueries }` |
| `ontology.sources.list` | `{}` | `{ sources: [OntologySource] }` |
| `ontology.source.test` | `{ slug }` | `{ ok, source, serverVersion?, database?, user?, readOnlyConfirmed?, accessibleEntities?, latencyMs, error? }` |
| `ontology.source.update` | `{ slug, name?, description?, allowedSchemas?: string[], scope?, sensitivity?, status? }` | `{ source }` |
| `ontology.introspect` | `{ slug }` | `{ source, entities, columns, declaredJoins, staleEntities, warnings }` (synchronous; GUI timeout 180 s) |
| `ontology.profile` | `{ slug, tables?: string[], sampleValues?: boolean, maxTables?: 1..200 }` | `{ source, tablesProfiled, columnsProfiled, sampledRows, skipped: [{table, reason}], warnings }` (synchronous; GUI timeout 240 s) |
| `ontology.compile.start` | `{ slug, entityIds?: string[], force?: boolean, dryRun?: boolean }` | `{ source, run, created: { terms, columnMappings, columnDescriptions, sqlAttributes, joins }, skipped, warnings }` (synchronous; may take minutes; GUI timeout 330 s) |
| `ontology.compile.status` | `{ runId? }` | `{ run: CompileRun \| null }` (latest when runId omitted) |
| `ontology.schedule.status` | `{}` | `{ config: { scheduledEnabled, scheduleIntervalHours, scheduleOnSchemaChange, compileModel, compileAgent }, sources: [OntologySource], recentScheduledRuns: [CompileRun] }` |
| `ontology.schedule.run` | `{ force?, forceCompile? }` | `{ checked, compiled, skipped, errors, results: [{ slug, action, schemaChanged, fingerprintShort, compileRunId?, created?, warnings?, error? }], locked? }` (single-flight; skips unchanged schemas; compiles with `trigger="scheduled"` at `compileModel` default `opencode-go/deepseek-v4.1-flash#max`) |
| `ontology.entities.list` | `{ source?, query?, status?, limit?, offset? }` | `{ entities: [{ id, sourceSlug, qualifiedName, entityType, description, rowEstimate, status, columnCount, certifiedTermCount }], total }` |
| `ontology.entity.get` | `{ id }` | `{ entity: { id, sourceSlug, qualifiedName, entityType, description, primaryKeyColumns, rowEstimate, status, columns: [{ id, columnName, dataType, nullable, isPrimaryKey, isForeignKey, description, sensitivity, status, profile }], terms, joins } }` |
| `ontology.terms.list` | `{ source?, status?, kind?, query?, limit?, offset? }` | `{ terms: [{ id, sourceSlug, slug, name, aliases, kind, definition, scopeSlug, sensitivity, status, version, columnCount, sqlAttributeCount, certifiedSqlAttributeCount }], total }` |
| `ontology.term.get` | `{ id }` | `{ term: TermDetail }` (`columns`, `sqlAttributes`, `joins`, `links`) |
| `ontology.graph` | `{ id?, term?, source?, depth?: 1..4, limit?: 1..80 }` | `{ seed, depth, nodes: [OntologyGraphNode], items: [linked item], pages: [linked page] }` (traverses certified ontology + linked active memory in the combined pgGraph graph; default depth 2) |
| `ontology.term.save` | `{ id?, sourceId?/source?, slug?, name, aliases?, kind?, definition?, scope?, sensitivity?, columns?: [{ column/columnId/entityId, role?, description?, isPrimary? }] }` | `{ term: TermDetail }`; editing a certified term returns it to `pending_review` with version bump |
| `ontology.term.certify` / `.reject` / `.deprecate` | `{ id, reason? }` | `{ term: TermDetail }` |
| `ontology.sqlAttributes.list` | `{ termId?, status? }` | `{ attributes: [SqlAttribute] }` |
| `ontology.sqlAttribute.save` | `{ id?, termId, name, slug?, description?, sqlExpression, returnType?, dependsOnTerms?, dependsOnJoins? }` | `{ attribute }`; expression validated; certified edits return to `pending_review` |
| `ontology.sqlAttribute.certify` / `.reject` / `.deprecate` | `{ id }` | `{ attribute }` |
| `ontology.joins.list` | `{ source?, status?, limit?, offset? }` | `{ joins: [{ id, sourceSlug, leftEntity, leftColumns, rightEntity, rightColumns, joinType, origin, description, confidence, validation, isDefault, status }], total }` |
| `ontology.join.save` | `{ id?, sourceId?/source?, leftEntityId, leftColumns, rightEntityId, rightColumns, joinType?, description?, isDefault? }` | `{ join }` |
| `ontology.join.certify` / `.reject` / `.deprecate` | `{ id }` | `{ join }` |
| `ontology.bulkReview` | `{ action: "certify" \| "reject", termIds?: string[], joinIds?: string[], attributeIds?: string[], reason? }` | `{ action, reviewed: { terms, joins, attributes, failed }, errors: [{ kind, id, error }] }` (owner bulk review, max 200 ids; same per-object audit behavior) |
| `ontology.links.list` | `{ ontologyKind, ontologyId }` | `{ links: [{ id, targetKind, targetId, title, relation, note }] }` |
| `ontology.link.add` | `{ ontologyKind, ontologyId, targetKind, targetId, relation?, note? }` | `{ link }` |
| `ontology.link.remove` | `{ id }` | `{ removed }` |
| `ontology.search` | `{ query, source?, kinds?, limit?, includeDrafts? }` (owner default includes drafts) | `{ hits: [{ kind, id, score, slug?, name?, definition?, columns?, sqlAttributes?, joins?, ... }], query, includeDrafts }` |
| `ontology.query` | `{ source, sql, terms: string[], maxRows?, question? }` | `{ queryId, source, sql, terms, columns, rows, rowCount, truncated, durationMs, maxRows }`; executes through the same guard as agent tools, owner access |
| `ontology.history.list` | `{ source?, status?, limit?, offset? }` | `{ queries: [{ id, sourceSlug, agentId, status, sql, terms, rowCount, truncated, durationMs, error, createdAt }], total }` |

`OntologySource` fields: `id, slug, name, description, engine, connectionRef (reference name only, never a URL), allowedSchemas, scopeSlug, sensitivity, status, hasConnection, lastIntrospectedAt, lastProfiledAt, lastCompiledAt, entityCount, staleEntityCount, columnCount, termCount, certifiedTermCount, pendingCount`.
`TermDetail`: `id, sourceId, sourceSlug, sourceName, slug, name, aliases, kind, definition, scopeId, scopeSlug, sensitivity, status, version, generationStatus, certifiedAt, certifiedBy, columns: [{ mappingId, entityId, columnId, entity, column, dataType, nullable, role, description, isPrimary, status, sensitivity }], sqlAttributes: [{ id, termId, name, slug, description, sqlExpression, returnType, status, version }], joins, links: [{ id, targetKind, targetId, title, relation, note }]`.
`kind` values: `entity, dimension, measure, metric, filter, segment`; statuses: `draft, pending_review, certified, rejected, deprecated`.

## Audit / grants

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `audit.list` | `{ agent?, action?, limit?: 1..200 }` | `{ entries: [{ at, agentId/agent_id, sessionId/session_id, action, scopeSlug/scope_slug, itemId/item_id, query, allowed, detail }], total? }` |
| `grants.list` | `{}` | `{ scopes: [Scope], agents: [Agent], grants: [{ agent/agent_id, scope, canRead/can_read/read, canWrite/can_write/write, requireReview/require_review, maxSensitivity/max_sensitivity }] }` |
| `grants.grant` | `{ agent, scope, read: boolean, write: boolean, requireReview: boolean, maxSensitivity: 1..4 }` | any 2xx JSON |
| `grants.revoke` | `{ agent, scope }` | any 2xx JSON |

`Scope`: `{ slug, name?, description?, sensitivity?, exportable? }`; `Agent`: `{ id, name?, kind?, notes? }`.
`grants.list` may omit `scopes`/`agents`; the GUI then falls back to `meta`.

## Sessions / telemetry

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `telemetry.summary` | `{ days, project?, agent? }` | dashboard `/api/telemetry` shape: `{ filters?, lastSync?, stats, byAgent, byModel, byProject, byDay, tools, recentSessions }` (camelCase or snake_case) |
| `telemetry.sessions` | `{ days, project?, agent?, limit?, offset? }` | `{ sessions: [TelemetrySession] }` (or `recentSessions` / bare array) |
| `telemetry.sync` | `{ days? }` | `{ summary?: { sessions?, scanned?, ... }, ... }` or any 2xx JSON |
| `telemetry.calls` | `{ days?: 1..365, feature?, provider?, model?, councilRunId?, groupBy?: "feature" \| "model" \| "provider", limit?: 1..200 }` | `{ days, filters, groupBy, totals: { calls, errors, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, estimatedCostCalls, reportedCostCalls, freeCalls, unknownCostCalls, avgLatencyMs }, groups: [{ key, calls, errors, inputTokens, outputTokens, costUsd, avgLatencyMs, estimatedCostCalls, unknownCostCalls }], recent: [ModelCall], pricingAsOf, retentionDays }` |

`telemetry.calls` is the owner-only read-only ledger for direct Second Brain provider calls (Council reviewers/Chairman, JEV decisions, Go/local embeddings). Costs are estimates from the static OpenCode Go price table as of `pricingAsOf` (local = free, unknown models = unknown), not billed invoices; only counts, tokens, latency, cost and links are stored (no prompts, memory content or vectors). The Sessions view adds a **Model calls** card from `telemetry.calls { groupBy: "feature" | "model", limit: 5 }` for the selected `telDays` window; `telemetry.sync` invalidates all telemetry caches including `telemetry.calls`.

`stats` keys (camelCase preferred, snake_case accepted): `topLevelSessions, subagentSessions, prompts, allUserMessages,
steps, toolCalls, toolSucceeded, toolFailed, toolUnfinished, toolSuccessRate, tokensInput, tokensOutput, tokensReasoning,
tokensCacheRead, tokensCacheWrite, cost, activeDays`.

Backend rows are consumed as returned: `byDay` has `day, steps, tokensInput, tokensOutput, tokensReasoning, tokensCacheRead,
cost` (the GUI plots **steps** per day and tokens in/out per day — there are no per-day prompt/session columns), `byModel` has
`modelId/modelProvider/modelVariant, steps, tokens*, cost` (no session count), `byProject` has `directory, sessions,
prompts, steps, tokens*, cost` (no tool count), and `byAgent` has the snake_case agent metrics including `top_level_sessions`,
`subagent_sessions`, `prompts`, `steps`, `tool_calls`, `tool_succeeded`, `tool_failed`, `tokens_*`, `cost`, `last_active`.

## Dreams

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `dreams.status` | `{}` | Flat `DreamsStatus`: `{ enabled, idleMs, model, concurrency, retentionDays, agent?, timeoutMs?, pollMs?, config: {...}, queue: { queued, running, due }, counts: { queued, running, succeeded, no_candidates, needs_review, skipped, error, cancelled }, activeRun?, nextScheduledAt?, lastCompletedAt?, lastRun?, recentRuns? }` |
| `dreams.list` | `{ status?, limit?: 1..200, offset? }` | `{ runs: [DreamRun], total }` |
| `dreams.queue` | `{ sessionId }` | `{ run: DreamRun }` |
| `dreams.runNow` | `{ id }` (promote queued run) or `{ sessionId }` (manual run; `{}` dispatches next due) | `{ run?, summary?, results? }`; the backend runs synchronously, so the GUI uses a 300 s timeout |
| `dreams.cancel` | `{ id }` | `{ run }` — only **queued** runs can be cancelled; cancelling a running run returns a conflict (the GUI only offers Cancel on queued rows) |
| `dreams.config` | partial `{ enabled?, idleMs?, model?, concurrency?, retentionDays?, agent?, timeoutMs?, pollMs? }` | updated config (`{ ...effective, config: effective, configPath, envOverrides }`) |

The GUI validates `idleMs` in 1..7,200,000 (slider 1..120 minutes), and sends `retentionDays` from
presets. `concurrency` is shown read-only as serialized (`1`). Candidate extraction is uncapped:
the dreamer returns every distinct valid candidate and owner review filters the queue. `dreams.config`
partial updates are merged server-side (env overrides may still win).

`DreamRun` fields read: `id, sessionId/session_id, title, directory, projectId/project_id, agent, trigger, status,
scheduledAt/scheduled_at, startedAt/started_at, finishedAt/finished_at, watermark, digestSha256/digest_sha256, digestChars/digest_chars,
candidateCount/candidate_count, handoffProposed/handoff_proposed, handoffEpisodeId/handoff_episode_id, model, attempts, error, metadata`.

## Models

All methods are owner-only. Tokens/API keys are never returned; credential status is only
`{ available, source, error? }` and provider errors are sanitized.

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `models.status` | `{}` | `{ configPath, embeddings: EmbeddingsStatus, decisions: DecisionsStatus, dreams: { provider: "opencode-go", model, agent, enabled } }` |
| `models.test` | `{ role: "embeddings" \| "decisions", provider?: "opencode-go" \| "custom" \| "local", model?, customUrl?, customModel?, customApiKeyEnv?, customApiKey? }` | embeddings: `{ ok, role, provider, model, dim?, latencyMs, error? }`; decisions: `{ ok, role, provider, model, latencyMs, answers?, error? }` (sample typed `noul` question; GUI timeout 30 s) |
| `models.config` | partial `{ embeddingsProvider?, embeddingsModel?, embeddingsLocalUrl?, embeddingsLocalModel?, embeddingsGoUrl?, embeddingsGoModel?, embeddingsCustomUrl?, embeddingsCustomModel?, embeddingsCustomApiKeyEnv?, embeddingsCustomApiKey?, embeddingsCustomHeaders?, decisionsProvider?, decisionsModel?, decisionsLocalUrl?, decisionsLocalModel?, decisionsGoUrl?, decisionsGoModel? }` | full `ModelsStatus` plus `{ envOverrides, embeddingsChanged, decisionsChanged, reembedRequired }`; empty `{}` is a read-only status call (does not rewrite `brain.json`) |
| `models.reembedEmbeddings` | `{ confirm: true }` | `{ ok, chunks: { embedded, remaining, batches, provider, model, dim }, ontology: { sources, docs, embedded, remaining, embeddingError? }, durationMs, error?, embeddings: EmbeddingsStatus }` (synchronous; GUI timeout 330 s) |

`EmbeddingsStatus`: `{ provider, model, dim, localUrl, localModel, goUrl, goModel, fingerprint, state: { memory_chunks, ontology_docs }, matches: { memory_chunks, ontology_docs }, pending: { memoryChunks, ontologyDocs }, stale }`; each `state` entry is `{ corpus, provider, model, dim, updatedAt }` or `null`.
`DecisionsStatus`: `{ provider, model, localModel, goModel, localUrl, goUrl, credential: { available, source, error? } }`.
Changing the embeddings provider or model returns `reembedRequired: true`; the GUI then calls `models.reembedEmbeddings { confirm: true }` automatically (manual re-embed uses the same RPC after `Dialog.ConfirmAsync`). `models.config` writes the `embeddings`/`decisions` blocks to `brain.json` atomically, preserving other keys (legacy `embedUrl`/`embedModel`/`embedDim` stay untouched). Env overrides are reported in `envOverrides` but cannot be persisted; dreams stay OpenCode Go only and are edited via `dreams.config`.

## Council

Autonomy Review Council methods are owner-only (`council_runs`, `council_reviews` and `council_revision_requests` are owner-only RLS tables).
Tokens and secrets are never returned; `council.status` reports only provider names and sanitized errors.
Revision requests are generated by one-shot `/btw` semantics (`context.session.generate({ sessionID, prompt })` against the original source session: no transcript append, no queue, no tools); the dispatcher runs in the OpenCode server plugin scheduler. A CLI/RPC process can enqueue/cancel/show requests but cannot generate replies.

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `council.status` | `{}` | `{ configPath, enabled, mode, seats, triageEnabled, auto, curation, revision, ownerPolish, ownerRouting: { enabled, rules, notify }, resilience: { retryBaseMs, retryMaxMs, persistentAlertAfterAttempts, circuitFailureThreshold, circuitCooldownMs, fallbackModels }, reconsideration: { enabled, maxReconsiderations, cooldownMs, similarityMin }, maxConcurrency, sweepMs, decisions, queue: { queued, running, failed, retryWait }, reconsiderations: { watching, queued, approved, stopped }, revisionQueue, polishQueue, recent: { autoApproved, autoRejected, escalated, shadowRecorded, sentBack }, circuitOpen, circuitOpenUntil, agentFilesOk, missingAgentFiles }` |
| `council.runs.list` | `{ status?, finalAction?, sourceKind?, limit?: 1..200, offset? }` | `{ runs: [CouncilRunSummary], total }` (newest first; each includes `id, profile, sourceKind, targetKind, targetId, targetTitle, curationItemId, curationItemStatus, revisionRound, revisionRequestId, revisionOfRunId, revisionRequestStatus, sourceSessionId, sourceDirectory, scopeSlug, parentKind?, parentId?, sensitivity, mode, status, verdict, confidence, finalAction, finalReason, error, attempts, createdAt, finishedAt, durationMs, tokens, cost, chairmanSummary`) |
| `council.run.show` | `{ id }` | `{ run: CouncilRun, reviews: [CouncilReview] }` (`run` includes `deterministic`, `triage`, `recommendation`, `policyVersion`, `curationItemId`, `curationItemStatus`, revision fields above; reviews ordered Evidence → Skeptic → Domain → Privacy → Chairman with `seat, model, status, verdict, confidence, summary, output, error, latencyMs, cost, tokens`) |
| `council.run.start` | `{ targetKind: "item" \| "episode" \| "wiki_page", targetId, mode?: "shadow" \| "auto" }` | `{ run, reviews }` after synchronous processing (GUI timeout 330 s; audit `council_manual_run`) |
| `council.retry` | `{ id }` | `{ run }` (failed/cancelled only; clears old reviews and requeues) |
| `council.cancel` | `{ id }` | `{ run }` (queued only) |
| `council.restore` | `{ runId }` | `{ run, restored: { kind, id, status } }` (auto-rejected item/episode returned to `pending_review`; audit `council_restore`) |
| `council.resetCircuit` | `{}` | `{ ok: true, circuitOpen: false }` (clears durable circuit in `council_runtime_state`; audit `council_reset_circuit`) |
| `council.retryDeferred` | `{ all?: boolean }` | `{ runs, revisions }` (requeues `retry_wait` runs due now, or all with `all:true`; revisions due/forced; audit `council_retry_deferred`) |
| `council.exceptions` | `{}` | `{ pendingReview: { items, episodes, pageDrafts }, notifications }` (unread `review_pending`/`system` notifications) |
| `council.reconsider` | `{}` | `{ checked, queued, approved, stopped }` (runs new-evidence reconsideration sweep) |
| `council.calibration` | `{ days?: 1..3650 }` (default 30) | `{ days, totals: { events, followed, overridden, resolvedEscalation, noRecommendation, followRate }, byRecommendation: [{ recommendation, alignment, count }], recent: [CouncilDecisionEvent] }` (owner decision alignment against the latest completed Council run per target) |
| `council.curate` | `{ runId }` | `{ run, item: { id, status, title } \| null, created, skippedReason? }` (creates/returns the owner-reviewable `pending_review` curated Council note; skips blocker-only/no-Chairman runs and existing notes; audit `council_curate`) |
| `council.revisions.list` | `{ status?, targetKind?, targetId?, councilRunId?, limit?: 1..200 }` | `{ revisions: [RevisionSummary], total }` newest first; each includes `id, createdAt, updatedAt, councilRunId, nextRunId, targetKind, targetId, targetTitle, sourceSessionId, sourceDirectory, sourceAgent, round, status, attempts, deferReason, nextAttemptAt, error, startedAt, repliedAt, appliedAt, generateTokens, generateCostUsd, generateModel, changeSummary, unresolved, changedFields, diffSummary` |
| `council.revision.show` | `{ id }` | `{ request: RevisionRequest, diff, snapshots: { base, revised }, runs: [RevisionRun] }` (owner-only full prompt brief/snapshots/diff/proposal; `runs` includes the requesting run and follow-up run id/status/finalAction/verdict/confidence/revisionRound) |
| `council.revision.cancel` | `{ id }` | `{ request }` (active `queued`/`running`/`reply_received` only; owner cancel; audit `council_revision_cancel`) |
| `council.revision.request` | `{ runId }` | `{ request }` (explicit owner send-back for a completed `needs_changes` run; requires revision enabled, category allowed, under max rounds/hourly cap, no active request, pending target with source session; audit `council_revision_request`) |
| `council.revision.fresh` | `{ targetKind: "item" \| "episode" \| "ontology_term" \| "ontology_sql_attribute" \| "ontology_join" \| "wiki_page", targetId, runId? }` | `{ request }` — explicit owner-triggered fresh-session revision for a pending non-sensitive work/research draft whose source session is unavailable; creates a queued revision with `metadata.fresh=true`, uses the `council-reviser` agent (no tools; self-contained brief + evidence pack), applies through existing revision validation/diff/apply guardrails, then queues Council re-review. Enforces `maxRounds`, `maxPerHour` (default now 25), no active request, sensitivity <= auto cap and allowed scope; audit `council_revision_request` (`mode:"fresh"`) |
| `council.config` | partial `{ enabled?, mode?, seats?: { evidenceAuditor?, skepticArchivist?, domainData?, privacyScope?, chairman? }, triageEnabled?, auto?: { categories?, allowedScopes?, maxSensitivity?, approveMinConfidence?, rejectMinConfidence?, maxAutoPerHour?, maxDailyCostUsd?, needsOwnerMax?, autoEligibleMin?, minReviewerAccepts?, maxReviewerRejects?, triageGating? }, curation?: { enabled?, minConfidence?, includeShadow?, autoActivate?, categories? }, revision?: { enabled?, maxRounds?, autoSendInShadow?, replyTimeoutMs?, maxPerHour?, categories?, autoFreshRevision? }, ownerPolish?: { enabled?, editorialOnly? (locked true) }, ownerRouting?: { enabled?, notify?, rules?: [{ id?, enabled?, scopes?, minSensitivity?, maxSensitivity?, categories?, sourceSlugs?, skipCouncilModels?, reason? }] }, resilience?: { retryBaseMs?, retryMaxMs?, persistentAlertAfterAttempts?, circuitFailureThreshold?, circuitCooldownMs?, fallbackModels? }, reconsideration?: { enabled?, maxReconsiderations?, cooldownMs?, similarityMin? }, maxConcurrency?, seatTimeoutMs?, runTimeoutMs?, evidenceMaxChars?, sweepMs? }` | `{ council, configPath, envOverrides, configChanged, policyVersion, policySnapshot }`; empty `{}` is a read-only config read. Schema v15 defaults: enabled=true, mode=auto, all six auto categories, `allowedScopes=[]` (all scopes), `maxSensitivity=4`, `approveMinConfidence=0.65`, `rejectMinConfidence=0.70`, `maxAutoPerHour=100`, `maxDailyCostUsd=10`, reviewer 2/1, `triageGating=false`, `revision.autoFreshRevision=true`, `ownerRouting={enabled:true, rules:[], notify:true}`, `resilience={retryBaseMs:60000,retryMaxMs:1800000,persistentAlertAfterAttempts:3,circuitFailureThreshold:3,circuitCooldownMs:900000,fallbackModels:[]}`, `reconsideration={enabled:true,maxReconsiderations:3,cooldownMs:3600000,similarityMin:0.78}`. |

Council run statuses: `queued`, `running`, `completed`, `failed`, `cancelled`, `skipped`, `retry_wait`.
Final actions: `none`, `shadow_recorded`, `escalated`, `auto_approved`, `auto_rejected`, `skipped`, `sent_back`, `deferred`.
Revision request statuses (`RevisionSummary.status` / `request.status`): `queued`, `running`, `reply_received`, `applied`, `council_requeued`, `completed`, `no_session`, `send_failed`, `reply_timeout`, `reply_invalid`, `unable`, `no_change`, `conflict`, `cancelled`, `max_rounds`. Provider/transport failures stay `queued` with `deferReason` + `nextAttemptAt` + `attempts` (automatic retry) instead of terminal `send_failed`/`reply_timeout`; unresolved terminal revision failures auto-reject the pending target restorably.
Modes: `shadow` records recommendations without mutating the target; `auto` applies approve/reject only when the deterministic policy passes (category enabled, scope in `auto.allowedScopes`, sensitivity <= cap, all four reviewers completed, no high/critical reviewer finding or severity, Chairman confidence thresholds, hourly auto cap, daily cost cap, circuit breaker closed; memory/handoff/wiki approvals require >=3 accepts and allow one reviewer escalate as a warning plus triage pass; clean ontology categories require >=2 accepts, zero rejects, deterministic checks and Chairman approve without triage; consensus rejects require >=2 reviewer rejects with 0 accepts). Failed reviewer/Chairman provider calls retry once before escalating. `buildCouncilEvidence` adds a `[provenance:...]` trusted-origin line for low-sensitivity work/research candidates; reviewer/Chairman prompts (version `review-v4`; Chairman also returns a concise `summaryBrief` sentence while full reasoning stays in `summary`/conditions/reviewer outputs) and agent templates treat it as grounding for new low-sensitivity knowledge without demanding prior memory repeat it. In auto mode clean ontology drafts (terms/mappings, SQL attributes, joins) are auto-certified with actor `council` (`certified_by=council`); sensitive/owner-only sources still escalate. With `curation.autoActivate=true`, active synthesis notes are created only for terminal `auto_approved`/`auto_rejected` runs; escalated/shadow outcomes attach `latestCouncilRunId`/`latestCouncilFinalAction`/`latestCouncilVerdict`/`latestCouncilConfidence`/`latestCouncilRecommendationSummary`/`latestCouncilSuggestedActions`/`latestCouncilReviewedAt` metadata to the target instead, and legacy pending `council_synthesis` items auto-activate with `council_verified` during sweeps. Top-level automatic Council outcomes update one rolling hourly `council_review` digest notification; revision notifications update one hourly `council_revision` digest. Owner writes keep owner authority; non-sensitive eligible owner writes queue an editorial-only `owner_polish_requests` pass (`owner_polish_applied` / `owner_polish_suggested`).
Revision loop (schema v12): on completed `needs_changes` verdicts, policy returns `sent_back` when `council.revision` is enabled for the category, `round <= maxRounds`, under the hourly cap (default 25), there is an active source session and target is pending, and (in shadow) `autoSendInShadow` is true. For pending non-sensitive work/research drafts with no usable source session, the owner can explicitly queue a fresh-session revision (`council.revision.fresh` / CLI `council revision fresh` / GUI **Revise & re-review**); it is processed by the `council-reviser` agent with a self-contained brief + evidence pack and follows the same parse/diff/apply/re-review pipeline (metadata `fresh=true`, no source session id). `sent_back` queues an owner-only `council_revision_requests` row without mutating the target; the server plugin scheduler sends one-shot `/btw` generate to the source session, validates/diffs the JSON proposal, applies editable text fields in place under an optimistic target-hash lock (`pending_review` stays pending), rebuilds item/episode chunks and enqueues a linked follow-up Council run (`revisionRound = round + 1`, dedupe includes the request id). Shadow mode never auto-approves/rejects a revised target; auto mode may auto-approve/reject or send back again until `maxRounds` (then shadow records, auto escalates). Ontology revisions update definition/aliases/mapping descriptions or join/SQL description only; in v13 auto mode a clean post-revision approval auto-certifies with actor `council` (terminal `/btw` deferred while source session is busy; queued request stays `queued` instead of `send_failed`). Wiki page targets (`kind: page/wiki_page`) are supported end-to-end: pending draft revision, approval swaps/creates the live page, rejection leaves the live page untouched. Guardrails: one active request per target and one `running` request per source session (advisory-lock claim), no automatic retries, stale `running` recovery as `reply_timeout`, owner approve/reject/revise/certify cancels active requests, hourly cap `maxPerHour`, brief includes current draft, Council findings/conditions, prior review/diff history, and the strict JSON contract; `/btw` preamble matches OpenCode's built-in side-question prompt. Intermediate `sent_back` rounds do not create curated notes; terminal rounds create one with revision history metadata/body.

## Notifications

| Method | Input | Response fields the GUI reads |
|---|---|---|
| `notifications.list` | `{ limit?: 1..200, unreadOnly? }` (badge poll sends `{ limit: 1 }`) | `{ items: [Notification], unreadCount, pendingReviewCount, ontologyPendingCount, councilPendingCount, total, hasUnread? }` (matches `getNotificationsView` in `src/core/notifications.ts`; `pendingReviewCount` is the memory queue shown in Review, `ontologyPendingCount` is ontology drafts shown in Ontology, `councilPendingCount` is curated Council synthesis notes (`items.metadata.source='council'`) still `pending_review`, shown on the Council rail/header badge and linked to Review filtered to Council synthesis) |
| `notifications.markRead` | `{ id }` | `{ unreadCount?, pendingReviewCount?, notification? }` |
| `notifications.markAllRead` | `{}` | `{ updated?, unreadCount?, pendingReviewCount? }` |
| `notifications.dismiss` | `{ id }` | `{ unreadCount?, pendingReviewCount?, notification? }` |

`Notification` fields read: `id, kind, title, body, sessionId/session_id, directory, scopeSlug/scope_slug, deepLink/deep_link,
dedupeKey/dedupe_key, priority, payload, createdAt/created_at, readAt/read_at, dismissedAt/dismissed_at, read?`.

`deepLink` is an object such as `{ view: "review" | "memory" | "dreams" | "council" | "notifications" | "pages" | "sources" | "episodes" | "graph" | "ontology", id?, kind?, itemId?, episodeId?, runId?, parentKind?, parentId?, tab?, source?, sourceSlug? }`.
`ontology_compile` notifications use `{ view: "ontology", tab: "ontology", source: <slug> }` and open the Ontology tab on Drafts filtered to that source.
Schema v15 autonomous mode suppresses routine Council/revision digests and routine dream/ontology candidate notifications. Notifications created by Council are limited to `review_pending` for owner-routed candidates (`payload.ruleId`, `payload.targetKind`, `payload.targetId`) and `system` alerts for persistent provider/circuit/budget/quota/scheduler/db incidents (`payload.alertKind`). Legacy `council_review`/`council_revision` rows remain readable.
`council_revision` notifications (kind `council_revision`, deduped per request + outcome) use `{ view: "council", tab: "council", revisionId, runId?, targetKind, targetId }` with payload `{ revisionRequestId, targetKind, targetId, round, status }`; they open the Council tab with the run selected and the revision detail expanded. Applied revisions emit title `Council revision applied` (re-review queued; `status: "council_requeued"`); failures/timeouts/no-op/conflict/requeue failures emit their own deduped notices. Notification kinds now include `council_revision` in addition to `council_review`. `/btw` cost is stored as reported only when `session.generate` returns `cost > 0`; when it returns 0/absent, `model_calls` estimates USD from reported tokens via the static price table and `request.generateCostUsd` stays null (tokens still recorded).
Dismissed notifications are not shown; read notifications stay in the list until dismissed.

## GUI behaviour notes

- Polls `notifications.list { limit: 1 }` every 25 s until the plugin half is disposed, plus on
  `Server.Connected` and after every write. No toasts or OS notifications are raised for background events.
- Poll `pendingReviewCount` feeds the Review badge; when unread/pending counts change between polls,
  the GUI invalidates cached `notifications.list`, `review.list` and `overview` entries.
- While the panel is open on Overview or Dreams, `dreams.*` cache entries are refreshed on the poll tick.
- While the panel is open on Council, `council.status`, `council.list*`, `council.detail:*` and `council.revisions` cache entries are refreshed on the poll tick; a badge count change also invalidates `council.` entries. The Review tab ensures `council.list:all` and `council.revisions` and shows the latest run recommendation badge per pending item/episode plus a **Run Council** button (`council.run.start`).
- A native **Settings › Second Brain** page (`ctx.AddSettingsPage`, id `second-brain`) renders the same
  dream controls via `ensure("dreams.status")` + `dreams.config` / `dreams.runNow`, then the **Models**
  section via `ensure("models.status")` + `models.config` / `models.test` / `models.reembedEmbeddings`
  (provider selects, model fields, Save/Reset, Test embeddings/Test decisions, Re-embed vectors, stale/current
  badge, credential availability, auto re-embed after a changed embeddings fingerprint), then the **Council**
  section via `ensure("council.status")` + `council.config` (enabled switch, shadow/auto mode, System 1 triage switch,
  auto category switches, five seat model fields, approve/reject confidence, sensitivity cap, hourly auto cap,
  curation controls and revision loop controls - `revision.enabled` switch, `revision.autoSendInShadow` switch,
  `revision.maxRounds` field, Save/Reset with `councilDirty`), plus an **Open panel**
  row (`Layout.OpenPanel("workspace")`, routing the most recent session if none is routed) and a pending
  review shortcut. Its memo key includes `Server.IsLive()`, `Theme.Current()`, `changed.Version()` and
  `badgeChanged.Version()`.
- All writes are followed by cache invalidation and a badge refresh; destructive/bulk actions ask for
  confirmation through `Dialog.ConfirmAsync` / `Dialog.PromptAsync`.
- Scrollbars in all Second Brain views use the host's `scrollY` / Rune overlay scrollbars; the plugin API
  has no prop to force persistent scrollbar visibility (the host/OS decides when overlay bars show; on
  Windows 11 turning on Settings > Accessibility > Visual effects > Always show scrollbars is the system-level
  control). `Show ... draft` still jumps/pins the target and remounts the scroll container at the top.
- `Server.RpcAsync` resolves with the raw HTTP JSON body, and OpenCode plugin RPC responses are wrapped as
  `{ "output": <handler result> }` (errors as `{ "_tag": "RpcError", ... }`). The `rpc()` helper unwraps a
  top-level (or `data.output`) envelope once before any normalizer or view reads `res.json`, while still
  accepting hosts that return the handler object directly.
- The update footer uses `at: "sidebar.footer"` and renders the clickable update pill
  **2nd Brain - Update Available** when `update.status` reports an update, while updates are in progress,
  or after an update finished and awaits an OpenCode restart. It checks on startup, on `Server.Connected`,
  and at most every 6 hours during the normal 25 s poll. Clicking asks for confirmation with
  `Dialog.ConfirmAsync`, calls `update.apply` with a 420 s timeout, and shows a spinner row while waiting.
  On success the pill becomes **Restart OpenCode to finish update** and an alert explains the restart; on
  failure an alert shows the sanitized error and the update stays available for retry. Manual-update copies
  show the server's `reason` instead of running a command. A second persistent `sidebar.footer` slot
  (`second-brain-version`, order 1001) always shows the running server version as **2nd Brain vX.Y.Z**
  beneath the update pill once `update.status` has loaded.
- The sidebar contribution uses `at: "sidebar.section"`. In OpenCode Desktop 2.6.7 that slot renders
  in Desktop's plugin-section group, above the built-in New session / Home / Search sessions /
  Automations actions; `SlotSpec.order` only sorts multiple plugin sections among themselves. The GUI
  API has no slot under Automations (only `sidebar.section`, `sidebar.header`, and `sidebar.footer`),
  so the row cannot be placed directly beneath Automations from a plugin.
- Ontology tab: `ontology.overview` feeds the header stat cards/source selector; sub-tabs are
  Glossary (`ontology.terms.list` with limit 300, `ontology.term.get`, editor + `ontology.term.save`, certify/reject/deprecate,
  SQL calculation save/certify/reject/deprecate, term links add/remove), Drafts (`ontology.terms.list`/`joins.list`/
  `sqlAttributes.list` with `status: "pending_review"` and review actions), Catalog (`ontology.entities.list` with limit 500,
  `ontology.entity.get`), Sources (`ontology.source.test`, `ontology.introspect`, `ontology.profile`,
  `ontology.compile.start`) and Test (`ontology.query` as owner + `ontology.history.list`).
  Note the RPC contract limits: terms list max 300, joins/entities lists max 500, history max 200. In Desktop 2.6.7,
  multiline `fieldEl` calls (`multiline: true`) must NOT include `size: "small"`: the multiline custom field
  validates `size` as a number and throws `size must be a number, got string`. Single-line fields accept `size: "small"`.
  Multiline fields in this plugin use `{ multiline: true, minH, w }` without `size`.
  Introspect/Profile/Compile are synchronous RPCs; the GUI uses longer timeouts (180 s / 240 s / 330 s)
  and shows `busyAction` loading state. Every mutation invalidates the `ontology.` cache prefix and
  refreshes the unread/pending badge. The Review tab loads `ontology.drafts` and shows a banner linking to
  Ontology → Drafts when pending ontology items exist. Ontology drafts are owner-only RLS rows; the GUI
  only reads through RPC. Pending counts are split: Review tab/rail badge uses memory pending
  (`pendingReviewCount`, items+episodes), Ontology rail badge uses `ontologyPendingCount`; the
  Notifications tab shows both separately and links to each queue.
- Graph canvas (3D combined graph): requests `graph.data { limit: 500 }` (items + pages + certified ontology by default),
  colors nodes by item kind / page / ontology kind, plots connected nodes with a deterministic cached 3D force layout
  (up to 180 nodes) and perspective projection in the existing `ui.canvas` line/circle primitives (no WebGL or new deps).
  Drag background orbits camera, scroll/zoom buttons change dolly, drag node moves in the camera plane (Shift+drag depth),
  click selects/inspects, double-click opens Memory (item), Pages (page) or Ontology (term/attribute; joins show in inspector).
  Inspector shows connections by edge kind (memory/ontology/ontology link), Explore 2 hops (ontology default on), path finder
  accepts item UUIDs or `item:/page:/term:/sql_attribute:/join:` refs and renders typed mixed steps. Filters: scope,
  node type (All types default / Memory items / Pages / Certified ontology), kind; isolated nodes are listed in the node list.
  Item/page detail also shows a "Related via certified ontology" section from `ontologyGraph`.
- Settings Models section: loads `models.status` lazily when Settings opens; Save writes through
  `models.config`, invalidates the `models.` and `overview` cache prefixes, and if `reembedRequired` is
  true immediately runs `models.reembedEmbeddings { confirm: true }` and surfaces its result as a notice
  or error. The settings memo key includes `modelsDirty` alongside `dreamsDirty` and `busyAction`.
  Changing `gui/init.ts` changes the plugin approval hash, so OpenCode Desktop asks to approve the Second
  Brain GUI plugin again after this update. Dreams are displayed as OpenCode Go only; there is no local
  dream option.
- Review tab sorting and origin labels (schema v11 follow-up): a sort select (Newest first default, Oldest first,
  Title A-Z, Confidence high-low) and a source filter (All sources / Council synthesis / Dream / Session mined /
  Manual / Other, with counts) apply within both Memory candidates and Handoff proposals; every card shows an
  origin badge (e.g. **Council synthesis**, **Dream**, **Session mined**, **Manual**). The top summary and
  "Showing X of Y" text update live; Reset view restores Newest first + All sources. The panel rail/header and
  Overview/Notifications views show the Council pending count (`badge.councilPending` from
  `notifications.list.councilPendingCount`; `review.list` also refreshes it from the loaded items) and its
  buttons jump to Review pre-filtered to Council synthesis.
- Council synthesis cards in Review (schema v11 follow-up): curated notes (`metadata.source="council"`) render a
  plain-language verdict block instead of generic confidence/importance badges — **Council says: APPROVE**,
  **Council says: REJECT**, **Council says: REVISE FIRST** (`needs_changes`), or **Council: OWNER DECISION**
  (`escalate`) — plus Chairman confidence and an explicit note that the verdict is advice about the reviewed
  draft, not about saving the review note. This card is explicitly the Council review summary, not the draft;
  saving the summary does not approve the draft. A **Draft Council reviewed** block shows `councilTargetTitle` and
  the claim/content snapshot `councilTargetSummary`; notes with `metadata.revisionRound > 1` also show an accent
  badge **sent back for revision Nx before final review** plus the final review round and revision request id.
  **What Council suggests you do** lists up to 4 `councilSuggestedActions` (Chairman conditions, falling back to
  reviewer required changes) with the Chairman summary; a footer states Council synthesis is not independent
  evidence. When the reviewed item/episode draft is still pending in the queue, the summary card exposes the
  combined decision **Approve draft + save summary** (primary; one `review.resolveCouncilSummary { decision:
  "approve" }` call approves the draft AND saves the summary, audited for both) and **Reject draft + discard
  summary** (danger; rejects the draft AND discards the summary), plus **Show draft** and **Edit summary**;
  this keeps the summary and draft decisions in sync with no second approval step. If the target is already
  decided or not an item/episode, the card falls back to summary-only **Save summary to memory** (outline) /
  **Discard summary** (ghost) / **Edit summary**. The show-draft button names the target type
  (`Show memory draft`, `Show handoff draft`, `Show ontology term draft`, `Show ontology SQL draft`,
  `Show ontology join draft`). For item/episode targets it resets the source filter to All sources, sets
  `reviewFocus`, increments `reviewScrollNonce` (the Review scroll container key changes so it remounts at the
  top), and renders the reviewed draft card pinned at the top of Review under a **Draft linked to Council
  summary** banner with a type badge (e.g. `memory item draft`) and **Back to full queue**, so the draft is
  immediately visible even when filtered out or far down the list. For ontology targets it switches to
  Ontology > Drafts, bumps `ontologyScrollNonce` so that view starts at the top, sets `ontologyDraftFocus`
  and pins the matching pending term / join / SQL calculation card at the top under a **Draft linked to
  Council summary** banner with its type badge (`ontology term draft`, `ontology SQL calculation draft`,
  `ontology join draft`), a highlighted container and **Back to drafts** (the focused card is removed from its
  normal section to avoid a duplicate; if it is no longer pending, the banner says so). Changing the Ontology
  sub-tab clears the focus. **Run Council** is hidden on these notes. New
  curation notes store these snapshot fields in metadata and use clean `Council review: <target title>` titles
  (long descriptive colon subtitles trimmed; titles with a short `Name: ...` prefix keep up to 120 characters,
  total <= 180; run id stays in metadata/footer) and structured bodies starting with Council recommendation /
  Draft reviewed / What Council suggests.
- Council tab (schema v10, extended in v11): status card (enabled/mode, circuit breaker, agent-file status, queue,
  recent auto/escalation/shadow counts, seat + auto policy summary, curation config summary), a 30-day owner
  calibration strip from `council.calibration` (followed / overridden / resolved escalation / no recommendation
  counts + follow rate), curated-notes-waiting banner (when `badge.councilPending > 0`, with a **Review Council
  notes** button that opens Review filtered to Council synthesis), filter select (All / Shadow / Escalated / Auto-approved / Auto-rejected / Sent back / Failed), run
  cards with verdict/final-action badges, estimated cost in USD (`run.cost`) and a curation badge
  (`note <status>`) when `curationItemId` is set, expandable detail (deterministic blockers/warnings, System 1
  triage, four reviewer cards, Chairman recommendation, token/cost summary) and Retry/Cancel/Restore actions.
  Completed runs without a curated note expose **Save note** (`council.curate`); runs with one expose
  **Open note** (opens Review on that item). Auto-rejected runs expose **Restore** (`council.restore`) which
  returns the target to Review pending state; no candidate is approved automatically by restore.
  Settings > Second Brain > Council adds curation controls: `curation.enabled` switch, `curation.includeShadow`
  switch and `curation.minConfidence` field (saved through `council.config { curation }`), plus revision loop
  controls (`revision.enabled`, `revision.autoSendInShadow`, `revision.maxRounds`, saved through `council.config { revision }`).
  Because `gui/init.ts` changed for schema v11 (Models + Council + Sessions + Settings), Desktop asks to approve
  the Second Brain plugin once more after reload.
  The Review tab shows the latest Council recommendation badge per candidate plus a **Run Council** button
  (confirmation dialog; synchronous `council.run.start`, 330 s timeout).
- Council revision loop surfaces (schema v12): every pending Review item/episode card gets a revision block from
  `council.revisions.list` (`council.revisions` cache): status badge (Sent back · queued / Revising via /btw /
  Re-review queued / Revision applied / Re-review complete / Revision failed / Revision timed out / Invalid
  revision reply / Couldn't revise from context / No source session / Target changed / Revision cancelled / Max
  rounds reached), explicit `sent back round N` text and `/btw` cost; **Revision details** lazily loads
  `council.revision.show` and shows field-level before/after diff
  (up to 6 fields, truncated) and source session; **Open source session** uses `openSessionInMain(sessionId,
  directory)` from the revision request. Approve/Reject/Edit remain owner-only; approving/rejecting/revising
  cancels any active revision for that target. Ontology Drafts (pending terms, joins, SQL calculations) and the
  Ontology term detail show the same revision block via `renderTargetRevisionBlock` using target kinds
  `ontology_term`, `ontology_join`, `ontology_sql_attribute`; certification buttons remain owner-only.
- Council tab revision surfaces: status card adds revision config summary, revision queue badges (queued /
  running / errors / applied) and sent-back count; filter select adds **Sent back**; run cards show round and
  revision status badges, and embed the revision block for the request that produced or was created by the run.
  Completed `needs_changes` runs offer **Send back for revision** (`council.revision.request`) when no revision
  is active and the last request for the target is absent or terminal-failed/cancelled; active requests offer
  **Cancel revision** (`council.revision.cancel`). Revision block writes invalidate `council.` and `review.`
  cache prefixes and refresh the changed view. `council_revision` notifications route to the Council tab,
  select the linked run and expand the revision detail.
- Settings > Second Brain > Council revision controls: **Council revision loop** switch (`revision.enabled`),
  **Auto send-back in shadow mode** switch (`revision.autoSendInShadow`) and **Maximum revision rounds** field
  (`revision.maxRounds`, 1-10); timeout and hourly cap are managed in `brain.json`/CLI/env and displayed in the
  Council status revision summary. All schema v12 GUI edits are in one commit and require one Desktop plugin
  re-approval after reload.

## Schema v13 GUI/RPC notes (full-auto autonomy)

- Trust badges: `verificationTags` is normalized on items, pages, episodes and page drafts; `owner verified` (success) and `council verified` (accent shield) badges are shown independently and together when both apply; `verified` boolean stays the compatibility alias for `owner_verified`.
- Review tab: `review.list` now returns pending `pages` (`PageDraft`) and `counts.pages`; the Review tab renders a Page drafts section with origin/new-vs-update badges, proposed body preview/details, Approve/Reject/Edit draft/Run Council actions, revision block (`renderTargetRevisionBlock(..., "wiki_page", id)`), and combined Council summary decisions still work (a Council summary note whose reviewed target is `wiki_page` pins the draft). `review.show`/`approve`/`reject`/`revise` accept `kind: "page"` or `"wiki_page"`.
- Pages tab: `pages.get` returns `pendingDraft`, `polish` and `ontologyLinks` (certified links only); the live page stays visible/searchable while a draft is pending; the list shows a pending page drafts banner linking to Review, and rows/detail show both trust badges plus polish status. Item detail shows `polish` status and certified `ontologyLinks`.
- Council settings: auto category switches for memory, handoffs, wiki pages, ontology terms/SQL attributes/joins; auto scopes field; daily auto cost cap; synthesis auto-activate switch; owner polish switch; ontology schedule card (`ontology.schedule.status`) with Run now (`ontology.schedule.run`). `council.config` persists `auto.allowedScopes`, `auto.maxDailyCostUsd`, `curation.autoActivate`, `ownerPolish.enabled` (`editorialOnly` locked true).
- Owner polish: `polish.list`/`polish.show` expose `OwnerPolishRequest` (`id, targetKind ("item"|"episode"|"page"), targetId, status (queued|running|applied|suggested|skipped|failed|conflict), mode (btw|direct), changeSummary, suggestions, diff, revisedSnapshot, error, timestamps`) for CLI `brain polish list|show` and GUI status lines; non-editorial substantive rewrites become active Council synthesis suggestion notes and never mutate owner content.
- Synthesis notes: terminal non-sensitive runs create active notes (`council_verified`, `verified=false`, `source=council`, `provenance=council_synthesis`) linked as rationale (`derived_from` edge for items; `latestCouncilSynthesisId` metadata for items/episodes/pages/drafts); intermediate `sent_back` rounds create none; legacy pending summaries remain visible in Review when `curation.autoActivate=false`.
- Stage A ontology links: `contextBundle.ontologyLinks`, `checkAnswerability.ontologyLinks`, `getBrainObject` item/page `ontologyLinks`, Council evidence lines and `ontology.search`/`ontology.term.get` links expose only certified ontology objects on active sources within readable scope/sensitivity; pending/rejected drafts are never surfaced.

## Post-v13 review/autonomy hardening GUI/RPC notes (2026-12-28)

- Review tab groups candidates by mined session / Dream run by default (`Grouped by session/run`, with `Flat list` toggle), adds a priority select + summary badges (`Needs revision`, `Blocked no session`, `Owner decision`, `Owner-only sensitive`, `Not reviewed`), collapsible group headers with **Approve all** / **Reject all** via `review.bulkDecide`, and per-card **Revise & re-review** via `council.revision.fresh` when the latest run has `needs_changes`/`sent_back`/escalated reasons.
- Ontology Drafts groups pending terms and joins by `sourceSlug` with collapsible groups, **Certify all** / **Reject all** via `ontology.bulkReview`, and per-draft **Revise & re-review** via `council.revision.fresh`.
- Escalated/shadow runs no longer create active synthesis notes; rationale metadata (`latestCouncilRunId`, `latestCouncilFinalAction`, `latestCouncilVerdict`, `latestCouncilConfidence`, `latestCouncilRecommendationSummary`, `latestCouncilSuggestedActions`, `latestCouncilReviewedAt`) is attached to the pending target and the run detail remains on Council. Legacy pending Council synthesis notes auto-activate when `curation.autoActivate=true`.
- Delivery/notification changes: top-level automatic outcome and revision notifications update rolling hourly digests (`council:digest:<hour>` and `council:revision:digest:<hour>`) with counts + Council deep link; parent dream/ontology compile aggregates remain unchanged.

## pgGraph Stage B — combined ontology graph and 3D Graph tab (schema v14)

- Default pgGraph graph now registers `items`, `edges`, `pages` (status only), `ontology_graph_nodes` (certified active-source terms/SQL attributes/joins, no definition/SQL text), `ontology_graph_edges` (`ontology_*` relation labels) and `ontology_graph_item_links` / `ontology_graph_page_links` (`ontology_link_<relation>` to active items/pages only). Four new projection tables have RLS for `brain_graph_reader`; `pages` has a graph-reader policy; projection tables are not granted to `brain_reader`. Pending/rejected/deprecated/disabled-source and inactive-target rows are physically absent.
- `contextBundle.ontologyGraph` and `checkAnswerability.ontologyGraph` are always populated with bounded (depth 2) certified ontology nodes plus linked active items/pages; `graphExplore`, `graphFindPath`, `brain_graph`, RPC/CLI graph explore/path and the Graph tab include ontology by default (`includeOntology` default true, opt-out with `includeOntology:false` / `--no-ontology`). Memory-only helpers (`traverseMemoryGraph`, `shortestMemoryPath`, no-ontology explore/path) restrict to memory edge labels and item nodes.
- `graph.data` returns the combined payload by default (`nodeType:"all"`): item nodes, page nodes, certified ontology nodes, memory edges, ontology relation edges, and ontology link edges, filtered to returned endpoints. `nodeType` supports `memory`, `pages`, `ontology` (and `all`). `graph.path` returns typed mixed steps (`nodeType`, `nodeKind`, `id`, `title`, `scopeSlug`, `edgeLabel`) while item steps keep item fields for compatibility.
- `ontology.graph` traverses from a certified ontology object/slug and returns related ontology plus linked active memory.
- Graph tab is a 3D perspective view (orbit drag, zoom, depth-sorted nodes/edges, 3D force layout cached per payload, max ~180 plotted connected nodes) with inspector actions per node type (Open in Memory/Pages/Ontology) and "Related via certified ontology" sections in item/page detail. Desktop plugin reload/re-approval is required once after deploying GUI changes.
- `brain doctor` expects schema **14** and **39/39** RLS tables; `brain graph status` reports projection counts; `deploy/scripts/pggraph-setup.sql` re-registers the combined graph after restore.

## Autonomous Council (schema v15, 2026-12-28)

- **Policy:** prompt version `review-v5`; privacy default off (`auto.allowedScopes=[]` = all scopes, `maxSensitivity=4`), reviewer threshold defaults 2 accepts / 1 reject, `approveMinConfidence=0.65`, `rejectMinConfidence=0.70`, `triageGating=false`, hourly cap 100, daily cost cap $10. Unresolved content falls back to restorable `auto_rejected`; content is never escalated except by explicit owner-routing rules or configured auto-policy exclusions.
- **Queue resilience:** `retry_wait`/`deferred` + `next_attempt_at`/`defer_reason` for provider/system/circuit/budget/quota issues; scheduler claims due retries; crash recovery requeues stale running rows; durable circuit in owner-only `council_runtime_state`; fallback models per seat/Chairman; one system alert per incident.
- **Owner routing:** `council.ownerRouting` rules evaluated before any model call (write gateway, provenance, engine); matching candidates stay pending with one notification and skip Council models.
- **Revisions/reconsideration:** automatic fresh-session fallback (`revision.autoFreshRevision`), revision provider defer/retry, terminal revision failure auto-rejects target; new-evidence reconsideration sweep over owner-only `council_reconsiderations` (cooldown/max/similarity configurable).
- **Surfaces/tests:** CLI `council status|config|reset-circuit|retry-deferred|exceptions`; RPC methods listed above; GUI Council/Settings status/actions/editors; migration 015, schema 15, 41/41 RLS; `brain doctor` expects schema 15/41 RLS. `npm test` covers the v15 suite.
## v16 telemetry & insights RPCs

- `telemetry.sync` — `{ days?, db?, opencodeDbPath?, sourceId?, force? }` -> `{ summary }` (source-scoped, fingerprinted; manual trigger audited).
- `telemetry.sources` — `{}` -> `{ sources: [{ source_id, hostname, db_path, last_checked_at, last_synced_at, last_source_bytes, last_error }] }`.
- `telemetry.impact` — `{ days?, agent?, project?, sourceId? }` -> judge-aware Memory Help Score, components, judge coverage/agreement/misled, missed opportunities, outcomes, feedback totals, zero-hit queries, unused refs, byAgent, recent scored turns, and effective telemetry/judge/retention config.
- `telemetry.sessionScore` — `{ sessionId }` -> `{ sessionId, scores:[{ outcome, score, confidence, heuristicOutcome, signals, judgeStatus, judgeUsage, judgeReason, judgeEvidenceRefs, feedback }], feedback }`.
- `telemetry.feedback` — `{ sessionId, turnId?, verdict: "helped"|"not_helped", note? }` -> `{ feedback }` (owner-only, audited).

Schema v16 adds `telemetry_sources`, `memory_retrieval_events`, `memory_help_scores`, `memory_insight_feedback`, and `source_id`/trigger/fingerprint columns on telemetry tables; all new tables are owner-only under RLS. `brain doctor` expects schema 17 and 45/45 RLS tables (schema 16 added insights; schema 17 fixes pgGraph edge weight registration). GUI Analytics shows a "Memory Impact" panel with score/components/judge/missed/outcomes/recent turns and owner feedback buttons; `memory-judge.md` is installed alongside other hidden agents.
