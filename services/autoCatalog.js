'use strict';

// Auto catalogs are assembled from live CRM data on every request. No price is
// ever copied into a catalog, so a changed price reaches the next view or print.
const { buildProductPriceJoin, mapProductPriceFields } = require('./productPricing');
const { listProductCategories } = require('./productCategories');
const { loadPinataServicePages } = require('./bookingPinataCatalog');

const BUSINESS_CONTEXT = 'event_genix';
const PUBLIC_AVAILABILITY = ['active', 'seasonal'];
const SAFE_IMAGE_URL = /^(?:https:\/\/[^\s/]|\/(?!\/|\\))[^\s\\]*$/iu;
const OTHER_GROUP = 'Інше';
const COMPANY_KEY = `catalog_company:${BUSINESS_CONTEXT}`;
const COMPANY_LIMITS = Object.freeze({ name: 60, address: 90, phone: 40 });
const DEFAULT_COMPANY = Object.freeze({
    name: 'Парк Закревського', address: 'вул. Закревського 61/2, Київ', phone: '0800 75 35 53'
});

const AUTO_CATALOGS = Object.freeze({
    programs: { title: 'Розважальні програми', subtitle: 'Усі програми для вашого свята', load: loadPrograms },
    pinata: { title: 'Піньяти', subtitle: 'Оберіть героя свого свята', load: loadPinatas },
    costumes: { title: 'Костюми', subtitle: 'Герої, які прийдуть на свято', load: loadCostumes },
    cakes: { title: 'Торти', subtitle: 'Солодкий фінал свята', load: db => loadKitchen(db, 'cake') },
    menu: { title: 'Меню', subtitle: 'Страви та напої для вашого свята', load: db => loadKitchen(db, 'menu') }
});

function text(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

// Old descriptions carry prices as plain words («Гарячі напої. 50 грн.»). They do not follow
// the CRM price, so the catalog drops them and keeps every other number: weight, volume, count.
const AMOUNT = String.raw`(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d+)?`;
const AMOUNTS = String.raw`${AMOUNT}(?:(?:\s*[/–—-]\s*|\s+до\s+)${AMOUNT})*`;
const CURRENCY = String.raw`(?:₴|(?:грн|гривень|гривня|гривні|гривню|uah)(?!\p{L}))`;
const PRICE_IN_TEXT = new RegExp(
    // A separator before the price goes with it: «250г/40грн», «0,2 л - 50 грн».
    String.raw`(?:(?<=\S)\s*[/–—-]\s*|(?<![\p{L}\d.,/]))(?:(?:ціна|вартість)\s*[:—–-]?\s*)?(?:(?:від|до|за|по)\s+)?[+≈~]?\s*`
    + String.raw`(?:${AMOUNTS}\s*${CURRENCY}|₴\s*${AMOUNTS})`
    + String.raw`(?:\s*(?:/|за(?=\s))\s*(?:\d+\s*)?(?:кг|г|л|мл|шт|порці[яїю]|дитин[ауи]|особ[ауи]|год|хв)(?!\p{L})\.?(?!\s*[/:–—-]\s*${AMOUNTS}\s*${CURRENCY}))?`,
    'giu'
);

function descriptionText(value) {
    const source = text(value);
    const stripped = source.replace(PRICE_IN_TEXT, '');
    if (stripped === source) return source;
    return text(stripped
        .replace(/\(\s*\)/g, '')
        .replace(/\s+([.,;:)])/g, '$1')
        .replace(/([.,;:])(?:\s*[.,;:])+/g, '$1')
        .replace(/^[\s.,;:/–—-]+|[\s,;:/–—-]+$/g, ''));
}

function safeImage(value) {
    const url = String(value || '').trim();
    return SAFE_IMAGE_URL.test(url) ? url : null;
}

