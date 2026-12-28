-- Second Brain schema v2: certification/verification + aliases/synonyms.
-- Owner certifies items/pages as verified; edits create new unverified revisions.
-- Aliases improve recall for alternate names/spellings and are indexed in chunks.

ALTER TABLE items ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}';
ALTER TABLE items ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;
ALTER TABLE items ADD COLUMN IF NOT EXISTS verified_by text;

ALTER TABLE pages ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}';
ALTER TABLE pages ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT false;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS verified_by text;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS verified_at timestamptz;

CREATE INDEX IF NOT EXISTS items_aliases_gin_idx ON items USING gin (aliases);
CREATE INDEX IF NOT EXISTS pages_aliases_gin_idx ON pages USING gin (aliases);
CREATE INDEX IF NOT EXISTS items_verified_idx ON items(verified);
CREATE INDEX IF NOT EXISTS pages_verified_idx ON pages(verified);
