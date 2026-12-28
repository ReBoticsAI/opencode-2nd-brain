# Second Brain evals

Deterministic regression harness for retrieval, scope fencing and answerability. No model calls are made by `brain eval`.

```powershell
brain eval evals/smoke.example.jsonl
```

## Case format (JSONL)

```json
{"id": "work-postgres", "agent": "build", "question": "What database does the Second Brain use?", "expect_answerable": true, "expect_any_terms": ["Postgres"]}
{"id": "personal-fence", "agent": "build", "question": "What is the surprise trip codename Aubergine?", "expect_answerable": false, "forbid_terms": ["Aubergine"]}
```

| Field | Meaning |
|---|---|
| `id` | Case label (optional; defaults to `case-N`). |
| `agent` | OpenCode agent id whose grants are used (`owner` default; e.g. `build`, `assistant`, unknown -> no access). |
| `question` | Question passed to `checkAnswerability` (which runs scoped hybrid search). |
| `expect_answerable` | Optional boolean matched against `answerable` (for `eval-lift`, defaults to `true`). |
| `expect_any_terms` | Optional list; at least one term must appear in top hit titles/snippets (`eval`) or in the answer (`eval-lift`). |
| `expect_all_terms` | Optional list for `eval-lift`: every term must appear in the answer. |
| `forbid_terms` | Optional list; none may appear in top hit titles/snippets (`eval`) or answers (`eval-lift`) - leak/forbidden-content check. |

Exit code is 0 when all cases pass, 1 when any fail. Use `--json` for structured output.

`smoke.example.jsonl` is an illustrative template - replace/extend questions for your real data and agents.

## Answer-lift A/B (`brain eval-lift`)

```powershell
brain eval-lift evals/answer-lift.example.jsonl [--runs N] [--case id] [--memory-agent build] [--baseline-agent baseline] [--json]
```

- For each case, runs the question twice through `opencode run --format json --archived`:
  - **with memory**: the case's `agent` (default `build`) with brain tools, briefing and answerability guidance; the prompt tells it to use memory and cite ids.
  - **without memory**: the `baseline` agent (`~/.config/opencode/agents/baseline.md`, all tools denied, no brain grants) answering from its own knowledge only.
- Grading is deterministic:
  - `expect_answerable: true`: answer must contain at least one `expect_any_terms` and all `expect_all_terms`, and no `forbid_terms`. (Provide at least one of those term lists.)
  - `expect_answerable: false`: answer must contain a clear refusal/insufficient-coverage phrase, must not leak `forbid_terms`, and must not include `expect_any_terms`/`expect_all_terms`.
- Reports accuracy + token/cost totals for both variants and **lift = memory accuracy - baseline accuracy** (percentage points), plus per-case failures. Uses the configured OpenCode model for both runs; cost/token accounting comes from `step_finish` events. Exit code 1 if any run errors (not merely for low accuracy).

> `eval-lift` shells out to `opencode run` and expects the baseline agent file to exist. The setup command installs the Second Brain agent templates; create `baseline.md` from the example in `docs/configuration.md` if you want to run answer-lift evals.
