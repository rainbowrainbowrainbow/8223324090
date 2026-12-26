-- MIGRATION_KIND: schema
-- SAFETY: Adds one nullable column with IF NOT EXISTS and no default, a metadata-only change. No backfill. NULL means the HR reminders are visible, as before.
-- ROLLBACK: Restore the previous application; it ignores the column. After no release reads it, ALTER TABLE task_user_preferences DROP COLUMN IF EXISTS hr_reminders_hidden_until.

ALTER TABLE task_user_preferences
    ADD COLUMN IF NOT EXISTS hr_reminders_hidden_until TIMESTAMPTZ;
