-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds two nullable columns to chat_mentions and one partial index. The columns are added without a default, which is a metadata-only change, so existing mentions keep NULL and never enter the ladder; only then do they get a default for new rows. Nothing is rewritten or removed. ladder_step counts what an unread mention has already caused (0 the first push, 1 the repeat, 2 Telegram or finished); ladder_at is when that step happened.
-- ROLLBACK: Restore the previous application; it ignores both columns and new rows keep the defaults. After no release reads them, DROP INDEX IF EXISTS idx_chat_mentions_ladder_due; ALTER TABLE chat_mentions DROP COLUMN IF EXISTS ladder_step, DROP COLUMN IF EXISTS ladder_at.

ALTER TABLE chat_mentions
    ADD COLUMN IF NOT EXISTS ladder_step SMALLINT,
    ADD COLUMN IF NOT EXISTS ladder_at TIMESTAMPTZ;

ALTER TABLE chat_mentions
    ALTER COLUMN ladder_step SET DEFAULT 0,
    ALTER COLUMN ladder_at SET DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_chat_mentions_ladder_due
    ON chat_mentions (ladder_step, ladder_at)
    WHERE ladder_step IN (0, 1);
