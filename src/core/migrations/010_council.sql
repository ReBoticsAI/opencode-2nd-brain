-- Second Brain schema v10: Autonomy Review Council.
--
-- Owner-only run history and per-seat outputs. Council-approved memory is not
-- owner-verified evidence; these tables are never granted to agents.

CREATE TABLE IF NOT EXISTS council_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile text NOT NULL DEFAULT 'review' CHECK (profile IN ('review')),
  source_kind text NOT NULL CHECK (source_kind IN (
    'dream_item','dream_handoff','manual_item','manual_episode',
    'ontology_term','ontology_sql_attribute','ontology_join'
  )),
  target_kind text NOT NULL CHECK (target_kind IN (
    'item','episode','ontology_term','ontology_sql_attribute','ontology_join'
  )),
  target_id uuid NOT NULL,
  parent_kind text CHECK (parent_kind IN ('dream_run','ontology_compile_run')),
  parent_id uuid,
  scope_id uuid REFERENCES scopes(id),
  sensitivity smallint CHECK (sensitivity BETWEEN 1 AND 4),
  mode text NOT NULL CHECK (mode IN ('shadow','auto')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','running','completed','failed','cancelled','skipped'
  )),
  dedupe_key text NOT NULL,
  policy_version text NOT NULL,
  policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  candidate_hash text NOT NULL,
  deterministic jsonb NOT NULL DEFAULT '{}'::jsonb,
  triage jsonb,
  verdict text CHECK (verdict IN ('approve','reject','escalate','needs_changes')),
  confidence numeric(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  recommendation jsonb,
  final_action text NOT NULL DEFAULT 'none' CHECK (final_action IN (
    'none','shadow_recorded','escalated','auto_approved','auto_rejected','skipped'
  )),
  final_reason text,
  error text,
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer,
  tokens jsonb,
  cost numeric(12,6),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS council_runs_active_dedupe_idx
  ON council_runs (dedupe_key) WHERE status IN ('queued','running','completed');
CREATE INDEX IF NOT EXISTS council_runs_status_idx ON council_runs (status, created_at);
CREATE INDEX IF NOT EXISTS council_runs_target_idx ON council_runs (target_kind, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS council_runs_parent_idx ON council_runs (parent_kind, parent_id);

CREATE TABLE IF NOT EXISTS council_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES council_runs(id) ON DELETE CASCADE,
  seat text NOT NULL CHECK (seat IN (
    'evidence_auditor','skeptic_archivist','domain_data','privacy_scope','chairman'
  )),
  model text NOT NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','failed')),
  verdict text,
  confidence numeric(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  summary text,
  output jsonb,
  raw_excerpt text,
  latency_ms integer,
  tokens jsonb,
  cost numeric(12,6),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seat)
);

-- Allow the aggregate Council notification kind.
ALTER TABLE brain_notifications DROP CONSTRAINT IF EXISTS brain_notifications_kind_check;
ALTER TABLE brain_notifications ADD CONSTRAINT brain_notifications_kind_check CHECK (
  kind IN (
    'dream_completed', 'review_pending', 'handoff_proposed', 'dream_error',
    'ontology_compile', 'council_review', 'system'
  )
);

-- Internal service actor for audit/revision attribution (no grants).
INSERT INTO agents (id, name, kind, notes)
VALUES ('council', 'Council', 'service', 'Autonomy Review Council (internal)')
ON CONFLICT (id) DO NOTHING;

-- Owner-only RLS (same pattern as dream_runs/brain_notifications): table SELECT is
-- granted to brain_reader, but policies only expose rows under the owner flag.
GRANT SELECT ON council_runs, council_reviews TO brain_reader;

ALTER TABLE council_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE council_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_council_runs ON council_runs;
CREATE POLICY brain_reader_council_runs ON council_runs
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_council_reviews ON council_reviews;
CREATE POLICY brain_reader_council_reviews ON council_reviews
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