function formatPrice(value, unit = '') {
    const amount = Number(value);
    if (value === null || value === undefined || value === '' || !Number.isFinite(amount) || amount <= 0) return '';
    const digits = String(Math.round(amount * 100) / 100).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    const per = text(unit).replace(/^(?:грн|₴)\s*/iu, '').replace(/^\/\s*/, '');
    return `${digits}\u00a0₴${per ? `/${per}` : ''}`;
}

// One price for several sizes is the price of the smallest one.
function productPriceLabel(row, price, unit) {
    const label = formatPrice(price, unit);
    if (!label) return text(row.price_variant_note);
    const severalPrices = new RegExp(String.raw`\d\s*/\s*${AMOUNT}\s*${CURRENCY}`, 'iu').test(text(row.price_variant_note));
    return severalPrices ? `від\u00a0${label}` : label;
}

function groupItems(rows, titleOf, itemOf) {
    const groups = new Map();
    for (const row of rows) {
        const title = titleOf(row) || OTHER_GROUP;
        if (!groups.has(title)) groups.set(title, []);
        groups.get(title).push(itemOf(row));
    }
    return [...groups].map(([title, items]) => ({ title, items }));
}

// Only the fields below leave the server: tech cards and notes stay internal.
function productItem(row, unit, meta) {
    const { price } = mapProductPriceFields(row);
    return {
        id: String(row.id),
        name: text(row.name || row.label),
        description: descriptionText(row.short_description || row.promo_description || row.description || row.ingredients),
        priceLabel: productPriceLabel(row, price, unit),
        image: safeImage(row.icon_url),
        meta: meta.map(text).filter(Boolean)
    };
}

async function loadProducts(db, condition, params) {
    const { rows } = await db.query(
        `${buildProductPriceJoin()}
         WHERE COALESCE(p.business_context, 'event_genix') = $1
           AND p.is_active = true
           AND COALESCE(p.is_custom, false) = false
           AND COALESCE(p.availability_status, 'active') = ANY($2::text[])
           AND ${condition}
         ORDER BY p.menu_section NULLS LAST, p.sort_order, p.name`,
        [BUSINESS_CONTEXT, PUBLIC_AVAILABILITY, ...params]
    );
    return rows;
}

async function loadPrograms(db) {
    const categories = (await listProductCategories(db, BUSINESS_CONTEXT)).filter(category => category.isActive);
    const rows = await loadProducts(db, "COALESCE(p.domain, 'program') = 'program'", []);
    return categories
        .map(category => ({
            title: category.name,
            categoryKey: category.key,
            items: rows.filter(row => row.category === category.key).map(row => productItem(
                row,
                mapProductPriceFields(row).priceUnit?.includes('/')
                    ? mapProductPriceFields(row).priceUnit
                    : (row.is_per_child ? 'дитина' : ''),
                [Number(row.duration) > 0 ? `${row.duration} хв` : '', row.age_range, row.kids_capacity]
            ))
        }))
        .filter(group => group.items.length);
}

async function loadKitchen(db, kitchenType) {
    const rows = await loadProducts(db, "p.domain = 'kitchen' AND p.kitchen_type = $3", [kitchenType]);
    const groups = groupItems(
        rows,
        row => (kitchenType === 'cake' ? 'Торти' : text(row.menu_section)),
        // A dish is priced per portion; repeating "/порція" on every line is noise.
        row => productItem(row, row.serving_unit === 'порція' ? '' : row.serving_unit, [row.weight_value])
    );
    // Sections follow the menu's own order, not the alphabet the query returned.
    const firstOrder = title => Math.min(...rows
        .filter(row => (text(row.menu_section) || OTHER_GROUP) === title)
        .map(row => Number(row.sort_order) || 0));
    return kitchenType === 'cake' ? groups : groups.sort((a, b) => firstOrder(a.title) - firstOrder(b.title));
}

