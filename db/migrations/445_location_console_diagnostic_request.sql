-- MIGRATION_KIND: schema
-- SAFETY: Adds an optional request ID and an index. Existing diagnostic rows keep their values.
-- ROLLBACK: Revert the diagnostic writer and retain the nullable column for records already collected.

ALTER TABLE location_console_diagnostic_events
    ADD COLUMN IF NOT EXISTS request_id text;

CREATE INDEX IF NOT EXISTS location_console_diagnostic_request_idx
    ON location_console_diagnostic_events (scope_id, request_id, occurred_at)
    WHERE request_id IS NOT NULL;
