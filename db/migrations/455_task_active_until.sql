-- MIGRATION_KIND: schema
-- SAFETY: Adds an optional end date. Existing tasks keep their current scheduling behavior.
-- ROLLBACK: Revert the app and retain the nullable column to preserve entered dates.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS active_until DATE;
