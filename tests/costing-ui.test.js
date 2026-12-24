'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('finance.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const source = read('js/finance-costing.js');

const TEMPLATE = { id: 1, name: 'Майстер-клас', kind: 'service' };
const VERSION = { id: 11, version_number: 1, effective_from: '2026-01-01', definition: { revenueBasis: 'unit', revenueRateMinor: '10000',
    lines: [{ code: 'gift', label: 'Подарунок', basis: 'unit', rateMinor: '2000' }] } };
const CALCULATION = { revenueMinor: '100000', grossRevenueMinor: '100000', discountMinor: '0', directCostMinor: '20000',
    contributionMinor: '80000', marginBps: 8000, breakEvenParticipants: 4, lines: [], inputs: { participants: 6, paidParticipants: 4 } };
const plan = id => ({ id, execution_kind: 'service', execution_label: `План ${id}`, execution_date: '2026-12-01',
    template_name: 'Майстер-клас', revenue_minor: '100000', direct_cost_minor: '20000', contribution_minor: '80000' });
const side = status => ({ status, confirmedMinor: '100', estimateMinor: null, confirmedSources: 1, estimateSources: 0 });
const summary = (status = 'complete') => ({ planned: { revenueMinor: '100000', directCostMinor: '20000', contributionMinor: '80000' },
    revenue: side(status), directCost: side(status), actualComplete: false, actualContributionMinor: null, contributionVarianceMinor: null });

function fixture(t, routes = {}) {
    const dom = new JSDOM(html, { url: 'http://localhost/finance?costSection=plan', runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.requestAnimationFrame = () => 0;
    window.escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    let keys = 0;
    Object.defineProperty(window, 'crypto', { value: { randomUUID: () => `key-${++keys}` } });
    const requests = [];
    const defaults = {
        'GET /templates': () => ({ templates: [TEMPLATE] }),
        'GET /templates/1': () => ({ template: TEMPLATE, versions: [VERSION] }),
        'GET /plans': () => ({ plans: [], hasMore: false }),
        'GET /actual/plans/summaries': () => ({ plans: [] }),
        'GET /actual/groups': () => ({ groups: [] }),
        'POST /preview': () => ({ calculation: CALCULATION, version: VERSION })
    };
    window.apiRequest = async (method, url, body) => {
        const parsed = new URL(url, 'http://localhost');
        const key = `${method} ${parsed.pathname.replace('/api/finance/costing', '')}`;
        requests.push({ key, query: parsed.search, body: body && JSON.parse(JSON.stringify(body)) });
        const handler = routes[key] || defaults[key];
        if (!handler) {
            if (/^GET \/actual\/plans\/\d+$/.test(key)) return { target: plan(1), summary: summary(), sources: [], completions: [] };
            throw new Error(`Unexpected request ${key}`);
        }
        return handler({ query: parsed.searchParams, body });
    };
    window.eval(source);
    const el = id => window.document.getElementById(id);
    const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve)); };
    return { window, el, requests, settle, count: key => requests.filter(item => item.key === key).length,
        last: key => requests.filter(item => item.key === key).at(-1) };
}

test('every costing refusal reaches the person in Ukrainian', t => {
    const { window } = fixture(t);
    const files = ['routes/finance-costing.js', 'routes/finance-costing-actual.js', 'routes/finance-costing-management.js',
        ...fs.readdirSync(path.join(root, 'services')).filter(name => /^costing.*\.js$/.test(name)).map(name => `services/${name}`)];
    const messages = new Set();
    const pattern = /(?:Error|conflict|missing|invalid|notFound)\(\s*(['"`])((?:(?!\1)[^\\]|\\.)+)\1|error:\s*(['"])((?:(?!\3).)+)\3/g;
    for (const file of files) {
        for (const match of read(file).matchAll(pattern)) messages.add(match[2] || match[4]);
    }
    assert.ok(messages.size > 90, `only ${messages.size} messages were found`);
    const fallback = window.CostingWorkspace.friendlyError('Something nobody has written yet');
    const untranslated = [];
    for (const raw of messages) {
        const message = raw.replace(/\$\{[^}]*max[^}]*\}/gi, '1000').replace(/\$\{[^}]*\}/g, 'amountMinor');
        const shown = window.CostingWorkspace.friendlyError(message);
        if (!/[а-яіїєґ]/i.test(shown) || shown === fallback || /undefined|Одне з полів/.test(shown)) untranslated.push(raw);
    }
    assert.deepEqual(untranslated, []);
    assert.equal(window.CostingWorkspace.friendlyError('Дані ще завантажуються'), 'Дані ще завантажуються');
});

