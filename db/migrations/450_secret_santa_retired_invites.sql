-- MIGRATION_KIND: schema
-- SAFETY: Adds an empty lookup table for retired invitations without modifying existing events or participants.
-- ROLLBACK: Keep this table and the compatible guest lookup on rollback to preserve previously issued envelopes.

CREATE TABLE IF NOT EXISTS secret_santa_retired_invites (
    token text PRIMARY KEY,
    event_id integer NOT NULL REFERENCES secret_santa_events(id) ON DELETE CASCADE
);
