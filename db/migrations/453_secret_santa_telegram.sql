-- MIGRATION_KIND: schema
-- SAFETY: Add optional per-game budgets and isolated guest Telegram delivery records.
-- ROLLBACK: Retain nullable budgets, bindings and delivery keys when rolling the application back.
ALTER TABLE secret_santa_events ADD COLUMN IF NOT EXISTS budget integer CHECK (budget BETWEEN 1 AND 1000000);
CREATE TABLE IF NOT EXISTS secret_santa_bot_codes (
    event_id integer NOT NULL REFERENCES secret_santa_events(id) ON DELETE CASCADE,
    chat_id bigint NOT NULL, code_hash text NOT NULL, expires_at timestamptz NOT NULL,
    PRIMARY KEY(event_id, chat_id), UNIQUE(event_id, code_hash)
);
CREATE TABLE IF NOT EXISTS secret_santa_bot_delivery (
    participant_id integer PRIMARY KEY REFERENCES secret_santa_participants(id) ON DELETE CASCADE,
    event_id integer NOT NULL REFERENCES secret_santa_events(id) ON DELETE CASCADE,
    chat_id bigint NOT NULL, failed_at timestamptz, retry_at timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0, sent_at timestamptz, UNIQUE(event_id, chat_id)
);

ALTER TABLE secret_santa_events ADD COLUMN IF NOT EXISTS public_owner_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS secret_santa_public_owner_idx ON secret_santa_events (public_owner_hash)
    WHERE public_owner_hash IS NOT NULL;
