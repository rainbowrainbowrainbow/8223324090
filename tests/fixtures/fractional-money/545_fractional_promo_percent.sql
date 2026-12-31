-- MIGRATION_KIND: schema
-- SAFETY: DRAFT, kept out of db/migrations until the owner approves it. One transaction, 3 s lock timeout. Refuses legacy
--   percents outside 0-100 or with more than two decimals instead of rounding them. No row values change.
-- ROLLBACK: Automatic before COMMIT. After COMMIT keep numeric: older code reads whole percents from it. Never cast back to integer.
-- OPERATOR_APPROVAL: required
DO $promo$
DECLARE
    saved_view text;
    kind regtype;
    modifier integer;
BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    LOCK TABLE discount_codes IN ACCESS EXCLUSIVE MODE;
    SELECT atttypid, atttypmod INTO STRICT kind, modifier FROM pg_attribute
     WHERE attrelid = 'discount_codes'::regclass AND attname = 'value' AND NOT attisdropped;
    IF EXISTS (SELECT 1 FROM discount_codes WHERE
        (CASE type WHEN 'percent' THEN value BETWEEN 0 AND 100 AND scale(value::numeric) <= 2
                   WHEN 'fixed' THEN value BETWEEN 1 AND 10000000 AND value = trunc(value::numeric)
                   ELSE false END) IS NOT TRUE) THEN
        RAISE EXCEPTION 'Review legacy discount values before proceeding';
    END IF;
    IF kind = 'integer'::regtype THEN
        saved_view := pg_get_viewdef('promotion_rules'::regclass);
        -- Detach only the value dependency. CREATE OR REPLACE keeps the identity and privileges of the view.
        CREATE OR REPLACE VIEW promotion_rules AS
          SELECT business_context, id::bigint AS rule_id, COALESCE(public_code,code) AS code,
                 name, type, NULL::numeric AS value, category, is_active, valid_from, valid_until,
                 min_order, max_uses, per_customer, 'code'::text AS eligibility_mode
            FROM discount_codes
          UNION ALL
          SELECT business_context, NULL::bigint, code, name, 'percent', rate_bps::numeric/100,
                 'catalog', is_active, NULL, NULL, 0, NULL, NULL, eligibility_mode
            FROM sales_discount_rules;
        -- numeric(5,2) would silently round 12.555 before the CHECK sees it, so there is no type modifier.
        ALTER TABLE discount_codes ALTER COLUMN value TYPE numeric USING value::numeric;
        EXECUTE 'CREATE OR REPLACE VIEW promotion_rules AS ' || saved_view;
    ELSIF kind <> 'numeric'::regtype OR modifier <> -1 THEN
        RAISE EXCEPTION 'Unexpected discount_codes.value type';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'discount_codes'::regclass
                   AND conname = 'discount_codes_value_scale') THEN
        ALTER TABLE discount_codes ADD CONSTRAINT discount_codes_value_scale CHECK (
            (type = 'percent' AND value BETWEEN 0 AND 100 AND scale(value) <= 2)
            OR (type = 'fixed' AND value BETWEEN 1 AND 10000000 AND value = trunc(value))
        );
    END IF;
END
$promo$;
