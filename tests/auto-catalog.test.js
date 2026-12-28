'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { buildAutoCatalog, formatPrice, saveCatalogCompany } = require('../services/autoCatalog');

const ROOT = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(ROOT, 'js/auto-catalog.js'), 'utf8');

const NO_COMPANY = [/FROM settings/, () => []];

function pool(handlers) {
    const queries = [];
    return {
        queries,
        async query(sql, params = []) {
            queries.push({ sql, params });
            const handler = [...handlers, NO_COMPANY].find(([pattern]) => pattern.test(sql));
            if (!handler) throw new Error('Unexpected query: ' + sql);
            return { rows: handler[1](params) };
        }
    };
}

test('price labels use hryvnias, thousands and an optional unit', () => {
    assert.equal(formatPrice(1200), '1\u00a0200\u00a0₴');
    assert.equal(formatPrice('99.5', 'грн/100г'), '99,5\u00a0₴/100г');
    for (const empty of [null, undefined, '', 0, 'x']) assert.equal(formatPrice(empty), '');
});

test('kitchen catalog follows the current price and exposes no internal fields', async () => {
    const dish = { id: 'menu_1', name: 'Піца', domain: 'kitchen', kitchen_type: 'menu', menu_section: 'Піца',
        price: 250, sort_order: 5, serving_unit: 'порція', weight_value: '450 г', technical_card: 'secret',
        icon_url: 'javascript:alert(1)' };
    const db = pool([[/FROM products/, () => [
        { ...dish, id: 'menu_2', name: 'Чай', menu_section: 'Напої', sort_order: 9 }, dish
    ]]]);
    const first = await buildAutoCatalog(db, 'menu');
    assert.deepEqual(first.groups.map(group => group.title), ['Піца', 'Напої']);
    assert.deepEqual(first.groups[0].items[0], { id: 'menu_1', name: 'Піца', description: '',
        priceLabel: '250\u00a0₴', image: null, meta: ['450 г'] });
    dish.price = 275;
    const second = await buildAutoCatalog(db, 'menu');
    assert.equal(second.groups[0].items[0].priceLabel, '275\u00a0₴');
    assert.match(db.queries[0].sql, /is_active = true/);
    assert.deepEqual(db.queries[0].params, ['event_genix', ['active', 'seasonal'], 'menu']);
});

test('costumes fall back to the wardrobe only when the catalog has none', async () => {
    const wardrobe = [/FROM costumes/, () => [{ id: 4, name: 'Людина-павук', photo_url: '/uploads/a.jpg' }]];
    const empty = await buildAutoCatalog(pool([[/FROM catalog_items/, () => []], wardrobe]), 'costumes');
    assert.equal(empty.groups[0].items[0].name, 'Людина-павук');
    assert.equal(empty.groups[0].items[0].image, '/uploads/a.jpg');
    const db = pool([[/FROM catalog_items/, () => [{ id: 1, name: 'Ельза', price: 0 }]]]);
    assert.equal((await buildAutoCatalog(db, 'costumes')).groups[0].items[0].name, 'Ельза');
    assert.equal(db.queries.some(({ sql }) => /FROM costumes/.test(sql)), false);
    assert.equal(await buildAutoCatalog(db, 'toString'), null);
});

test('company details default to the park, are saved trimmed and reject bad input', async () => {
    const stored = new Map();
    const db = pool([
        [/INSERT INTO settings/, ([key, value]) => { stored.set(key, value); return []; }],
        [/FROM settings/, ([key]) => (stored.has(key) ? [{ value: stored.get(key) }] : [])],
        [/FROM catalog_items/, () => [{ id: 1, name: 'Ельза' }]]
    ]);
    const company = async () => (await buildAutoCatalog(db, 'costumes')).company;
    assert.equal((await company()).name, 'Парк Закревського');
    for (const bad of [undefined, {}, { name: '  ' }, { name: 'А'.repeat(61) }, { name: 'А', phone: 5 }]) {
        assert.equal(await saveCatalogCompany(db, bad), null);
    }
    assert.equal(stored.size, 0);
    await saveCatalogCompany(db, { name: ' Агенція  Веселка ', phone: '', role: 'x' });
    assert.deepEqual(await company(), { name: 'Агенція Веселка', address: '', phone: '' });
    assert.deepEqual([...stored.keys()], ['catalog_company:event_genix']);
});

