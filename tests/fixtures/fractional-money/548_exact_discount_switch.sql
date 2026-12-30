-- MIGRATION_KIND: schema
-- SAFETY: DRAFT, kept out of db/migrations until the owner approves it. Additive and idempotent. The switch is off for every
--   business, so prices are calculated exactly as before. The application treats a missing column as "off".
-- ROLLBACK: Turn the switch off: new discounts return to whole hryvnias, bookings already priced to the kopeck keep their price.
ALTER TABLE promotion_settings ADD COLUMN IF NOT EXISTS exact_discounts boolean NOT NULL DEFAULT false;
