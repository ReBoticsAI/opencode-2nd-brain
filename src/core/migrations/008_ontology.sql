-- Second Brain schema v8: native ontology layer over read-only relational sources.
--
-- Dedicated ontology tables keep governed definitions separate from memory items.
-- Source rows never enter this database; credentials live outside Postgres
-- (ontology_sources stores only a non-secret connection reference).
--
-- RLS keeps brain_reader limited to certified, granted ontology rows; owner-only
-- operational tables (query log, compile runs, version snapshots) are not granted.

-- ---------------------------------------------------------------------------
-- Sources
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ontology_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  engine text NOT NULL DEFAULT 'postgres' CHECK (engine IN ('postgres')),
  connection_ref text NOT NULL,
  allowed_schemas text[] NOT NULL DEFAULT '{public}',
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  last_introspected_at timestamptz,
  last_profiled_at timestamptz,
  last_compiled_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ontology_sources_scope_idx ON ontology_sources(scope_id);

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ontology_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  entity_type text NOT NULL DEFAULT 'table' CHECK (entity_type IN ('table', 'view', 'materialized_view')),
  primary_key_columns text[] NOT NULL DEFAULT '{}',
  description text NOT NULL DEFAULT '',
  description_source text NOT NULL DEFAULT 'none' CHECK (description_source IN ('none', 'source_comment', 'owner', 'draft')),
  row_estimate bigint,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stale', 'removed')),
  sensitivity smallint CHECK (sensitivity BETWEEN 1 AND 4),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, schema_name, table_name)
);

CREATE INDEX IF NOT EXISTS ontology_entities_source_idx ON ontology_entities(source_id, status);

CREATE TABLE IF NOT EXISTS ontology_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id uuid NOT NULL REFERENCES ontology_entities(id) ON DELETE CASCADE,
  column_name text NOT NULL,
  ordinal integer NOT NULL,
  data_type text NOT NULL,
  nullable boolean NOT NULL DEFAULT true,
  is_primary_key boolean NOT NULL DEFAULT false,
  is_foreign_key boolean NOT NULL DEFAULT false,
  description text NOT NULL DEFAULT '',
  description_source text NOT NULL DEFAULT 'none' CHECK (description_source IN ('none', 'source_comment', 'owner', 'draft')),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stale', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, column_name)
);

CREATE INDEX IF NOT EXISTS ontology_columns_entity_idx ON ontology_columns(entity_id, ordinal);

CREATE TABLE IF NOT EXISTS ontology_joins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  left_entity_id uuid NOT NULL REFERENCES ontology_entities(id) ON DELETE CASCADE,
  left_columns text[] NOT NULL,
  right_entity_id uuid NOT NULL REFERENCES ontology_entities(id) ON DELETE CASCADE,
  right_columns text[] NOT NULL,
  join_type text NOT NULL DEFAULT 'many_to_one' CHECK (join_type IN ('one_to_one', 'one_to_many', 'many_to_one', 'many_to_many')),
  origin text NOT NULL CHECK (origin IN ('declared_fk', 'inferred_llm', 'inferred_owner')),
  description text NOT NULL DEFAULT '',
  confidence numeric(4, 3) CHECK (confidence >= 0 AND confidence <= 1),
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('draft', 'pending_review', 'certified', 'rejected', 'deprecated')),
  certified_at timestamptz,
  certified_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ontology_joins_source_idx ON ontology_joins(source_id, status);
CREATE INDEX IF NOT EXISTS ontology_joins_left_idx ON ontology_joins(left_entity_id);
CREATE INDEX IF NOT EXISTS ontology_joins_right_idx ON ontology_joins(right_entity_id);

