-- MIGRATION_KIND: schema
-- SAFETY: Adds optional links for print attempts and a unique successor index. Existing orders and certificates remain intact.
-- ROLLBACK: Roll back the application and keep the attempt links. Reprints already queued require the updated claim handlers.
ALTER TABLE certificate_print_orders
    ADD COLUMN IF NOT EXISTS reprint_of_id uuid REFERENCES certificate_print_orders(id),
    ADD COLUMN IF NOT EXISTS certificate_batch_group_id text;

CREATE UNIQUE INDEX IF NOT EXISTS certificate_print_orders_reprint_of_idx
    ON certificate_print_orders (reprint_of_id) WHERE reprint_of_id IS NOT NULL;
