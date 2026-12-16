-- MIGRATION_KIND: schema
-- SAFETY: Creates an empty append-only log of CRM web audio pult actions; touches no existing rows.
-- ROLLBACK: Stop writing web pult actions and retain the recorded rows.
CREATE TABLE IF NOT EXISTS location_console_audio_web_actions (
    id bigserial PRIMARY KEY,
    scope_id text NOT NULL,
    actor_user_id integer NOT NULL,
    action text NOT NULL CHECK (action IN ('select', 'announce', 'pause-music', 'resume-music',
        'next-track', 'previous-track', 'volume-music', 'mute-music')),
    target_id text NOT NULL,
    request_id text NOT NULL,
    value double precision,
    result_status text NOT NULL,
    result_reason text,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (scope_id, request_id, action)
);

CREATE INDEX IF NOT EXISTS location_console_audio_web_actions_recent
    ON location_console_audio_web_actions (scope_id, occurred_at DESC);
