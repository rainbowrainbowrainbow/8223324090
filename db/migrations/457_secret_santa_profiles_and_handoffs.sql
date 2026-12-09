-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable manual handoff times and hashed Telegram form links. Existing invitations and envelopes remain valid.
-- ROLLBACK: Retain the new columns and form keys when reverting application code.
ALTER TABLE secret_santa_participants ADD COLUMN IF NOT EXISTS handed_over_at timestamptz;
ALTER TABLE secret_santa_bot_codes ADD COLUMN IF NOT EXISTS form_hash text;
CREATE TABLE IF NOT EXISTS secret_santa_bot_forms (
    key_hash text PRIMARY KEY,
    participant_id integer NOT NULL REFERENCES secret_santa_bot_delivery(participant_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS secret_santa_bot_forms_participant ON secret_santa_bot_forms(participant_id);
