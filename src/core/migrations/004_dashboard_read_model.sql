-- Second Brain schema v4: dashboard read model + RLS for edges, revisions and audit.
-- Extends brain_reader access so the web dashboard can read the same RLS-enforced data:
--   - edges visible only when both endpoint items are readable (or owner)
--   - item_revisions visible only when the parent item is readable (or owner)
--   - audit_log visible only to owner mode

GRANT SELECT ON edges, item_revisions, audit_log TO brain_reader;

ALTER TABLE edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_edges ON edges;
CREATE POLICY brain_reader_edges ON edges
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR (
      EXISTS (
        SELECT 1 FROM items fi
         WHERE fi.id = edges.from_id
           AND brain_can_read(fi.scope_id, fi.sensitivity)
      )
      AND EXISTS (
        SELECT 1 FROM items ti
         WHERE ti.id = edges.to_id
           AND brain_can_read(ti.scope_id, ti.sensitivity)
      )
    )
  );

DROP POLICY IF EXISTS brain_reader_revisions ON item_revisions;
CREATE POLICY brain_reader_revisions ON item_revisions
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR EXISTS (
      SELECT 1 FROM items i
       WHERE i.id = item_revisions.item_id
         AND brain_can_read(i.scope_id, i.sensitivity)
    )
  );

DROP POLICY IF EXISTS brain_reader_audit ON audit_log;
CREATE POLICY brain_reader_audit ON audit_log
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
