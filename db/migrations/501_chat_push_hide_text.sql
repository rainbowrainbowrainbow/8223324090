-- MIGRATION_KIND: schema
-- SAFETY: Adds one boolean column with a constant default and IF NOT EXISTS, a metadata-only change in PostgreSQL 11+. No backfill or change to existing choices. FALSE means a phone notification may show the message text or the task title, which is the owner's default of 2026-12-26.
-- ROLLBACK: Restore the previous application; it ignores the column. After no release reads it, ALTER TABLE chat_user_preferences DROP COLUMN IF EXISTS push_hide_text.

ALTER TABLE chat_user_preferences
    ADD COLUMN IF NOT EXISTS push_hide_text BOOLEAN NOT NULL DEFAULT FALSE;
