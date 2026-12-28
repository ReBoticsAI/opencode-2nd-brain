-- Second Brain schema v9: embedding provider state.
--
-- Tracks which embedding provider/model produced the vectors in each corpus.
-- Vectors from different embedding models are not comparable, so search uses
-- vector similarity only when the stored fingerprint matches the active
-- configuration; otherwise it falls back to lexical/trigram/graph retrieval
-- until a full re-embed completes.

CREATE TABLE IF NOT EXISTS embedding_state (
  corpus text PRIMARY KEY CHECK (corpus IN ('memory_chunks', 'ontology_docs')),
  provider text NOT NULL,
  model text NOT NULL,
  dim integer NOT NULL CHECK (dim > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE embedding_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brain_reader_embedding_state ON embedding_state;
CREATE POLICY brain_reader_embedding_state ON embedding_state
  FOR SELECT TO brain_reader
  USING (current_setting('brain.is_owner', true) IN ('on', 'true', '1'));

-- Existing vectors were produced by the local llama.cpp embedding server.
-- Backfill state only for corpora that already contain vectors; empty/fresh
-- databases record the active provider when they first embed a corpus.
INSERT INTO embedding_state (corpus, provider, model, dim)
SELECT 'memory_chunks', 'local', 'Qwen3-Embedding-0.6B-Q8_0.gguf', 1024
WHERE EXISTS (SELECT 1 FROM chunks WHERE embedding IS NOT NULL)
ON CONFLICT (corpus) DO NOTHING;

INSERT INTO embedding_state (corpus, provider, model, dim)
SELECT 'ontology_docs', 'local', 'Qwen3-Embedding-0.6B-Q8_0.gguf', 1024
WHERE EXISTS (SELECT 1 FROM ontology_search_docs WHERE embedding IS NOT NULL)
ON CONFLICT (corpus) DO NOTHING;
