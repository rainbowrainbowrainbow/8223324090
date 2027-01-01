'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { buildAutoCatalog, formatPrice } = require('../services/autoCatalog');
const { changeText, planCatalog, statusText } = require('../services/catalogSheets');
const { saveCatalogCompany } = require('../services/companyCard');

const ROOT = path.join(__dirname, '..');
const scripts = ['js/catalog-sheet-style.js', 'js/auto-catalog.js'].map(file => fs.readFileSync(path.join(ROOT, file), 'utf8'));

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
    assert.match(db.queries[0].sql, /p\.kitchen_type = 'menu'/);
    assert.deepEqual(db.queries[0].params, ['event_genix', ['active', 'seasonal']]);
});

test('prices written into descriptions never reach the sheet, other numbers stay', async () => {
    const describe = async (description, extra = {}) => {
        const row = { id: 'x', name: 'Х', domain: 'kitchen', menu_section: 'Меню', price: 75, short_description: description, ...extra };
        return (await buildAutoCatalog(pool([[/FROM products/, () => [row]]]), 'menu')).groups[0].items[0];
    };
    for (const [source, expected] of [
        ['Гарячі напої. 50 грн.', 'Гарячі напої.'],
        ['Додатки до піци. 30 г. 40 грн.', 'Додатки до піци. 30 г.'],
        ['Перші страви. 350/50/20 г. 150 грн.', 'Перші страви. 350/50/20 г.'],
        ['Холодні напої. 0,5 л / 1 л / 1,5 л. 40 / 50 / 70 грн.', 'Холодні напої. 0,5 л / 1 л / 1,5 л.'],
        ['Торт 2 кг, ціна: від 1 200 ₴ за 1 кг, на 12 порцій', 'Торт 2 кг, на 12 порцій'],
        ['Набір (150 грн/порція) на 4 особи', 'Набір на 4 особи'],
        ['Доставка +100–150 гривень. Готуємо 30 хв', 'Доставка. Готуємо 30 хв'],
        ['200 грн', ''],
        ['Сік 250г/40грн', 'Сік 250г'],
        ['0,5 л/40 грн, 1 л/70 грн', '0,5 л, 1 л'],
        ['0,2 л - 50 грн / 1 л - 180 грн', '0,2 л / 1 л'],
        ['Торт на свято, від 100 до 200 грн', 'Торт на свято'],
        ['40грн/50грн', ''],
        ['Салат 120 грн/100 г', 'Салат'],
        ['Піца 30 см, 450 г, 8 шматочків. 100% сир', 'Піца 30 см, 450 г, 8 шматочків. 100% сир'],
        ['Грнуватий 5 грнок', 'Грнуватий 5 грнок']
    ]) assert.equal((await describe(source)).description, expected, source);
    assert.equal((await describe('', { price_variant_note: '0,5 л / 1 л - 40 / 50 грн' })).priceLabel, 'від\u00a075\u00a0₴');
    assert.equal((await describe('', { price_variant_note: 'Акція' })).priceLabel, '75\u00a0₴');
});

test('no description in the starting menu keeps a price', async () => {
    const seed = fs.readFileSync(path.join(ROOT, 'db/migrations/220_kitchen_menu_2026_catalog.sql'), 'utf8');
    const priced = [...seed.matchAll(/'((?:''|[^'])*\d\s*грн\.?)'/g)].map(match => match[1]);
    assert.ok(priced.length >= 29);
    const rows = priced.map((description, id) => ({ id, name: 'Х', menu_section: 'М', price: 1, description }));
    const built = await buildAutoCatalog(pool([[/FROM products/, () => rows]]), 'menu');
    for (const { description } of built.groups[0].items) assert.doesNotMatch(description, /грн|₴/);
});

