-- MIGRATION_KIND: schema
-- SAFETY: Creates an empty location-scoped Telegram worker status table.
-- ROLLBACK: Stop recording worker status and retain the last observation.
CREATE TABLE IF NOT EXISTS location_console_telegram_status (
    scope_id text PRIMARY KEY REFERENCES location_console_telegram_binding(scope_id) ON DELETE CASCADE,
    binding_revision integer NOT NULL CHECK (binding_revision > 0),
    state text NOT NULL CHECK (state IN ('connecting', 'receiving', 'retrying', 'access-denied',
        'polling-conflict', 'chat-unavailable', 'webhook-active', 'offline')),
    observed_at timestamptz NOT NULL DEFAULT now()
);
