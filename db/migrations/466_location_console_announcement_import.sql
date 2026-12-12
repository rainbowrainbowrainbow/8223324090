-- MIGRATION_KIND: schema
-- SAFETY: Creates two empty tables for importing a location PC's own announcement slots into the CRM library; reads and changes no existing rows. Only a library manager starts an import, and the PCs see the new poll field only while one is active, so behaviour is unchanged until someone uses it. Idempotent (IF NOT EXISTS).
-- ROLLBACK: Stop offering the import in the CRM; old PCs ignore the poll field. Retain the tables (finished imports keep their per-slot result) for audit; pending file rows are removed by the service when an import finishes, fails or expires.
CREATE TABLE IF NOT EXISTS location_console_announcement_imports (
    id uuid PRIMARY KEY,
    scope_id text NOT NULL REFERENCES location_console_audio_routes(scope_id) ON DELETE CASCADE,
    device_id text NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_-]{1,100}$'),
    request_id text NOT NULL CHECK (request_id ~ '^[A-Za-z0-9_-]{1,100}$'),
    actor_user_id integer REFERENCES users(id) ON DELETE SET NULL,
    actor_name text CHECK (actor_name IS NULL OR length(actor_name) BETWEEN 1 AND 100),
    state text NOT NULL CHECK (state IN ('requested', 'uploading', 'completed', 'failed', 'expired')),
    failure_reason text CHECK (failure_reason IS NULL OR failure_reason ~ '^[a-z_]{1,40}$'),
    result_slots jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(result_slots) = 'array'),
    revision text CHECK (revision IS NULL OR revision ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    finished_at timestamptz
);

-- One active import per location; a repeated web request reuses its import.
CREATE UNIQUE INDEX IF NOT EXISTS location_console_announcement_imports_active
    ON location_console_announcement_imports (scope_id) WHERE state IN ('requested', 'uploading');
CREATE UNIQUE INDEX IF NOT EXISTS location_console_announcement_imports_request
    ON location_console_announcement_imports (scope_id, request_id);
CREATE INDEX IF NOT EXISTS location_console_announcement_imports_recent
    ON location_console_announcement_imports (scope_id, created_at DESC);

-- Files a PC uploaded for an active import; they become sounds only when the import completes.
CREATE TABLE IF NOT EXISTS location_console_announcement_import_files (
    import_id uuid NOT NULL REFERENCES location_console_announcement_imports(id) ON DELETE CASCADE,
    slot_number smallint NOT NULL CHECK (slot_number BETWEEN 1 AND 99),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 64 AND display_name = btrim(display_name)),
    content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
    file_size integer NOT NULL CHECK (file_size BETWEEN 1 AND 10485760),
    content_type text NOT NULL CHECK (content_type IN ('audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/aac')),
    file_ext text NOT NULL CHECK (file_ext IN ('mp3', 'wav', 'm4a', 'aac')),
    data bytea NOT NULL,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (import_id, slot_number)
);