test('an empty line quantity follows the units sold and break-even names the free guests', async t => {
    const f = fixture(t);
    await f.window.CostingWorkspace.load();
    await f.settle();
    f.el('costTemplateSelect').value = '1';
    f.el('costTemplateSelect').dispatchEvent(new f.window.Event('change'));
    await f.settle();
    const quantity = f.el('costLineQuantities').querySelector('[data-line-quantity]');
    assert.equal(quantity.value, '');
    assert.equal(quantity.placeholder, 'як одиниць продажу');
    f.el('costUnits').value = '10';
    f.el('costPreview').click();
    await f.settle();
    assert.deepEqual(f.last('POST /preview').body.inputs.lineQuantities, {});
    assert.match(f.el('costPreviewResult').textContent, /4 платних учасників, якщо безкоштовних залишиться стільки ж \(2\)/);
    quantity.value = '3';
    f.el('costPreview').click();
    await f.settle();
    assert.deepEqual(f.last('POST /preview').body.inputs.lineQuantities, { gift: 3 });
});

test('retrying a save after a lost answer keeps the same key and does not report an error', async t => {
    let attempts = 0;
    const f = fixture(t, { 'POST /plans': () => {
        attempts += 1;
        throw new Error(attempts === 1 ? 'Failed to fetch' : 'This plan was already saved; refresh the list before retrying');
    } });
    await f.window.CostingWorkspace.load();
    await f.settle();
    f.el('costTemplateSelect').value = '1';
    f.el('costTemplateSelect').dispatchEvent(new f.window.Event('change'));
    await f.settle();
    f.el('costExecutionLabel').value = 'Група Сонечко';
    f.el('costPreview').click();
    await f.settle();
    f.el('costSavePlan').click();
    await f.settle();
    assert.equal(f.el('costSavePlan').disabled, false);
    f.el('costSavePlan').click();
    await f.settle();
    const keys = f.requests.filter(item => item.key === 'POST /plans').map(item => item.body.clientKey);
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    assert.equal(f.el('costSavePlan').disabled, true);
    assert.match(f.el('costStatus').textContent, /уже збережено раніше/);
});

test('a double click on «save template» sends one request', async t => {
    let release;
    const f = fixture(t, { 'POST /templates': () => new Promise(resolve => { release = () => resolve({ template: TEMPLATE, version: VERSION }); }) });
    await f.window.CostingWorkspace.load();
    await f.settle();
    f.el('costTemplateSelect').value = '';
    f.el('costTemplateSelect').dispatchEvent(new f.window.Event('change'));
    await f.settle();
    f.el('costTemplateName').value = 'Новий';
    f.el('costRevenueRate').value = '100';
    if (!f.el('costLines').children.length) f.el('costAddLine').click();
    f.el('costLines').querySelectorAll('input').forEach(input => { if (!input.value) input.value = input.type === 'number' ? '1' : '10'; });
    f.el('costSaveTemplate').click();
    f.el('costSaveTemplate').click();
    await f.settle();
    assert.equal(f.count('POST /templates'), 1, f.el('costStatus').textContent);
    assert.equal(f.el('costSaveTemplate').disabled, true);
    release();
    await f.settle();
    assert.equal(f.el('costSaveTemplate').disabled, false);
});

const pages = { 'GET /plans': ({ query }) => query.get('offset') === '2'
    ? { plans: [plan(3)], hasMore: false } : { plans: [plan(5), plan(4)], hasMore: true } };

