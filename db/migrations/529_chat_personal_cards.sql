-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new table and two empty columns. No existing row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the table and the columns: they hold who has read which announcement. The rules come with 530.

-- One row is one personal card of one person in the «CRM» conversation. The row comes first, the chat message
-- second (delivered_at), so a card that was not sent is sent later and never twice.
CREATE TABLE IF NOT EXISTS chat_personal_cards (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- services/chatCards/personal.js KINDS
    kind VARCHAR(32) NOT NULL,
    -- What the card is about: the announcement, the date of the shift, the deposit. Never a name, a contact or a sum.
    subject_key VARCHAR(80) NOT NULL,
    message_id INTEGER REFERENCES chat_messages(id) ON DELETE SET NULL,
    delivered_at TIMESTAMPTZ,
    acknowledged_at TIMESTAMPTZ,
    reminded_at TIMESTAMPTZ,
    reminder_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, kind, subject_key)
);
CREATE INDEX IF NOT EXISTS chat_personal_cards_subject ON chat_personal_cards (kind, subject_key);
CREATE INDEX IF NOT EXISTS chat_personal_cards_waiting ON chat_personal_cards (created_at) WHERE delivered_at IS NULL;
-- A deposit is told to one person only, whoever that is.
CREATE UNIQUE INDEX IF NOT EXISTS chat_personal_cards_one_per_deposit ON chat_personal_cards (subject_key) WHERE kind = 'deposit';

-- Asked for by the author («Опублікувати», «Надіслати кожному») and handed out to the people of that moment.
-- Both stay empty for the announcements published before this release: they are not sent on their own.
ALTER TABLE team_announcements ADD COLUMN IF NOT EXISTS personal_requested_at TIMESTAMPTZ;
ALTER TABLE team_announcements ADD COLUMN IF NOT EXISTS personal_delivered_at TIMESTAMPTZ;
