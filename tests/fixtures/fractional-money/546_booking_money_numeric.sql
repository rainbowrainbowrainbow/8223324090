-- MIGRATION_KIND: schema
-- SAFETY: DRAFT, kept out of db/migrations until the owner approves it. One transaction, 3 s lock timeout. Every value is
--   copied as is: 91 stays 91, 0 stays 0, NULL stays NULL. Refuses an unexpected column type, an unknown view or trigger that
--   depends on these columns and an already used rounding marker. The previous release must already read numeric strings.
-- ROLLBACK: Automatic before COMMIT. After COMMIT keep numeric and return to the previous application release, which reads it.
--   Never cast these columns back to integer once a kopeck exists.
-- OPERATOR_APPROVAL: required
DO $money$
DECLARE
    kinds text[];
    aggregate_trigger text;
    unknown_dependency text;
BEGIN
    PERFORM set_config('lock_timeout', '3s', true);
    -- The same order as a booking save: booking, its payment rows, then the customer total written by the trigger.
    LOCK TABLE bookings, finance_transactions, customers IN ACCESS EXCLUSIVE MODE;

    SELECT array_agg(DISTINCT format_type(a.atttypid, a.atttypmod)) INTO kinds
      FROM (VALUES ('bookings', 'price'), ('bookings', 'original_price'), ('bookings', 'discount_amount'),
                   ('bookings', 'paid_amount'), ('finance_transactions', 'amount'), ('customers', 'total_spent')) c(tbl, col)
      LEFT JOIN pg_attribute a ON a.attrelid = c.tbl::regclass AND a.attname = c.col AND NOT a.attisdropped;
    IF kinds = ARRAY['numeric'] THEN
        RETURN;
    ELSIF kinds IS DISTINCT FROM ARRAY['integer'] THEN
        RAISE EXCEPTION 'Unexpected money column types: %', kinds;
    END IF;
    IF EXISTS (SELECT 1 FROM bookings WHERE extra_data->'promotion'->>'roundingPolicy' = 'net-half-up-v1') THEN
        RAISE EXCEPTION 'The rounding marker is already in use';
    END IF;

    -- PostgreSQL refuses to change the type of a column named in "UPDATE OF". Recreate the known trigger word for word.
    SELECT pg_get_triggerdef(oid) INTO aggregate_trigger FROM pg_trigger
     WHERE tgrelid = 'bookings'::regclass AND tgname = 'trg_booking_customer_aggregates' AND tgenabled = 'O';
    IF aggregate_trigger IS NULL THEN
        RAISE EXCEPTION 'Customer total trigger is missing or disabled';
    END IF;
    SELECT string_agg(pg_describe_object(d.classid, d.objid, d.objsubid), '; ') INTO unknown_dependency
      FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
     WHERE d.refclassid = 'pg_class'::regclass AND d.classid IN ('pg_rewrite'::regclass, 'pg_trigger'::regclass)
       AND ((a.attrelid = 'bookings'::regclass AND a.attname IN ('price', 'original_price', 'discount_amount', 'paid_amount'))
         OR (a.attrelid = 'finance_transactions'::regclass AND a.attname = 'amount')
         OR (a.attrelid = 'customers'::regclass AND a.attname = 'total_spent'))
       AND NOT (d.classid = 'pg_trigger'::regclass AND d.objid = (SELECT oid FROM pg_trigger
            WHERE tgrelid = 'bookings'::regclass AND tgname = 'trg_booking_customer_aggregates'));
    IF unknown_dependency IS NOT NULL THEN
        RAISE EXCEPTION 'Review dependent objects first: %', unknown_dependency;
    END IF;

    DROP TRIGGER trg_booking_customer_aggregates ON bookings;
    -- One statement per table: a single rewrite, with the CHECK verified in the same pass.
    ALTER TABLE bookings
        ALTER COLUMN price TYPE numeric USING price::numeric,
        ALTER COLUMN original_price TYPE numeric USING original_price::numeric,
        ALTER COLUMN discount_amount TYPE numeric USING discount_amount::numeric,
        ALTER COLUMN paid_amount TYPE numeric USING paid_amount::numeric,
        ADD CONSTRAINT bookings_exact_money CHECK (
            CASE WHEN extra_data->'promotion'->>'roundingPolicy' = 'net-half-up-v1' THEN
                (extra_data->'promotion'->>'source' = 'code' AND discount_code_id IS NOT NULL
                 AND price IS NOT NULL AND original_price IS NOT NULL AND discount_amount IS NOT NULL
                 AND price BETWEEN 0 AND 2147483647 AND scale(price) <= 2
                 AND original_price BETWEEN 0 AND 2147483647 AND scale(original_price) <= 2
                 AND discount_amount BETWEEN 0 AND 2147483647 AND scale(discount_amount) <= 2
                 AND (paid_amount IS NULL OR (paid_amount BETWEEN 0 AND 2147483647 AND scale(paid_amount) <= 2))) IS TRUE
            ELSE
                -- A booking save writes the gross price first and applies the code later in the same transaction,
                -- so the price alone may hold kopecks here. bookings_exact_money_at_commit checks the final row.
                (price IS NULL OR (price BETWEEN -2147483648 AND 2147483647 AND scale(price) <= 2))
                AND (original_price IS NULL OR (original_price BETWEEN -2147483648 AND 2147483647 AND original_price = trunc(original_price)))
                AND (discount_amount IS NULL OR (discount_amount BETWEEN -2147483648 AND 2147483647 AND discount_amount = trunc(discount_amount)))
                AND (paid_amount IS NULL OR (paid_amount BETWEEN -2147483648 AND 2147483647 AND paid_amount = trunc(paid_amount)))
            END);
    EXECUTE aggregate_trigger;
    ALTER TABLE finance_transactions
        ALTER COLUMN amount TYPE numeric USING amount::numeric,
        ADD CONSTRAINT finance_transactions_exact_amount CHECK (
            amount BETWEEN -2147483648 AND 2147483647 AND scale(amount) <= 2);
    -- The trigger above writes SUM(price) here. An integer column would round every customer total.
    ALTER TABLE customers ALTER COLUMN total_spent TYPE numeric USING total_spent::numeric;
