-- MIGRATION_KIND: schema
-- SAFETY: New management grants default to false. Existing playback and routing permissions are preserved.
-- ROLLBACK: Disable the permission-management routes. Retain grants and audit records for review.

ALTER TABLE location_console_audio_permissions
    ADD COLUMN IF NOT EXISTS can_manage boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TABLE IF NOT EXISTS location_console_audio_permission_audit (
    scope_id text NOT NULL,
    target_user_id integer NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    actor_user_id integer NOT NULL,
    can_select boolean NOT NULL,
    can_play boolean NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope_id, target_user_id, revision)
);
