-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Adds one empty column to the product catalogue. No existing value is changed.
-- ROLLBACK: Restore the previous application. It does not read the column; keep the column so the chosen portions are not lost.

-- The smallest part of a dish that may be ordered: 1 whole, 0.5 half, 0.25 quarter, 0.1 by weight or volume.
-- Empty means that nobody has chosen yet: whole portions, or 0.1 when the dish is priced by weight or volume.
ALTER TABLE products ADD COLUMN IF NOT EXISTS portion_step NUMERIC(4,2);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_portion_step_check' AND conrelid = 'products'::regclass) THEN
        ALTER TABLE products ADD CONSTRAINT products_portion_step_check CHECK (portion_step IN (1, 0.5, 0.25, 0.1));
    END IF;
END $$;
