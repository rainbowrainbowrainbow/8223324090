'use strict';

async function loadPinataServicePages(queryable) {
    const { rows } = await queryable.query(
        `SELECT title, price, price_label FROM catalog_pages
         WHERE catalog_id = 'pinyata' AND is_active = true
           AND title IN ('Допомога з вашою піньятою', 'Наповнення до піньят')`
    );
    // The catalog price pane stores both sizes in one price label.
    const servicePage = rows.find(page => page.title === 'Допомога з вашою піньятою');
    const fillerPage = rows.find(page => page.title === 'Наповнення до піньят');
    const sizes = String(fillerPage?.price_label || '').match(/^M\s+(\d[\d\s]*)\s*₴\s*·\s*L\s+(\d[\d\s]*)\s*₴$/u);
    return {
        clientServicePrice: Number(servicePage?.price) || 400,
        fillerPrices: {
            '1M': Number(sizes?.[1].replace(/\s/g, '')) || 400,
            '1L': Number(sizes?.[2].replace(/\s/g, '')) || 600
        }
    };
}

module.exports = { loadPinataServicePages };
