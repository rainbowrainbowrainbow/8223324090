-- MIGRATION_KIND: schema
-- SAFETY: Nullable columns and two defaults on the round tables only. Nobody is chosen, so no new reminder goes to anyone until the settings are saved.
-- ROLLBACK: Roll back application code first. Keep the columns so that reminder settings, shift records and explanations are not lost.

ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS senior_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS senior_after_minutes INTEGER NOT NULL DEFAULT 15;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS director_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS director_after_minutes INTEGER NOT NULL DEFAULT 30;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS copy_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE location_round_settings ADD COLUMN IF NOT EXISTS chat_channel_id INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL;

-- Who was on shift that day. Refreshed while the day lasts, then kept as the record for the journal.
ALTER TABLE location_round_tasks ADD COLUMN IF NOT EXISTS shift_user_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE location_round_tasks ADD COLUMN IF NOT EXISTS shift_without_account TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE location_round_tasks ADD COLUMN IF NOT EXISTS explanation TEXT;
ALTER TABLE location_round_tasks ADD COLUMN IF NOT EXISTS explained_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE location_round_tasks ADD COLUMN IF NOT EXISTS explained_at TIMESTAMPTZ;
