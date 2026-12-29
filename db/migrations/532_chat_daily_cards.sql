-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table. No existing row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the table: it holds the notes of handed-over shifts. The rules come with 533.

-- One row is one shared card of one day in one chat: the morning summary or the handover of the shift. The unique key
-- keeps it single after a restart, with several processes and after the switch is moved to another chat.
CREATE TABLE IF NOT EXISTS chat_daily_cards (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    -- services/chatCards/daily.js KINDS
    kind VARCHAR(32) NOT NULL,
    day DATE NOT NULL,
    channel_id INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
    -- Only numbers of records: { events: [], repairs: [], tasks: [] }. Never a name, a title or a sum.
    items JSONB NOT NULL DEFAULT '{}'::jsonb,
    message_id INTEGER REFERENCES chat_messages(id) ON DELETE SET NULL,
    delivered_at TIMESTAMPTZ,
    note TEXT,
    handed_at TIMESTAMPTZ,
    handed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    accepted_at TIMESTAMPTZ,
    accepted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (business_context, kind, day)
);
