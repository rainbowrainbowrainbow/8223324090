-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds one nullable timestamp column chat_channel_members.pinned_at without a default, which is a metadata-only change. Existing members keep NULL (not pinned), so nothing is rewritten or removed. The column keeps each person's own pinned chats in the conversation list.
-- ROLLBACK: Restore the previous application; the column stays unused. After no release reads it, ALTER TABLE chat_channel_members DROP COLUMN IF EXISTS pinned_at.

ALTER TABLE chat_channel_members
    ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
