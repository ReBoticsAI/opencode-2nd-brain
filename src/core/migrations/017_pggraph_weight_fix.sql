-- Second Brain schema v17: pgGraph 1.2.1 weight-sync compatibility.
--
-- The memory graph registered public.edges.weight (numeric(4,3)) as an edge weight
-- column, but pgGraph's trigger sync rejects numeric/string weights ("weight sync
-- weight values must be unsigned 32-bit integers"). Memory traversals do not use
-- edge weights, so re-register the relates_to edge without a weight column.
-- migrate.ts runs graph.build() after applying migrations, rebuilding the projection
-- and clearing the incompatible pending sync log entries.

SELECT graph.remove_edge('default', 'relates_to');

SELECT graph.add_edge(
  from_table := 'public.edges'::regclass,
  from_column := 'from_id',
  to_table := 'public.items'::regclass,
  to_column := 'to_id',
  label := 'relates_to',
  bidirectional := true,
  weight_column := NULL,
  label_column := 'type'
);
