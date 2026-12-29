-- MIGRATION_KIND: schema
-- SAFETY: Only adds a boolean column with a constant false default. No chat, member or message is created.
-- ROLLBACK: Restore the previous application. Leave the unused column in place.

ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS task_outcomes_enabled boolean NOT NULL DEFAULT false;