-- ---------------------------------------------------------------------------
-- Glossary
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ontology_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  kind text NOT NULL DEFAULT 'entity' CHECK (kind IN ('entity', 'dimension', 'measure', 'metric', 'filter', 'segment')),
  definition text NOT NULL DEFAULT '',
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'certified', 'rejected', 'deprecated')),
  version integer NOT NULL DEFAULT 1,
  certified_at timestamptz,
  certified_by text,
  supersedes_term_id uuid REFERENCES ontology_terms(id) ON DELETE SET NULL,
  generation_status text NOT NULL DEFAULT 'manual' CHECK (generation_status IN ('manual', 'llm', 'fallback')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, slug)
);

CREATE INDEX IF NOT EXISTS ontology_terms_source_idx ON ontology_terms(source_id, status);
CREATE INDEX IF NOT EXISTS ontology_terms_status_idx ON ontology_terms(status);

CREATE TABLE IF NOT EXISTS ontology_term_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id uuid NOT NULL REFERENCES ontology_terms(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES ontology_entities(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES ontology_columns(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'attribute' CHECK (role IN ('key', 'dimension', 'measure', 'attribute', 'time')),
  description text NOT NULL DEFAULT '',
  is_primary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('draft', 'pending_review', 'certified', 'rejected', 'deprecated')),
  certified_at timestamptz,
  certified_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (term_id, column_id)
);

CREATE INDEX IF NOT EXISTS ontology_term_columns_term_idx ON ontology_term_columns(term_id);
CREATE INDEX IF NOT EXISTS ontology_term_columns_column_idx ON ontology_term_columns(column_id);

CREATE TABLE IF NOT EXISTS ontology_sql_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  term_id uuid NOT NULL REFERENCES ontology_terms(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  sql_expression text NOT NULL,
  dialect text NOT NULL DEFAULT 'postgres',
  return_type text NOT NULL DEFAULT '',
  depends_on_terms uuid[] NOT NULL DEFAULT '{}',
  depends_on_joins uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'certified', 'rejected', 'deprecated')),
  version integer NOT NULL DEFAULT 1,
  certified_at timestamptz,
  certified_by text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (term_id, slug)
);

CREATE INDEX IF NOT EXISTS ontology_sql_attributes_term_idx ON ontology_sql_attributes(term_id, status);

-- Generic provenance snapshots for certified ontology entities.
CREATE TABLE IF NOT EXISTS ontology_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('term', 'sql_attribute', 'join', 'term_column')),
  entity_id uuid NOT NULL,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  created_by text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_type, entity_id, version)
);

-- Links between ontology definitions and memory items/pages (no pgGraph registration).
CREATE TABLE IF NOT EXISTS ontology_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ontology_kind text NOT NULL CHECK (ontology_kind IN ('term', 'sql_attribute', 'join', 'entity')),
  ontology_id uuid NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('item', 'page')),
  target_id uuid NOT NULL,
  relation text NOT NULL DEFAULT 'rationale' CHECK (relation IN ('rationale', 'decision', 'pitfall', 'example', 'source', 'wiki')),
  note text NOT NULL DEFAULT '',
  created_by text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ontology_kind, ontology_id, target_kind, target_id, relation)
);

CREATE INDEX IF NOT EXISTS ontology_links_ontology_idx ON ontology_links(ontology_kind, ontology_id);
CREATE INDEX IF NOT EXISTS ontology_links_target_idx ON ontology_links(target_kind, target_id);

-- Retrieval index (lexical + trigram + pgvector, same 1024-dim embed server as chunks).
CREATE TABLE IF NOT EXISTS ontology_search_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  doc_kind text NOT NULL CHECK (doc_kind IN ('term', 'sql_attribute', 'entity', 'column')),
  ref_id uuid NOT NULL,
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))) STORED,
  embedding vector(1024),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (doc_kind, ref_id)
);

CREATE INDEX IF NOT EXISTS ontology_search_docs_source_idx ON ontology_search_docs(source_id, status);
CREATE INDEX IF NOT EXISTS ontology_search_docs_tsv_idx ON ontology_search_docs USING gin (tsv);
CREATE INDEX IF NOT EXISTS ontology_search_docs_title_trgm_idx ON ontology_search_docs USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ontology_search_docs_body_trgm_idx ON ontology_search_docs USING gin (body gin_trgm_ops);
CREATE INDEX IF NOT EXISTS ontology_search_docs_embedding_idx
  ON ontology_search_docs USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- ---------------------------------------------------------------------------
