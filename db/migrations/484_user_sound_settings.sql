-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates the new table user_sound_settings (one jsonb row per user, no data copied) and adds one nullable timestamp column tasks.sound_reminded_for without a default, a metadata-only change. Existing rows keep NULL, nothing is rewritten, removed or sent; the reminder tick only looks at reminders that came due in the last 15 minutes.
-- ROLLBACK: Restore the previous application; the table and column stay unused. After no release reads them, DROP TABLE IF EXISTS user_sound_settings and ALTER TABLE tasks DROP COLUMN IF EXISTS sound_reminded_for (users then fall back to the default Prism sound settings).

CREATE TABLE IF NOT EXISTS user_sound_settings (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE user_sound_settings IS
    'Per-user notification sound preferences (theme, volumes, per-sound toggles, quiet modes, per-chat modes). A missing row means the user never chose, so the app defaults (Prism) apply.';

ALTER TABLE tasks
    ADD COLUMN IF NOT EXISTS sound_reminded_for TIMESTAMP;

COMMENT ON COLUMN tasks.sound_reminded_for IS
    'The remind_at value for which the in-CRM reminder sound was already signalled; moving remind_at re-arms it.';
