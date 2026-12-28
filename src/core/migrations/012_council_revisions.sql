-- Second Brain schema v12: Council revision loop + ontology source session pointers.
--
-- Owner-only revision requests link a Council review to the original source
-- session used for one-shot `/btw`-style revisions (`session.generate`).
-- Prompts/revised drafts remain owner-only; brain_reader sees zero rows.

CREATE TABLE IF NOT EXISTS council_revision_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  council_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  target_kind text NOT NULL,
  target_id uuid NOT NULL,
  source_kind text,
  parent_kind text,
  parent_id uuid,
  source_session_id text,
  source_directory text,
  source_agent text,
  round integer NOT NULL DEFAULT 1 CHECK (round >= 1),
  root_request_id uuid REFERENCES council_revision_requests(id) ON DELETE SET NULL,
  base_candidate_hash text NOT NULL,
  base_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  brief jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','running','reply_received','applied','council_requeued','completed',
    'no_session','send_failed','reply_timeout','reply_invalid','unable','no_change',
    'conflict','cancelled','max_rounds'
  )),
  generate_tokens jsonb,
  generate_cost_usd numeric(14, 8),
  generate_model text,
  started_at timestamptz,
  replied_at timestamptz,
  applied_at timestamptz,
  response_message_id text,
  proposal jsonb,
  revised_snapshot jsonb,
  diff jsonb,
  error text,
  next_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS council_revision_request_run_idx
  ON council_revision_requests (council_run_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS council_revision_request_target_active_idx
  ON council_revision_requests (target_kind, target_id)
  WHERE status IN ('queued', 'running', 'reply_received');

CREATE INDEX IF NOT EXISTS council_revision_request_status_idx
  ON council_revision_requests (status, created_at);

CREATE INDEX IF NOT EXISTS council_revision_request_target_idx
  ON council_revision_requests (target_kind, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS council_revision_request_session_idx
  ON council_revision_requests (source_session_id, status);

ALTER TABLE council_runs
  ADD COLUMN IF NOT EXISTS revision_request_id uuid REFERENCES council_revision_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revision_of_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revision_round integer NOT NULL DEFAULT 0;

ALTER TABLE council_runs DROP CONSTRAINT IF EXISTS council_runs_final_action_check;
ALTER TABLE council_runs
  ADD CONSTRAINT council_runs_final_action_check CHECK (final_action IN (
    'none', 'shadow_recorded', 'escalated', 'auto_approved', 'auto_rejected', 'skipped', 'sent_back'
  ));

-- Track the ontology compiler session that produced a join draft so Council
-- can send it back via one-shot `/btw` generate.
ALTER TABLE ontology_joins
  ADD COLUMN IF NOT EXISTS compile_run_id uuid REFERENCES ontology_compile_runs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ontology_joins_compile_run_idx
  ON ontology_joins (compile_run_id)
  WHERE compile_run_id IS NOT NULL;

-- Allow revision lifecycle notifications.
ALTER TABLE brain_notifications DROP CONSTRAINT IF EXISTS brain_notifications_kind_check;
ALTER TABLE brain_notifications ADD CONSTRAINT brain_notifications_kind_check CHECK (
  kind IN (
    'dream_completed', 'review_pending', 'handoff_proposed', 'dream_error',
    'ontology_compile', 'council_review', 'council_revision', 'system'
  )
);

-- Owner-only RLS (same pattern as council_runs/council_reviews): brain_reader sees zero rows.
GRANT SELECT ON council_revision_requests TO brain_reader;

ALTER TABLE council_revision_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_council_revision_requests ON council_revision_requests;
CREATE POLICY brain_reader_council_revision_requests ON council_revision_requests
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
