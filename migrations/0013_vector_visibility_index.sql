CREATE INDEX IF NOT EXISTS vector_sync_visibility_pending
  ON vector_sync_jobs(memory_id)
  WHERE synced_generation = generation
    AND lease_token IS NULL
    AND dead_at IS NULL
    AND (visible_generation IS NULL OR visible_generation != generation);
