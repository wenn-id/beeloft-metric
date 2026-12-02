-- Audit3 hardening: crash-safe token invalidation queue, durable flow automation outbox,
-- and chunked workspace collection storage to stay safely below D1 row and query limits.

CREATE TABLE IF NOT EXISTS pending_token_invalidations (
  dedup_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  token TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_flow_deliveries (
  delivery_key TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  blog_id INTEGER NOT NULL,
  thread_id TEXT NOT NULL,
  flow_id TEXT NOT NULL,
  network TEXT NOT NULL,
  sender_id TEXT,
  comment_id TEXT,
  contact_handle TEXT NOT NULL,
  trigger_text TEXT NOT NULL,
  dm_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TEXT NOT NULL,
  claimed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_flow_deliveries_due ON pending_flow_deliveries(status, next_retry_at);

CREATE TABLE IF NOT EXISTS user_collection_chunks (
  user_id INTEGER NOT NULL,
  collection TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, collection, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_user_collection_chunks_lookup ON user_collection_chunks(user_id, collection, chunk_index);
