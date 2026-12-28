-- Second Brain schema v14: certified ontology in the pgGraph default graph.
--
-- The default pgGraph graph now covers memory items/edges, active pages, and a
-- minimal projection of certified ontology objects plus ontology links to
-- active items/pages. Raw ontology draft rows and definition/SQL text are never
-- registered with pgGraph; projection tables carry only routing/scope fields.
-- Source tables remain authoritative and all reads use brain_graph_reader RLS.

-- ---------------------------------------------------------------------------
-- Projection tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ontology_graph_nodes (
  node_key text PRIMARY KEY,
  node_kind text NOT NULL CHECK (node_kind IN ('term', 'sql_attribute', 'join')),
  object_id uuid NOT NULL,
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'active' CHECK (status = 'active'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ontology_graph_nodes_kind_idx ON ontology_graph_nodes(node_kind);
CREATE INDEX IF NOT EXISTS ontology_graph_nodes_scope_idx ON ontology_graph_nodes(scope_id);

CREATE TABLE IF NOT EXISTS ontology_graph_edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_node text NOT NULL REFERENCES ontology_graph_nodes(node_key) ON DELETE CASCADE,
  to_node text NOT NULL REFERENCES ontology_graph_nodes(node_key) ON DELETE CASCADE,
  relation text NOT NULL CHECK (relation IN (
    'ontology_has_attribute',
    'ontology_depends_on_term',
    'ontology_depends_on_join',
    'ontology_uses_join'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_node, to_node, relation)
);

CREATE INDEX IF NOT EXISTS ontology_graph_edges_from_idx ON ontology_graph_edges(from_node);
CREATE INDEX IF NOT EXISTS ontology_graph_edges_to_idx ON ontology_graph_edges(to_node);

CREATE TABLE IF NOT EXISTS ontology_graph_item_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ontology_node text NOT NULL REFERENCES ontology_graph_nodes(node_key) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  relation text NOT NULL CHECK (relation IN (
    'ontology_link_rationale',
    'ontology_link_decision',
    'ontology_link_pitfall',
    'ontology_link_example',
    'ontology_link_source',
    'ontology_link_wiki'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ontology_node, item_id, relation)
);

CREATE INDEX IF NOT EXISTS ontology_graph_item_links_node_idx ON ontology_graph_item_links(ontology_node);
CREATE INDEX IF NOT EXISTS ontology_graph_item_links_item_idx ON ontology_graph_item_links(item_id);

CREATE TABLE IF NOT EXISTS ontology_graph_page_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ontology_node text NOT NULL REFERENCES ontology_graph_nodes(node_key) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  relation text NOT NULL CHECK (relation IN (
    'ontology_link_rationale',
    'ontology_link_decision',
    'ontology_link_pitfall',
    'ontology_link_example',
    'ontology_link_source',
    'ontology_link_wiki'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ontology_node, page_id, relation)
);

CREATE INDEX IF NOT EXISTS ontology_graph_page_links_node_idx ON ontology_graph_page_links(ontology_node);
CREATE INDEX IF NOT EXISTS ontology_graph_page_links_page_idx ON ontology_graph_page_links(page_id);

-- ---------------------------------------------------------------------------
-- Differential projection refresh
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION refresh_ontology_graph_projection()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('brain_ontology_graph_projection'));

  CREATE TEMP TABLE IF NOT EXISTS _onto_graph_nodes_desired (
    node_key text,
    node_kind text,
    object_id uuid,
    scope_id uuid,
    sensitivity smallint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _onto_graph_edges_desired (
    from_node text,
    to_node text,
    relation text
  ) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _onto_graph_item_links_desired (
    ontology_node text,
    item_id uuid,
    relation text
  ) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _onto_graph_page_links_desired (
    ontology_node text,
    page_id uuid,
    relation text
  ) ON COMMIT DROP;

  TRUNCATE TABLE
    pg_temp._onto_graph_nodes_desired,
    pg_temp._onto_graph_edges_desired,
    pg_temp._onto_graph_item_links_desired,
    pg_temp._onto_graph_page_links_desired;

  INSERT INTO pg_temp._onto_graph_nodes_desired (node_key, node_kind, object_id, scope_id, sensitivity)
  SELECT 'term:' || t.id, 'term', t.id, t.scope_id, t.sensitivity
    FROM ontology_terms t
    JOIN ontology_sources s ON s.id = t.source_id
   WHERE t.status = 'certified' AND s.status = 'active'
  UNION ALL
  SELECT 'sql_attribute:' || a.id, 'sql_attribute', a.id, t.scope_id, t.sensitivity
    FROM ontology_sql_attributes a
    JOIN ontology_terms t ON t.id = a.term_id
    JOIN ontology_sources s ON s.id = t.source_id
   WHERE a.status = 'certified' AND t.status = 'certified' AND s.status = 'active'
  UNION ALL
  SELECT 'join:' || j.id, 'join', j.id, s.scope_id,
         GREATEST(s.sensitivity, COALESCE(le.sensitivity, s.sensitivity), COALESCE(re.sensitivity, s.sensitivity))::smallint
    FROM ontology_joins j
    JOIN ontology_sources s ON s.id = j.source_id
    JOIN ontology_entities le ON le.id = j.left_entity_id AND le.source_id = j.source_id AND le.status = 'active'
    JOIN ontology_entities re ON re.id = j.right_entity_id AND re.source_id = j.source_id AND re.status = 'active'
   WHERE j.status = 'certified' AND s.status = 'active';

  DELETE FROM ontology_graph_item_links l
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp._onto_graph_item_links_desired d
                      WHERE d.ontology_node = l.ontology_node AND d.item_id = l.item_id AND d.relation = l.relation);
  DELETE FROM ontology_graph_page_links l
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp._onto_graph_page_links_desired d
                      WHERE d.ontology_node = l.ontology_node AND d.page_id = l.page_id AND d.relation = l.relation);
  DELETE FROM ontology_graph_edges e
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp._onto_graph_edges_desired d
                      WHERE d.from_node = e.from_node AND d.to_node = e.to_node AND d.relation = e.relation);
  DELETE FROM ontology_graph_nodes n
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp._onto_graph_nodes_desired d WHERE d.node_key = n.node_key);

  INSERT INTO ontology_graph_nodes AS n (node_key, node_kind, object_id, scope_id, sensitivity, status, updated_at)
  SELECT d.node_key, d.node_kind, d.object_id, d.scope_id, d.sensitivity, 'active', now()
    FROM pg_temp._onto_graph_nodes_desired d
  ON CONFLICT (node_key) DO UPDATE
     SET node_kind = EXCLUDED.node_kind,
         object_id = EXCLUDED.object_id,
         scope_id = EXCLUDED.scope_id,
         sensitivity = EXCLUDED.sensitivity,
         status = EXCLUDED.status,
         updated_at = now()
   WHERE (n.node_kind, n.object_id, n.scope_id, n.sensitivity, n.status)
         IS DISTINCT FROM (EXCLUDED.node_kind, EXCLUDED.object_id, EXCLUDED.scope_id, EXCLUDED.sensitivity, EXCLUDED.status);

  -- Ontology -> ontology edges.
  INSERT INTO pg_temp._onto_graph_edges_desired (from_node, to_node, relation)
  SELECT 'term:' || a.term_id, 'sql_attribute:' || a.id, 'ontology_has_attribute'
    FROM ontology_sql_attributes a
    JOIN pg_temp._onto_graph_nodes_desired t ON t.node_key = 'term:' || a.term_id
    JOIN pg_temp._onto_graph_nodes_desired sa ON sa.node_key = 'sql_attribute:' || a.id
  UNION
  SELECT 'sql_attribute:' || a.id, 'term:' || dep.term_id, 'ontology_depends_on_term'
    FROM ontology_sql_attributes a
    JOIN pg_temp._onto_graph_nodes_desired sa ON sa.node_key = 'sql_attribute:' || a.id
    CROSS JOIN LATERAL unnest(COALESCE(a.depends_on_terms, '{}'::uuid[])) AS dep(term_id)
    JOIN pg_temp._onto_graph_nodes_desired t ON t.node_key = 'term:' || dep.term_id
   WHERE dep.term_id <> a.term_id
  UNION
  SELECT 'sql_attribute:' || a.id, 'join:' || dep.join_id, 'ontology_depends_on_join'
    FROM ontology_sql_attributes a
    JOIN pg_temp._onto_graph_nodes_desired sa ON sa.node_key = 'sql_attribute:' || a.id
    CROSS JOIN LATERAL unnest(COALESCE(a.depends_on_joins, '{}'::uuid[])) AS dep(join_id)
    JOIN pg_temp._onto_graph_nodes_desired j ON j.node_key = 'join:' || dep.join_id
  UNION
  SELECT DISTINCT 'term:' || tc.term_id, 'join:' || j.id, 'ontology_uses_join'
    FROM ontology_term_columns tc
    JOIN ontology_terms t ON t.id = tc.term_id AND t.status = 'certified'
    JOIN ontology_sources ts ON ts.id = t.source_id AND ts.status = 'active'
    JOIN ontology_columns c ON c.id = tc.column_id AND c.entity_id = tc.entity_id AND c.status = 'active'
    JOIN ontology_joins j ON j.status = 'certified' AND j.source_id = t.source_id
    JOIN ontology_sources js ON js.id = j.source_id AND js.status = 'active'
    JOIN ontology_entities le ON le.id = j.left_entity_id AND le.source_id = j.source_id AND le.status = 'active'
    JOIN ontology_entities re ON re.id = j.right_entity_id AND re.source_id = j.source_id AND re.status = 'active'
    JOIN pg_temp._onto_graph_nodes_desired nt ON nt.node_key = 'term:' || tc.term_id
    JOIN pg_temp._onto_graph_nodes_desired nj ON nj.node_key = 'join:' || j.id
   WHERE tc.status = 'certified'
     AND (
       (tc.entity_id = j.left_entity_id AND c.column_name = ANY(j.left_columns))
       OR (tc.entity_id = j.right_entity_id AND c.column_name = ANY(j.right_columns))
     );

  INSERT INTO ontology_graph_edges (from_node, to_node, relation)
  SELECT d.from_node, d.to_node, d.relation
    FROM pg_temp._onto_graph_edges_desired d
  ON CONFLICT (from_node, to_node, relation) DO NOTHING;

  -- Ontology -> item/page links.
  INSERT INTO pg_temp._onto_graph_item_links_desired (ontology_node, item_id, relation)
  SELECT DISTINCT n.node_key, l.target_id,
         'ontology_link_' || CASE WHEN l.relation IN ('rationale','decision','pitfall','example','source','wiki')
                                  THEN l.relation ELSE 'rationale' END
    FROM ontology_links l
    JOIN pg_temp._onto_graph_nodes_desired n
      ON (l.ontology_kind = 'term' AND n.node_key = 'term:' || l.ontology_id)
      OR (l.ontology_kind = 'sql_attribute' AND n.node_key = 'sql_attribute:' || l.ontology_id)
      OR (l.ontology_kind = 'join' AND n.node_key = 'join:' || l.ontology_id)
    JOIN items i ON i.id = l.target_id AND l.target_kind = 'item' AND i.status = 'active';

  INSERT INTO ontology_graph_item_links (ontology_node, item_id, relation)
  SELECT d.ontology_node, d.item_id, d.relation
    FROM pg_temp._onto_graph_item_links_desired d
  ON CONFLICT (ontology_node, item_id, relation) DO NOTHING;

  INSERT INTO pg_temp._onto_graph_page_links_desired (ontology_node, page_id, relation)
  SELECT DISTINCT n.node_key, l.target_id,
         'ontology_link_' || CASE WHEN l.relation IN ('rationale','decision','pitfall','example','source','wiki')
                                  THEN l.relation ELSE 'rationale' END
    FROM ontology_links l
    JOIN pg_temp._onto_graph_nodes_desired n
      ON (l.ontology_kind = 'term' AND n.node_key = 'term:' || l.ontology_id)
      OR (l.ontology_kind = 'sql_attribute' AND n.node_key = 'sql_attribute:' || l.ontology_id)
      OR (l.ontology_kind = 'join' AND n.node_key = 'join:' || l.ontology_id)
    JOIN pages p ON p.id = l.target_id AND l.target_kind = 'page' AND p.status = 'active';

  INSERT INTO ontology_graph_page_links (ontology_node, page_id, relation)
  SELECT d.ontology_node, d.page_id, d.relation
    FROM pg_temp._onto_graph_page_links_desired d
  ON CONFLICT (ontology_node, page_id, relation) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION refresh_ontology_graph_projection() FROM PUBLIC;