async function loadCatalogItems(db, catalogId) {
    const { rows } = await db.query(
        `SELECT ci.id, ci.name, ci.description, ci.price, ci.image_url, ci.subcategory,
                ci.extra_data->>'catalog_number' AS catalog_number
         FROM catalog_items ci
         WHERE ci.catalog_id = $1 AND ci.status = 'active'
         ORDER BY ci.subcategory NULLS LAST, ci.extra_data->>'catalog_number' NULLS LAST, ci.name, ci.id`,
        [catalogId]
    );
    return rows;
}

function catalogItem(row) {
    return {
        id: String(row.id),
        name: text(row.name),
        description: descriptionText(row.description),
        priceLabel: formatPrice(row.price),
        image: safeImage(row.image_url),
        meta: row.catalog_number ? [`№ ${text(row.catalog_number)}`] : []
    };
}

async function loadPinatas(db) {
    const rows = await loadCatalogItems(db, 'pinyata');
    if (!rows.length) return [];
    const groups = groupItems(rows, row => text(row.subcategory) || 'Піньяти', catalogItem);
    const { clientServicePrice, fillerPrices } = await loadPinataServicePages(db);
    const service = (id, name, price) => ({
        id, name, description: '', priceLabel: formatPrice(price), image: null, meta: []
    });
    groups.push({
        title: 'Наповнення та послуги',
        items: [
            service('filler-m', 'Наповнення до піньяти, розмір M', fillerPrices['1M']),
            service('filler-l', 'Наповнення до піньяти, розмір L', fillerPrices['1L']),
            service('client-pinata', 'Допомога з вашою піньятою', clientServicePrice)
        ]
    });
    return groups;
}

async function loadCostumes(db) {
    const rows = await loadCatalogItems(db, 'costume');
    if (rows.length) return groupItems(rows, row => text(row.subcategory) || 'Костюми', catalogItem);
    // The wardrobe holds one row per physical suit, so sizes collapse into one hero.
    const wardrobe = await db.query(
        `SELECT MIN(id) AS id, TRIM(name) AS name, MAX(NULLIF(photo_url, '')) AS photo_url
         FROM costumes
         WHERE COALESCE(condition, 'good') NOT IN ('damaged', 'retired')
         GROUP BY TRIM(name)
         ORDER BY TRIM(name)`
    );
    return groupItems(wardrobe.rows, () => 'Костюми', row => catalogItem({ ...row, image_url: row.photo_url }));
}

// Details printed on every page. The park's own ones apply until somebody saves others.
async function readCatalogCompany(db) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [COMPANY_KEY]);
    if (!rows.length) return { ...DEFAULT_COMPANY };
    return normalizeCatalogCompany(JSON.parse(rows[0].value));
}

// Returns null when the input cannot be printed: no name, or a value too long for its line.
function normalizeCatalogCompany(input) {
    const company = {};
    for (const [field, limit] of Object.entries(COMPANY_LIMITS)) {
        const value = input?.[field] ?? '';
        if (typeof value !== 'string') return null;
        company[field] = text(value);
        if (company[field].length > limit) return null;
    }
    return company.name ? company : null;
}

async function saveCatalogCompany(db, input) {
    const company = normalizeCatalogCompany(input);
    if (!company) return null;
    await db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [COMPANY_KEY, JSON.stringify(company)]
    );
    return company;
}

function isAutoCatalogType(type) {
    return Object.hasOwn(AUTO_CATALOGS, type);
}

async function buildAutoCatalog(db, type) {
    if (!isAutoCatalogType(type)) return null;
    const { title, subtitle, load } = AUTO_CATALOGS[type];
    const groups = await load(db);
    const company = await readCatalogCompany(db) || { ...DEFAULT_COMPANY };
    return { id: type, title, subtitle, company, groups, generatedAt: new Date().toISOString() };
}

module.exports = { AUTO_CATALOGS, buildAutoCatalog, formatPrice, isAutoCatalogType, saveCatalogCompany };
