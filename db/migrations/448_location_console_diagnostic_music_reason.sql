-- MIGRATION_KIND: schema
-- SAFETY: Adds an optional diagnostic category. Existing rows and writers remain compatible.
-- ROLLBACK: Revert the diagnostic writer and keep the nullable column for collected records.

ALTER TABLE location_console_diagnostic_events
    ADD COLUMN IF NOT EXISTS music_reason text;