test('older plans open on demand and keep the boxes already ticked', async t => {
    const f = fixture(t, pages);
    await f.window.CostingWorkspace.load();
    await f.settle();
    assert.equal(f.el('costPlanList').querySelectorAll('[data-cost-plan-id]').length, 2);
    f.el('costGroupMembers').querySelector('[data-plan-id="4"] [data-include-cost]').checked = true;
    f.el('costPlanList').querySelector('[data-cost-more-plans]').click();
    await f.settle();
    assert.equal(f.el('costPlanList').querySelectorAll('[data-cost-plan-id]').length, 3);
    assert.equal(f.el('costPlanList').querySelector('[data-cost-more-plans]'), null);
    assert.equal(f.last('GET /actual/plans/summaries').query, '?offset=2');
    assert.equal(f.el('costGroupMembers').querySelector('[data-plan-id="4"] [data-include-cost]').checked, true);
    assert.equal(f.el('costGroupMembers').querySelector('[data-plan-id="4"] [data-include-revenue]').checked, false);
});

test('editing a group keeps an old member that is not on the loaded page, and its fact can be confirmed', async t => {
    const member = (id, status) => ({ planId: id, execution_label: `Давній план ${id}`, execution_date: '2025-01-01',
        include_plan_revenue: true, include_plan_direct_cost: true, summary: summary(status) });
    let status = 'missing';
    const f = fixture(t, { ...pages,
        'GET /actual/groups': () => ({ groups: [{ id: 7, label: 'Курс', kind: 'course' }] }),
        'GET /actual/groups/7': () => ({ group: { id: 7, label: 'Курс' }, revision: 3, members: [member(5, 'complete'), member(1, status)],
            summary: summary(), history: [], completions: [], sources: [] }),
        'POST /actual/groups/7/revisions': () => ({ success: true, revision: 4 }),
        'POST /actual/groups/7/completions': () => ({ success: true }) });
    await f.window.CostingWorkspace.load();
    await f.settle();
    const open = async () => {
        f.el('costGroupSelect').value = '7';
        f.el('costGroupSelect').dispatchEvent(new f.window.Event('change'));
        await f.settle();
    };
    await open();
    assert.equal(f.el('costGroupCompletion').hidden, true, 'an unverified member keeps the group open');
    assert.match(f.el('costGroupSummary').textContent, /Давній план 1/);
    assert.match(f.el('costGroupEditMembers').textContent, /Давній план 1/);
    f.el('costPlanList').querySelector('[data-cost-more-plans]').click();
    await f.settle();
    f.el('costGroupEditMembers').querySelector('[data-plan-id="4"] [data-include-cost]').checked = true;
    f.el('costGroupRevisionReason').value = 'Додано заняття';
    f.el('costSaveGroupRevision').click();
    await f.settle();
    const saved = f.last('POST /actual/groups/7/revisions').body.members.map(item => String(item.planId)).sort();
    assert.deepEqual(saved, ['1', '4', '5']);

    status = 'complete';
    await open();
    assert.equal(f.el('costGroupCompletion').hidden, false);
    f.el('costCompleteGroup').click();
    await f.settle();
    assert.equal(f.count('POST /actual/groups/7/completions'), 0, 'a reason is required');
    f.el('costGroupCompletionReason').value = 'Звірено чеки';
    f.el('costCompleteGroup').click();
    await f.settle();
    assert.deepEqual(f.requests.filter(item => item.key === 'POST /actual/groups/7/completions').map(item => item.body), [
        { category: 'revenue', isComplete: true, expectedRevision: 3, reason: 'Звірено чеки' },
        { category: 'direct_cost', isComplete: true, expectedRevision: 3, reason: 'Звірено чеки' }
    ]);
});

test('a business change clears the previous plans and ignores their late answer', async t => {
    let release = null;
    const f = fixture(t, {
        'GET /plans': () => release === null
            ? { plans: [plan(1)], hasMore: false }
            : new Promise(resolve => { release = () => resolve({ plans: [plan(1)], hasMore: false }); })
    });
    await f.window.CostingWorkspace.load(); await f.settle();
    assert.match(f.el('costPlanList').textContent, /План 1/);
    release = false;
    const late = f.window.CostingWorkspace.load(); await f.settle();
    f.window.CostingWorkspace.reset(); await f.settle();
    assert.doesNotMatch(f.el('costPlanList').textContent, /План 1/);
    assert.equal(f.el('costActualPlan').value, '');
    release(); await late; await f.settle();
    assert.doesNotMatch(f.el('costPlanList').textContent, /План 1/);
    assert.equal(f.el('costActualPlan').value, '');
});
