-- MIGRATION_KIND: schema
-- SAFETY: Two nullable columns on the round settings and one index for finding the repair of a chat message. No channel or person is chosen.
-- ROLLBACK: Roll back application code first. Keep the columns so that the chosen channel and observer are not lost.

ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS repair_channel_id INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS observer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_chat_message_source ON tasks ((source_id::text)) WHERE source_type = 'chat_message';
