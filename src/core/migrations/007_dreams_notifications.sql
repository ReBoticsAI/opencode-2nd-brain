-- Second Brain schema v7: dreams queue/history + notification ledger.
-- Owner-only operational tables. No transcript content is stored here: dream_runs
-- records scan provenance/hashes/counts and brain_notifications stores aggregate
-- event pointers. Candidate memories and handoff proposals live in items/episodes
-- with status = 'pending_review' until the owner approves them.
--
-- RLS keeps brain_reader (and therefore agent preview) unable to see these tables.

CREATE TABLE IF NOT EXISTS dream_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  title text NOT NULL DEFAULT '',
  directory text NOT NULL DEFAULT '',
  project_id text NOT NULL DEFAULT '',
  agent text NOT NULL DEFAULT '',
  trigger text NOT NULL DEFAULT 'idle' CHECK (trigger IN ('idle', 'manual', 'catch_up', 'cli')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'running', 'succeeded', 'no_candidates', 'needs_review', 'skipped', 'error', 'cancelled'
  )),
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  watermark text NOT NULL DEFAULT '',
  digest_sha256 text NOT NULL DEFAULT '',
  digest_chars integer NOT NULL DEFAULT 0,
  candidate_count integer NOT NULL DEFAULT 0,
  handoff_proposed boolean NOT NULL DEFAULT false,
  handoff_episode_id uuid REFERENCES episodes(id) ON DELETE SET NULL,
  model text NOT NULL DEFAULT '',
  attempts integer NOT NULL DEFAULT 0,
  error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dream_runs_due_idx ON dream_runs (status, scheduled_at);
CREATE INDEX IF NOT EXISTS dream_runs_session_idx ON dream_runs (session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS dream_runs_created_idx ON dream_runs (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS dream_runs_one_active_idx
  ON dream_runs (session_id) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS brain_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN (
    'dream_completed', 'review_pending', 'handoff_proposed', 'dream_error', 'system'
  )),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  session_id text,
  directory text,
  scope_slug text,
  deep_link jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text,
  priority smallint NOT NULL DEFAULT 3,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  dismissed_at timestamptz
);

CREATE INDEX IF NOT EXISTS brain_notifications_unread_idx
  ON brain_notifications (created_at DESC) WHERE read_at IS NULL AND dismissed_at IS NULL;
CREATE INDEX IF NOT EXISTS brain_notifications_created_idx ON brain_notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS brain_notifications_deep_link_idx ON brain_notifications USING gin (deep_link);
CREATE UNIQUE INDEX IF NOT EXISTS brain_notifications_dedupe_idx
  ON brain_notifications (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Import legacy miner scan history as completed dream rows. mining_scans remains
-- readable for the legacy dashboard/CLI during the transition; new code writes
-- dream_runs (and mirrors a compatibility row into mining_scans while the old
-- dashboard is still deployed).
INSERT INTO dream_runs (
  session_id, title, directory, project_id, agent, trigger, status,
  scheduled_at, started_at, finished_at, watermark, digest_sha256, digest_chars,
  candidate_count, handoff_proposed, model, attempts, error, metadata, created_at, updated_at
)
SELECT
  ms.session_id,
  ms.title,
  ms.directory,
  ms.project_id,
  ms.agent,
  'cli',
  CASE ms.outcome
    WHEN 'mined' THEN 'needs_review'
    WHEN 'no_candidates' THEN 'no_candidates'
    WHEN 'skipped' THEN 'skipped'
    ELSE 'error'
  END,
  ms.scanned_at,
  ms.scanned_at - (greatest(ms.duration_ms, 0) * interval '1 millisecond'),
  ms.scanned_at,
  CASE
    WHEN ms.source_updated_at IS NOT NULL
      THEN (extract(epoch FROM ms.source_updated_at) * 1000)::bigint::text
    ELSE ''
  END,
  ms.digest_sha256,
  ms.digest_chars,
  ms.candidate_count,
  false,
  ms.miner_agent,
  1,
  ms.error,
  jsonb_build_object(
    'importedFrom', 'mining_scans',
    'legacyOutcome', ms.outcome,
    'sessionTitle', ms.title,
    'directory', ms.directory,
    'minerAgent', ms.miner_agent,
    'scanCount', ms.scan_count
  ),
  ms.scanned_at,
  ms.scanned_at
FROM mining_scans ms
WHERE NOT EXISTS (
  SELECT 1 FROM dream_runs d
   WHERE d.session_id = ms.session_id
     AND d.metadata->>'importedFrom' = 'mining_scans'
);

-- Surface the existing pending review queue on first migration so the native
-- sidebar dot / Notifications tab is meaningful immediately after deploy.
INSERT INTO brain_notifications (kind, title, body, deep_link, dedupe_key, priority, payload)
SELECT
  'review_pending',
  format('%s review candidate%s waiting', count(*), CASE WHEN count(*) = 1 THEN '' ELSE 's' END),
  'Pending memory candidates need owner review before they become searchable.',
  '{"view":"review","tab":"review"}'::jsonb,
  'legacy_pending_review_v1',
  2,
  jsonb_build_object('pendingReview', count(*), 'legacy', true)
FROM items
WHERE status = 'pending_review'
HAVING count(*) > 0
ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

GRANT SELECT ON dream_runs, brain_notifications TO brain_reader;

ALTER TABLE dream_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE brain_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_dream_runs ON dream_runs;
CREATE POLICY brain_reader_dream_runs ON dream_runs
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

DROP POLICY IF EXISTS brain_reader_notifications ON brain_notifications;
CREATE POLICY brain_reader_notifications ON brain_notifications
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));