END
$money$;

-- Kopecks may enter the shared ledger only as income of a booking priced to the kopeck. Payroll, expenses, certificates,
-- account transfers and imports keep whole hryvnias, so their readers cannot meet a fraction.
CREATE OR REPLACE FUNCTION check_finance_exact_scope() RETURNS trigger LANGUAGE plpgsql AS $scope$
BEGIN
    IF NEW.amount <> trunc(NEW.amount) THEN
        IF NEW.amount <= 0 OR NEW.type IS NULL OR NEW.type NOT IN ('income', 'payment')
            OR COALESCE(NEW.source, 'manual') NOT IN ('manual', 'booking', 'booking_sync')
            OR NEW.certificate_id IS NOT NULL OR NEW.account_id IS NOT NULL OR NEW.staff_id IS NOT NULL
            OR NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = NEW.booking_id
                AND COALESCE(b.business_context, 'event_genix') = COALESCE(NEW.business_context, 'event_genix')
                AND b.extra_data->'promotion'->>'roundingPolicy' = 'net-half-up-v1'
                AND b.extra_data->'promotion'->>'source' = 'code') THEN
            RAISE EXCEPTION 'Kopecks are allowed only for a booking priced to the kopeck' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END
$scope$;
DROP TRIGGER IF EXISTS finance_exact_scope ON finance_transactions;
CREATE TRIGGER finance_exact_scope BEFORE INSERT OR UPDATE ON finance_transactions
    FOR EACH ROW EXECUTE FUNCTION check_finance_exact_scope();

-- Check the row that is about to be committed, never the transient gross written before the code is applied.
CREATE OR REPLACE FUNCTION check_booking_exact_money() RETURNS trigger LANGUAGE plpgsql AS $net$
BEGIN
    IF EXISTS (SELECT 1 FROM bookings b WHERE b.id = NEW.id AND b.price <> trunc(b.price)
        AND b.extra_data->'promotion'->>'roundingPolicy' IS DISTINCT FROM 'net-half-up-v1') THEN
        RAISE EXCEPTION 'A price with kopecks needs a stored rounding rule' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM bookings b WHERE b.id = NEW.id
        AND b.extra_data->'promotion'->>'roundingPolicy' = 'net-half-up-v1'
        AND (b.price + b.discount_amount <> b.original_price
            OR (b.extra_data->'promotion'->>'finalPrice')::numeric IS DISTINCT FROM b.price
            OR (b.extra_data->'promotion'->>'originalPrice')::numeric IS DISTINCT FROM b.original_price
            OR (b.extra_data->'promotion'->>'discountAmount')::numeric IS DISTINCT FROM b.discount_amount)) THEN
        RAISE EXCEPTION 'The stored offer and the booking price differ' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END
$net$;
DROP TRIGGER IF EXISTS bookings_exact_money_at_commit ON bookings;
CREATE CONSTRAINT TRIGGER bookings_exact_money_at_commit AFTER INSERT OR UPDATE ON bookings
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (NEW.price <> trunc(NEW.price) OR NEW.extra_data->'promotion'->>'roundingPolicy' = 'net-half-up-v1')
    EXECUTE FUNCTION check_booking_exact_money();
