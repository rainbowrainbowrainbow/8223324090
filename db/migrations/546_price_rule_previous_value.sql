-- MIGRATION_KIND: schema
-- SAFETY: Add one nullable column without a default, so PostgreSQL does not rewrite the table and no price changes.
-- DATA_SCOPE: price_rules structure only. Existing rows keep NULL, which every reader treats as "no earlier price".
-- ROLLBACK: Roll back the code and retain the column. Before that, check for rules with a future effective_from: the old code applies them at once.

SET LOCAL lock_timeout = '5s';

-- The price in force until effective_from. Rules without a linked product have no other place for it.
ALTER TABLE price_rules ADD COLUMN IF NOT EXISTS previous_value INT;
