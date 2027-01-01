-- MIGRATION_KIND: schema
-- SAFETY: Adds one nullable column with IF NOT EXISTS. No defaults, seeds, backfill or changes to existing rows; an empty value keeps the automatic schedule group.
-- ROLLBACK: Revert the schedule-group reader and the profession card field, and keep the nullable column for choices already saved.

ALTER TABLE hr_professions
    ADD COLUMN IF NOT EXISTS schedule_group text;
