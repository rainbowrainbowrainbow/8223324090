-- MIGRATION_KIND: schema
-- SAFETY: Adds an empty location-scoped staging Telegram binding table.
-- ROLLBACK: Disable the Telegram binding reader and preserve the stored binding.
CREATE TABLE IF NOT EXISTS location_console_telegram_binding (
    scope_id text PRIMARY KEY REFERENCES location_console_audio_routes(scope_id) ON DELETE CASCADE,
    enabled boolean NOT NULL,
    sender_id text NOT NULL,
    chat_id text NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    updated_by integer REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
