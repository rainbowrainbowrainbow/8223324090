-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables and one partial index. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application; it ignores the tables. Keep them: they hold the answers of the team and which chats must not be hidden again.

-- An event chat goes to the archive by itself at most once (services/eventChatArchive.js).
CREATE TABLE IF NOT EXISTS chat_event_archive_marks (
    channel_id INTEGER PRIMARY KEY REFERENCES chat_channels(id) ON DELETE CASCADE,
    -- When the rule archived it. Set once: a chat with this mark is never archived by the rule again.
    archived_at TIMESTAMPTZ,
    -- When a person returned it from the archive. After the end of its event this also keeps it out of the rule.
    restored_at TIMESTAMPTZ
);

-- What the team answered after an event (services/chatCards/eventFeedback.js). One answer per person and event.
CREATE TABLE IF NOT EXISTS event_shift_feedback (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    booking_id VARCHAR(50) NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    outcome VARCHAR(16) NOT NULL CHECK (outcome IN ('good', 'problem')),
    comment VARCHAR(500) NOT NULL DEFAULT '',
    answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (booking_id, user_id)
);
CREATE INDEX IF NOT EXISTS event_shift_feedback_updated ON event_shift_feedback (business_context, updated_at);

-- One question per event, also when two jobs run together.
CREATE UNIQUE INDEX IF NOT EXISTS chat_record_cards_one_feedback ON chat_record_cards (record_id) WHERE kind = 'event_feedback';
