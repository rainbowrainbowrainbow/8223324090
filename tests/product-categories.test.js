'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('../db');
const categories = require('../services/productCategories');
const router = require('../routes/products');

const CONTEXT = 'event_genix';
const originalConnect = pool.connect;
const originalQuery = pool.query;
afterEach(() => { pool.connect = originalConnect; pool.query = originalQuery; });

// Answers only the statements the service sends; anything else fails the test.
function fakeDb({ rows = [], products = {} } = {}) {
    const table = new Map(rows.map((row, index) => [row.key, { sort_order: (index + 1) * 10, is_active: true, ...row }]));
    const log = [];
    return {
        table, log,
        release() { log.push('RELEASE'); },
        async query(sql, params = []) {
            log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
            if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.startsWith('WITH used AS')) {
                assert.equal(params[0], CONTEXT);
                const known = [...table.values()].sort((a, b) => a.sort_order - b.sort_order)
                    .map(row => ({ ...row, is_known: true, product_count: products[row.key] || 0 }));
                const unknown = Object.keys(products).filter(key => !table.has(key))
                    .map(key => ({ key, name: null, sort_order: null, is_active: true, is_known: false, product_count: products[key] }));
                return { rows: [...known, ...unknown] };
            }
            if (sql.includes('INSERT INTO product_categories') && sql.includes('UNNEST')) {
                params[1].forEach((key, index) => {
                    table.set(key, { is_active: true, ...table.get(key), key, name: table.get(key)?.name || params[2][index], sort_order: (index + 1) * 10 });
                });
                return { rows: [] };
            }
            if (sql.includes('INSERT INTO product_categories')) {
                const isUpsert = sql.includes('ON CONFLICT');
                const [, key, name, order] = params;
                const active = params[4];
                const [icon, color] = params.slice(-2);
                assert.ok(isUpsert || !table.has(key), 'create must never overwrite a row');
                table.set(key, { key, name, sort_order: table.get(key)?.sort_order ?? order, is_active: isUpsert ? active : true, icon, color });
                return { rows: [] };
            }
            if (sql.startsWith('DELETE FROM product_categories')) { table.delete(params[1]); return { rows: [] }; }
            throw new Error(`Unexpected query: ${sql.slice(0, 60)}`);
        }
    };
}
const rejects = (promise, status, code) => assert.rejects(promise, error => error.status === status && error.code === code);

test('a new category gets a transliterated key, the last place and never a taken or reserved key', async () => {
    const db = fakeDb({ rows: [{ key: 'animation', name: 'Анімація' }] });
    assert.equal(await categories.createProductCategory(db, CONTEXT, { name: '  Паперове   шоу ' }), 'paperove-shou');
    assert.equal(db.table.get('paperove-shou').name, 'Паперове шоу');
    assert.equal(db.table.get('paperove-shou').sort_order, 20);
    assert.equal(await categories.createProductCategory(db, CONTEXT, { name: 'Паперове шоу!' }), 'paperove-shou-2');
    assert.equal(await categories.createProductCategory(db, CONTEXT, { name: 'Menu' }), 'menu-2');
    assert.equal(await categories.createProductCategory(db, CONTEXT, { name: 'Quest' }), 'quest-2');
    assert.equal(categories.categoryKeyFromName('🎈'), 'category');
});

test('names are required, limited and unique without regard to case', async () => {
    const db = fakeDb({ rows: [{ key: 'animation', name: 'Анімація' }, { key: 'show', name: 'Шоу' }] });
    await rejects(categories.createProductCategory(db, CONTEXT, { name: '   ' }), 400, 'category_name_required');
    await rejects(categories.createProductCategory(db, CONTEXT, { name: 'я'.repeat(81) }), 400, 'category_name_too_long');
    await rejects(categories.createProductCategory(db, CONTEXT, { name: 'АНІМАЦІЯ' }), 409, 'category_name_taken');
    await rejects(categories.updateProductCategory(db, CONTEXT, 'show', { name: 'анімація' }), 409, 'category_name_taken');
    await categories.updateProductCategory(db, CONTEXT, 'animation', { name: 'АНІМАЦІЯ' });
    assert.equal(db.table.get('animation').name, 'АНІМАЦІЯ');
});

