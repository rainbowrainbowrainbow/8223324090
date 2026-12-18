-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds one nullable TEXT column quick_notes.full_text without a default, a metadata-only change. No existing row is read, rewritten, moved or removed. The old application keeps writing and reading quick_notes.text and never sees the new column.
-- ROLLBACK: Restore the previous application; the column stays unused and notes show their first 200 characters again. After no release reads it, ALTER TABLE quick_notes DROP COLUMN IF EXISTS full_text (the part of long notes after 200 characters is then lost).

ALTER TABLE quick_notes
    ADD COLUMN IF NOT EXISTS full_text TEXT;

COMMENT ON COLUMN quick_notes.full_text IS
    'Complete note text when it is longer than quick_notes.text (VARCHAR(200)) can hold; text then keeps its first 200 characters. Valid only while left(full_text, 200) = text, so an edit made by older code wins.';
