-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent: adds two optional text columns, icon and color, to product_categories (migration 491). No row is changed: NULL means the default look from code, so every category keeps its present icon and colour. No products row, booking, price or right is read or changed.
-- ROLLBACK: Restore the previous application; it never reads the two columns. After no release reads them, ALTER TABLE product_categories DROP COLUMN IF EXISTS icon, DROP COLUMN IF EXISTS color.

ALTER TABLE product_categories
    ADD COLUMN IF NOT EXISTS icon VARCHAR(40),
    ADD COLUMN IF NOT EXISTS color VARCHAR(40);
