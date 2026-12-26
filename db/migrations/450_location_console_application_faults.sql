-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable, allowlisted application fault metadata to the existing diagnostic journal.
-- ROLLBACK: Disable application-fault upload and leave the optional fields for the retention period.
ALTER TABLE location_console_diagnostic_events
    ADD COLUMN IF NOT EXISTS fault_source text,
    ADD COLUMN IF NOT EXISTS fault_code integer,
    ADD COLUMN IF NOT EXISTS build_id text;
