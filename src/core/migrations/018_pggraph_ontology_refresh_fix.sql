-- Second Brain schema v18: make ontology graph projection refresh truly differential.
--
-- The v14 refresh function truncated the *_desired temp tables and then deleted
-- rows not present in those (still empty) desired tables before repopulating
-- them. Every refresh therefore deleted and reinserted every ontology graph
-- edge/link, writing two pgGraph sync-log rows per affected row on each
-- ontology change. The accumulated sync backlog eventually exceeded pgGraph's
-- 256 MB maintenance memory limit (PG007), wedging hourly maintenance.
--
-- Compute all desired sets first, then delete only stale rows, then upsert
-- nodes and insert desired edges/links.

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

  INSERT INTO ontology_graph_edges (from_node, to_node, relation)
  SELECT d.from_node, d.to_node, d.relation
    FROM pg_temp._onto_graph_edges_desired d
  ON CONFLICT (from_node, to_node, relation) DO NOTHING;

  INSERT INTO ontology_graph_item_links (ontology_node, item_id, relation)
  SELECT d.ontology_node, d.item_id, d.relation
    FROM pg_temp._onto_graph_item_links_desired d
  ON CONFLICT (ontology_node, item_id, relation) DO NOTHING;

  INSERT INTO ontology_graph_page_links (ontology_node, page_id, relation)
  SELECT d.ontology_node, d.page_id, d.relation
    FROM pg_temp._onto_graph_page_links_desired d
  ON CONFLICT (ontology_node, page_id, relation) DO NOTHING;
END;
$$;
