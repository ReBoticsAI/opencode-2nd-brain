-- Second Brain schema v3: defense-in-depth Row Level Security for read-only role brain_reader.
--
-- The application plugin connects as the database owner/superuser (bypasses RLS) and enforces
-- policy in SQL/app code. This migration adds a non-superuser NOSUPERUSER NOBYPASSRLS role
-- `brain_reader` with SELECT grants and RLS policies, so any future/read-only DB client is
-- restricted to the caller's granted scopes and sensitivity by Postgres itself.
--
-- Usage for a restricted client:
--   BEGIN;
--   SET LOCAL ROLE brain_reader;
--   SELECT set_config('brain.agent_id', 'build', true);   -- or set brain.is_owner = 'on'
--   SELECT ...;  -- only readable scopes/sensitivities are returned
--   COMMIT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'brain_reader') THEN
    CREATE ROLE brain_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION brain_can_read(p_scope uuid, p_sensitivity smallint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM grants g
     WHERE g.agent_id = current_setting('brain.agent_id', true)
       AND g.scope_id = p_scope
       AND g.can_read
       AND p_sensitivity <= g.max_sensitivity
  );
$$;

REVOKE ALL ON FUNCTION brain_can_read(uuid, smallint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION brain_can_read(uuid, smallint) TO brain_reader;

GRANT USAGE ON SCHEMA public TO brain_reader;
GRANT SELECT ON items, pages, episodes, sources, chunks, searchable_chunks, scopes, agents, grants
  TO brain_reader;

-- searchable_chunks must check the caller's privileges/RLS, not the view owner's.
ALTER VIEW searchable_chunks SET (security_invoker = true);

ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE episodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_items ON items;
CREATE POLICY brain_reader_items ON items
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR brain_can_read(scope_id, sensitivity)
  );

DROP POLICY IF EXISTS brain_reader_pages ON pages;
CREATE POLICY brain_reader_pages ON pages
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR brain_can_read(scope_id, sensitivity)
  );

DROP POLICY IF EXISTS brain_reader_episodes ON episodes;
CREATE POLICY brain_reader_episodes ON episodes
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR brain_can_read(scope_id, sensitivity)
  );

DROP POLICY IF EXISTS brain_reader_sources ON sources;
CREATE POLICY brain_reader_sources ON sources
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR brain_can_read(scope_id, sensitivity)
  );

DROP POLICY IF EXISTS brain_reader_chunks ON chunks;
CREATE POLICY brain_reader_chunks ON chunks
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR brain_can_read(scope_id, sensitivity)
  );
