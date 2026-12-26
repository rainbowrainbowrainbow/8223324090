-- MIGRATION_KIND: schema
-- SAFETY: One nullable column on the round settings and one index for finding the repair of a chat message. No channel is created or chosen.
-- ROLLBACK: Roll back application code first. Keep the column so that the chosen channel is not lost.

ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS repair_channel_id INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_chat_message_source ON tasks ((source_id::text)) WHERE source_type = 'chat_message';
