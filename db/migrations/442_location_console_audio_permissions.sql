-- MIGRATION_KIND: schema
-- SAFETY: Adds location-scoped permissions; starts empty and grants no access to existing accounts.
-- ROLLBACK: Disable the location-console permission consumer. Retain explicit grants for review.

CREATE TABLE IF NOT EXISTS location_console_audio_permissions (
    scope_id text NOT NULL REFERENCES location_console_audio_routes(scope_id) ON DELETE CASCADE,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    can_select boolean NOT NULL DEFAULT false,
    can_play boolean NOT NULL DEFAULT false,
    PRIMARY KEY (scope_id, user_id)
);

CREATE INDEX IF NOT EXISTS location_console_audio_permissions_user_idx
    ON location_console_audio_permissions (user_id);
