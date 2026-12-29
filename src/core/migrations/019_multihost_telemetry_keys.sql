-- Second Brain schema v19: multi-host telemetry keys include source_id.
--
-- Multiple OpenCode hosts (z440 hub + Windows desktop) share one brain database.
-- telemetry rows are attributed by source_id, so primary/unique keys and joins
-- must be scoped by (source_id, session_id) rather than session_id alone.

ALTER TABLE telemetry_sessions DROP CONSTRAINT IF EXISTS telemetry_sessions_pkey;
ALTER TABLE telemetry_sessions
  ADD CONSTRAINT telemetry_sessions_pkey PRIMARY KEY (source_id, session_id);

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'telemetry_usage'::regclass AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE telemetry_usage DROP CONSTRAINT %I', c.conname);
  END LOOP;
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'telemetry_tools'::regclass AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE telemetry_tools DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;

ALTER TABLE telemetry_usage
  ADD CONSTRAINT telemetry_usage_source_session_day_key
  UNIQUE (source_id, session_id, agent, model_id, model_provider, model_variant, day);

ALTER TABLE telemetry_tools
  ADD CONSTRAINT telemetry_tools_source_session_key
  UNIQUE (source_id, session_id, agent, tool);
