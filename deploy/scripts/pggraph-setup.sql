-- Re-register the Second Brain combined graph in pgGraph and rebuild its derived projection.
-- Safe to run after a logical restore into a fresh database (relation OIDs change) or
-- whenever the projection needs a clean rebuild from the authoritative source tables.

CREATE EXTENSION IF NOT EXISTS graph;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'brain_graph_reader') THEN
    CREATE ROLE brain_graph_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA graph TO brain_graph_reader;
GRANT USAGE ON SCHEMA public TO brain_graph_reader;
GRANT SELECT ON pages, ontology_graph_nodes, ontology_graph_edges,
  ontology_graph_item_links, ontology_graph_page_links TO brain_graph_reader;
GRANT EXECUTE ON FUNCTION brain_can_read(uuid, smallint) TO brain_graph_reader;

SELECT graph.reset(true);

SELECT graph.add_table(
  table_name := 'public.items'::regclass,
  id_column := 'id',
  columns := ARRAY['title', 'kind', 'status']
);
SELECT graph.add_filter_column('public.items'::regclass, 'status', 'text');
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

SELECT graph.add_table(
  table_name := 'public.pages'::regclass,
  id_column := 'id',
  columns := ARRAY['status']
);
SELECT graph.add_filter_column('public.pages'::regclass, 'status', 'text');

SELECT graph.add_table(
  table_name := 'public.ontology_graph_nodes'::regclass,
  id_column := 'node_key',
  columns := ARRAY['node_kind', 'status']
);
SELECT graph.add_filter_column('public.ontology_graph_nodes'::regclass, 'status', 'text');
SELECT graph.add_filter_column('public.ontology_graph_nodes'::regclass, 'node_kind', 'text');

SELECT graph.add_edge(
  from_table := 'public.ontology_graph_edges'::regclass,
  from_column := 'from_node',
  to_table := 'public.ontology_graph_nodes'::regclass,
  to_column := 'to_node',
  label := 'ontology_relation',
  bidirectional := true,
  weight_column := NULL,
  label_column := 'relation'
);

SELECT graph.add_edge(
  from_table := 'public.ontology_graph_item_links'::regclass,
  from_column := 'ontology_node',
  to_table := 'public.items'::regclass,
  to_column := 'item_id',
  label := 'ontology_link',
  bidirectional := true,
  weight_column := NULL,
  label_column := 'relation'
);

SELECT graph.add_edge(
  from_table := 'public.ontology_graph_page_links'::regclass,
  from_column := 'ontology_node',
  to_table := 'public.pages'::regclass,
  to_column := 'page_id',
  label := 'ontology_link',
  bidirectional := true,
  weight_column := NULL,
  label_column := 'relation'
);

SELECT public.refresh_ontology_graph_projection();
SELECT * FROM graph.build();
