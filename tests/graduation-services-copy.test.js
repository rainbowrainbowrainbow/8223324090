'use strict';

// A buyer's separate copy starts with an empty graduation catalogue and fills it on the screen. The first business does not.
// The whole way through PostgreSQL (service, quote, print, hidden service) is in tests/integration/clean-install-postgres.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../db');
const { setSeparateCopy } = require('../services/separateCopy');
const { openPage, openQuote, closing, refusal, LOST } = require('./helpers/graduation-page');

const OWNER = { id: 1, username: 'owner', role: 'creator' };
const SHOW = { name: 'Шоу', pricePerChild: 250, category: 'show' };

async function request(user, method, address, body) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; next(); });
    app.use('/api/graduation', require('../routes/graduation'));
    const server = await new Promise(resolve => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/graduation${address}`, {
            method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
        });
        return { status: response.status, ...await response.json() };
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('the server adds a service only in a separate copy, for people who manage prices, and checks what is typed', async t => {
    t.after(() => setSeparateCopy(false));
    const queries = [];
    t.mock.method(pool, 'query', async (sql, params) => { queries.push([sql, params]); return { rows: [{ id: 5, name: params[0], price_per_child: params[3] }] }; });
    assert.equal((await request(OWNER, 'POST', '/services', SHOW)).code, 'graduation_service_create_closed');
    setSeparateCopy(true);
    for (const user of [{ id: 2, username: 'a', role: 'animator' }, { ...OWNER, action_denylist: ['manage_settings'] }, { ...OWNER, role: 'director', action_denylist: ['view_revenue'] }]) {
        assert.equal((await request(user, 'POST', '/services', SHOW)).status, 403, JSON.stringify(user));
    }
    for (const [field, wrong] of [
        ['name', { name: '  ' }], ['name', { name: 'я'.repeat(121) }], ['name', { name: undefined }], ['description', { description: 'я'.repeat(1001) }],
        ['pricePerChild', { pricePerChild: null }], ['pricePerChild', { pricePerChild: '250' }], ['pricePerChild', { pricePerChild: -1 }],
        ['durationMin', { durationMin: 1.5 }], ['category', { category: 'other' }]
    ]) {
        const answer = await request(OWNER, 'POST', '/services', { ...SHOW, ...wrong });
        assert.deepEqual([answer.status, answer.code, answer.details?.field ?? answer.field], [400, 'graduation_service_invalid', field]);
    }
    assert.equal((await request(OWNER, 'PUT', '/services/5', { name: '' })).status, 400);
    assert.deepEqual(queries, [], 'nothing refused reaches the database');
    assert.equal((await request(OWNER, 'POST', '/services', { ...SHOW, name: ' Шоу ' })).status, 201);
    assert.deepEqual(queries[0][1], ['Шоу', '', 0, 250, 'show', 'event_genix']);
});

/** The page of a separate copy whose person may or may not manage the catalogue. */
const copyPage = (catalogue, { manages = true, separateCopy = true } = {}) => openPage({
    catalogue,
    beforeStart: page => { page.rights.manage_settings = manages; page.w.CrmCompany = { separateCopy }; }
});

test('an empty copy gets its first service from the screen, and the service goes into a quote', async t => {
    const page = closing(t, await copyPage([]));
    assert.match(page.$('#gradContent').textContent, /Послуг ще немає/);
    page.formValues = { name: ' Шоу <b>світла</b> ', pricePerChild: '250.5', durationMin: '', category: 'show' };
    await page.press('Додати послугу');
    assert.deepEqual(page.last('POST', /services/).body, { name: 'Шоу <b>світла</b>', category: 'show', pricePerChild: 250.5, durationMin: 0, description: '' });
    assert.equal(page.form.result.success, true);
    assert.match(page.$('.grad-services-grid').textContent, /Шоу <b>світла<\/b>/, 'typed text stays text');
    assert.doesNotMatch(page.$('#gradContent').textContent, /Послуг ще немає/);
    page.w.GradPage.toggleService(200);
    assert.match(page.sum(), /3 758 ₴|3 757,5/);
});

test('a hidden service leaves the catalogue but not the quote on the screen, and comes back', async t => {
    const page = closing(t, await copyPage([{ id: 1, name: 'Шоу', category: 'show', priceType: 'fixed', pricePerChild: 250, durationMin: 0, isActive: true }]));
    page.w.GradPage.toggleService(1);
    const sum = page.sum();
    page.w.GradPage.switchTab('settings');
    await page.settle();
    assert.doesNotMatch(page.$('#gradContent').textContent, /парку|стандартних/i);
    page.confirm = false;
    await page.press('Сховати');
    assert.equal(page.count('PUT', /services/), 0, 'nothing happens without a yes');
    page.confirm = true;
    await page.press('Сховати');
    assert.deepEqual(page.last('PUT', /services/).body, { isActive: false });
    assert.match(page.$('.grad-hidden-services').textContent, /Шоу/);
    page.w.GradPage.switchTab('constructor');
    await page.settle();
    assert.equal(page.sum(), sum);
    page.w.GradPage.switchTab('settings');
    await page.settle();
    await page.press('Повернути');
    assert.deepEqual(page.last('PUT', /services/).body, { isActive: true });
    assert.equal(page.$('.grad-hidden-services'), null);
});

test('a saved quote keeps its minutes when the catalogue gets new ones, in the same tab and after it is opened again', async t => {
    const service = (id, name, durationMin) => ({ id, name, category: 'show', priceType: 'fixed', pricePerChild: 250, durationMin, isActive: true });
    const catalogue = [service(1, 'Шоу', 30), service(2, 'Анімація', 0)];
    const page = closing(t, await copyPage(catalogue));
    page.w.GradPage.toggleService(1);
    page.w.GradPage.toggleService(2);
    await page.w.GradPage.saveQuote();
    await page.settle();
    assert.deepEqual(page.last('POST', /quotes/).body.selectedServices.map(item => item.savedMinutes), [30, 0]);
    const end = page.$('.grad-timeline').textContent;
    page.formValues = { durationMin: '90' };
    await page.w.GradPage.editService(2);
    await page.w.GradPage.editService(1);
    await page.settle();
    assert.deepEqual(catalogue.map(svc => svc.durationMin), [90, 90]);
    assert.equal(page.$('.grad-timeline').textContent, end);
    assert.ok(page.button('Усе збережено'), 'the quote is not changed by the catalogue');
    const again = closing(t, await openPage({ catalogue, quotes: [...page.saved.values()], beforeStart: other => { other.w.CrmCompany = { separateCopy: true }; } }));
    await again.w.GradPage.loadQuote([...page.saved.keys()][0]);
    await again.settle();
    assert.equal(again.$('.grad-timeline').textContent, end);
    assert.ok(again.button('Усе збережено'));
});

test('a service hidden or returned by another person while the quote is open changes neither its services nor its sum', async t => {
    const service = (id, name, pricePerChild) => ({ id, name, category: 'show', priceType: 'fixed', pricePerChild, durationMin: 30, isActive: true });
    const catalogue = [service(1, 'Шоу', 300), service(2, 'Анімація', 100)];
    const first = closing(t, await copyPage(catalogue));
    first.w.GradPage.toggleService(1);
    first.w.GradPage.toggleService(2);
    await first.w.GradPage.saveQuote();
    const [id] = first.saved.keys();
    const sum = first.sum();
    // The same tab after a visit to another page; the manager has no right to manage the catalogue.
    const again = async (page, options = {}) => closing(t, await openPage({
        catalogue, quotes: [...page.saved.values()], storage: page.storage(), ...options,
        beforeStart: next => { next.w.CrmCompany = { separateCopy: true }; }
    }));
    Object.assign(catalogue[0], { isActive: false, pricePerChild: 999 });
    const hidden = await again(first);
    assert.equal(hidden.sum(), sum);
    assert.match(hidden.$('.grad-services-grid').textContent, /Шоу[\s\S]*Уже немає в каталозі/);
    assert.ok(hidden.button('Усе збережено'), 'reading the catalogue changes nothing');
    hidden.type('#gradKidsCount', '20');
    await hidden.press('Зберегти зміни');
    assert.deepEqual(hidden.last('PUT', /quotes/).body.selectedServices.map(item => [item.serviceId, item.price]).sort(), [[1, 300], [2, 100]]);
    assert.equal(hidden.saved.get(id).totalAll, 8000);
    catalogue[0].isActive = true;
    const returned = await again(hidden);
    assert.match(returned.sum(), /8 000 ₴/, 'a returned service is counted once');
    const linked = await again(closing(t, await copyPage(catalogue)), { url: 'http://localhost/graduation?svc=2,777&kids=10' });
    assert.match(linked.sum(), /1 000 ₴/);
});

test('the first business sends its quotes as before', async t => {
    const page = closing(t, await openPage());
    page.w.GradPage.toggleService(3);
    await page.w.GradPage.saveQuote();
    assert.ok(page.last('POST', /quotes/).body.selectedServices.every(item => !('savedMinutes' in item)));
});

test('a refused or unanswered service is said and never shown as saved', async t => {
    const page = closing(t, await copyPage([]));
    page.formValues = { name: 'Шоу', pricePerChild: '250' };
    page.answers.push({ method: 'POST', path: /services/, answer: refusal(409, 'graduation_service_exists', 'Послуга з такою назвою вже є.') });
    await page.press('Додати послугу');
    assert.notEqual(page.form.result?.success, true);
    page.answers.push({ method: 'POST', path: /services/, answer: LOST });
    await page.press('Додати послугу');
    assert.notEqual(page.form.result?.success, true);
    assert.ok(!page.notices.some(([type]) => type === 'success'));
});

test('no buttons without the right, and none in the first business', async t => {
    const catalogue = () => [{ id: 1, name: 'Шоу', category: 'show', priceType: 'fixed', pricePerChild: 250, durationMin: 0, isActive: true }];
    const plain = closing(t, await copyPage([], { manages: false }));
    assert.match(plain.$('#gradContent').textContent, /додає керівник/);
    for (const page of [plain, closing(t, await copyPage(catalogue(), { manages: false })), closing(t, await copyPage(catalogue(), { separateCopy: false })), closing(t, await openQuote())]) {
        for (const tab of ['constructor', 'settings']) {
            page.w.GradPage.switchTab(tab);
            await page.settle();
            for (const text of ['Додати послугу', 'Змінити', 'Сховати', 'Повернути']) assert.equal(page.button(text), undefined, `${tab}: ${text}`);
        }
        await page.w.GradPage.addService();
        assert.equal(page.count('POST', /services/), 0);
        assert.equal(page.sent.some(item => item.query.active === 'false' && !item.path.includes('quotes')) && page.saved.size === 0, false);
    }
});
