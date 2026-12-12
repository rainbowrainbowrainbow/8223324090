-- MIGRATION_KIND: schema
-- SAFETY: Creates three empty tables for the CRM announcement library of a location; reads and changes no existing rows. A location without a library row keeps its PC slots, so behaviour is unchanged until someone pins a sound.
-- ROLLBACK: Stop pinning from the CRM; the PCs keep using their cached files or fall back to local slots once the library endpoints are gone. Retain the tables and the pin audit for recovery.
CREATE TABLE IF NOT EXISTS location_console_announcement_libraries (
    scope_id text PRIMARY KEY REFERENCES location_console_audio_routes(scope_id) ON DELETE CASCADE,
    revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
    item_count smallint NOT NULL DEFAULT 0 CHECK (item_count BETWEEN 0 AND 99),
    updated_by integer REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS location_console_announcement_pins (
    scope_id text NOT NULL REFERENCES location_console_audio_routes(scope_id) ON DELETE CASCADE,
    slot_number smallint NOT NULL CHECK (slot_number BETWEEN 1 AND 99),
    sound_id integer NOT NULL REFERENCES sounds(id) ON DELETE RESTRICT,
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64 AND display_name = btrim(display_name)),
    content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
    file_size integer NOT NULL CHECK (file_size BETWEEN 1 AND 10485760),
    content_type text NOT NULL CHECK (content_type IN (
        'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/x-m4a', 'audio/aac')),
    file_ext text NOT NULL CHECK (file_ext IN ('mp3', 'wav', 'm4a', 'aac')),
    duration_ms integer CHECK (duration_ms IS NULL OR duration_ms > 0),
    pinned_by integer REFERENCES users(id) ON DELETE SET NULL,
    pinned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope_id, slot_number)
);

CREATE INDEX IF NOT EXISTS location_console_announcement_pins_sound
    ON location_console_announcement_pins (sound_id);
CREATE INDEX IF NOT EXISTS location_console_announcement_pins_sha
    ON location_console_announcement_pins (scope_id, content_sha256);

CREATE TABLE IF NOT EXISTS location_console_announcement_pin_audit (
    id bigserial PRIMARY KEY,
    scope_id text NOT NULL,
    actor_user_id integer,
    slot_number smallint NOT NULL CHECK (slot_number BETWEEN 1 AND 99),
    sound_id integer,
    content_sha256 text CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[a-f0-9]{64}$'),
    action text NOT NULL CHECK (action IN ('pin', 'unpin', 'import')),
    revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
    occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS location_console_announcement_pin_audit_recent
    ON location_console_announcement_pin_audit (scope_id, occurred_at DESC);
