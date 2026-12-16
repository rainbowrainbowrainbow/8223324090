-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. New empty table for «Це не дубль» marks; customers are not changed or merged.
-- ROLLBACK: Revert the app and retain the table; without it every candidate pair is shown again.

CREATE TABLE IF NOT EXISTS customer_duplicate_dismissals (
    business_context VARCHAR(50) NOT NULL,
    customer_id_low INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    customer_id_high INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    dismissed_by INTEGER,
    dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (business_context, customer_id_low, customer_id_high),
    CHECK (customer_id_low < customer_id_high)
);

CREATE INDEX IF NOT EXISTS idx_customer_duplicate_dismissals_high
    ON customer_duplicate_dismissals(customer_id_high);
