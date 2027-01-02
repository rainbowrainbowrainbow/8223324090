-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates one new empty table with its trigger. No existing contractor, purchase or stock row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the table: it holds the prices that people have entered.

-- One row is one version of a price: what, from whom, for how much, where it was seen and when it was checked. A version is
-- never rewritten, a new price is a new row that points at the previous one, so an old order can always show its price.
CREATE TABLE IF NOT EXISTS supplier_offers (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    contractor_id INTEGER NOT NULL REFERENCES contractors(id) ON DELETE RESTRICT,
    warehouse_stock_id INTEGER REFERENCES warehouse_stock(id) ON DELETE SET NULL,
    kind VARCHAR(10) NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods', 'service')),
    title VARCHAR(255) NOT NULL,
    category VARCHAR(80) NOT NULL DEFAULT 'general',
    unit VARCHAR(30) NOT NULL,
    unit_price NUMERIC(14,4) NOT NULL CHECK (unit_price > 0),
    currency VARCHAR(3) NOT NULL DEFAULT 'UAH' CHECK (currency IN ('UAH', 'EUR', 'USD')),
    pack_size INTEGER NOT NULL DEFAULT 1 CHECK (pack_size > 0),
    min_order_quantity INTEGER NOT NULL DEFAULT 1 CHECK (min_order_quantity > 0),
    -- NULL means «not known»: such an offer has no full price. Zero means that the delivery is free.
    delivery_price NUMERIC(14,2) CHECK (delivery_price IS NULL OR delivery_price >= 0),
    commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (commission_percent BETWEEN 0 AND 100),
    extra_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (extra_amount >= 0),
    -- A tax that the price does not include yet. Zero when the price is final.
    tax_percent NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (tax_percent BETWEEN 0 AND 100),
    lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 3650),
    available_quantity INTEGER CHECK (available_quantity IS NULL OR available_quantity >= 0),
    terms_note VARCHAR(1000),
    source_kind VARCHAR(16) NOT NULL CHECK (source_kind IN ('price_list', 'website', 'call', 'chat', 'invoice', 'agent_search', 'other')),
    source_url VARCHAR(600),
    source_note VARCHAR(500),
    checked_on DATE NOT NULL,
    valid_until DATE,
    previous_offer_id BIGINT REFERENCES supplier_offers(id) ON DELETE RESTRICT,
    closed_at TIMESTAMPTZ,
    closed_reason VARCHAR(12) CHECK (closed_reason IN ('replaced', 'withdrawn')),
    -- Written by the form: a repeated press finds the row of the first one.
    request_key VARCHAR(80),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_agent_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((closed_at IS NULL) = (closed_reason IS NULL)),
    CHECK (valid_until IS NULL OR valid_until >= checked_on),
    CHECK (source_url IS NOT NULL OR source_note IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_supplier_offers_contractor ON supplier_offers (contractor_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_offers_open_stock ON supplier_offers (warehouse_stock_id) WHERE closed_at IS NULL AND warehouse_stock_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_offers_open_kind ON supplier_offers (business_context, kind, category) WHERE closed_at IS NULL;
-- Two people cannot replace the same price twice, and one press of the button is one price.
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_offers_previous ON supplier_offers (previous_offer_id) WHERE previous_offer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_offers_request ON supplier_offers (contractor_id, request_key) WHERE request_key IS NOT NULL;

-- A version stays as it was written. It can only be closed, once; a removed item or account leaves an empty reference.
CREATE OR REPLACE FUNCTION keep_supplier_offer_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    changed supplier_offers%ROWTYPE := NEW;
BEGIN
    IF OLD.closed_at IS NULL THEN
        changed.closed_at := OLD.closed_at;
        changed.closed_reason := OLD.closed_reason;
    END IF;
    IF NEW.warehouse_stock_id IS NULL THEN changed.warehouse_stock_id := OLD.warehouse_stock_id; END IF;
    IF NEW.created_by_user_id IS NULL THEN changed.created_by_user_id := OLD.created_by_user_id; END IF;
    IF changed IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'supplier_offers: a price version is not rewritten, add a new one' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
END;
$$;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'supplier_offers'::regclass AND tgname = 'supplier_offers_keep_version') THEN
        CREATE TRIGGER supplier_offers_keep_version BEFORE UPDATE ON supplier_offers
            FOR EACH ROW EXECUTE FUNCTION keep_supplier_offer_version();
    END IF;
END;
$$;
