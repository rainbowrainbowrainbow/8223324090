-- MIGRATION_KIND: schema
-- SAFETY: Adds an optional claim ID and a partial index. Existing jobs retain their current status.
-- ROLLBACK: Roll back the application and keep the nullable column and index to preserve claim bindings.
ALTER TABLE certificate_print_orders ADD COLUMN IF NOT EXISTS claim_request_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS certificate_print_orders_claim_request_idx
    ON certificate_print_orders (location_id, device_id, claim_request_id)
    WHERE claim_request_id IS NOT NULL;