const item = (id, extra = {}) => ({ id: String(id), name: `Позиція ${id}`, description: '', priceLabel: '100 ₴', image: null, meta: [], ...extra });
const catalog = (groups, id = 'pinata') => ({ id, title: 'Піньяти', subtitle: 'Тест', groups, generatedAt: '2026-12-27T10:00:00Z' });

function browser(t, apiFetch) {
    const dom = new JSDOM('<section id="autoCatalogSection"></section>', { runScripts: 'outside-only', url: 'https://crm.test/designs' });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
    window.HTMLDialogElement.prototype.close = function() { this.open = false; this.dispatchEvent(new window.Event('close')); };
    window.apiFetch = apiFetch;
    window.eval(script);
    return window;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('pagination keeps every item once, in order, under a repeated heading', t => {
    const { AutoCatalog } = browser(t);
    const groups = [{ title: 'А', items: Array.from({ length: 31 }, (_, i) => item(i)) }, { title: 'Б', items: [item(99)] }];
    for (const [template, columns, rowHeight] of [['price', 1, 12], ['cards', 3, 60], ['showcase', 1, 60]]) {
        const pages = AutoCatalog.paginate(groups, template);
        assert.deepEqual(Array.from(pages.flat().flatMap(block => block.items.map(entry => entry.id))),
            [...Array.from({ length: 31 }, (_, i) => String(i)), '99'], template);
        pages.forEach((blocks, index) => {
            assert.ok(blocks.length > 0 && blocks.every(block => block.items.length), template);
            const used = blocks.reduce((sum, block) => sum + 14 + Math.ceil(block.items.length / columns) * rowHeight, 0);
            assert.ok(used <= (index ? 257 : 138), `${template} page ${index + 1} overflows: ${used}`);
        });
    }
});

test('opening a catalog escapes data, switches templates and hides prices', async t => {
    const window = browser(t, async () => Response.json({ success: true,
        catalog: catalog([{ title: 'А', items: [item(1, { name: '<img src=x onerror=1>', image: '/uploads/catalog-images/items/p.png' })] }]) }));
    const doc = window.document;
    doc.querySelector('[data-auto-catalog="pinata"]').click();
    await settle();
    const dialog = doc.getElementById('autoCatalogDialog');
    assert.equal(dialog.open, true);
    assert.equal(dialog.querySelector('.ac-name').textContent, '<img src=x onerror=1>');
    const picture = dialog.querySelector('.ac-picture img');
    assert.equal(picture.getAttribute('src'), '/uploads/catalog-images/cards/768/p.png');
    picture.dispatchEvent(new window.Event('error'));
    assert.equal(picture.getAttribute('src'), '/uploads/catalog-images/items/p.png');
    picture.dispatchEvent(new window.Event('error'));
    assert.equal(dialog.querySelector('.ac-picture img'), null);
    const change = (name, set) => {
        const control = dialog.querySelector(`[data-ac-option="${name}"]`);
        set(control);
        control.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    assert.ok(dialog.querySelector('.ac-price'));
    change('prices', control => { control.checked = false; });
    assert.equal(dialog.querySelector('.ac-price'), null);
    change('template', control => { control.value = 'price'; });
    assert.ok(dialog.querySelector('.ac-layout-price'));
    change('season', control => { control.value = 'autumn'; });
    assert.match(dialog.querySelector('.ac-hero img').src, /autumn\.webp$/);
});

test('a failed or empty catalog explains itself and cannot be printed', async t => {
    let response = () => Response.json({}, { status: 500 });
    const window = browser(t, async () => response());
    const status = () => window.document.querySelector('.ac-status').textContent;
    window.AutoCatalog.open('costumes');
    await settle();
    assert.match(status(), /Не вдалося завантажити/);
    response = () => Response.json({ catalog: catalog([], 'costumes') });
    window.AutoCatalog.open('costumes');
    await settle();
    assert.match(status(), /поки порожньо/);
    assert.equal(window.document.querySelector('[data-ac="print"]').disabled, true);
    window.dispatchEvent(new window.Event('crmBusinessContextChanged'));
    assert.equal(window.document.getElementById('autoCatalogDialog').open, false);
});

test('print re-reads prices and reports a blocked window', async t => {
    let price = '100 ₴';
    const window = browser(t, async () => Response.json({ catalog: catalog([{ title: 'А', items: [item(1, { priceLabel: price })] }]) }));
    window.AutoCatalog.open('pinata');
    await settle();
    const button = window.document.querySelector('[data-ac="print"]');
    window.open = () => null;
    button.click();
    assert.match(window.document.querySelector('.ac-status').textContent, /заблокував/);
    price = '150 ₴';
    const target = new JSDOM('').window;
    t.after(() => target.close());
    window.open = () => target;
    button.click();
    await settle();
    assert.equal(target.document.querySelector('.ac-price').textContent, '150 ₴');
    assert.equal(window.document.querySelector('.ac-price').textContent, '150 ₴');
    assert.match(target.document.title, /Піньяти/);
});

test('hidden positions leave the sheet, are remembered and new ones still appear', async t => {
    const items = [item(1), item(2), item(3)];
    const window = browser(t, async () => Response.json({ catalog: catalog([{ title: 'А', items }]) }));
    const doc = window.document;
    const names = () => [...doc.querySelectorAll('.ac-name')].map(node => node.textContent);
    const toggle = (selector, checked) => {
        const input = doc.querySelector(selector);
        input.checked = checked;
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    window.AutoCatalog.open('pinata');
    await settle();
    doc.querySelector('[data-ac="items"]').click();
    toggle('[data-ac-item="2"]', false);
    assert.deepEqual(names(), ['Позиція 1', 'Позиція 3']);
    assert.equal(doc.querySelector('.ac-count').textContent, 'Вибрано 2 з 3');
    assert.equal(doc.querySelector('[data-ac-group]').indeterminate, true);
    doc.querySelector('[data-ac="hide-all"]').click();
    assert.equal(doc.querySelector('[data-ac="print"]').disabled, true);
    assert.match(doc.querySelector('.ac-status').textContent, /Усі позиції зняті/);
    toggle('[data-ac-group]', true);
    toggle('[data-ac-item="2"]', false);
    // Closing and reopening at once must not leave the dialog waiting forever.
    doc.querySelector('[data-ac="close"]').click();
    items.push(item(4));
    window.AutoCatalog.open('pinata');
    await settle();
    assert.deepEqual(names(), ['Позиція 1', 'Позиція 3', 'Позиція 4']);
});

test('company details are saved from the dialog only with the catalog permission', async t => {
    const company = { name: 'Стара <b>', address: 'Адреса', phone: '1' };
    const requests = [];
    let canEditCompany = false;
    const window = browser(t, async (url, options) => {
        if (options?.method !== 'PUT') return Response.json({ catalog: { ...catalog([{ title: 'А', items: [item(1)] }]), company }, canEditCompany });
        requests.push([url, JSON.parse(options.body)]);
        return Response.json({ success: true, company: { ...company, name: 'Веселка' } });
    });
    const doc = window.document;
    window.AutoCatalog.open('pinata');
    await settle();
    const button = doc.querySelector('[data-ac="company"]');
    assert.equal(button.hidden, true);
    canEditCompany = true;
    window.AutoCatalog.open('pinata');
    await settle();
    assert.equal(button.hidden, false);
    assert.equal(doc.querySelector('.ac-hero-company').textContent, 'Стара <b>');
    button.click();
    doc.querySelector('[name="name"]').value = 'Веселка';
    doc.querySelector('.ac-panel form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.deepEqual(requests, [['/api/catalogs/auto/company', { name: 'Веселка', address: 'Адреса', phone: '1' }]]);
    assert.equal(doc.querySelector('.ac-hero-company').textContent, 'Веселка');
    assert.equal(doc.querySelector('.ac-foot span').textContent, 'Адреса · 1');
});
