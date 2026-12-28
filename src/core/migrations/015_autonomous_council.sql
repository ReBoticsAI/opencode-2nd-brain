-- Second Brain schema v15: fully autonomous Council.
--
-- Adds deferred/retry-wait state for provider/cost/circuit resilience,
-- durable runtime state (circuit breaker/alerts), and evidence-based
-- reconsideration tracking for auto-rejected candidates.

ALTER TABLE council_runs DROP CONSTRAINT IF EXISTS council_runs_status_check;
ALTER TABLE council_runs
  ADD CONSTRAINT council_runs_status_check CHECK (status IN (
    'queued', 'running', 'completed', 'failed', 'cancelled', 'skipped', 'retry_wait'
  ));

ALTER TABLE council_runs DROP CONSTRAINT IF EXISTS council_runs_final_action_check;
ALTER TABLE council_runs
  ADD CONSTRAINT council_runs_final_action_check CHECK (final_action IN (
    'none', 'shadow_recorded', 'escalated', 'auto_approved', 'auto_rejected',
    'skipped', 'sent_back', 'deferred'
  ));

ALTER TABLE council_runs
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS defer_reason text;

DROP INDEX IF EXISTS council_runs_active_dedupe_idx;
CREATE UNIQUE INDEX IF NOT EXISTS council_runs_active_dedupe_idx
  ON council_runs (dedupe_key)
  WHERE status IN ('queued', 'running', 'completed', 'retry_wait');

CREATE INDEX IF NOT EXISTS council_runs_retry_idx
  ON council_runs (status, next_attempt_at)
  WHERE status = 'retry_wait';

ALTER TABLE council_revision_requests
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS defer_reason text,
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS council_revision_request_retry_idx
  ON council_revision_requests (status, next_attempt_at)
  WHERE status = 'queued';

-- Durable runtime state for circuit breaker/provider health and alert dedupe.
CREATE TABLE IF NOT EXISTS council_runtime_state (
  key text PRIMARY KEY,
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Tracks auto-rejected candidates for new-evidence reconsideration.
CREATE TABLE IF NOT EXISTS council_reconsiderations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_kind text NOT NULL CHECK (target_kind IN (
    'item', 'episode', 'wiki_page', 'ontology_term', 'ontology_sql_attribute', 'ontology_join'
  )),
  target_id uuid NOT NULL,
  original_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  evidence_fingerprint text NOT NULL,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  rejection_reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'watching' CHECK (status IN ('watching', 'queued', 'approved', 'rejected', 'stopped')),
  consideration_count integer NOT NULL DEFAULT 0,
  last_considered_at timestamptz,
  next_check_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (target_kind, target_id)
);

CREATE INDEX IF NOT EXISTS council_reconsiderations_status_idx
  ON council_reconsiderations (status, next_check_at, updated_at);

-- Owner-only RLS for new runtime tables.
GRANT SELECT ON council_runtime_state, council_reconsiderations TO brain_reader;

ALTER TABLE council_runtime_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE council_reconsiderations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_council_runtime_state ON council_runtime_state;
CREATE POLICY brain_reader_council_runtime_state ON council_runtime_state
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_council_reconsiderations ON council_reconsiderations;
CREATE POLICY brain_reader_council_reconsiderations ON council_reconsiderations
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
