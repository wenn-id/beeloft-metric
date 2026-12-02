-- Audit4 hardening: ordered inbox thread message pages (no silent truncation),
-- durable flow delivery receipts for crash-safe reconciliation without duplicate sends.

CREATE TABLE IF NOT EXISTS user_thread_message_chunks (
  user_id INTEGER NOT NULL,
  thread_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  first_message_id TEXT,
  last_message_id TEXT,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, thread_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_user_thread_msg_chunks_lookup
  ON user_thread_message_chunks(user_id, thread_id, chunk_index);

CREATE TABLE IF NOT EXISTS flow_delivery_receipts (
  delivery_key TEXT PRIMARY KEY,
  provider_message_id TEXT,
  delivery_detail TEXT NOT NULL,
  inbox_recorded INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_delivery_receipts_unrecorded
  ON flow_delivery_receipts(inbox_recorded, sent_at);