REVOKE ALL ON FUNCTION refresh_ontology_graph_projection() FROM brain_reader;
REVOKE ALL ON FUNCTION refresh_ontology_graph_projection() FROM brain_graph_reader;

CREATE OR REPLACE FUNCTION trigger_refresh_ontology_graph_projection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.refresh_ontology_graph_projection();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION trigger_refresh_ontology_graph_projection() FROM PUBLIC;

-- Initial projection before pgGraph registration/build.
SELECT public.refresh_ontology_graph_projection();

-- ---------------------------------------------------------------------------
-- Projection refresh triggers (statement-level; refresh computes the diff)
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS ontology_graph_refresh_terms ON ontology_terms;
CREATE TRIGGER ontology_graph_refresh_terms
  AFTER INSERT OR UPDATE OF status, source_id, scope_id, sensitivity OR DELETE ON ontology_terms
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_sql ON ontology_sql_attributes;
CREATE TRIGGER ontology_graph_refresh_sql
  AFTER INSERT OR UPDATE OF status, term_id, depends_on_terms, depends_on_joins OR DELETE ON ontology_sql_attributes
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_joins ON ontology_joins;
CREATE TRIGGER ontology_graph_refresh_joins
  AFTER INSERT OR UPDATE OF status, source_id, left_entity_id, right_entity_id, left_columns, right_columns OR DELETE ON ontology_joins
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_term_columns ON ontology_term_columns;
CREATE TRIGGER ontology_graph_refresh_term_columns
  AFTER INSERT OR UPDATE OF status, term_id, entity_id, column_id OR DELETE ON ontology_term_columns
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_links ON ontology_links;
CREATE TRIGGER ontology_graph_refresh_links
  AFTER INSERT OR UPDATE OR DELETE ON ontology_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_entities ON ontology_entities;
