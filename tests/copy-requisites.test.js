'use strict';

// RED-EG-COPY-REQUISITES-01: a buyer's separate copy prints its own details in the act and its own name in
// the cash desk. The first business keeps the act and the cash desk letter for letter.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { pool } = require('../db');
const card = require('../services/companyCard');
const { setSeparateCopy } = require('../services/separateCopy');
const { renderVersionedHtml } = require('../middleware/versionedHtml');
const sales = require('../services/payments/fiscalSaleRouteService');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const BOOKING = { id: 'BK-17', customer_name: 'Тест <Замовник>', customer_phone: '+380', date: '2026-12-20', time: '12:00', program_name: 'Квест "А"', duration: 60, price: 3200.5 };
const DOCUMENTS = { documentName: 'ТОВ "Джунглі" <1>', documentCode: '12345678', documentIban: 'UA21 3223 1300 0002 6007 2335 6600 1', documentAddress: 'м. Вигадане, вул. Тестова, 1' };
const FORM = { name: 'Парк Джунглі', address: '', phone: '', website: '', email: '', clarityId: '' };

const settings = new Map();
const db = { query: async (sql, params = []) => {
    if (/^INSERT INTO settings/.test(sql)) {
        for (let i = 0; i < params.length; i += 2) settings.set(params[i], params[i + 1]);
        return { rows: [] };
    }
    if (/FROM settings/.test(sql)) {
        return { rows: [].concat(params[0]).filter(key => settings.has(key)).map(key => ({ key, value: settings.get(key) })) };
    }
    return { rows: /FROM bookings b/.test(sql) ? [BOOKING] : [] };
} };

async function reset() {
    setSeparateCopy(false);
    settings.clear();
    await card.loadCompanyCard(db);
}

