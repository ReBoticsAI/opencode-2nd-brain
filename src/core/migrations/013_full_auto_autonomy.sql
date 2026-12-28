-- Second Brain schema v13: full-auto autonomy foundation.
--
-- Adds:
--   * trust verification tags (owner_verified / council_verified) on memory,
--     episodes and wiki pages;
--   * staged page drafts so wiki updates can be reviewed while the live page
--     stays visible and exportable;
--   * ontology schedule/fingerprint state columns;
--   * wiki_page / write-gate origins on council_runs.

-- ---------------------------------------------------------------------------
-- Trust / verification tags
-- ---------------------------------------------------------------------------

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS verification_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE episodes
  ADD COLUMN IF NOT EXISTS verification_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE pages
  ADD COLUMN IF NOT EXISTS verification_tags text[] NOT NULL DEFAULT '{}';

ALTER TABLE items DROP CONSTRAINT IF EXISTS items_verification_tags_check;
ALTER TABLE items ADD CONSTRAINT items_verification_tags_check CHECK (
  verification_tags <@ ARRAY['owner_verified', 'council_verified']::text[]
);
ALTER TABLE episodes DROP CONSTRAINT IF EXISTS episodes_verification_tags_check;
ALTER TABLE episodes ADD CONSTRAINT episodes_verification_tags_check CHECK (
  verification_tags <@ ARRAY['owner_verified', 'council_verified']::text[]
);
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_verification_tags_check;
ALTER TABLE pages ADD CONSTRAINT pages_verification_tags_check CHECK (
  verification_tags <@ ARRAY['owner_verified', 'council_verified']::text[]
);

UPDATE items
   SET verification_tags = array_append(verification_tags, 'owner_verified')
 WHERE verified = true AND NOT ('owner_verified' = ANY(verification_tags));
UPDATE items
   SET verification_tags = array_append(verification_tags, 'council_verified')
 WHERE COALESCE(metadata->>'approvalSource', '') = 'council'
   AND NOT ('council_verified' = ANY(verification_tags));
UPDATE episodes
   SET verification_tags = array_append(verification_tags, 'council_verified')
 WHERE COALESCE(metadata->>'approvalSource', '') = 'council'
   AND NOT ('council_verified' = ANY(verification_tags));
UPDATE pages
   SET verification_tags = array_append(verification_tags, 'owner_verified')
 WHERE verified = true AND NOT ('owner_verified' = ANY(verification_tags));

-- ---------------------------------------------------------------------------
-- Wiki pages: provenance metadata + staged drafts
-- ---------------------------------------------------------------------------

ALTER TABLE pages
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_by text NOT NULL DEFAULT 'owner';

UPDATE pages
   SET verification_tags = array_append(verification_tags, 'council_verified')
 WHERE COALESCE(metadata->>'approvalSource', '') = 'council'
   AND NOT ('council_verified' = ANY(verification_tags));

CREATE TABLE IF NOT EXISTS page_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id uuid REFERENCES pages(id) ON DELETE CASCADE,
  slug text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  scope_id uuid NOT NULL REFERENCES scopes(id),
  sensitivity smallint NOT NULL DEFAULT 2 CHECK (sensitivity BETWEEN 1 AND 4),
  compiled_from jsonb NOT NULL DEFAULT '[]'::jsonb,
  aliases text[] NOT NULL DEFAULT '{}',
  base_version integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL DEFAULT 'owner',
  origin text NOT NULL DEFAULT 'agent_write' CHECK (origin IN (
    'agent_write', 'owner_write', 'wiki_compile', 'polish', 'manual'
  )),
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN (
    'pending_review', 'approved', 'rejected', 'superseded'
  )),
  council_run_id uuid REFERENCES council_runs(id) ON DELETE SET NULL,
  error text,
  approved_at timestamptz,
  rejected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS page_drafts_active_page_idx
  ON page_drafts (page_id)
  WHERE status = 'pending_review' AND page_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS page_drafts_active_new_slug_idx
  ON page_drafts (slug)
  WHERE status = 'pending_review' AND page_id IS NULL;
CREATE INDEX IF NOT EXISTS page_drafts_status_idx
  ON page_drafts (status, created_at);
CREATE INDEX IF NOT EXISTS page_drafts_slug_idx
  ON page_drafts (slug, created_at DESC);

GRANT SELECT ON page_drafts TO brain_reader;
ALTER TABLE page_drafts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_page_drafts ON page_drafts;
CREATE POLICY brain_reader_page_drafts ON page_drafts
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

-- ---------------------------------------------------------------------------
-- Owner write editorial polish (async, active owner targets only)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS owner_polish_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_kind text NOT NULL CHECK (target_kind IN ('item', 'episode', 'page')),
  target_id uuid NOT NULL,
  target_version integer,
  base_hash text NOT NULL,
  base_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'running', 'applied', 'suggested', 'skipped', 'failed', 'conflict'
  )),
  mode text CHECK (mode IN ('btw', 'direct')),
  source_session_id text,
  source_directory text,
  source_agent text,
  model text,
  revised_snapshot jsonb,
  diff jsonb,
  change_summary text,
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS owner_polish_active_target_idx
  ON owner_polish_requests (target_kind, target_id)
  WHERE status IN ('queued', 'running');
CREATE UNIQUE INDEX IF NOT EXISTS owner_polish_target_hash_idx
  ON owner_polish_requests (target_kind, target_id, base_hash);
CREATE INDEX IF NOT EXISTS owner_polish_status_idx
  ON owner_polish_requests (status, created_at);

GRANT SELECT ON owner_polish_requests TO brain_reader;
ALTER TABLE owner_polish_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_owner_polish_requests ON owner_polish_requests;
CREATE POLICY brain_reader_owner_polish_requests ON owner_polish_requests
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

-- ---------------------------------------------------------------------------
-- Ontology scheduled compile state
-- ---------------------------------------------------------------------------

ALTER TABLE ontology_sources
  ADD COLUMN IF NOT EXISTS schema_fingerprint text,
  ADD COLUMN IF NOT EXISTS last_scheduled_compile_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_scheduled_check_at timestamptz;

-- ---------------------------------------------------------------------------
-- Council write-gate origins + wiki page target
-- ---------------------------------------------------------------------------

ALTER TABLE council_runs DROP CONSTRAINT IF EXISTS council_runs_source_kind_check;
ALTER TABLE council_runs ADD CONSTRAINT council_runs_source_kind_check CHECK (source_kind IN (
  'dream_item', 'dream_handoff', 'manual_item', 'manual_episode',
  'ontology_term', 'ontology_sql_attribute', 'ontology_join',
  'wiki_page', 'agent_write', 'owner_write', 'owner_polish'
));

ALTER TABLE council_runs DROP CONSTRAINT IF EXISTS council_runs_target_kind_check;
ALTER TABLE council_runs ADD CONSTRAINT council_runs_target_kind_check CHECK (target_kind IN (
  'item', 'episode', 'ontology_term', 'ontology_sql_attribute', 'ontology_join', 'wiki_page'
));
