-- Second Brain schema v1
-- Layered memory: items (atomic) + edges (typed, temporal) + sources/episodes (provenance)
-- + pages (compiled wiki) + chunks (unified hybrid search index) + policy + audit.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- Access control
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  default_sensitivity smallint NOT NULL DEFAULT 2 CHECK (default_sensitivity BETWEEN 1 AND 4),
  exportable boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agents (
  id text PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'agent' CHECK (kind IN ('owner', 'agent', 'service')),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS grants (
  agent_id text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  scope_id uuid NOT NULL REFERENCES scopes(id) ON DELETE CASCADE,
  can_read boolean NOT NULL DEFAULT false,
  can_write boolean NOT NULL DEFAULT false,
  require_review boolean NOT NULL DEFAULT false,
  max_sensitivity smallint NOT NULL DEFAULT 4 CHECK (max_sensitivity BETWEEN 1 AND 4),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, scope_id),
  CHECK (can_read OR can_write OR require_review)
);

-- ---------------------------------------------------------------------------
-- Provenance
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL DEFAULT 'note',
  uri text,
  title text NOT NULL,
  content_hash text,
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  retrieved_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text,
  agent_id text,
  directory text,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending_review', 'active', 'retracted')),
  started_at timestamptz,
  ended_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Atomic memory
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN (
    'fact', 'preference', 'person', 'project', 'decision', 'lesson',
    'research', 'observation', 'event', 'task', 'mental_model', 'note'
  )),
  scope_id uuid NOT NULL REFERENCES scopes(id),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'active' CHECK (status IN (
    'pending_review', 'active', 'superseded', 'retracted', 'archived'
  )),
  confidence numeric(4, 3) NOT NULL DEFAULT 0.800 CHECK (confidence >= 0 AND confidence <= 1),
  importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  valid_from timestamptz,
  valid_to timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_verified_at timestamptz,
  created_by text NOT NULL DEFAULT 'owner',
  source_id uuid REFERENCES sources(id) ON DELETE SET NULL,
  episode_id uuid REFERENCES episodes(id) ON DELETE SET NULL,
  superseded_by uuid REFERENCES items(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS items_scope_idx ON items(scope_id);
CREATE INDEX IF NOT EXISTS items_kind_idx ON items(kind);
CREATE INDEX IF NOT EXISTS items_status_idx ON items(status);
CREATE INDEX IF NOT EXISTS items_updated_idx ON items(updated_at DESC);
CREATE INDEX IF NOT EXISTS items_title_trgm_idx ON items USING gin (title gin_trgm_ops);

CREATE TABLE IF NOT EXISTS edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  to_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  type text NOT NULL,
  note text NOT NULL DEFAULT '',
  weight numeric(4, 3) NOT NULL DEFAULT 1.000,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  valid_from timestamptz,
  valid_to timestamptz,
  created_by text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (from_id, to_id, type)
);

CREATE INDEX IF NOT EXISTS edges_from_idx ON edges(from_id);
CREATE INDEX IF NOT EXISTS edges_to_idx ON edges(to_id);
CREATE INDEX IF NOT EXISTS edges_type_idx ON edges(type);

CREATE TABLE IF NOT EXISTS item_revisions (
  id bigserial PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  changed_by text NOT NULL DEFAULT 'owner',
  change_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version)
);

-- ---------------------------------------------------------------------------
-- Compiled wiki pages
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version integer NOT NULL DEFAULT 1,
  compiled_from jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Unified search index
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_type text NOT NULL CHECK (owner_type IN ('item', 'page', 'source', 'episode')),
  owner_id uuid NOT NULL,
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  ordinal integer NOT NULL DEFAULT 0,
  title text NOT NULL DEFAULT '',
  text text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, '') || ' ' || text)) STORED,
  embedding vector(1024),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_type, owner_id, ordinal)
);

CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_text_trgm_idx ON chunks USING gin (text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS chunks_title_trgm_idx ON chunks USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS chunks_scope_idx ON chunks(scope_id, sensitivity);
CREATE INDEX IF NOT EXISTS chunks_owner_idx ON chunks(owner_type, owner_id);
CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- Only chunks belonging to currently visible owners participate in search.
CREATE OR REPLACE VIEW searchable_chunks AS
SELECT c.id, c.owner_type, c.owner_id, c.scope_id, c.sensitivity, c.ordinal,
       c.title, c.text, c.tsv, c.embedding, c.metadata, c.created_at
FROM chunks c
WHERE (c.owner_type = 'item' AND EXISTS (
         SELECT 1 FROM items i WHERE i.id = c.owner_id AND i.status = 'active'))
   OR (c.owner_type = 'page' AND EXISTS (
         SELECT 1 FROM pages p WHERE p.id = c.owner_id AND p.status = 'active'))
   OR (c.owner_type = 'episode' AND EXISTS (
         SELECT 1 FROM episodes e WHERE e.id = c.owner_id AND e.status = 'active'))
   OR c.owner_type = 'source';

-- ---------------------------------------------------------------------------
-- Audit + jobs
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  agent_id text,
  session_id text,
  action text NOT NULL,
  scope_slug text,
  item_id uuid,
  query text,
  allowed boolean NOT NULL DEFAULT true,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log(at DESC);
CREATE INDEX IF NOT EXISTS audit_log_agent_idx ON audit_log(agent_id, at DESC);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
