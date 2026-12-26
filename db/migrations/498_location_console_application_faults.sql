-- MIGRATION_KIND: schema
-- SAFETY: Adds three nullable columns to the diagnostic journal with IF NOT EXISTS. No defaults, backfill or changes to existing rows.
-- ROLLBACK: Revert the application-fault writer and lookup, and keep the nullable columns for collected records.

ALTER TABLE location_console_diagnostic_events
    ADD COLUMN IF NOT EXISTS fault_source text,
    ADD COLUMN IF NOT EXISTS fault_code integer,
    ADD COLUMN IF NOT EXISTS build_id text;
