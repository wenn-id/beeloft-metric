-- Analytics audit #133: website history survives raw-event retention.
-- Additive facts (pageviews, interactions, clicks) of raw web events are materialised per brand and
-- UTC quarter-hour bucket in the same step that removes the raw events.
-- Idempotent DDL only; no existing data is changed or removed.

CREATE TABLE IF NOT EXISTS web_event_facts (
  blog_id INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0,
  interactions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  finalized_at TEXT NOT NULL,
  PRIMARY KEY (blog_id, bucket)
);

-- Retention scans by event time across all brands.
CREATE INDEX IF NOT EXISTS idx_web_events_created ON web_events(created_at);
