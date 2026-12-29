-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application; it ignores the tables. Keep them: they hold who may see a limited message.

-- The record behind a card in the chat. The message itself holds only the kind; what is on the card is read
-- from the record for every viewer (services/chatCards/records.js).
CREATE TABLE IF NOT EXISTS chat_record_cards (
    message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
    -- booking, customer, product or cleaning (record_id is the task then).
    kind VARCHAR(32) NOT NULL,
    record_id VARCHAR(64) NOT NULL,
    -- A limited message exists only for the people of chat_record_card_people.
    limited BOOLEAN NOT NULL DEFAULT false,
    -- Cleaning only: the state open pages were last told about.
    state VARCHAR(16),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS chat_record_cards_record ON chat_record_cards (kind, record_id);
CREATE UNIQUE INDEX IF NOT EXISTS chat_record_cards_one_cleaning ON chat_record_cards (record_id) WHERE kind = 'cleaning';

CREATE TABLE IF NOT EXISTS chat_record_card_people (
    message_id INTEGER NOT NULL REFERENCES chat_record_cards(message_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, user_id)
);
