-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds nullable archived_at/archived_by columns to customers and leads plus two partial indexes for the archive view; existing rows keep NULL (active) and no row is read or changed. Archive (X-11) replaces hard delete in the application layer.
-- ROLLBACK: Restore the previous application; archived rows then show up again as active. The unused columns and indexes can stay or be dropped later once no release reads them.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS archived_by INTEGER;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS archived_by INTEGER;
CREATE INDEX IF NOT EXISTS idx_customers_archived ON customers (business_context, archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_archived ON leads (business_context, archived_at DESC) WHERE archived_at IS NOT NULL;