CREATE TRIGGER ontology_graph_refresh_entities
  AFTER INSERT OR UPDATE OF status, sensitivity, source_id OR DELETE ON ontology_entities
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_sources ON ontology_sources;
CREATE TRIGGER ontology_graph_refresh_sources
  AFTER INSERT OR UPDATE OF status, scope_id, sensitivity OR DELETE ON ontology_sources
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_items ON items;
CREATE TRIGGER ontology_graph_refresh_items
  AFTER UPDATE OF status OR DELETE ON items
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

DROP TRIGGER IF EXISTS ontology_graph_refresh_pages ON pages;
CREATE TRIGGER ontology_graph_refresh_pages
  AFTER UPDATE OF status OR DELETE ON pages
  FOR EACH STATEMENT EXECUTE FUNCTION public.trigger_refresh_ontology_graph_projection();

-- ---------------------------------------------------------------------------
-- RLS and grants for graph reader
-- ---------------------------------------------------------------------------

ALTER TABLE ontology_graph_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_graph_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_graph_item_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_graph_page_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_graph_reader_pages ON pages;
CREATE POLICY brain_graph_reader_pages ON pages
  FOR SELECT TO brain_graph_reader
  USING (
    status = 'active'
    AND (
      current_setting('brain.is_owner', true) IN ('on', 'true', '1')
      OR brain_can_read(scope_id, sensitivity)
    )
  );