test('switching off keeps the name and the place; a non-boolean flag is refused', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу', sort_order: 30 }], products: { show: 4 } });
    await categories.updateProductCategory(db, CONTEXT, 'show', { isActive: false });
    assert.deepEqual(db.table.get('show'), { key: 'show', name: 'Шоу', sort_order: 30, is_active: false, icon: null, color: null });
    await rejects(categories.updateProductCategory(db, CONTEXT, 'show', { isActive: 'false' }), 400, 'category_active_invalid');
    await rejects(categories.updateProductCategory(db, CONTEXT, 'absent', { isActive: false }), 404, 'category_not_found');
});

test('an icon and a colour are chosen from the set, kept by other edits and returned to the default by null', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу' }] });
    const look = () => [db.table.get('show').icon, db.table.get('show').color];
    await categories.updateProductCategory(db, CONTEXT, 'show', { icon: 'rocket', color: 'red' });
    assert.deepEqual(look(), ['rocket', 'red']);
    await categories.updateProductCategory(db, CONTEXT, 'show', { name: 'Шоу-програми' });
    await categories.updateProductCategory(db, CONTEXT, 'show', { isActive: false });
    assert.deepEqual(look(), ['rocket', 'red']);
    const listed = (await categories.listProductCategories(db, CONTEXT)).find(item => item.key === 'show');
    assert.deepEqual([listed.icon, listed.color], ['rocket', 'red']);
    for (const icon of ['no-such-icon', 'constructor', '<svg>', '', 7, ['rocket']]) {
        await rejects(categories.updateProductCategory(db, CONTEXT, 'show', { icon }), 400, 'category_icon_invalid');
    }
    await rejects(categories.updateProductCategory(db, CONTEXT, 'show', { color: '#ff0000' }), 400, 'category_color_invalid');
    await rejects(categories.createProductCategory(db, CONTEXT, { name: 'Нова', color: 'black' }), 400, 'category_color_invalid');
    assert.deepEqual(look(), ['rocket', 'red']);
    await categories.updateProductCategory(db, CONTEXT, 'show', { icon: null });
    assert.deepEqual(look(), [null, 'red']);
});

test('a key that only products know is listed, can be named and can be moved', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу' }], products: { legacy: 2 } });
    const listed = await categories.listProductCategories(db, CONTEXT);
    assert.deepEqual(listed.map(item => [item.key, item.name, item.isKnown, item.productCount]), [['show', 'Шоу', true, 0], ['legacy', 'legacy', false, 2]]);
    await categories.reorderProductCategories(db, CONTEXT, ['legacy', 'show']);
    assert.equal(db.table.get('legacy').sort_order, 10);
    assert.equal(db.table.get('show').sort_order, 20);
    await categories.updateProductCategory(db, CONTEXT, 'legacy', { name: 'Старі програми' });
    assert.equal(db.table.get('legacy').name, 'Старі програми');
});

test('an outdated or broken order is refused and changes nothing', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу' }, { key: 'quest', name: 'Квести' }] });
    for (const keys of [['show'], ['show', 'show'], ['show', 'other']]) {
        await rejects(categories.reorderProductCategories(db, CONTEXT, keys), 409, 'category_order_stale');
    }
    await rejects(categories.reorderProductCategories(db, CONTEXT, []), 400, 'category_order_invalid');
    assert.equal(db.table.get('show').sort_order, 10);
});

test('only an empty category made by people can be deleted', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу' }, { key: 'used', name: 'Зайнята' }, { key: 'empty', name: 'Порожня' }], products: { used: 1 } });
    await rejects(categories.deleteProductCategory(db, CONTEXT, 'show'), 409, 'category_built_in');
    await rejects(categories.deleteProductCategory(db, CONTEXT, 'used'), 409, 'category_in_use');
    await categories.deleteProductCategory(db, CONTEXT, 'empty');
    assert.deepEqual([...db.table.keys()], ['show', 'used']);
});

