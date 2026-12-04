-- Analytics audit #138: dedicated post inventory table outside the user workspace JSON blob.
-- One row per (blog_id, network, post_key), upserted in batches per sync page so multi-brand
-- workspaces and high-posting channels never lose posts to the workspace JSON retention ceiling.
-- Idempotent DDL only; no existing data is changed or removed.

CREATE TABLE IF NOT EXISTS post_inventory (
  user_id INTEGER NOT NULL,
  blog_id INTEGER NOT NULL,
  network TEXT NOT NULL,
  post_key TEXT NOT NULL,
  provider_post_id TEXT,
  account_id TEXT,
  published_time TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (blog_id, network, post_key)
);

CREATE INDEX IF NOT EXISTS idx_post_inventory_brand_time
  ON post_inventory(blog_id, published_time DESC);

CREATE INDEX IF NOT EXISTS idx_post_inventory_brand_net_time
  ON post_inventory(blog_id, network, published_time DESC);
