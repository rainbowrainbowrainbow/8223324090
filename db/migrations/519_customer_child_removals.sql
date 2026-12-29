-- MIGRATION_KIND: schema
-- SAFETY: Additive empty table. No existing customer, child or lead rows are read or changed.
-- ROLLBACK: Revert the code that uses the table first, then DROP TABLE IF EXISTS customer_child_removals. Children removed on a card would come back with the next save of their lead.

-- A child removed on the customer card while its lead still lists it.
-- lead_id has no foreign key on purpose: checking it would lock the lead while the
-- customer is locked, the opposite order to a lead save, and could deadlock.
CREATE TABLE IF NOT EXISTS customer_child_removals (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL,
    customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    lead_id INTEGER NOT NULL,
    source_child JSONB NOT NULL,
    card_child JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_child_removals_lead
    ON customer_child_removals (business_context, customer_id, lead_id);
