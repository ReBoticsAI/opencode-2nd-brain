-- Second Brain schema v11: model-call telemetry + Council decision feedback.
--
-- Owner-only operational tables. Telemetry stores counts/tokens/cost metadata
-- only (never prompts, memory bodies, vectors or secrets).

CREATE TABLE IF NOT EXISTS model_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  feature text NOT NULL,
  operation text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  requested_model text,
  agent text,
  actor text,
  status text NOT NULL CHECK (status IN ('ok', 'error')),
  error_code text,
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  input_tokens integer,
  output_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  token_source text NOT NULL DEFAULT 'missing' CHECK (token_source IN ('reported', 'estimated', 'missing')),
  input_count integer,
  input_chars integer,
  cost_usd numeric(14, 8) NOT NULL DEFAULT 0,
  cost_source text NOT NULL DEFAULT 'unknown' CHECK (cost_source IN ('reported', 'estimated', 'free', 'unknown')),
  currency text NOT NULL DEFAULT 'USD',
  council_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  council_seat text,
  source_kind text,
  source_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS model_calls_created_idx ON model_calls (created_at DESC);
CREATE INDEX IF NOT EXISTS model_calls_feature_idx ON model_calls (feature, created_at DESC);
CREATE INDEX IF NOT EXISTS model_calls_run_idx ON model_calls (council_run_id) WHERE council_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS model_calls_provider_idx ON model_calls (provider, model, created_at DESC);

CREATE TABLE IF NOT EXISTS council_decision_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  council_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  target_kind text NOT NULL,
  target_id uuid NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  recommendation text,
  confidence numeric(4, 3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  alignment text NOT NULL CHECK (alignment IN ('followed', 'overridden', 'resolved_escalation', 'no_recommendation')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS council_decision_events_target_idx
  ON council_decision_events (target_kind, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS council_decision_events_run_idx
  ON council_decision_events (council_run_id) WHERE council_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS council_decision_events_at_idx
  ON council_decision_events (created_at DESC);

-- Dedupe curated Council notes per Council run (items with metadata.source='council').
CREATE UNIQUE INDEX IF NOT EXISTS council_curation_item_idx
  ON items ((metadata->>'councilRunId'))
  WHERE metadata->>'source' = 'council' AND metadata ? 'councilRunId';

-- Owner-only RLS (same pattern as council_runs/dream_runs): brain_reader sees zero rows.
GRANT SELECT ON model_calls, council_decision_events TO brain_reader;

ALTER TABLE model_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE council_decision_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_model_calls ON model_calls;
CREATE POLICY brain_reader_model_calls ON model_calls
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_council_decision_events ON council_decision_events;
CREATE POLICY brain_reader_council_decision_events ON council_decision_events
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
