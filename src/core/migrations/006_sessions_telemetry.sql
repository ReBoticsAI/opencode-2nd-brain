-- Second Brain schema v6: OpenCode session telemetry + session-mining scan log.
-- Derived, owner-only operational tables. No transcript content is stored here:
-- telemetry is aggregate counts/tokens/tools; mining_scans records what was scanned
-- and candidate counts (candidate items live in items with pending_review status).
--
-- Populated by Windows-side CLI commands that read the local OpenCode SQLite DB:
--   brain telemetry sync
--   brain sessions mine
-- Read by the owner-only web dashboard (or owner CLI).
-- RLS keeps brain_reader (and therefore agent preview) unable to see these tables.

CREATE TABLE IF NOT EXISTS telemetry_sync_runs (
  id bigserial PRIMARY KEY,
  synced_at timestamptz NOT NULL DEFAULT now(),
  source_db text NOT NULL,
  source_bytes bigint NOT NULL DEFAULT 0,
  sessions integer NOT NULL DEFAULT 0,
  top_level_sessions integer NOT NULL DEFAULT 0,
  subagent_sessions integer NOT NULL DEFAULT 0,
  messages integer NOT NULL DEFAULT 0,
  tool_calls integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS telemetry_sessions (
  session_id text PRIMARY KEY,
  parent_id text,
  root_session_id text NOT NULL,
  is_subagent boolean NOT NULL DEFAULT false,
  agent text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  directory text NOT NULL DEFAULT '',
  project_id text NOT NULL DEFAULT '',
  version text,
  idle_outcome text,
  model_id text NOT NULL DEFAULT '',
  model_provider text NOT NULL DEFAULT '',
  model_variant text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  last_message_at timestamptz,
  updated_at timestamptz NOT NULL,
  user_messages integer NOT NULL DEFAULT 0,
  assistant_messages integer NOT NULL DEFAULT 0,
  tool_calls integer NOT NULL DEFAULT 0,
  tool_succeeded integer NOT NULL DEFAULT 0,
  tool_failed integer NOT NULL DEFAULT 0,
  tool_unfinished integer NOT NULL DEFAULT 0,
  tokens_input bigint NOT NULL DEFAULT 0,
  tokens_output bigint NOT NULL DEFAULT 0,
  tokens_reasoning bigint NOT NULL DEFAULT 0,
  tokens_cache_read bigint NOT NULL DEFAULT 0,
  tokens_cache_write bigint NOT NULL DEFAULT 0,
  cost numeric(16, 6) NOT NULL DEFAULT 0,
  synced_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telemetry_usage (
  id bigserial PRIMARY KEY,
  session_id text NOT NULL,
  parent_id text,
  root_session_id text NOT NULL,
  is_subagent boolean NOT NULL DEFAULT false,
  agent text NOT NULL DEFAULT '',
  model_id text NOT NULL DEFAULT '',
  model_provider text NOT NULL DEFAULT '',
  model_variant text NOT NULL DEFAULT '',
  day date NOT NULL,
  steps integer NOT NULL DEFAULT 0,
  tokens_input bigint NOT NULL DEFAULT 0,
  tokens_output bigint NOT NULL DEFAULT 0,
  tokens_reasoning bigint NOT NULL DEFAULT 0,
  tokens_cache_read bigint NOT NULL DEFAULT 0,
  tokens_cache_write bigint NOT NULL DEFAULT 0,
  cost numeric(16, 6) NOT NULL DEFAULT 0,
  UNIQUE (session_id, agent, model_id, model_provider, model_variant, day)
);

CREATE TABLE IF NOT EXISTS telemetry_tools (
  id bigserial PRIMARY KEY,
  session_id text NOT NULL,
  agent text NOT NULL DEFAULT '',
  tool text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  succeeded integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  unfinished integer NOT NULL DEFAULT 0,
  total_duration_ms bigint NOT NULL DEFAULT 0,
  UNIQUE (session_id, agent, tool)
);

CREATE TABLE IF NOT EXISTS mining_scans (
  session_id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  directory text NOT NULL DEFAULT '',
  agent text NOT NULL DEFAULT '',
  project_id text NOT NULL DEFAULT '',
  source_updated_at timestamptz,
  last_user_at timestamptz,
  outcome text NOT NULL CHECK (outcome IN ('mined', 'no_candidates', 'skipped', 'error')),
  candidate_count integer NOT NULL DEFAULT 0,
  miner_agent text NOT NULL DEFAULT '',
  digest_sha256 text NOT NULL DEFAULT '',
  digest_chars integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  error text,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  scan_count integer NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS telemetry_sessions_started_idx ON telemetry_sessions (started_at DESC);
CREATE INDEX IF NOT EXISTS telemetry_sessions_agent_idx ON telemetry_sessions (agent);
CREATE INDEX IF NOT EXISTS telemetry_sessions_directory_idx ON telemetry_sessions (directory);
CREATE INDEX IF NOT EXISTS telemetry_usage_day_idx ON telemetry_usage (day DESC);
CREATE INDEX IF NOT EXISTS telemetry_usage_agent_idx ON telemetry_usage (agent);
CREATE INDEX IF NOT EXISTS telemetry_usage_model_idx ON telemetry_usage (model_id, model_variant);
CREATE INDEX IF NOT EXISTS telemetry_tools_tool_idx ON telemetry_tools (tool);
CREATE INDEX IF NOT EXISTS mining_scans_scanned_idx ON mining_scans (scanned_at DESC);
CREATE INDEX IF NOT EXISTS mining_scans_outcome_idx ON mining_scans (outcome);

GRANT SELECT ON telemetry_sync_runs, telemetry_sessions, telemetry_usage, telemetry_tools, mining_scans
  TO brain_reader;

ALTER TABLE telemetry_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE mining_scans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_telemetry_sync_runs ON telemetry_sync_runs;
CREATE POLICY brain_reader_telemetry_sync_runs ON telemetry_sync_runs
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_telemetry_sessions ON telemetry_sessions;
CREATE POLICY brain_reader_telemetry_sessions ON telemetry_sessions
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_telemetry_usage ON telemetry_usage;
CREATE POLICY brain_reader_telemetry_usage ON telemetry_usage
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_telemetry_tools ON telemetry_tools;
CREATE POLICY brain_reader_telemetry_tools ON telemetry_tools
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_mining_scans ON mining_scans;
CREATE POLICY brain_reader_mining_scans ON mining_scans
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
