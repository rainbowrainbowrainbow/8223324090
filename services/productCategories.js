'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { OTHER_KNOWN_CATEGORIES } = require('../js/timeline-interaction-model');

// Keys that code outside the product section refers to. They can be renamed or
// switched off, but their row must stay so bookings keep resolving them.
const BUILT_IN_CATEGORY_KEYS = new Set(['quest', 'animation', 'show', 'photo', 'masterclass', 'pinata', 'custom']);

// Page addresses (/programs#kitchen), kitchen types and booking categories with their
// own meaning (a "banquet" is not a program) share the same namespace.
const RESERVED_CATEGORY_KEYS = new Set([
    'all', 'programs', 'animations', 'catalogs', 'kitchen', 'kitchen-cakes', 'kitchen-menu',
    'cake', 'menu', 'maysternya', 'business-maysternya', 'activity', 'workshop',
    ...OTHER_KNOWN_CATEGORIES
]);

const NAME_MAX_LENGTH = 80;
const KEY_MAX_LENGTH = 40;

const TRANSLITERATION = {
    а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y',
    і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
    т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia',
    ы: 'y', э: 'e', ё: 'e', ъ: ''
};

class ProductCategoryError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function cleanCategoryName(value) {
    const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (!name) throw new ProductCategoryError(400, 'category_name_required', 'Вкажіть назву категорії');
    if (Array.from(name).length > NAME_MAX_LENGTH) {
        throw new ProductCategoryError(400, 'category_name_too_long', `Назва категорії — до ${NAME_MAX_LENGTH} символів`);
    }
    return name;
}

function categoryKeyFromName(name) {
    const slug = Array.from(String(name).toLocaleLowerCase('uk-UA'))
        .map(char => (Object.prototype.hasOwnProperty.call(TRANSLITERATION, char) ? TRANSLITERATION[char] : char))
        .join('')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, KEY_MAX_LENGTH)
        .replace(/-+$/, '');
    return slug || 'category';
}

// The allowed icons and colours have one source, shared with the pages.
const { CATEGORY_ICONS, CATEGORY_COLORS } = require('../js/category-look');

// A field that is not sent stays as it is; null returns the default of the category.
function chosenLook(body, current = {}) {
    const choose = (field, allowed, message) => {
        const value = body[field];
        if (value === undefined) return current[field] ?? null;
        if (value !== null && !allowed.includes(value)) throw new ProductCategoryError(400, `category_${field}_invalid`, message);
        return value;
    };
    return {
        icon: choose('icon', CATEGORY_ICONS, 'Такого значка немає в наборі'),
        color: choose('color', CATEGORY_COLORS, 'Такого кольору немає в наборі')
    };
}

function mapCategory(row) {
    return {
        key: row.key,
        name: row.name || row.key,
        sortOrder: Number(row.sort_order || 0),
        isActive: row.is_active !== false,
        // The chosen look; null keeps the default of the key (js/category-look.js).
        icon: row.icon || null,
        color: row.color || null,
        isBuiltIn: BUILT_IN_CATEGORY_KEYS.has(row.key),
        // A key that products use but nobody has described yet: shown, never hidden.
        isKnown: row.is_known !== false,
        productCount: Number(row.product_count || 0),
        activeProductCount: Number(row.active_product_count || 0)
    };
}

async function listProductCategories(db, businessContext) {
    const { rows } = await db.query(
        `WITH used AS (
            SELECT category AS key,
                   COUNT(*) AS product_count,
                   COUNT(*) FILTER (WHERE COALESCE(is_active, true)) AS active_product_count
              FROM products
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND COALESCE(domain, 'program') = 'program'
             GROUP BY category
         ), described AS (
            SELECT key, name, sort_order, is_active, icon, color
              FROM product_categories
             WHERE business_context = $1
         )
         SELECT COALESCE(d.key, u.key) AS key,
                d.name, d.sort_order, COALESCE(d.is_active, true) AS is_active,
                d.icon, d.color,
                d.key IS NOT NULL AS is_known,
                COALESCE(u.product_count, 0) AS product_count,
                COALESCE(u.active_product_count, 0) AS active_product_count
           FROM described d
           FULL OUTER JOIN used u ON u.key = d.key
          ORDER BY (d.key IS NULL), d.sort_order, COALESCE(d.key, u.key)`,
        [businessContext]
    );
    return rows.map(mapCategory);
}

// Serializes edits of one business, so two people cannot create the same name
// or save two different orders at once.
async function lockCategories(client, businessContext) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`products.categories|${businessContext}`]);
}

