-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Existing games and participants have no group.
-- ROLLBACK: Restore previous application and retain group columns.
ALTER TABLE secret_santa_events ADD COLUMN IF NOT EXISTS group_names text[] NOT NULL DEFAULT '{}';
ALTER TABLE secret_santa_participants ADD COLUMN IF NOT EXISTS group_name text;
