-- MIGRATION_KIND: schema
-- SAFETY: Additive table only, with no existing rows read, modified, or backfilled.
-- ROLLBACK: Disable the location-console route service. Retain route state for recovery.

CREATE TABLE IF NOT EXISTS location_console_audio_routes (
    scope_id text PRIMARY KEY CHECK (length(scope_id) BETWEEN 1 AND 160),
    state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now()
);