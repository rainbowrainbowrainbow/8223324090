-- MIGRATION_KIND: schema
-- SAFETY: Additive, repeatable DDL. Existing codes retain their IDs, usage and legacy values. No order or receipt is rewritten.
-- ROLLBACK: Revert consumers first. Keep the ledger for reconciliation. Disable promotion triggers only after outstanding holds settle.
-- DATA_SCOPE: Existing unscoped discount codes and proposals belong to the original Event Genix business.
ALTER TABLE discount_codes
  ADD COLUMN IF NOT EXISTS business_context TEXT NOT NULL DEFAULT 'event_genix',
  ADD COLUMN IF NOT EXISTS public_code TEXT,
  ADD COLUMN IF NOT EXISTS per_customer INTEGER CHECK(per_customer > 0),
  ADD COLUMN IF NOT EXISTS changed_by TEXT;
ALTER TABLE discount_proposals ADD COLUMN IF NOT EXISTS business_context TEXT NOT NULL DEFAULT 'event_genix';

CREATE TABLE IF NOT EXISTS promotion_settings (
  business_context TEXT PRIMARY KEY,
  cap_percent INTEGER NOT NULL DEFAULT 20 CHECK(cap_percent BETWEEN 1 AND 99),
  changed_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS promotion_history (
  id BIGSERIAL PRIMARY KEY, business_context TEXT NOT NULL, rule_id INTEGER,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(), actor TEXT NOT NULL,
  previous JSONB, current_value JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS promotion_uses (
  id BIGSERIAL PRIMARY KEY, business_context TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('booking','order')), reference TEXT NOT NULL,
  rule_id INTEGER REFERENCES discount_codes(id), customer_id INTEGER,
  state TEXT NOT NULL CHECK(state IN ('reserved','paid','cancelled','refunded')),
  source_name TEXT NOT NULL, original_minor BIGINT NOT NULL CHECK(original_minor > 0),
  discount_minor BIGINT NOT NULL CHECK(discount_minor > 0 AND discount_minor < original_minor),
  returned_minor BIGINT NOT NULL DEFAULT 0, offer JSONB NOT NULL,
  expires_at TIMESTAMPTZ, changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS promotion_uses_active_idx ON promotion_uses(business_context,kind,reference)
  WHERE state IN ('reserved','paid');
CREATE INDEX IF NOT EXISTS promotion_uses_limit_idx ON promotion_uses(rule_id, state, customer_id);
CREATE INDEX IF NOT EXISTS promotion_history_rule_idx ON promotion_history(business_context, rule_id, changed_at);

-- The old catalog and code ids are foreign keys / receipt evidence. Keep them
-- intact and expose one pricing directory with distinct eligibility modes.
CREATE OR REPLACE VIEW promotion_rules AS
  SELECT business_context, id::bigint AS rule_id, COALESCE(public_code,code) AS code,
         name, type, value::numeric AS value, category, is_active, valid_from, valid_until,
         min_order, max_uses, per_customer, 'code'::text AS eligibility_mode
    FROM discount_codes
  UNION ALL
  SELECT business_context, NULL::bigint, code, name, 'percent', rate_bps::numeric/100,
         'catalog', is_active, NULL, NULL, 0, NULL, NULL, eligibility_mode
    FROM sales_discount_rules;

CREATE OR REPLACE FUNCTION promotion_log_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO promotion_history(business_context, rule_id, actor, previous, current_value)
    VALUES (NEW.business_context, (to_jsonb(NEW)->>'id')::integer,
            COALESCE(NEW.changed_by,'system'), to_jsonb(OLD), to_jsonb(NEW));
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER promotion_rule_history AFTER INSERT OR UPDATE ON discount_codes
FOR EACH ROW EXECUTE FUNCTION promotion_log_change();
CREATE OR REPLACE TRIGGER promotion_cap_history AFTER INSERT OR UPDATE ON promotion_settings
FOR EACH ROW EXECUTE FUNCTION promotion_log_change();

-- A payment changes the same claim in the same transaction, irrespective of
-- whether a cashier, terminal, reconciliation or finance worker owns the write.
CREATE OR REPLACE FUNCTION promotion_settle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  money_back BIGINT;
  receipt_back BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'bookings' THEN
    IF NEW.payment_status = 'paid' THEN
      UPDATE promotion_uses SET state='paid', changed_at=now()
       WHERE kind='booking' AND reference=NEW.id AND business_context=NEW.business_context AND state='reserved';
    ELSIF OLD.payment_status IN ('paid','partial') AND NEW.payment_status='pending'
          AND NEW.paid_amount=0 THEN
      -- A full reversal unlocks edits. Keep the slot while the discounted
      -- booking is active, even if the reversal followed a partial refund.
      UPDATE promotion_uses
         SET state=CASE WHEN NEW.status IN ('cancelled','preliminary')
                        THEN 'cancelled' ELSE 'reserved' END, changed_at=now()
       WHERE kind='booking' AND reference=NEW.id AND business_context=NEW.business_context
         AND state IN ('paid','reserved');
    ELSIF NEW.status IN ('cancelled','preliminary') THEN
      UPDATE promotion_uses SET state='cancelled', changed_at=now()
       WHERE kind='booking' AND reference=NEW.id AND business_context=NEW.business_context AND state='reserved';
    END IF;
  ELSIF TG_TABLE_NAME = 'payment_orders' THEN
    IF NEW.payment_status='confirmed' AND OLD.payment_status='unpaid' THEN
      -- Share the claim lock with the last-slot check at the expiry boundary.
      PERFORM id FROM discount_codes WHERE id=(SELECT rule_id FROM promotion_uses
        WHERE kind='order' AND reference=NEW.id::text AND state='reserved') FOR UPDATE;
      UPDATE promotion_uses SET state='paid', expires_at=NULL, changed_at=now()
       WHERE kind='order' AND reference=NEW.id::text AND state='reserved' AND expires_at > clock_timestamp();
      IF NOT FOUND THEN RAISE EXCEPTION 'promo_hold_expired'; END IF;
    ELSIF NEW.status='cancelled' THEN
      UPDATE promotion_uses SET state='cancelled', changed_at=now()
       WHERE kind='order' AND reference=NEW.id::text AND state='reserved';
    END IF;
  ELSE
    PERFORM id FROM promotion_uses WHERE kind='order' AND reference=NEW.payment_order_id::text AND state='paid' FOR UPDATE;
    IF NOT FOUND THEN RETURN NEW; END IF;
    SELECT COALESCE(sum(amount_minor),0),
           COALESCE(sum(amount_minor) FILTER (WHERE fiscal_refund_status='returned'),0)
      INTO money_back,receipt_back FROM payment_refunds
      WHERE payment_order_id=NEW.payment_order_id AND money_refund_status='refunded';
    UPDATE promotion_uses SET returned_minor=money_back, changed_at=now(),
        state=CASE WHEN receipt_back>=original_minor-discount_minor THEN 'refunded' ELSE 'paid' END
      WHERE kind='order' AND reference=NEW.payment_order_id::text AND state='paid';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER promotion_booking_state AFTER UPDATE OF payment_status,status ON bookings
FOR EACH ROW WHEN (OLD.discount_code_id IS NOT NULL OR OLD.extra_data->'promotion' IS NOT NULL)
EXECUTE FUNCTION promotion_settle();
CREATE OR REPLACE TRIGGER promotion_sale_state AFTER UPDATE OF payment_status,status ON payment_orders
FOR EACH ROW WHEN (NEW.source_snapshot->'promotion' IS NOT NULL)
EXECUTE FUNCTION promotion_settle();
CREATE OR REPLACE TRIGGER promotion_refund_state AFTER INSERT OR UPDATE OF money_refund_status,fiscal_refund_status ON payment_refunds
FOR EACH ROW WHEN (NEW.money_refund_status='refunded') EXECUTE FUNCTION promotion_settle();