test('migration 491 is governed, additive, repeatable and seeds exactly the built-in keys', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '491_product_categories.sql'), 'utf8');
    for (const header of ['MIGRATION_KIND: mixed', 'SAFETY:', 'ROLLBACK:']) assert.ok(sql.includes(`-- ${header}`));
    const body = sql.split('\n').filter(line => !line.startsWith('--')).join('\n');
    assert.match(body, /CREATE TABLE IF NOT EXISTS product_categories/);
    assert.match(body, /ON CONFLICT \(business_context, key\) DO NOTHING;/);
    assert.doesNotMatch(body, /\bproducts\b|\bUPDATE\b|\bDELETE\b|\bDROP\b|\bALTER\b/i);
    const seeded = [...body.matchAll(/\('event_genix', '([a-z]+)'/g)].map(match => match[1]);
    assert.deepEqual(new Set(seeded), categories.BUILT_IN_CATEGORY_KEYS);
});

test('migration 493 is governed and only adds the two optional look columns', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '493_product_category_look.sql'), 'utf8');
    for (const header of ['MIGRATION_KIND: schema', 'SAFETY:', 'ROLLBACK:']) assert.ok(sql.includes(`-- ${header}`));
    const body = sql.split(/\r?\n/).filter(line => !line.startsWith('--')).join('\n').trim();
    assert.match(body, /^ALTER TABLE product_categories\s+ADD COLUMN IF NOT EXISTS icon VARCHAR\(40\),\s+ADD COLUMN IF NOT EXISTS color VARCHAR\(40\);$/);
});

function route(method, url) {
    const found = router.stack.find(layer => layer.route?.path === url && layer.route.methods[method])?.route;
    assert.ok(found, `${method} ${url} must exist`);
    return found.stack.map(layer => layer.handle);
}
async function send(handler, { params = {}, body = {} } = {}) {
    const out = { status: 200, body: null };
    const res = { status(value) { out.status = value; return this; }, json(value) { out.body = value; return this; }, setHeader() { return this; } };
    await handler({ params, body, query: { businessContext: CONTEXT }, headers: {}, user: { username: 'qa', role: 'creator' } }, res);
    return out;
}

test('every category write uses the same right as product edits', () => {
    const guard = route('put', '/:id')[0];
    for (const [method, url] of [['post', '/categories'], ['put', '/categories/order'], ['put', '/categories/:key'], ['delete', '/categories/:key'], ['post', '/:id/restore']]) {
        const handlers = route(method, url);
        assert.equal(handlers.length, 2);
        assert.equal(handlers[0], guard, `${method} ${url}`);
    }
});

test('category addresses are matched before the product id address', () => {
    const at = (method, url) => router.stack.findIndex(layer => layer.route?.path === url && layer.route.methods[method]);
    assert.ok(at('get', '/categories') < at('get', '/:id'));
    assert.ok(at('put', '/categories/order') < at('put', '/categories/:key'));
});

