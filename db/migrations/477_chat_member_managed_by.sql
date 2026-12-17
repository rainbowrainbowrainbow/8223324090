-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds one nullable text column chat_channel_members.managed_by without a default, which is a metadata-only change. Existing members keep NULL, so nothing is rewritten or removed. The event chat sync marks only the members it adds itself with 'event_staff' and removes only those, never people who joined by hand.
-- ROLLBACK: Restore the previous application; the column stays unused. After no release reads it, ALTER TABLE chat_channel_members DROP COLUMN IF EXISTS managed_by.

ALTER TABLE chat_channel_members
    ADD COLUMN IF NOT EXISTS managed_by TEXT;
