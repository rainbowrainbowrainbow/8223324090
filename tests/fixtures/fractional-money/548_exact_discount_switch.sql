-- MIGRATION_KIND: schema
-- SAFETY: DRAFT, kept out of db/migrations until the owner approves it. Additive and idempotent, refuses to run before 546. The switch is off for every
--   business, so prices are calculated exactly as before. The application treats a missing column as "off".
-- ROLLBACK: Turn the switch off: new discounts return to whole hryvnias, bookings already priced to the kopeck keep their price.
DO $switch$
BEGIN
    IF (SELECT format_type(atttypid, atttypmod) FROM pg_attribute
         WHERE attrelid = 'bookings'::regclass AND attname = 'price' AND NOT attisdropped) IS DISTINCT FROM 'numeric' THEN
        RAISE EXCEPTION 'The booking price cannot store kopecks yet';
    END IF;
    ALTER TABLE promotion_settings ADD COLUMN IF NOT EXISTS exact_discounts boolean NOT NULL DEFAULT false;
END
$switch$;
