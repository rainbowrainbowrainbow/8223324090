-- MIGRATION_KIND: schema
-- SAFETY: Creates a separate store for short-lived Windows login records and offline permits.
-- ROLLBACK: Disable shared Windows login state and allow existing records to expire.
CREATE TABLE IF NOT EXISTS location_console_login_state (
    scope text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('request', 'code', 'session', 'permit')),
    key_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    encrypted_record bytea NOT NULL,
    PRIMARY KEY (scope, kind, key_hash)
);
CREATE INDEX IF NOT EXISTS location_console_login_state_expiry_idx
    ON location_console_login_state(scope, kind, expires_at);
