-- MIGRATION_KIND: mixed
-- SAFETY: Additive and idempotent: creates one new table product_categories and seeds the seven program categories that already exist in code, with the same keys. ON CONFLICT DO NOTHING keeps later renames, order and switched-off flags when the file runs again. No products row, booking, price or right is read or changed.
-- ROLLBACK: Restore the previous application; it never reads the table and uses the category list in code. After no release reads it, DROP TABLE IF EXISTS product_categories.

CREATE TABLE IF NOT EXISTS product_categories (
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    key VARCHAR(50) NOT NULL,
    name VARCHAR(80) NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by VARCHAR(100),
    PRIMARY KEY (business_context, key),
    CONSTRAINT product_categories_name_present CHECK (LENGTH(TRIM(name)) > 0)
);

INSERT INTO product_categories (business_context, key, name, sort_order, updated_by)
VALUES
    ('event_genix', 'quest', 'Квести', 10, 'migration_491'),
    ('event_genix', 'animation', 'Анімація', 20, 'migration_491'),
    ('event_genix', 'show', 'Шоу', 30, 'migration_491'),
    ('event_genix', 'photo', 'Фото', 40, 'migration_491'),
    ('event_genix', 'masterclass', 'Майстер-класи', 50, 'migration_491'),
    ('event_genix', 'pinata', 'Піньяти', 60, 'migration_491'),
    ('event_genix', 'custom', 'Інше', 70, 'migration_491')
ON CONFLICT (business_context, key) DO NOTHING;