DROP POLICY IF EXISTS brain_graph_reader_ontology_graph_nodes ON ontology_graph_nodes;
CREATE POLICY brain_graph_reader_ontology_graph_nodes ON ontology_graph_nodes
  FOR SELECT TO brain_graph_reader
  USING (
    status = 'active'
    AND (
      current_setting('brain.is_owner', true) IN ('on', 'true', '1')
      OR brain_can_read(scope_id, sensitivity)
    )
  );

DROP POLICY IF EXISTS brain_graph_reader_ontology_graph_edges ON ontology_graph_edges;
CREATE POLICY brain_graph_reader_ontology_graph_edges ON ontology_graph_edges
  FOR SELECT TO brain_graph_reader
  USING (
    EXISTS (SELECT 1 FROM ontology_graph_nodes n WHERE n.node_key = ontology_graph_edges.from_node)
    AND EXISTS (SELECT 1 FROM ontology_graph_nodes n WHERE n.node_key = ontology_graph_edges.to_node)
  );

DROP POLICY IF EXISTS brain_graph_reader_ontology_graph_item_links ON ontology_graph_item_links;
CREATE POLICY brain_graph_reader_ontology_graph_item_links ON ontology_graph_item_links
  FOR SELECT TO brain_graph_reader
  USING (
    EXISTS (SELECT 1 FROM ontology_graph_nodes n WHERE n.node_key = ontology_graph_item_links.ontology_node)
    AND EXISTS (SELECT 1 FROM items i WHERE i.id = ontology_graph_item_links.item_id)
  );