-- Operational tables (owner-only)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ontology_queries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  session_id text NOT NULL DEFAULT '',
  question text NOT NULL DEFAULT '',
  sql_text text NOT NULL,
  sql_hash text NOT NULL,
  terms jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN ('ok', 'error', 'rejected')),
  row_count integer,
  truncated boolean NOT NULL DEFAULT false,
  duration_ms integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ontology_queries_source_idx ON ontology_queries(source_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ontology_queries_agent_idx ON ontology_queries(agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ontology_compile_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES ontology_sources(id) ON DELETE CASCADE,
  trigger text NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'cli', 'scheduled')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'needs_review', 'no_candidates', 'error')),
  entities_total integer NOT NULL DEFAULT 0,
  entities_processed integer NOT NULL DEFAULT 0,
  candidates_created integer NOT NULL DEFAULT 0,
  model text NOT NULL DEFAULT '',
  agent text NOT NULL DEFAULT '',
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ontology_compile_runs_source_idx ON ontology_compile_runs(source_id, created_at DESC);

-- Allow the new aggregate notification kind.
ALTER TABLE brain_notifications DROP CONSTRAINT IF EXISTS brain_notifications_kind_check;
ALTER TABLE brain_notifications ADD CONSTRAINT brain_notifications_kind_check CHECK (
  kind IN ('dream_completed', 'review_pending', 'handoff_proposed', 'dream_error', 'ontology_compile', 'system')
);

-- ---------------------------------------------------------------------------
-- RLS helpers (SECURITY DEFINER so policies can inspect parent rows safely)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION ontology_entity_readable(p_entity uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM ontology_entities e
      JOIN ontology_sources s ON s.id = e.source_id
     WHERE e.id = p_entity
       AND e.status = 'active'
       AND s.status = 'active'
       AND brain_can_read(s.scope_id, COALESCE(e.sensitivity, s.sensitivity))
  );
$$;

CREATE OR REPLACE FUNCTION ontology_term_readable(p_term uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM ontology_terms t
      JOIN ontology_sources s ON s.id = t.source_id
     WHERE t.id = p_term
       AND t.status = 'certified'
       AND s.status = 'active'
       AND brain_can_read(t.scope_id, t.sensitivity)
  );
$$;

CREATE OR REPLACE FUNCTION ontology_join_readable(p_join uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM ontology_joins j
     WHERE j.id = p_join
       AND j.status = 'certified'
       AND ontology_entity_readable(j.left_entity_id)
       AND ontology_entity_readable(j.right_entity_id)
  );
$$;

CREATE OR REPLACE FUNCTION ontology_sql_readable(p_sql uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM ontology_sql_attributes a
     WHERE a.id = p_sql
       AND a.status = 'certified'
       AND ontology_term_readable(a.term_id)
  );
$$;

