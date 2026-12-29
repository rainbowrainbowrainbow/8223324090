-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates four new tables. No existing row is read, updated or deleted.
-- ROLLBACK: Restore the previous application. Keep the tables: they hold who has seen which change. The rules come with 525.

CREATE TABLE IF NOT EXISTS chat_event_cards (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    booking_id VARCHAR(50) NOT NULL,
    kind VARCHAR(32) NOT NULL CHECK (kind IN ('booking_change', 'kitchen_ready')),
    -- Empty for a change; the serving time «HH:MM» for a kitchen card.
    serving_time VARCHAR(5) NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    -- { "<field>": { "before": "...", "after": "..." } }, never contacts. The server cuts it per viewer.
    changes JSONB NOT NULL DEFAULT '{}'::jsonb,
    event_keys TEXT[] NOT NULL DEFAULT '{}',
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    due_at TIMESTAMPTZ,
    synced_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,
    close_reason VARCHAR(32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_event_cards_one_open
    ON chat_event_cards (booking_id, kind, serving_time) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_event_cards_booking ON chat_event_cards (booking_id);

CREATE TABLE IF NOT EXISTS chat_event_card_messages (
    message_id INTEGER PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
    card_id BIGINT NOT NULL REFERENCES chat_event_cards(id) ON DELETE CASCADE,
    channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    -- A limited message exists only for the people of its card with in_general = true.
    limited BOOLEAN NOT NULL,
    UNIQUE (card_id, channel_id)
);

CREATE TABLE IF NOT EXISTS chat_event_card_people (
    card_id BIGINT NOT NULL REFERENCES chat_event_cards(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    in_general BOOLEAN NOT NULL DEFAULT false,
    required BOOLEAN NOT NULL DEFAULT false,
    seen_at TIMESTAMPTZ,
    task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    PRIMARY KEY (card_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_event_card_people_user ON chat_event_card_people (user_id, card_id);

-- What one save of a booking changed, until its event is applied to a card. Events are readable for every login,
-- so they carry only the id of a row here. Never sent to a client.
CREATE TABLE IF NOT EXISTS chat_event_changes (
    id BIGSERIAL PRIMARY KEY,
    booking_id VARCHAR(50) NOT NULL,
    before JSONB NOT NULL,
    after JSONB NOT NULL,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
