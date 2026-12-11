-- PR #241 review: durable confirmed no-write records for approval reservations.
-- When an approval-gated ad campaign update or inbox reply ends with a confirmed no-write outcome
-- but the save that releases its reservation fails, one row is written here so a signed-in operator
-- can release the reservation after a restart or from another instance. One row per
-- (owner_user_id, task_id); rows older than 30 days are dropped when a new record is written.
-- Idempotent DDL only; no existing data is changed or removed.

CREATE TABLE IF NOT EXISTS approval_nowrite_releases (
  owner_user_id INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  claim_iso TEXT NOT NULL,
  reservation_detail TEXT NOT NULL,
  op_token TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, task_id)
);

CREATE INDEX IF NOT EXISTS idx_approval_nowrite_releases_created
  ON approval_nowrite_releases(created_at);
