-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Two nullable columns on leads; existing rows keep NULL (no next step planned).
-- ROLLBACK: Restore the previous application; the unused columns can stay or be dropped later.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS next_action TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS next_action_at TIMESTAMPTZ;
