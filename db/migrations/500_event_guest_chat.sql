-- MIGRATION_KIND: schema
-- SAFETY: Additive, schema-only and idempotent. Creates two empty tables for event guest chats, a helper function and one trigger on chat_channels that fires only when is_archived changes to true and only touches the new invite table. No existing row is read for backfill, updated or deleted.
-- ROLLBACK: Revert the application; without the guest routes nobody can use an invite. The empty or unused tables, function and trigger can stay, or be dropped later once no release reads them.

-- One row is one link and at most one guest. Raw link and session tokens are never stored.
CREATE TABLE IF NOT EXISTS event_guest_invites (
    id bigserial PRIMARY KEY,
    channel_id integer NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    token_hash char(64) NOT NULL UNIQUE,
    term_days smallint NOT NULL CHECK (term_days IN (1, 7, 30)),
    created_by integer REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- The term covers both the unused link and the guest's access.
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    guest_name varchar(60),
    session_hash char(64) UNIQUE,
    confirmed_at timestamptz,
    confirmed_by integer REFERENCES users(id) ON DELETE SET NULL,
    revoked_at timestamptz,
    revoked_by integer REFERENCES users(id) ON DELETE SET NULL,
    revoke_reason text CHECK (revoke_reason IN ('manager', 'archived')),
    CHECK (expires_at > created_at),
    CHECK ((used_at IS NULL) = (session_hash IS NULL)),
    CHECK ((used_at IS NULL) = (guest_name IS NULL)),
    CHECK (confirmed_at IS NULL OR used_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_event_guest_invites_channel
    ON event_guest_invites (channel_id, id DESC);

-- Separate from chat_messages on purpose: no internal chat query can return these rows
-- and no guest query can return internal messages.
CREATE TABLE IF NOT EXISTS event_guest_messages (
    id bigserial PRIMARY KEY,
    channel_id integer NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    invite_id bigint REFERENCES event_guest_invites(id) ON DELETE CASCADE,
    sender_user_id integer REFERENCES users(id) ON DELETE SET NULL,
    sender_kind text NOT NULL CHECK (sender_kind IN ('guest', 'staff')),
    sender_name varchar(120) NOT NULL,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((sender_kind = 'guest') = (invite_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_event_guest_messages_channel
    ON event_guest_messages (channel_id, id);

-- Every archive path ends guest access for good; restoring the channel does not bring it back.
CREATE OR REPLACE FUNCTION revoke_event_guests_on_archive()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE event_guest_invites
       SET revoked_at = now(), revoke_reason = 'archived'
     WHERE channel_id = NEW.id AND revoked_at IS NULL;
    RETURN NULL;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger
                    WHERE tgname = 'trg_revoke_event_guests_on_archive' AND tgrelid = 'chat_channels'::regclass) THEN
        CREATE TRIGGER trg_revoke_event_guests_on_archive
            AFTER UPDATE OF is_archived ON chat_channels
            FOR EACH ROW
            WHEN (NEW.is_archived IS TRUE AND OLD.is_archived IS DISTINCT FROM TRUE)
            EXECUTE FUNCTION revoke_event_guests_on_archive();
    END IF;
END
$$;
