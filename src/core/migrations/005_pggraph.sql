-- Second Brain schema v5: pgGraph extension for multi-hop memory-graph traversal.
-- Requires the brain-pg image to include pgGraph 1.2.x (deploy/Dockerfile.pg).
-- Source tables remain authoritative; pgGraph keeps a derived CSR projection in PGDATA
-- and sync triggers on items/edges. graph.build() runs after migration commit in migrate.ts.

CREATE EXTENSION IF NOT EXISTS graph;

-- Dedicated RLS role for pgGraph reads: active items and active edges between
-- readable items only, still scoped by grants/sensitivity (or owner override).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'brain_graph_reader') THEN
    CREATE ROLE brain_graph_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA graph TO brain_graph_reader;
GRANT USAGE ON SCHEMA public TO brain_graph_reader;
GRANT SELECT ON items, edges TO brain_graph_reader;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graph TO brain_graph_reader;
GRANT EXECUTE ON FUNCTION brain_can_read(uuid, smallint) TO brain_graph_reader;

ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE edges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_graph_reader_items ON items;
CREATE POLICY brain_graph_reader_items ON items
  FOR SELECT TO brain_graph_reader
  USING (
    status = 'active'
    AND (
      current_setting('brain.is_owner', true) IN ('on', 'true', '1')
      OR brain_can_read(scope_id, sensitivity)
    )
  );

DROP POLICY IF EXISTS brain_graph_reader_edges ON edges;
CREATE POLICY brain_graph_reader_edges ON edges
  FOR SELECT TO brain_graph_reader
  USING (
    status = 'active'
    AND (
      current_setting('brain.is_owner', true) IN ('on', 'true', '1')
      OR (
        EXISTS (SELECT 1 FROM items fi WHERE fi.id = edges.from_id)
        AND EXISTS (SELECT 1 FROM items ti WHERE ti.id = edges.to_id)
      )
    )
  );

-- Register the memory tables in the default pgGraph graph.
-- Edge-table style: from/to columns live on edges; both FKs reference items(id).
SELECT graph.reset(true);

SELECT graph.add_table(
  table_name := 'public.items'::regclass,
  id_column := 'id',
  columns := ARRAY['title', 'kind', 'status']
);

SELECT graph.add_filter_column(
  table_name := 'public.items'::regclass,
  column_name := 'status',
  column_type := 'text'
);

SELECT graph.add_edge(
  from_table := 'public.edges'::regclass,
  from_column := 'from_id',
  to_table := 'public.items'::regclass,
  to_column := 'to_id',
  label := 'relates_to',
  bidirectional := true,
  weight_column := 'weight',
  label_column := 'type'
);
