-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds one nullable text column chat_channels.linked_entity_key and a partial unique index over it. Existing rows keep NULL in the new column, so the index covers no existing row and nothing is rewritten, deleted or locked for long. The old integer column linked_entity_id stays as it is; booking ids are text (bookings.id is VARCHAR), so event channels use the new key.
-- ROLLBACK: Restore the previous application; the new column stays unused. After no release reads it, DROP INDEX IF EXISTS uq_chat_channels_entity_key; ALTER TABLE chat_channels DROP COLUMN IF EXISTS linked_entity_key.

ALTER TABLE chat_channels
    ADD COLUMN IF NOT EXISTS linked_entity_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_channels_entity_key
    ON chat_channels (linked_entity_type, linked_entity_key)
    WHERE linked_entity_key IS NOT NULL AND COALESCE(is_archived, false) = false;
