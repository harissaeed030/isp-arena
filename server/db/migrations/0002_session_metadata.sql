-- Session metadata for idle-timeout enforcement and device visibility.
--
-- Reversible: both columns are nullable and nothing else depends on them.
-- Rollback: ALTER TABLE sessions DROP COLUMN last_seen_at; DROP COLUMN device_label;
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN device_label TEXT;
