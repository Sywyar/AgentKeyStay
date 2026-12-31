-- Counting what strangers left open must not read the records of the last day each time.
CREATE INDEX records_open ON records (kind, expires_at);
DROP INDEX records_expiry;
-- Whether a handoff was saved from a paired computer. What is older than this column counts as paired.
ALTER TABLE handoffs ADD COLUMN paired INTEGER NOT NULL DEFAULT 1;