CREATE OR REPLACE FUNCTION ontology_link_readable(p_kind text, p_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE p_kind
    WHEN 'term' THEN ontology_term_readable(p_id)
    WHEN 'sql_attribute' THEN ontology_sql_readable(p_id)
    WHEN 'join' THEN ontology_join_readable(p_id)
    WHEN 'entity' THEN ontology_entity_readable(p_id)
    ELSE false
  END;
$$;

REVOKE ALL ON FUNCTION ontology_entity_readable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ontology_term_readable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ontology_join_readable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ontology_sql_readable(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ontology_link_readable(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ontology_entity_readable(uuid) TO brain_reader;
GRANT EXECUTE ON FUNCTION ontology_term_readable(uuid) TO brain_reader;
GRANT EXECUTE ON FUNCTION ontology_join_readable(uuid) TO brain_reader;
GRANT EXECUTE ON FUNCTION ontology_sql_readable(uuid) TO brain_reader;
GRANT EXECUTE ON FUNCTION ontology_link_readable(text, uuid) TO brain_reader;

-- ---------------------------------------------------------------------------
-- RLS policies
-- ---------------------------------------------------------------------------

ALTER TABLE ontology_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_entities ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_joins ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_term_columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_sql_attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_search_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_queries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontology_compile_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_ontology_sources ON ontology_sources;
CREATE POLICY brain_reader_ontology_sources ON ontology_sources
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR (status = 'active' AND brain_can_read(scope_id, sensitivity))
  );

DROP POLICY IF EXISTS brain_reader_ontology_entities ON ontology_entities;
CREATE POLICY brain_reader_ontology_entities ON ontology_entities
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR ontology_entity_readable(id)
  );

DROP POLICY IF EXISTS brain_reader_ontology_columns ON ontology_columns;
CREATE POLICY brain_reader_ontology_columns ON ontology_columns
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR (status = 'active' AND ontology_entity_readable(entity_id))
  );

DROP POLICY IF EXISTS brain_reader_ontology_joins ON ontology_joins;
CREATE POLICY brain_reader_ontology_joins ON ontology_joins
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR ontology_join_readable(id)
  );

DROP POLICY IF EXISTS brain_reader_ontology_terms ON ontology_terms;
CREATE POLICY brain_reader_ontology_terms ON ontology_terms
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR ontology_term_readable(id)
  );

DROP POLICY IF EXISTS brain_reader_ontology_term_columns ON ontology_term_columns;
CREATE POLICY brain_reader_ontology_term_columns ON ontology_term_columns
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR (status = 'certified' AND ontology_term_readable(term_id))
  );

DROP POLICY IF EXISTS brain_reader_ontology_sql_attributes ON ontology_sql_attributes;
CREATE POLICY brain_reader_ontology_sql_attributes ON ontology_sql_attributes
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR ontology_sql_readable(id)
  );

DROP POLICY IF EXISTS brain_reader_ontology_links ON ontology_links;
CREATE POLICY brain_reader_ontology_links ON ontology_links
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR ontology_link_readable(ontology_kind, ontology_id)
  );

DROP POLICY IF EXISTS brain_reader_ontology_search_docs ON ontology_search_docs;
CREATE POLICY brain_reader_ontology_search_docs ON ontology_search_docs
  FOR SELECT TO brain_reader
  USING (
    current_setting('brain.is_owner', true) IN ('on', 'true', '1')
    OR (status = 'certified' AND brain_can_read(scope_id, sensitivity))
  );

DROP POLICY IF EXISTS brain_reader_ontology_versions ON ontology_versions;
CREATE POLICY brain_reader_ontology_versions ON ontology_versions
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_ontology_queries ON ontology_queries;
CREATE POLICY brain_reader_ontology_queries ON ontology_queries
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_ontology_compile_runs ON ontology_compile_runs;
CREATE POLICY brain_reader_ontology_compile_runs ON ontology_compile_runs
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

-- ---------------------------------------------------------------------------
-- Grants for read-only role (no secrets, no profile values, no operational logs)
-- ---------------------------------------------------------------------------

GRANT SELECT (
  id, slug, name, description, engine, allowed_schemas, scope_id, sensitivity,
  status, last_introspected_at, last_profiled_at, last_compiled_at, metadata,
  created_at, updated_at
) ON ontology_sources TO brain_reader;

GRANT SELECT (
  id, entity_id, column_name, ordinal, data_type, nullable, is_primary_key,
  is_foreign_key, description, description_source, sensitivity, status,
  created_at, updated_at
) ON ontology_columns TO brain_reader;

GRANT SELECT ON ontology_entities, ontology_joins, ontology_terms, ontology_term_columns,
  ontology_sql_attributes, ontology_links, ontology_search_docs TO brain_reader;
