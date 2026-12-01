-- BeeloftMetric Concurrency Control, Isolated Daily API Counters, and Atomic Billing Hardening
-- Idempotent DDL only (safe to re-run across deployments without ALTER TABLE conflicts)

CREATE TABLE IF NOT EXISTS user_revisions (
  user_id INTEGER PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  write_token TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_api_counters (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  order_id TEXT PRIMARY KEY,
  coupon_code TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_code ON coupon_redemptions(coupon_code);

CREATE TABLE IF NOT EXISTS billing_fulfillment_locks (
  order_id TEXT PRIMARY KEY,
  claim_token TEXT NOT NULL,
  claimed_at TEXT NOT NULL
);