DROP POLICY IF EXISTS brain_graph_reader_ontology_graph_page_links ON ontology_graph_page_links;
CREATE POLICY brain_graph_reader_ontology_graph_page_links ON ontology_graph_page_links
  FOR SELECT TO brain_graph_reader
  USING (
    EXISTS (SELECT 1 FROM ontology_graph_nodes n WHERE n.node_key = ontology_graph_page_links.ontology_node)
    AND EXISTS (SELECT 1 FROM pages p WHERE p.id = ontology_graph_page_links.page_id)
  );

REVOKE ALL ON ontology_graph_nodes, ontology_graph_edges, ontology_graph_item_links, ontology_graph_page_links FROM PUBLIC;
GRANT SELECT ON ontology_graph_nodes, ontology_graph_edges, ontology_graph_item_links, ontology_graph_page_links TO brain_graph_reader;
GRANT SELECT ON pages TO brain_graph_reader;

-- ---------------------------------------------------------------------------
-- pgGraph registration in the default graph (combined memory + ontology)
-- ---------------------------------------------------------------------------

SELECT graph.add_table(
  table_name := 'public.pages'::regclass,
  id_column := 'id',
  columns := ARRAY['status']
);
SELECT graph.add_filter_column(
  table_name := 'public.pages'::regclass,
  column_name := 'status',
  column_type := 'text'
);

SELECT graph.add_table(
  table_name := 'public.ontology_graph_nodes'::regclass,
  id_column := 'node_key',
  columns := ARRAY['node_kind', 'status']
);
SELECT graph.add_filter_column(
  table_name := 'public.ontology_graph_nodes'::regclass,
  column_name := 'status',
  column_type := 'text'
);
SELECT graph.add_filter_column(
  table_name := 'public.ontology_graph_nodes'::regclass,
  column_name := 'node_kind',
  column_type := 'text'
);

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
