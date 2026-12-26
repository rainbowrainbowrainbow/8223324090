-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable columns with IF NOT EXISTS. No defaults, seeds, backfill or changes to existing rows; an empty limit means no limit.
-- ROLLBACK: Revert the break-limit reader and the profession card fields, and keep the nullable columns for limits already filled in.

ALTER TABLE hr_professions
    ADD COLUMN IF NOT EXISTS break_max_count integer,
    ADD COLUMN IF NOT EXISTS break_max_total_minutes integer;

ALTER TABLE hr_time_records
    ADD COLUMN IF NOT EXISTS break_rules jsonb;
