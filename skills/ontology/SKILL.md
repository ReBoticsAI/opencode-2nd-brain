---
name: Second Brain Ontology
description: Use the governed ontology tools when a question depends on authoritative business definitions, certified column mappings, SQL calculations or live relational metrics. Complements Second Brain memory with governed definitions and guarded read-only SQL.
---

# Second Brain Ontology

The ontology layer stores the owner's **certified** business definitions over read-only relational sources: terms, mapped columns, reviewed SQL calculations and certified joins. Drafts and LLM-compiled candidates are auto-reviewed/certified or rejected by autonomous Council (explicit owner-routing rules may route a draft to the owner); agents only see certified rows in readable scopes.

## Invocation

In Code Mode call the namespace methods with `tools.brain.*`: `ontology_sources`, `ontology_search`, `ontology_describe`, `ontology_query`. These sit alongside the memory tools (`search`, `context`, `graph`, `answerable`, `remember`, ...).

- `tools.brain.ontology_sources({})` - list readable sources whose ontology has certified terms.
- `tools.brain.ontology_search({ query, source?, kinds?, limit? })` - hybrid lexical + semantic search over certified terms, calculations, entities and columns. Returns term ids/versions, definitions, mapped columns, SQL expressions and certified joins.
- `tools.brain.ontology_describe({ id? , term?, source? })` - full detail for a term, SQL attribute or entity: definition, column mappings, calculations, certified joins and linked memory.
- `tools.brain.ontology_query({ source, sql, terms, maxRows? })` - run one read-only `SELECT` / `WITH ... SELECT` against a source. `terms` must list the certified term ids or slugs that ground the query.

In chat, the `/ontology <question>` slash command routes a question through this workflow. The `/recall`, `/compile`, `/lint` and `/consolidate` commands also check certified ontology terms when a topic touches governed definitions or metrics (without editing ontology rows).

## Workflow

1. **Memory first for context, ontology first for definitions.** Use `tools.brain.context` / `tools.brain.search` to recall prior decisions and learnings. For questions about what a term means, how a metric is computed, or current live-data values, call `tools.brain.ontology_sources` and `tools.brain.ontology_search`.
2. **Never guess an uncertified definition.** If `ontology_search` returns no certified match, tell the user the concept is not certified in the ontology and name what is missing. Do not invent formulas or bypass the ontology with raw shell/database access.
3. **Read before writing SQL.** Use `ontology_describe` to get exact mapped columns, SQL expressions and certified joins. Pass the certified term ids/slugs that ground the query to `ontology_query`.
4. **Respect the guard.** `ontology_query` is read-only and restricted to tables/columns reachable from the grounding terms plus certified joins. If validation errors name an unmapped or restricted column, refine the query using certified mappings or tell the user which column/term needs owner certification. Do not try to circumvent it.
5. **Report provenance.** Include the executed SQL and term versions (`slug@version`) when answering a data question. Quote numbers only from returned rows. If `truncated` is true, say the result is partial.
6. **Check row semantics.** Watch for empty results, double-counting from one-to-many joins, and database type rules (for example `round(double precision, n)` requires casting to `::numeric`). State assumptions briefly.
7. **Save durable learning.** Record reusable definitions, decisions, pitfalls or pointers with `tools.brain.remember` (in `work`/`research` as appropriate) and mention the ontology term id/version in the body or attributes. Do not copy raw rows into memory.

## Boundaries

- Ontology definitions live in dedicated tables, not memory items, and are not part of the memory graph.
- Source rows never enter Second Brain; `ontology_query` returns them transiently in the tool response and logs only SQL/terms/row count metadata.
- Owner-level actions (certify, reject, deprecate, edit terms or calculations, introspect/profile/compile sources) are done by the owner in the Desktop **Ontology** tab or `brain ontology ...` CLI, or by autonomous Council certification/rejection in the background. Agents must not attempt them directly.
- Gateway answers come from certified rows only; a pending/draft term is not usable by agents.
