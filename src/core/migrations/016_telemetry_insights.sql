-- Second Brain schema v16: multi-source telemetry sync + memory impact insights.
--
-- Adds source attribution for automatic telemetry sync, the LLM judge queue
-- fields, retrieval event tracking, deterministic + judge-aware help scores,
-- missed-opportunity rows, and owner feedback. All new tables are owner-only
-- under RLS (brain_reader sees zero rows).

ALTER TABLE telemetry_sessions ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT 'local';
ALTER TABLE telemetry_usage ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT 'local';
ALTER TABLE telemetry_tools ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT 'local';
ALTER TABLE telemetry_sync_runs ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT 'local';
ALTER TABLE telemetry_sync_runs ADD COLUMN IF NOT EXISTS trigger text NOT NULL DEFAULT 'manual'
  CHECK (trigger IN ('manual', 'auto', 'idle'));
ALTER TABLE telemetry_sync_runs ADD COLUMN IF NOT EXISTS changed boolean NOT NULL DEFAULT true;
ALTER TABLE telemetry_sync_runs ADD COLUMN IF NOT EXISTS fingerprint text;

CREATE INDEX IF NOT EXISTS telemetry_sessions_source_idx ON telemetry_sessions (source_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS telemetry_usage_source_idx ON telemetry_usage (source_id, day DESC);
CREATE INDEX IF NOT EXISTS telemetry_tools_source_idx ON telemetry_tools (source_id, tool);
CREATE INDEX IF NOT EXISTS telemetry_sync_runs_source_idx ON telemetry_sync_runs (source_id, id DESC);

CREATE TABLE IF NOT EXISTS telemetry_sources (
  source_id text PRIMARY KEY,
  hostname text NOT NULL DEFAULT '',
  db_path text NOT NULL DEFAULT '',
  last_checked_at timestamptz,
  last_synced_at timestamptz,
  last_source_bytes bigint NOT NULL DEFAULT 0,
  last_fingerprint text,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memory_retrieval_events (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL DEFAULT 'local',
  session_id text NOT NULL,
  root_session_id text,
  message_id text,
  tool_call_id text,
  agent text NOT NULL DEFAULT '',
  tool text NOT NULL,
  query text NOT NULL DEFAULT '',
  scope_filters jsonb NOT NULL DEFAULT '[]'::jsonb,
  hit_count integer NOT NULL DEFAULT 0,
  returned_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  latency_ms integer NOT NULL DEFAULT 0,
  allowed boolean NOT NULL DEFAULT true,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_retrieval_events_session_idx ON memory_retrieval_events (session_id, created_at);
CREATE INDEX IF NOT EXISTS memory_retrieval_events_agent_idx ON memory_retrieval_events (agent, created_at DESC);
CREATE INDEX IF NOT EXISTS memory_retrieval_events_source_idx ON memory_retrieval_events (source_id, created_at DESC);

CREATE TABLE IF NOT EXISTS memory_help_scores (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL DEFAULT 'local',
  session_id text NOT NULL,
  turn_id text,
  message_id text,
  agent text NOT NULL DEFAULT '',
  heuristic_outcome text NOT NULL CHECK (heuristic_outcome IN (
    'helped', 'retrieved_unused', 'no_hits', 'error', 'no_retrieval', 'missed_opportunity'
  )),
  heuristic_score double precision NOT NULL DEFAULT 0,
  heuristic_confidence text NOT NULL CHECK (heuristic_confidence IN ('high', 'medium', 'low')),
  signals jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL CHECK (outcome IN (
    'helped', 'retrieved_unused', 'misled', 'no_hits', 'error', 'no_retrieval', 'missed_opportunity'
  )),
  score double precision NOT NULL DEFAULT 0,
  confidence text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  judge_status text NOT NULL DEFAULT 'none' CHECK (judge_status IN ('none', 'pending', 'ok', 'error', 'skipped')),
  judge_model text,
  judge_usage text CHECK (judge_usage IN ('used', 'partial', 'ignored', 'misled', 'unknown')),
  judge_helpfulness double precision,
  judge_confidence text CHECK (judge_confidence IN ('high', 'medium', 'low')),
  judge_reason text,
  judge_evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  judge_error text,
  judge_attempts integer NOT NULL DEFAULT 0,
  judge_next_attempt_at timestamptz,
  judge_checked_at timestamptz,
  retrieval_event_count integer NOT NULL DEFAULT 0,
  hit_event_count integer NOT NULL DEFAULT 0,
  answer_sha256 text,
  scored_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS memory_help_scores_turn_uidx
  ON memory_help_scores (source_id, session_id, turn_id)
  WHERE turn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memory_help_scores_agent_idx ON memory_help_scores (agent, scored_at DESC);
CREATE INDEX IF NOT EXISTS memory_help_scores_session_idx ON memory_help_scores (session_id, scored_at DESC);
CREATE INDEX IF NOT EXISTS memory_help_scores_judge_queue_idx
  ON memory_help_scores (judge_status, judge_next_attempt_at)
  WHERE judge_status = 'pending';

CREATE TABLE IF NOT EXISTS memory_insight_feedback (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL DEFAULT 'local',
  score_id bigint REFERENCES memory_help_scores(id) ON DELETE SET NULL,
  session_id text NOT NULL,
  turn_id text,
  verdict text NOT NULL CHECK (verdict IN ('helped', 'not_helped')),
  note text NOT NULL DEFAULT '',
  actor text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_insight_feedback_session_idx
  ON memory_insight_feedback (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS memory_insight_feedback_score_idx
  ON memory_insight_feedback (score_id);

GRANT SELECT ON telemetry_sources, memory_retrieval_events, memory_help_scores, memory_insight_feedback
  TO brain_reader;

ALTER TABLE telemetry_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_retrieval_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_help_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_insight_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_telemetry_sources ON telemetry_sources;
CREATE POLICY brain_reader_telemetry_sources ON telemetry_sources
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_memory_retrieval_events ON memory_retrieval_events;
CREATE POLICY brain_reader_memory_retrieval_events ON memory_retrieval_events
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_memory_help_scores ON memory_help_scores;
CREATE POLICY brain_reader_memory_help_scores ON memory_help_scores
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_memory_insight_feedback ON memory_insight_feedback;
CREATE POLICY brain_reader_memory_insight_feedback ON memory_insight_feedback
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
