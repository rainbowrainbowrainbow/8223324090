'use strict';

const PINATA_CATALOG_ID = 'pinyata';
const CLIENT_SERVICE_PAGE = 'Допомога з вашою піньятою';
const FILLER_PAGE = 'Наповнення до піньят';
const DEFAULT_PRICES = { pinata_client_service: 400, pinata_filler_m: 400, pinata_filler_l: 600 };

/**
 * Prices of the two pinata services from the price centre on an event day (today in Kyiv by default).
 * `null` means a rule exists but has no price for that day, a missing key means there is no rule.
 */
async function loadPinataServiceRules(queryable, priceDate = null) {
    // previous_value is the price in force until effective_from. It is read through to_jsonb,
    // so a database without that column simply gives NULL.
    const { rows } = await queryable.query(
        `SELECT code,
                CASE WHEN effective_from > COALESCE($2::date, (NOW() AT TIME ZONE 'Europe/Kyiv')::date)
                     THEN (to_jsonb(price_rules) ->> 'previous_value')::numeric
                     ELSE value END AS price
           FROM price_rules
          WHERE code = ANY($1::text[])`,
        [Object.keys(DEFAULT_PRICES), priceDate]
    );
    return Object.fromEntries(rows
        .filter(row => Object.hasOwn(DEFAULT_PRICES, row.code))
        .map(row => [row.code, row.price === null ? null : Number(row.price)]));
}

// The catalog page held both prices before they moved to the price centre.
async function loadPinataPagePrices(queryable) {
    const { rows } = await queryable.query(
        `SELECT title, price, price_label FROM catalog_pages
         WHERE catalog_id = 'pinyata' AND is_active = true
           AND title IN ('${CLIENT_SERVICE_PAGE}', '${FILLER_PAGE}')`
    );
    const servicePage = rows.find(page => page.title === CLIENT_SERVICE_PAGE);
    const fillerPage = rows.find(page => page.title === FILLER_PAGE);
    // The page stores both sizes in one price label.
    const sizes = String(fillerPage?.price_label || '').match(/^M\s+(\d[\d\s]*)\s*₴\s*·\s*L\s+(\d[\d\s]*)\s*₴$/u);
    const amount = value => Number(String(value ?? '').replace(/\s/g, '')) || null;
    return {
        pinata_client_service: amount(servicePage?.price),
        pinata_filler_m: amount(sizes?.[1]),
        pinata_filler_l: amount(sizes?.[2])
    };
}

async function loadPinataServicePages(queryable, { priceDate = null } = {}) {
    const rules = await loadPinataServiceRules(queryable, priceDate);
    const codes = Object.keys(DEFAULT_PRICES);
    const pages = codes.every(code => rules[code] != null) ? {} : await loadPinataPagePrices(queryable);
    const price = code => rules[code] ?? pages[code] ?? DEFAULT_PRICES[code];
    return {
        clientServicePrice: price('pinata_client_service'),
        fillerPrices: { '1M': price('pinata_filler_m'), '1L': price('pinata_filler_l') }
    };
}

/** The old catalog pages show the price centre amount, so there is one price everywhere. */
async function withPinataServicePrices(queryable, pages) {
    if (!pages.some(page => isPinataServicePage(page))) return pages;
    const rules = await loadPinataServiceRules(queryable);
    const label = price => `${Number(price).toLocaleString('uk-UA')} ₴`;
    return pages.map(page => {
        if (page.title === CLIENT_SERVICE_PAGE && 'pinata_client_service' in rules) {
            const price = rules.pinata_client_service;
            if (price === null) return { ...page, price_in_center: true };
            // Keep the words around the number: "від 400 ₴", "400 ₴ за свято".
            const priceLabel = page.price_label
                ? String(page.price_label).replace(/\d(?:[\d\s]*\d)?/u, Number(price).toLocaleString('uk-UA'))
                : page.price_label;
            return { ...page, price, price_label: priceLabel, price_in_center: true };
        }
        if (page.title === FILLER_PAGE && 'pinata_filler_m' in rules && 'pinata_filler_l' in rules) {
            if (rules.pinata_filler_m === null || rules.pinata_filler_l === null) return { ...page, price_in_center: true };
            return {
                ...page,
                price_label: `M ${label(rules.pinata_filler_m)} · L ${label(rules.pinata_filler_l)}`,
                price_in_center: true
            };
        }
        return page;
    });
}

function isPinataServicePage(page) {
    return page?.catalog_id === PINATA_CATALOG_ID && [CLIENT_SERVICE_PAGE, FILLER_PAGE].includes(page.title);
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

module.exports = {
    PINATA_CATALOG_ID,
    loadPinataServicePages,
    withPinataServicePrices,
    findBookingPinataArtwork
};
