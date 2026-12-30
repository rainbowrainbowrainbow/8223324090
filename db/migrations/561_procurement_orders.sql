-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds empty columns to purchases and to their lines. No existing row is updated: every purchase that is already there keeps requires_approval = false and its old rules.
-- ROLLBACK: Restore the previous application; it does not read these columns. Keep them: they hold who allowed an order and who placed it.

-- The new application writes requires_approval = true itself. The default stays false, so that a purchase made by an older version
-- of the application (after a rollback) goes on by the rules of that version.
ALTER TABLE procurement_lists
    ADD COLUMN IF NOT EXISTS requires_approval BOOLEAN NOT NULL DEFAULT false,
    -- Why this offer, when it is late, over the budget or a second order of the same item.
    ADD COLUMN IF NOT EXISTS choice_reason VARCHAR(500),
    -- The spent approval (action_approvals, 552). A plain number: an approval belongs to another section.
    ADD COLUMN IF NOT EXISTS approval_id INTEGER,
    ADD COLUMN IF NOT EXISTS ordered_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ordered_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS external_ref VARCHAR(120);

-- estimated_price holds whole hryvnias and stays as it is. unit_price is the exact price of the chosen offer; a price typed by hand has none.
ALTER TABLE procurement_items
    ADD COLUMN IF NOT EXISTS unit_price NUMERIC(14,4),
    ADD COLUMN IF NOT EXISTS offer_id BIGINT REFERENCES supplier_offers(id) ON DELETE RESTRICT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procurement_lists_order_has_approval') THEN
        ALTER TABLE procurement_lists ADD CONSTRAINT procurement_lists_order_has_approval CHECK (ordered_at IS NULL OR approval_id IS NOT NULL);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'procurement_items_unit_price_positive') THEN
        ALTER TABLE procurement_items ADD CONSTRAINT procurement_items_unit_price_positive CHECK (unit_price IS NULL OR unit_price > 0);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_procurement_items_offer ON procurement_items (offer_id) WHERE offer_id IS NOT NULL;
