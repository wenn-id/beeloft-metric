-- Migration 0006: Normalized invoices table, invitation links, and resilient webhook completion tracking
-- Idempotent DDL only (safe to re-run across deployments)

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  order_id TEXT UNIQUE,
  user_id INTEGER,
  date TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  plan TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'PAID',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoices_created
  ON invoices(created_at DESC);

CREATE TABLE IF NOT EXISTS invitation_links (
  member_id TEXT PRIMARY KEY,
  owner_user_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_invitation_links_owner
  ON invitation_links(owner_user_id, token);

CREATE TABLE IF NOT EXISTS webhook_event_completions (
  event_key TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_webhook_completions_at
  ON webhook_event_completions(completed_at);
