'use strict';

// Auto catalogs are assembled from live CRM data on every request. No price is
// ever copied into a catalog, so a changed price reaches the next view or print.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildProductPriceJoin, mapProductPriceFields } = require('./productPricing');
const { listProductCategories } = require('./productCategories');
const { loadPinataServicePages } = require('./bookingPinataCatalog');
const { readCatalogCompany } = require('./companyCard');

const BUSINESS_CONTEXT = 'event_genix';
const PUBLIC_AVAILABILITY = ['active', 'seasonal'];
const SAFE_IMAGE_URL = /^(?:https:\/\/[^\s/]|\/(?!\/|\\))[^\s\\]*$/iu;
const OTHER_GROUP = 'Інше';
const PRODUCT_CONDITIONS = Object.freeze({
    programs: "COALESCE(p.domain, 'program') = 'program'",
    cakes: "p.domain = 'kitchen' AND p.kitchen_type = 'cake'",
    menu: "p.domain = 'kitchen' AND p.kitchen_type = 'menu'"
});

const AUTO_CATALOGS = Object.freeze({
    programs: { title: 'Розважальні програми', subtitle: 'Усі програми для вашого свята', load: loadPrograms },
    pinata: { title: 'Піньяти', subtitle: 'Оберіть героя свого свята', load: loadPinatas },
    costumes: { title: 'Костюми', subtitle: 'Герої, які прийдуть на свято', load: loadCostumes },
    cakes: { title: 'Торти', subtitle: 'Солодкий фінал свята', load: db => loadKitchen(db, 'cakes') },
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

let stockImages;

// The browser file is the single list of stock dish photos, so the server reads it instead of keeping a copy.
function stockKitchenImage(id) {
    if (!stockImages) {
        const window = {};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/kitchen-menu-images.js'), 'utf8'), { window });
        stockImages = window.KITCHEN_MENU_IMAGES;
    }
    return Object.hasOwn(stockImages.byId, id) ? stockImages.basePath + stockImages.byId[id] : null;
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

async function loadProducts(db, type) {
    const { rows } = await db.query(
        `${buildProductPriceJoin()}
         WHERE COALESCE(p.business_context, 'event_genix') = $1
           AND p.is_active = true
           AND COALESCE(p.is_custom, false) = false
           AND COALESCE(p.availability_status, 'active') = ANY($2::text[])
           AND ${PRODUCT_CONDITIONS[type]}
         ORDER BY p.menu_section NULLS LAST, p.sort_order, p.name`,
        [BUSINESS_CONTEXT, PUBLIC_AVAILABILITY]
    );
    return rows;
}

const YEARS = { one: 'рік', few: 'роки', many: 'років', from: 'року' };
const KIDS = { one: 'дитина', few: 'дитини', many: 'дітей', from: 'дитини' };

// The CRM keeps «5-10р» and «4-10»; a parent at the desk needs «5–10 років» and «4–10 дітей».
function rangeText(value, words) {
    const text = String(value || '').trim();
    const [, prefix, first, last] = text.match(/^(від|до)?\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*(?:р\.?)?$/i) || [];
    if (!first || (prefix && last)) return text;
    const count = Number(last || first);
    const one = count % 10 === 1 && count % 100 !== 11;
    if (prefix) return `${prefix.toLowerCase()} ${count} ${one ? words.from : words.many}`;
    const few = [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100);
    return `${last ? `${first}–${last}` : first} ${one ? words.one : few ? words.few : words.many}`;
}

async function loadPrograms(db) {
    const categories = (await listProductCategories(db, BUSINESS_CONTEXT)).filter(category => category.isActive);
    const rows = await loadProducts(db, 'programs');
    return categories
        .map(category => ({
            title: category.name,
            categoryKey: category.key,
            items: rows.filter(row => row.category === category.key).map(row => productItem(
                row,
                mapProductPriceFields(row).priceUnit?.includes('/')
                    ? mapProductPriceFields(row).priceUnit
                    : (row.is_per_child ? 'дитина' : ''),
                [Number(row.duration) > 0 ? `${row.duration} хв` : '', rangeText(row.age_range, YEARS), rangeText(row.kids_capacity, KIDS)]
            ))
        }))
        .filter(group => group.items.length);
}

async function loadKitchen(db, type) {
    const rows = await loadProducts(db, type);
    const groups = groupItems(
        rows,
        row => (type === 'cakes' ? 'Торти' : text(row.menu_section)),
        // A dish is priced per portion; repeating "/порція" on every line is noise.
        row => {
            const item = productItem(row, row.serving_unit === 'порція' ? '' : row.serving_unit, [row.weight_value]);
            return { ...item, image: item.image || stockKitchenImage(item.id) };
        }
    );
    // Sections follow the menu's own order, not the alphabet the query returned.
    const firstOrder = title => Math.min(...rows
        .filter(row => (text(row.menu_section) || OTHER_GROUP) === title)
        .map(row => Number(row.sort_order) || 0));
    return type === 'cakes' ? groups : groups.sort((a, b) => firstOrder(a.title) - firstOrder(b.title));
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
        layout: 'prices',
        items: [
            service('filler-m', 'Наповнення до піньяти, розмір M', fillerPrices['1M']),
            service('filler-l', 'Наповнення до піньяти, розмір L', fillerPrices['1L']),
            service('client-pinata', 'Допомога з вашою піньятою', clientServicePrice)
        ]
    });
    return groups;
}

// The wardrobe holds one row per physical suit, so sizes collapse into one hero. The hero keeps
// its id while any suit exists: a printed sheet must recognise it after one suit is damaged.
async function loadWardrobe(db) {
    const { rows } = await db.query(
        `SELECT MIN(id) AS id, TRIM(name) AS name,
                MAX(NULLIF(photo_url, '')) FILTER (WHERE COALESCE(condition, 'good') NOT IN ('damaged', 'retired')) AS photo_url,
                BOOL_OR(COALESCE(condition, 'good') NOT IN ('damaged', 'retired')) AS available,
                BOOL_OR(condition = 'damaged') AS damaged
         FROM costumes
         GROUP BY TRIM(name)
         ORDER BY TRIM(name)`
    );
    return rows;
}

async function loadCostumes(db) {
    const rows = await loadCatalogItems(db, 'costume');
    if (rows.length) return groupItems(rows, row => text(row.subcategory) || 'Костюми', catalogItem);
    const wardrobe = (await loadWardrobe(db)).filter(row => row.available !== false);
    return groupItems(wardrobe, () => 'Костюми', row => catalogItem({ ...row, image_url: row.photo_url }));
}

// Positions that are out for now but not withdrawn. A printed sheet keeps them for a few days.
async function loadAbsentIds(db, type) {
    if (type === 'costumes') {
        if ((await loadCatalogItems(db, 'costume')).length) return [];
        return (await loadWardrobe(db)).filter(row => row.available === false && row.damaged).map(row => String(row.id));
    }
    if (!PRODUCT_CONDITIONS[type]) return [];
    const { rows } = await db.query(
        `SELECT p.id FROM products p
         WHERE COALESCE(p.business_context, 'event_genix') = $1
           AND p.is_active = true
           AND COALESCE(p.is_custom, false) = false
           AND p.availability_status = 'sold_out'
           AND ${PRODUCT_CONDITIONS[type]}`,
        [BUSINESS_CONTEXT]
    );
    return rows.map(row => String(row.id));
}

function isAutoCatalogType(type) {
    return Object.hasOwn(AUTO_CATALOGS, type);
}

async function buildAutoCatalog(db, type) {
    if (!isAutoCatalogType(type)) return null;
    const { title, subtitle, load } = AUTO_CATALOGS[type];
    const groups = await load(db);
    const company = await readCatalogCompany(db);
    return { id: type, title, subtitle, company, groups, generatedAt: new Date().toISOString() };
}

module.exports = { AUTO_CATALOGS, buildAutoCatalog, formatPrice, isAutoCatalogType, loadAbsentIds };