async function actServer(t) {
    const query = pool.query;
    pool.query = db.query;
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 1, role: 'creator', roles: ['creator'] }; next(); });
    app.use('/finance', require('../routes/finance'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => { server.close(); pool.query = query; await reset(); });
    return async () => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/finance/act/BK-17`);
        return { status: response.status, html: await response.text() };
    };
}

test('the act of the first business is the same letter for letter', async t => {
    const act = await actServer(t);
    await card.loadCompanyCard(db);
    const { status, html } = await act();
    assert.equal(status, 200);
    const undated = html.replace(/(ACT-BK-17 від )\d{2}\.\d{2}\.\d{4}/, '$1DATE');
    // Taken from the code before this change.
    assert.equal(crypto.createHash('sha256').update(undated).digest('hex'), '5c913e673d60011fefe523282909a6e84f2fcd31a836742d211f6f3a0e11dd95');

    // Its own card does not change the act either: the details belong to a separate copy.
    await card.saveCompanyCard(db, { ...FORM, ...DOCUMENTS });
    assert.equal((await act()).html, html);
    assert.doesNotMatch([...settings.values()].join(), /document/);
    assert.ok(!('documentName' in await card.readCompanyCardForm(db)));
});

test('the act of a separate copy asks for the details, then prints them', async t => {
    const act = await actServer(t);
    setSeparateCopy(true);
    await card.saveCompanyCard(db, FORM);
    const empty = await act();
    assert.equal(empty.status, 409);
    assert.match(empty.html, /Налаштування[\s\S]*Компанія[\s\S]*Назва для документів/);
    assert.doesNotMatch(empty.html, /АКТ ВИКОНАНИХ|Закревськ|Джунглі/);

    await card.saveCompanyCard(db, { ...FORM, ...DOCUMENTS });
    const full = await act();
    assert.equal(full.status, 200);
    assert.ok(full.html.includes('<div class="company"><strong>ТОВ &quot;Джунглі&quot; &lt;1&gt;</strong><br>Код: 12345678<br>Рахунок IBAN: UA213223130000026007233566001<br>м. Вигадане, вул. Тестова, 1</div>'));
    assert.ok(full.html.includes('Виконавець<br><br>_______________<br>ТОВ &quot;Джунглі&quot; &lt;1&gt;</div>'));
    assert.match(full.html, /РАЗОМ:<\/td><td class="total">3[\s\u00a0]200,50 ₴/);
    assert.doesNotMatch(full.html, /Закревськ|ФОП/);

    await card.saveCompanyCard(db, { ...FORM, documentCode: '', documentIban: '', documentAddress: '' });
    assert.ok((await act()).html.includes('<div class="company"><strong>ТОВ &quot;Джунглі&quot; &lt;1&gt;</strong></div>'), 'empty details are left out, an absent field keeps its value');
});

test('details with a mistake are refused and nothing is saved', async t => {
    t.after(reset);
    setSeparateCopy(true);
    await card.saveCompanyCard(db, { ...FORM, ...DOCUMENTS });
    const before = [...settings.values()].join();
    for (const wrong of [{ documentCode: '123' }, { documentCode: '12345678a' }, { documentIban: 'UA213223130000026007233566002' },
        { documentIban: 'PL213223130000026007233566001' }, { documentName: 'а'.repeat(121) }, { documentAddress: 'а'.repeat(161) }, { documentName: 5 }]) {
        await assert.rejects(card.saveCompanyCard(db, { ...FORM, ...DOCUMENTS, ...wrong }), { statusCode: 400 }, JSON.stringify(wrong));
    }
    assert.equal([...settings.values()].join(), before);
    const form = await card.readCompanyCardForm(db);
    assert.deepEqual([form.documentName, form.documentIban], [DOCUMENTS.documentName, 'UA213223130000026007233566001']);
    assert.doesNotMatch(JSON.stringify(require('../services/companyPage').companyPageData()), /document|UA21/, 'pages do not carry the account');
});

test('the cash desk shows the buyer in a separate copy and stays as it was in the first business', async t => {
    t.after(reset);
    await reset();
    const user = { id: 1, role: 'creator' };
    const routes = async () => (await sales.listFiscalSaleRouteOptions({
        dbPool: { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) }, user, canUseActionFn: () => true, canAccessBusinessContextFn: () => true
    })).map(route => [route.id, route.businessContext, route.businessLabel, route.registerLabel]);
    const script = company => {
        const source = read('js/cashier-payments-page.js');
        const names = source.slice(source.indexOf('    // A buyer\'s separate copy has one business'), source.indexOf('    const DiscountCalculator'));
        const context = vm.createContext({ window: { CrmCompany: company } });
        vm.runInContext(`${names}; globalThis.result = [Object.values(BUSINESS_SCOPES).map(item => item.businessLabel), SHARED_TEST_LABEL, SHARED_REGISTER_LABEL];`, context);
        return JSON.parse(JSON.stringify(context.result));
    };

    const first = renderVersionedHtml(read('cashier-payments.html'));
    for (const text of ['content="Продажі ПАРК і ДАР з контрольованою', 'Checkbox · парк · середня каса', '<dd id="cashierScopeBusiness">ПАРК</dd>',
        '<strong id="cashierTopBusiness">ПАРК</strong>', 'Тестовий день PARK / ДАР</h2>',
        '<option value="event_genix">ПАРК</option>\n                            <option value="dar">ДАР</option>\n']) {
        assert.ok(first.includes(text), text);
    }
    assert.deepEqual(script({}), [['ПАРК', 'ДАР'], 'PARK і ДАР', 'ПАРК і ДАР']);
    assert.deepEqual(await routes(), [
        ['park_production', 'event_genix', 'ПАРК', 'Середня каса'], ['park_test', 'event_genix', 'ПАРК', 'Тестова каса'],
        ['dar_production', 'dar', 'ДАР', 'Студія / Каса ДАР'], ['dar_test', 'dar', 'ДАР', 'Тестова каса']
    ]);

    setSeparateCopy(true);
    await card.saveCompanyCard(db, FORM);
    const copy = renderVersionedHtml(read('cashier-payments.html'));
    assert.doesNotMatch(copy, /ПАРК|PARK|ДАР|value="dar"/);
    assert.match(copy, /<dd id="cashierScopeBusiness">Парк Джунглі<\/dd>/);
    assert.deepEqual(script({ separateCopy: true, shortName: 'Парк Джунглі' }), [['Парк Джунглі'], 'Парк Джунглі', 'Парк Джунглі']);
    assert.deepEqual(await routes(), [
        ['park_production', 'event_genix', 'Парк Джунглі', 'Середня каса'], ['park_test', 'event_genix', 'Парк Джунглі', 'Тестова каса']
    ]);
});

test('the details are in the settings of a separate copy only', t => {
    t.after(() => setSeparateCopy(false));
    assert.doesNotMatch(renderVersionedHtml(read('index.html')), /name="document/);
    setSeparateCopy(true);
    const copy = renderVersionedHtml(read('index.html'));
    for (const name of ['documentName', 'documentCode', 'documentIban', 'documentAddress']) assert.match(copy, new RegExp(`name="${name}"`));
});
