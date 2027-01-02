-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables. No existing row is read or changed.
-- ROLLBACK: Restore the previous application; it ignores the tables. Keep them: they hold what people have saved from the chat.

-- A copy of a chat message kept with an event: the text, the photos, who added it and when. It lives on when the
-- message is deleted in the chat. Rules: docs/specs/booking-chat-notes.md
CREATE TABLE IF NOT EXISTS booking_chat_notes (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    -- The main booking of the event, never its linked copy.
    booking_id VARCHAR(50) NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    -- Only to recognise the same message again; the message itself may be gone.
    source_message_id INTEGER NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    added_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- A removed note is hidden from everybody and can be restored from the database.
    removed_at TIMESTAMPTZ,
    removed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_chat_notes_one_copy
    ON booking_chat_notes (booking_id, source_message_id) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS booking_chat_note_photos (
    id BIGSERIAL PRIMARY KEY,
    note_id BIGINT NOT NULL REFERENCES booking_chat_notes(id) ON DELETE CASCADE,
    position SMALLINT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp')),
    file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
    data BYTEA NOT NULL,
    UNIQUE (note_id, position)
);