test('every stock dish photo belongs to its own dish or shares one with the same kind of food', () => {
    const { window } = new JSDOM('', { runScripts: 'outside-only' });
    window.eval(fs.readFileSync(path.join(ROOT, 'js/kitchen-menu-images.js'), 'utf8'));
    const { byId, byCode } = window.KITCHEN_MENU_IMAGES;
    // Shared pictures: cheese sticks, burgers and potato sides. Anything else needs its own photo.
    const shared = { 'products/menu-998.png': [21], 'products/menu-999.png': [26, 27, 28, 29], 'products/menu-997.png': [62, 63, 64] };
    for (const [id, file] of Object.entries(byId)) {
        const number = /^menu_2026_(\d+)_item$/.exec(id)?.[1];
        if (!number) continue;
        if (shared[file]) assert.ok(shared[file].includes(Number(number)), `${id} shows ${file}`);
        else assert.equal(file, byCode[`MENU-${number}`], id);
    }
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

test('age and group size are written in words a parent reads', async () => {
    const meta = async (age_range, kids_capacity) => {
        const db = pool([
            [/FROM product_categories/, () => [{ key: 'quest', name: 'Квести', is_active: true, sort_order: 1 }]],
            [/FROM products/, () => [{ id: 'q', name: 'Квест', category: 'quest', price: 100, duration: 60, age_range, kids_capacity }]]
        ]);
        return (await buildAutoCatalog(db, 'programs')).groups[0].items[0].meta;
    };
    assert.deepEqual(await meta('5-10р', '4-10'), ['60 хв', '5–10 років', '4–10 дітей']);
    assert.deepEqual(await meta('від 6р', 'до 15'), ['60 хв', 'від 6 років', 'до 15 дітей']);
    assert.deepEqual(await meta('від 1р', '2-4'), ['60 хв', 'від 1 року', '2–4 дитини']);
    assert.deepEqual(await meta('для всіх', 'до 3 груп по 5'), ['60 хв', 'для всіх', 'до 3 груп по 5']);
});

/* ---------- Screen ---------- */

const COMPANY = { name: 'Парк', address: 'Адреса', phone: '1' };
const item = (id, extra = {}) => ({ id: String(id), name: `Позиція ${id}`, description: '', priceLabel: '100\u00a0₴', image: null, meta: [], ...extra });
const items = (count, from = 1) => Array.from({ length: count }, (_, i) => item(from + i));
const pinata = (...groups) => groups.map(([title, list]) => ({ title, categoryKey: null, items: list }));

// Answers like routes/catalogs.js, with the real page planning but without a database.
function fakeServer(groups, { type = 'pinata', places = ['Рецепція'], ...rights } = {}) {
    const memory = { hidden: [], versions: [], folders: Object.fromEntries(places.map(place => [place, []])) };
    const server = { groups, requests: [], rights: { canManage: true, canEditCompany: false, companyInSettings: false, ...rights }, company: COMPANY, fail: null, memory };
    const plan = () => {
        const shown = server.groups.map(group => ({ ...group, items: group.items.filter(entry => !memory.hidden.includes(entry.id)) })).filter(group => group.items.length);
        return shown.length ? planCatalog({ id: type, title: 'Піньяти', subtitle: 'Тест', company: server.company, groups: shown, absentIds: [] }, memory.folders) : null;
    };
    const known = sheet => memory.versions.find(entry => entry.key === JSON.stringify(sheet));
    const describe = () => {
        const current = plan();
        return {
            success: true, ...server.rights, hiddenIds: memory.hidden, task: null,
            catalog: { id: type, title: 'Піньяти', subtitle: 'Тест', company: server.company, groups: server.groups },
            sheets: (current?.sheets || []).map(sheet => ({ ...sheet, ...(known(sheet) && { sheetId: known(sheet).id, version: 1 }) })),
            print: current ? { ...current, statusText: statusText(current), changes: current.changes.map(entry => ({
                ...entry, changes: entry.changes.map(change => ({ ...change, text: changeText(change) })) })) }
                : { status: 'empty', statusText: 'Немає позицій для друку', print: [], remove: [], changes: [], places: [] }
        };
    };
    const ROUTES = {
        'GET ': () => ({ success: true, catalogs: [{ id: type, status: describe().print.status, statusText: describe().print.statusText }] }),
        [`GET /${type}`]: describe,
        [`PUT /${type}/hidden`]: ({ ids }) => { memory.hidden = ids; return describe(); },
        [`POST /${type}/print`]: ({ pages }) => ({ success: true, sheets: plan().sheets.filter(sheet => pages.includes(sheet.no)).map(sheet => {
            if (!known(sheet)) memory.versions.push({ id: memory.versions.length + 1, key: JSON.stringify(sheet) });
            return { ...sheet, sheetId: known(sheet).id, version: 1, priceDate: '2027-01-01' };
        }) }),
        [`POST /${type}/print/confirm`]: ({ places: chosen }) => {
            const sheets = plan().sheets;
            chosen.forEach(place => { memory.folders[place] = sheets.map(sheet => ({ no: sheet.no, content: sheet, confirmedAt: '2027-01-01T10:00:00Z',
                signature: require('../services/catalogSheets').sheetSignature(sheet) })); });
            return describe();
        },
        'PUT /company': body => { server.company = body; return { success: true, company: body }; }
    };
    server.fetch = async (url, options = {}) => {
        const key = `${options.method || 'GET'} ${url.replace('/api/catalogs/auto', '')}`;
        const body = options.body && JSON.parse(options.body);
        if (key !== 'GET ') server.requests.push(body ? [key, body] : [key]);
        const failure = server.fail?.(key);
        return failure || Response.json(JSON.parse(JSON.stringify(ROUTES[key](body))));
    };
    return server;
}

function browser(t, apiFetch) {
    const dom = new JSDOM('<section id="autoCatalogSection"></section>', { runScripts: 'outside-only', url: 'https://crm.test/designs' });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
    window.HTMLDialogElement.prototype.close = function() { this.open = false; this.dispatchEvent(new window.Event('close')); };
    window.apiFetchWithAuthRetry = apiFetch;
    window.CrmCompany = { seasonArt: true };
    scripts.forEach(source => window.eval(source));
    const doc = window.document;
    return Object.assign(window, { ui: {
        get: selector => doc.querySelector(selector),
        click: name => doc.querySelector(`[data-ac="${name}"]`).click(),
        names: () => [...doc.querySelectorAll('.ac-pages .cs-page:not(:first-child) h4, .ac-sheet ~ .ac-sheet h4')].map(node => node.textContent),
        status: () => doc.querySelector('.ac-status').textContent,
        toggle(selector, checked) {
            const input = doc.querySelector(selector);
            input.checked = checked;
            input.dispatchEvent(new window.Event('change', { bubbles: true }));
        },
        // A print window whose stylesheet and fonts load at once.
        printWindow() {
            const target = new JSDOM('').window;
            t.after(() => target.close());
            const append = target.document.head.append.bind(target.document.head);
            target.document.head.append = (...nodes) => { append(...nodes); nodes.forEach(node => node.onload?.()); };
            target.printed = 0;
            target.print = () => { target.printed += 1; };
            window.open = () => target;
            return target;
        }
    } });
}

const settle = (time = 10) => new Promise(resolve => setTimeout(resolve, time));
const SAVED = 650;
const VERSION = `v=${require('../package.json').version}`;

test('opening a catalog escapes data, draws every page and falls back to the original photo', async t => {
    const server = fakeServer(pinata(['А', [item(1, { name: '<img src=x onerror=1>', image: '/uploads/catalog-images/items/p.png' }), ...items(8, 2)]]));
    const window = browser(t, server.fetch);
    window.ui.get('[data-auto-catalog="pinata"]').click();
    await settle();
    const dialog = window.ui.get('#autoCatalogDialog');
    assert.equal(dialog.open, true);
    assert.equal(dialog.querySelectorAll('.cs-page').length, dialog.querySelectorAll('.ac-sheet-note').length);
    assert.match(dialog.textContent, /<img src=x onerror=1>/);
    assert.equal(dialog.querySelector('img[src="x"]'), null);
    const picture = [...dialog.querySelectorAll('.cs-page img')].find(image => /p\.png$/.test(image.getAttribute('src')));
    assert.equal(picture.getAttribute('src'), '/uploads/catalog-images/cards/768/p.png');
    picture.dispatchEvent(new window.Event('error'));
    assert.equal(picture.getAttribute('src'), '/uploads/catalog-images/items/p.png');
});

test('a failed or empty catalog explains itself and cannot be printed', async t => {
    const server = fakeServer([], { type: 'costumes' });
    server.fail = () => Response.json({}, { status: 500 });
    const window = browser(t, server.fetch);
    window.AutoCatalog.open('costumes');
    await settle();
    assert.match(window.ui.status(), /Не вдалося завантажити/);
    assert.equal(window.ui.get('[data-ac="client"]').disabled, true);
    assert.equal(window.ui.get('.ac-shelf-status').hidden, false);
    server.fail = null;
    window.AutoCatalog.open('costumes');
    await settle();
    assert.match(window.ui.status(), /поки порожньо/);
    assert.equal(window.ui.get('[data-ac="print"]').disabled, true);
    window.dispatchEvent(new window.Event('crmBusinessContextChanged'));
    assert.equal(window.ui.get('#autoCatalogDialog').open, false);
    await settle();
    assert.equal(window.ui.get('.ac-shelf-status').hidden, true);
});

test('the shelf shows the state and only a person confirms that pages are in the folder', async t => {
    const server = fakeServer(pinata(['А', items(30)]));
    const window = browser(t, server.fetch);
    await settle();
    const shelf = () => window.ui.get('[data-auto-catalog="pinata"] .ac-state').textContent;
    assert.equal(shelf(), 'Ще не друкувався');
    window.AutoCatalog.open('pinata');
    await settle();
    window.ui.click('print');
    const confirm = () => window.ui.get('[data-ac="confirm"]');
    assert.equal(window.ui.get('[data-ac="print-changed"]'), null);
    assert.equal(confirm().disabled, true);
    assert.match(window.ui.get('.ac-confirm-note').textContent, /Спершу надрукуйте/);

    window.open = () => null;
    window.ui.click('print-all');
    assert.match(window.ui.status(), /заблокував/);
    const target = window.ui.printWindow();
    window.ui.click('print-all');
    await settle(150);
    assert.equal(target.printed, 1);
    const pages = target.document.querySelectorAll('.cs-page').length;
    assert.equal(pages, window.document.querySelectorAll('.ac-pages .cs-page').length);
    assert.match(target.document.title, /^Піньяти — Парк — ціни на /);
    assert.equal(server.memory.folders['Рецепція'].length, 0, 'printing alone confirms nothing');

    assert.equal(confirm().disabled, false);
    confirm().click();
    await settle();
    assert.match(window.ui.get('.ac-panel .ac-state').textContent, /Актуальний/);
    assert.equal(confirm().disabled, true);
    window.ui.click('close');
    await settle();
    assert.equal(shelf(), 'Актуальний');

    // One changed price asks for one page, with the old and the new price next to it.
    server.groups[0].items[0].priceLabel = '150\u00a0₴';
    window.AutoCatalog.open('pinata');
    await settle();
    assert.match(window.ui.get('.ac-sheet-note ul').textContent, /100\u00a0₴.*150\u00a0₴/);
    assert.equal(window.document.querySelectorAll('.ac-sheet-note .ac-state').length, 1);
    window.ui.click('print');
    const next = window.ui.printWindow();
    window.ui.click('print-changed');
    await settle(150);
    assert.equal(next.document.querySelectorAll('.cs-page').length, 1);
    assert.match(next.document.body.textContent, /150/);
    assert.deepEqual(server.requests.filter(([key]) => key === 'POST /pinata/print').at(-1)[1], { pages: ['2'] });
});

test('two folders are confirmed separately and a changed catalog is read again', async t => {
    const server = fakeServer(pinata(['А', items(4)]), { type: 'cakes', places: ['Рецепція', 'Кафе'] });
    const window = browser(t, server.fetch);
    window.AutoCatalog.open('cakes');
    await settle();
    window.ui.click('print');
    window.ui.printWindow();
    window.ui.click('print-all');
    await settle(150);
    window.ui.toggle('[data-ac-place="Кафе"]', false);
    window.ui.toggle('[data-ac-place="Рецепція"]', false);
    assert.equal(window.ui.get('[data-ac="confirm"]').disabled, true);
    window.ui.toggle('[data-ac-place="Рецепція"]', true);
    server.fail = key => key.endsWith('/confirm') && Response.json({ code: 'catalog_changed', error: 'Поки ви друкували, дані змінилися. Надрукуйте ще раз: стор. 2' }, { status: 409 });
    server.groups[0].items[0].priceLabel = '999\u00a0₴';
    window.ui.click('confirm');
    await settle();
    assert.match(window.ui.status(), /Надрукуйте ще раз: стор\. 2\.$/);
    assert.match(window.ui.get('.ac-pages').textContent, /999/);
    assert.match(window.ui.get('.ac-confirm-note').textContent, /Спершу надрукуйте/);
    server.fail = null;
    window.ui.printWindow();
    window.ui.click('print-all');
    await settle(150);
    window.ui.toggle('[data-ac-place="Кафе"]', false);
    window.ui.click('confirm');
    await settle();
    assert.deepEqual(server.requests.at(-1)[1].places, ['Рецепція']);
    // The café never had the catalog, so it is offered but not ticked for the next replacement.
    assert.equal(window.ui.get('[data-ac-place="Кафе"]').checked, false);
});

test('a client copy has current prices, no versions and no positions that are away', async t => {
    const server = fakeServer(pinata(['А', items(6)]), { canManage: false });
    const window = browser(t, async (...args) => {
        const response = await server.fetch(...args);
        const body = await response.json();
        body.sheets?.forEach(sheet => sheet.blocks.forEach(block => block.items.forEach(entry => { if (entry.id === '2') entry.absent = true; })));
        return Response.json(body);
    });
    window.AutoCatalog.open('pinata');
    await settle();
    assert.equal(window.ui.get('[data-ac="print"]').hidden, true);
    assert.equal(window.ui.get('[data-ac="items"]').hidden, true);
    assert.match(window.ui.get('.ac-pages').textContent, /тимчасово немає/);
    server.groups[0].items[0].priceLabel = '175\u00a0₴';
    const target = window.ui.printWindow();
    window.ui.click('client');
    await settle(150);
    const text = target.document.body.textContent;
    assert.equal(target.printed, 1);
    assert.match(text, /175/);
    assert.match(text, /Позиція 1/);
    assert.doesNotMatch(text, /Позиція 2|тимчасово немає/);
    assert.match(window.ui.status(), /Зберегти як PDF/);
    assert.equal(server.requests.some(([key]) => key.startsWith('POST')), false);
});

test('hidden positions are saved for everyone with one request and new ones still appear', async t => {
    const server = fakeServer(pinata(['А', items(3)]));
    const window = browser(t, server.fetch);
    const { ui } = window;
    const shown = () => [1, 2, 3, 4].filter(id => ui.get('.ac-pages').textContent.includes(`Позиція ${id}`));
    window.AutoCatalog.open('pinata');
    await settle();
    ui.click('items');
    ui.toggle('[data-ac-item="1"]', false);
    ui.toggle('[data-ac-item="1"]', true);
    ui.toggle('[data-ac-item="2"]', false);
    assert.equal(ui.get('.ac-count').textContent, 'Вибрано 2 з 3');
    assert.equal(ui.get('[data-ac-group]').indeterminate, true);
    await settle(SAVED);
    assert.deepEqual(server.requests.filter(([key]) => key.startsWith('PUT')), [['PUT /pinata/hidden', { ids: ['2'] }]]);
    assert.deepEqual(shown(), [1, 3]);

    ui.click('hide-all');
    await settle(SAVED);
    assert.equal(ui.get('[data-ac="print"]').disabled, true);
    assert.match(ui.status(), /Усі позиції зняті/);

    // A choice made right before closing is still saved.
    ui.toggle('[data-ac-group]', true);
    ui.toggle('[data-ac-item="2"]', false);
    ui.click('close');
    server.groups[0].items.push(item(4));
    await settle();
    window.AutoCatalog.open('pinata');
    await settle();
    assert.deepEqual(shown(), [1, 3, 4]);

    server.fail = key => key.startsWith('PUT') && Response.json({}, { status: 500 });
    ui.click('items');
    ui.toggle('[data-ac-item="1"]', false);
    await settle(SAVED);
    assert.match(ui.status(), /Не вдалося зберегти позиції/);
    assert.equal(ui.get('[data-ac-item="1"]').checked, true, 'an unsaved choice is not shown as saved');
});

test('company details are saved from the dialog only with the catalog permission', async t => {
    const server = fakeServer(pinata(['А', items(1)]));
    server.company = { name: 'Стара <b>', address: 'Адреса', phone: '1' };
    const window = browser(t, server.fetch);
    window.AutoCatalog.open('pinata');
    await settle();
    assert.equal(window.ui.get('[data-ac="company"]').hidden, true);
    server.rights.canEditCompany = true;
    window.AutoCatalog.open('pinata');
    await settle();
    assert.equal(window.ui.get('[data-ac="company"]').hidden, false);
    assert.match(window.ui.get('.cs-foot-cover').textContent, /Стара <b>/);
    window.ui.click('company');
    window.ui.get('[name="name"]').value = 'Веселка';
    window.ui.get('.ac-panel form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.deepEqual(server.requests.find(([key]) => key === 'PUT /company')[1], { name: 'Веселка', address: 'Адреса', phone: '1' });
    assert.match(window.ui.get('.cs-foot-cover').textContent, /Веселка/);
    assert.equal(window.ui.get('.ac-form-status').textContent, 'Збережено.');
});

test('a catalog editor is told that the company details moved to the settings', async t => {
    const server = fakeServer(pinata(['А', items(1)]), { companyInSettings: true });
    server.company = { name: 'Назва <b>', address: '', phone: '1' };
    const window = browser(t, server.fetch);
    const panel = () => window.ui.get('.ac-panel');
    const open = async () => {
        window.AutoCatalog.open('pinata');
        await settle();
        window.ui.click('company');
    };
    await open();
    assert.equal(window.ui.get('[data-ac="company"]').hidden, false);
    assert.equal(panel().querySelector('form, input'), null);
    assert.match(panel().textContent, /Назва <b>[\s\S]*змінюють у налаштуваннях, у розділі «Компанія»/);
    panel().querySelector('[data-ac="panel-done"]').click();
    assert.equal(panel().hidden, true);

    // The card is saved in the settings while the editor still has the form open.
    Object.assign(server.rights, { companyInSettings: false, canEditCompany: true });
    await open();
    server.fail = key => key === 'PUT /company' && Response.json({ success: false, code: 'company_in_settings' }, { status: 403 });
    panel().querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(panel().querySelector('form'), null);
    assert.match(panel().textContent, /змінюють у налаштуваннях/);
});

function taskDialog(t, task, { broken } = {}) {
    const dom = new JSDOM(`<script src="js/auth.js?${VERSION}"></script><button id="opener"></button>`, { runScripts: 'outside-only', url: 'https://crm.test/profile' });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
    window.HTMLDialogElement.prototype.close = function() { this.open = false; this.dispatchEvent(new window.Event('close')); };
    window.escapeHtml = value => String(value ?? '').replace(/[&<>"]/g, sign => `&#${sign.charCodeAt(0)};`);
    for (const file of ['js/task-ui-shared.js', 'js/profile-my-day.js']) window.eval(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    const page = { window, assets: [], opened: [], reconciled: [], loads: 0, broken };
    new window.MutationObserver(changes => changes.forEach(change => change.addedNodes.forEach(node => {
        const url = node.getAttribute('src') || node.getAttribute('href');
        page.assets.push(url);
        if (url.includes('auto-catalog.js') && !page.broken) {
            window.AutoCatalog = { async open(type) {
                page.opened.push(type);
                window.document.body.insertAdjacentHTML('beforeend', '<dialog id="autoCatalogDialog"></dialog>');
            } };
        }
        node.dispatchEvent(new window.Event(page.broken && url.includes('auto-catalog.js') ? 'error' : 'load'));
    }))).observe(window.document.head, { childList: true });
    window.ProfileMyDay.openTaskDialog({
        taskId: 7, opener: window.document.getElementById('opener'), selectDate() {}, statusLabel: value => value.status, detailActions: {},
        load: async () => { page.loads += 1; return { id: 7, version: 1, title: 'Передрукувати', drawer: { actions: {} }, ...task }; },
        onReconciled: kind => page.reconciled.push(kind)
    });
    page.button = () => window.document.querySelector('[data-open-catalog]');
    return page;
}

test('the print task opens the catalog in «Мій день» and shows the result of the confirmation', async t => {
    const task = { status: 'todo', sourceType: 'catalog_print', sourceId: 'pinata' };
    const page = taskDialog(t, task);
    await settle();
    page.button().click();
    await settle(30);
    assert.deepEqual(page.opened, ['pinata']);
    assert.deepEqual(page.assets.filter(url => url.startsWith('/')),
        ['css/auto-catalog.css', 'js/catalog-sheet-style.js', 'js/auto-catalog.js'].map(file => `/${file}?${VERSION}`));

    task.status = 'done';
    const before = page.loads;
    page.window.document.getElementById('autoCatalogDialog').close();
    await settle(30);
    assert.equal(page.loads, before + 1, 'the task is read again');
    assert.equal(page.button(), null, 'a finished task has nothing to print');
    assert.deepEqual(page.reconciled, ['complete']);
});

test('the print task says when the catalog did not load and lets the person try again', async t => {
    const page = taskDialog(t, { status: 'todo', sourceType: 'catalog_print', sourceId: 'cakes' }, { broken: true });
    await settle();
    page.button().click();
    await settle(30);
    assert.match(page.window.document.querySelector('.park-task-dialog').textContent, /Не вдалося відкрити каталог/);
    assert.equal(page.button().disabled, false);
    page.broken = false;
    page.button().click();
    await settle(30);
    assert.deepEqual(page.opened, ['cakes']);
});

test('other tasks have no catalog button', async t => {
    const page = taskDialog(t, { status: 'todo', sourceType: 'manual' });
    await settle();
    assert.ok(page.window.document.querySelector('.park-task-dialog-facts'), 'the task is shown');
    assert.equal(page.button(), null);
});

test('the catalog uses only the request helper that every page with it loads', () => {
    const helper = /function apiFetchWithAuthRetry\(/;
    assert.match(fs.readFileSync(path.join(ROOT, 'js/api.js'), 'utf8'), helper);
    assert.doesNotMatch(scripts[1], /\bapiFetch\(/, 'apiFetch belongs to single pages');
    for (const page of ['designs.html', 'profile.html']) {
        assert.match(fs.readFileSync(path.join(ROOT, page), 'utf8'), /js\/api\.js/, page);
    }
});
