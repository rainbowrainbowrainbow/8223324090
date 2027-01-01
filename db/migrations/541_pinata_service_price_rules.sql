-- MIGRATION_KIND: seed
-- SAFETY: Idempotently adds three missing price rules. The amounts are copied from the pinata catalog pages that booking reads today, so no price changes. Existing rules, pages and bookings are not touched.
-- ROLLBACK: Roll back the code first: the old code reads the catalog pages, which keep their amounts. Then delete price_rules with codes 'pinata_client_service', 'pinata_filler_m', 'pinata_filler_l'.
-- DATA_SCOPE: Three Event Genix reference prices for pinata filler and the client's own pinata service.

WITH page_prices AS (
    SELECT
        (SELECT price::text
           FROM catalog_pages
          WHERE catalog_id = 'pinyata' AND is_active = true AND title = 'Допомога з вашою піньятою'
          ORDER BY page_number LIMIT 1) AS client_service,
        -- The page keeps both sizes in one label, for example "M 400 ₴ · L 600 ₴".
        (SELECT regexp_match(
                    translate(price_label, E'\u00a0\u202f\u2009\ufeff', '    '),
                    '^M\s+(\d[\d\s]*)₴\s*·\s*L\s+(\d[\d\s]*)₴$')
           FROM catalog_pages
          WHERE catalog_id = 'pinyata' AND is_active = true AND title = 'Наповнення до піньят'
          ORDER BY page_number LIMIT 1) AS fillers
), amounts AS (
    SELECT rule.code, rule.name, rule.description, rule.default_value,
           regexp_replace(COALESCE(rule.page_value, ''), '\s', '', 'g') AS digits
      FROM page_prices
     CROSS JOIN LATERAL (VALUES
        ('pinata_client_service', 'Допомога з вашою піньятою', 400, client_service,
         'Клієнт приносить свою піньяту. Ціна для форми бронювання і каталогу піньят'),
        ('pinata_filler_m', 'Наповнення до піньяти, розмір M', 400, fillers[1],
         'Додається до ціни піньяти у бронюванні. Ціна для форми бронювання і каталогу піньят'),
        ('pinata_filler_l', 'Наповнення до піньяти, розмір L', 600, fillers[2],
         'Додається до ціни піньяти у бронюванні. Ціна для форми бронювання і каталогу піньят')
     ) AS rule(code, name, default_value, page_value, description)
)
INSERT INTO price_rules (code, name, value, unit, category, description, updated_by)
SELECT code, name,
       -- Same rule as the booking code: an empty, zero or unreadable price means the default.
       CASE WHEN digits ~ '^\d{1,9}$' THEN COALESCE(NULLIF(digits::int, 0), default_value) ELSE default_value END,
       'грн', 'pinata', description, 'migration_541_pinata_service_price_rules'
  FROM amounts
ON CONFLICT (code) DO NOTHING;
