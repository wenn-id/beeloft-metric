-- Migration 0005: Indexed AutoList recurring schedules for cron execution
CREATE TABLE IF NOT EXISTS autolist_schedules (
  autolist_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  blog_id INTEGER NOT NULL,
  next_run_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_autolist_schedules_due
  ON autolist_schedules(active, next_run_at);
