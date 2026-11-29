-- BeeloftMetric Production Hardening Migration (Atomic ID Sequences, Edge Rate Limits, Indexes)

CREATE TABLE IF NOT EXISTS id_sequences (
  name TEXT PRIMARY KEY,
  current_value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_web_events_visitor ON web_events(visitor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at);