test('a refused write rolls back and answers with a readable reason', async () => {
    const db = fakeDb({ rows: [{ key: 'show', name: 'Шоу' }], products: { show: 3 } });
    pool.connect = async () => db;
    const refused = await send(route('delete', '/categories/:key').at(-1), { params: { key: 'show' } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'category_built_in');
    assert.ok(db.log.includes('ROLLBACK') && !db.log.includes('COMMIT'));
    const added = await send(route('post', '/categories').at(-1), { body: { name: 'Нова' } });
    assert.equal(added.status, 201);
    assert.equal(added.body.key, 'nova');
    assert.deepEqual(added.body.categories.map(item => item.key), ['show', 'nova']);
    assert.equal(db.log.filter(item => item === 'RELEASE').length, 2);
});

test('a text review keeps the generated photo that is stored next to it', async () => {
    let update;
    pool.query = async (sql, params) => {
        if (sql.includes('WHERE p.id = $1')) return { rows: [{ id: 'm', business_context: CONTEXT, domain: 'kitchen', kitchen_type: 'menu', name: 'QA', ai_card_draft: {} }] };
        update = { sql, params };
        return { rows: [{ id: 'm', domain: 'kitchen', kitchen_type: 'menu', name: 'QA', ai_card_draft: JSON.parse(params[0]) }] };
    };
    const saved = await send(route('put', '/:id/ai-card-draft').at(-1), { params: { id: 'm' }, body: { status: 'applied', draft: { imageStudio: { status: 'stale' } } } });
    assert.equal(saved.status, 200);
    assert.match(update.sql, /jsonb_build_object\('imageStudio', ai_card_draft->'imageStudio'\)/);
    assert.match(update.sql, /ai_card_draft = \$1::jsonb \|\| CASE/, 'the stored photo wins over the one from the browser');
});

test('a tech card with the same warehouse item twice is refused with row numbers', async () => {
    const log = [];
    pool.connect = async () => ({
        release() {},
        async query(sql) {
            log.push(sql);
            if (sql.includes('FROM products')) return { rowCount: 1, rows: [{ id: 'm', domain: 'kitchen', kitchen_type: 'menu' }] };
            if (sql.includes('FROM warehouse_stock ws')) return { rows: [{ id: 7, name: 'Сир', unit: 'г' }] };
            return { rows: [], rowCount: 0 };
        }
    });
    const saved = await send(route('put', '/:id/tech-card').at(-1), {
        params: { id: 'm' }, body: { techCardMode: 'detailed', ingredients: [{ stockId: 7, quantity: 1 }, { stockId: 7, quantity: 2 }] }
    });
    assert.equal(saved.status, 400);
    assert.match(JSON.stringify(saved.body), /Рядки 1 і 2: позиція складу «Сир» повторюється/);
    assert.equal(log.some(sql => /DELETE FROM product_stock_requirements|INSERT INTO product_stock/.test(sql)), false);
    assert.ok(log.includes('ROLLBACK'));
});

const PRODUCT_BODY = { code: 'X1', timelineCode: 'X1', label: 'Тест', name: 'Тест', category: 'animation', domain: 'program', duration: 60, price: 100, hosts: 1 };
async function saveProduct(method, body) {
    const stored = { id: 'x1', ...PRODUCT_BODY, business_context: CONTEXT, timeline_code: 'X1', is_custom: true, is_active: false };
    let written;
    pool.connect = async () => ({
        release() {},
        async query(sql, params) {
            if (/^\s*(INSERT INTO|UPDATE) products\b/.test(sql)) {
                const columns = sql.startsWith('INSERT') || /^\s*INSERT/.test(sql)
                    ? sql.match(/\(([^)]+)\)/)[1].split(',').map((name, index) => [name.trim(), params[index]])
                    : [...sql.matchAll(/(\w+)\s*=\s*\$(\d+)/g)].map(match => [match[1], params[match[2] - 1]]);
                written = Object.fromEntries(columns);
                return { rowCount: 1, rows: [stored] };
            }
            // The stored row answers reads by id; duplicate and conflict lookups find nothing.
            const isLookupById = /FROM products/.test(sql) && params?.[0] === 'x1' && !/id\s*(<>|!=)/.test(sql);
            return isLookupById || (method === 'post' && /WHERE p?\.?id = \$1/.test(sql)) ? { rowCount: 1, rows: [stored] } : { rowCount: 0, rows: [] };
        }
    });
    const address = method === 'post' ? '/' : '/:id';
    const reply = await send(route(method, address).at(-1), { params: { id: 'x1' }, body });
    return { reply, written };
}

test('a product created as inactive is stored as inactive', async () => {
    const off = await saveProduct('post', { ...PRODUCT_BODY, isActive: false });
    assert.equal(off.reply.status, 201, JSON.stringify(off.reply.body));
    assert.equal(off.written.is_active, false);
    assert.equal((await saveProduct('post', PRODUCT_BODY)).written.is_active, true);
});

test('an edit without the custom and active flags keeps the stored ones', async () => {
    const kept = await saveProduct('put', PRODUCT_BODY);
    assert.equal(kept.reply.status, 200, JSON.stringify(kept.reply.body));
    assert.equal(kept.written.is_custom, true);
    assert.equal(kept.written.is_active, false);
    const sent = await saveProduct('put', { ...PRODUCT_BODY, isCustom: false, isActive: true });
    assert.equal(sent.written.is_custom, false);
    assert.equal(sent.written.is_active, true);
});
