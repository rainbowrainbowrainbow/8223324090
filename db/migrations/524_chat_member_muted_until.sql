-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. One nullable column without a default, so no table rewrite and no existing row changes: every chat keeps its sound or its silence.
-- ROLLBACK: Restore the previous application; it ignores the column and a silence for a time simply ends at once. The column can stay.
ALTER TABLE chat_channel_members ADD COLUMN IF NOT EXISTS muted_until timestamptz;
