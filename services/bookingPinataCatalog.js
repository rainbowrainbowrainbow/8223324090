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

async function findBookingPinataArtwork(query, booking) {
    if (booking.business_context !== 'event_genix') return null;
    const number = String(booking.pinata_number || '').trim();
    if (!/^5\d{2}$/.test(number)) return null;
    const modelId = String(booking.extra_data?.pinataCatalogQuote?.modelId || '');
    const { rows } = await query.query(
        `SELECT image_url FROM catalog_items
         WHERE catalog_id = 'pinyata' AND status = 'active'
           AND extra_data->>'catalog_number' = $1 AND ($2 = '' OR id::text = $2)
         ORDER BY id LIMIT 2`, [number, modelId]
    );
    const url = rows.length === 1 ? String(rows[0].image_url || '').trim() : '';
    return /^(?:https:\/\/[^\s/]|\/(?!\/|\\))[^\s\\]*$/iu.test(url) ? url : null;
}

module.exports = { loadPinataServicePages, findBookingPinataArtwork };