function assertNameIsFree(categories, name, exceptKey = null) {
    const wanted = name.toLocaleLowerCase('uk-UA');
    const taken = categories.find(item => item.key !== exceptKey && item.name.toLocaleLowerCase('uk-UA') === wanted);
    if (taken) throw new ProductCategoryError(409, 'category_name_taken', `Категорія «${taken.name}» вже є`);
}

function requireCategory(categories, key) {
    const category = categories.find(item => item.key === key);
    if (!category) throw new ProductCategoryError(404, 'category_not_found', 'Категорію не знайдено');
    return category;
}

function nextSortOrder(categories) {
    return categories.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10;
}

async function createProductCategory(client, businessContext, body = {}, username = null) {
    const name = cleanCategoryName(body.name);
    const look = chosenLook(body);
    await lockCategories(client, businessContext);
    const categories = await listProductCategories(client, businessContext);
    assertNameIsFree(categories, name);

    const taken = new Set(categories.map(item => item.key));
    const base = categoryKeyFromName(name);
    let key = base;
    for (let suffix = 2; taken.has(key) || RESERVED_CATEGORY_KEYS.has(key) || BUILT_IN_CATEGORY_KEYS.has(key); suffix += 1) {
        key = `${base}-${suffix}`;
    }
    await client.query(
        `INSERT INTO product_categories (business_context, key, name, sort_order, updated_by, icon, color)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [businessContext, key, name, nextSortOrder(categories), username, look.icon, look.color]
    );
    return key;
}

async function updateProductCategory(client, businessContext, key, body = {}, username = null) {
    await lockCategories(client, businessContext);
    const categories = await listProductCategories(client, businessContext);
    const current = requireCategory(categories, key);
    const name = body.name === undefined ? current.name : cleanCategoryName(body.name);
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
        throw new ProductCategoryError(400, 'category_active_invalid', 'Поле isActive має бути true або false');
    }
    const isActive = body.isActive === undefined ? current.isActive : body.isActive;
    if (body.name !== undefined) assertNameIsFree(categories, name, key);
    const look = chosenLook(body, current);
    // An undescribed key gets its row on the first edit.
    await client.query(
        `INSERT INTO product_categories (business_context, key, name, sort_order, is_active, updated_by, icon, color)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (business_context, key) DO UPDATE
            SET name = EXCLUDED.name,
                is_active = EXCLUDED.is_active,
                icon = EXCLUDED.icon,
                color = EXCLUDED.color,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by`,
        [businessContext, key, name, current.isKnown ? current.sortOrder : nextSortOrder(categories), isActive, username, look.icon, look.color]
    );
}

async function reorderProductCategories(client, businessContext, keys, username = null) {
    if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== 'string')) {
        throw new ProductCategoryError(400, 'category_order_invalid', 'Передайте список ключів категорій');
    }
    await lockCategories(client, businessContext);
    const categories = await listProductCategories(client, businessContext);
    const nameByKey = new Map(categories.map(item => [item.key, item.name]));
    if (new Set(keys).size !== keys.length || keys.length !== nameByKey.size || keys.some(key => !nameByKey.has(key))) {
        throw new ProductCategoryError(409, 'category_order_stale', 'Список категорій змінився. Оновіть сторінку й повторіть.');
    }
    // The page shows undescribed keys too, so moving anything gives them a row.
    await client.query(
        `INSERT INTO product_categories (business_context, key, name, sort_order, updated_by)
         SELECT $1, wanted.key, wanted.name, wanted.position * 10, $4
           FROM UNNEST($2::text[], $3::text[]) WITH ORDINALITY AS wanted(key, name, position)
         ON CONFLICT (business_context, key) DO UPDATE
            SET sort_order = EXCLUDED.sort_order,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by`,
        [businessContext, keys, keys.map(key => nameByKey.get(key)), username]
    );
}

async function deleteProductCategory(client, businessContext, key) {
    await lockCategories(client, businessContext);
    const category = requireCategory(await listProductCategories(client, businessContext), key);
    if (category.isBuiltIn) {
        throw new ProductCategoryError(409, 'category_built_in', 'Цю категорію використовують інші розділи CRM. Її можна лише вимкнути.');
    }
    if (category.productCount > 0) {
        throw new ProductCategoryError(409, 'category_in_use', `У категорії є продукти (${category.productCount}). Її можна лише вимкнути.`);
    }
    await client.query('DELETE FROM product_categories WHERE business_context = $1 AND key = $2', [businessContext, key]);
}

module.exports = {
    BUILT_IN_CATEGORY_KEYS,
    RESERVED_CATEGORY_KEYS,
    ProductCategoryError,
    categoryKeyFromName,
    listProductCategories,
    createProductCategory,
    updateProductCategory,
    reorderProductCategories,
    deleteProductCategory
};
