-- MIGRATION_KIND: schema
-- SAFETY: Two columns on the round settings, one switch on the repair reports and one index for finding the repair of a chat message. No channel or person is chosen and no report is turned on.
-- ROLLBACK: Roll back application code first. Keep the columns so that the chosen channel, observers and recipients are not lost.

ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS repair_channel_id INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS observer_user_ids INTEGER[] NOT NULL DEFAULT '{}';

-- The report also goes to the administrators who work that day.
ALTER TABLE repair_report_settings ADD COLUMN IF NOT EXISTS to_shift BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_tasks_chat_message_source ON tasks ((source_id::text)) WHERE source_type = 'chat_message';
