'use strict';

// From a number on the dashboard to the list behind it: the filter is visible, says why and is cleared alone.
// Run from the repo root with Playwright. The browser never contacts a server; every name is invented.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const requirePlaywright = require('../helpers/playwright');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');

const origin = 'https://fixture.test';
const user = { id: 901, username: 'fixture', name: 'Фікстура', role: 'creator', business_contexts: ['event_genix', 'dar'], default_business_context: 'event_genix' };
const snapshot = buildCapabilitySnapshot(user);
const permissions = { role: user.role, roles: [user.role], pages: snapshot.pages, actions: snapshot.actions, capabilities: snapshot.decisions, capabilityCatalog: snapshot.catalog };
let browser;
before(async () => { browser = await requirePlaywright()[process.env.DASH_BROWSER || 'chromium'].launch({ timeout: 120000 }); });
after(async () => browser?.close());

function fixtureTasks() {
    return [[1, 'mine', 'overdue'], [2, 'mine', 'overdue'], [3, 'mine'], [4, 'team', 'overdue'], [5, 'team'], [6, 'team', 'overdue', 'booking']]
        .map(([id, who, when, source = 'manual']) => ({
            id, version: 1, title: 'Задача ' + id, status: 'todo', priority: 'normal', category: 'admin', visibility: 'team', taskMode: 'work',
            date: when === 'overdue' ? '2026-01-10' : '2099-01-10', overdue: when === 'overdue', mine: who === 'mine', source_type: source,
            owner_user_id: who === 'mine' ? user.id : 902, owner_name: who === 'mine' ? user.name : 'Колега', business_context: 'event_genix'
        }));
}

async function openTasks(t, query, { width = 1440, height = 900, failTotal = false } = {}) {
    const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block', timezoneId: 'Europe/Kyiv' });
    t.after(() => page.close());
    page.setDefaultTimeout(8000);
    const state = { tasks: fixtureTasks(), requests: [], errors: [], failTotal };
    page.on('pageerror', error => state.errors.push(error.message));
    await page.addInitScript(account => {
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify(account));
        localStorage.setItem('pzp_dark_mode', 'false');
    }, { ...user, permissions });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        const q = url.searchParams;
        if (url.pathname.startsWith('/api/')) {
            const json = { success: true, user, users: [], preferences: {}, permissions: {}, capabilities: {}, alerts: [], templates: [] };
            if (url.pathname === '/api/auth/permissions') Object.assign(json, permissions);
            if (url.pathname === '/api/tasks') {
                state.requests.push(Object.fromEntries(q));
                if (state.failTotal && q.get('limit') === '1') return route.fulfill({ status: 500, json: { success: false } });
                const match = state.tasks.filter(task => (!q.get('search') || task.title.includes(q.get('search')))
                    && (q.get('mine') !== '1' || task.mine)
                    && (q.get('dashboardFilter') !== 'my-overdue' || (task.mine && task.overdue))
                    && (q.get('dashboardFilter') !== 'team-overdue' || task.overdue)
                    && (q.get('source_type') !== 'booking' || (task.source_type === 'booking' && task.overdue)));
                json.tasks = match.slice(0, Number(q.get('limit')));
                json.pagination = { page: 1, limit: Number(q.get('limit')), total: match.length, hasMore: false, nextPage: null };
            }
            return route.fulfill({ json });
        }
        const file = path.resolve(url.pathname === '/tasks' ? 'tasks.html' : url.pathname.slice(1));
        if (!file.startsWith(process.cwd() + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    await page.goto(origin + '/tasks?' + query, { waitUntil: 'domcontentloaded' });
    const strip = page.locator('#taskDashboardFilter');
    const ids = () => page.locator('#boardContent [data-task-id]').evaluateAll(nodes => [...new Set(nodes.map(node => Number(node.dataset.taskId)))].sort());
    const stripSays = pattern => page.waitForFunction(source => new RegExp(source).test(document.querySelector('#taskDashboardFilter')?.innerText.replace(/\s+/g, ' ').trim() || ''), pattern.source);
    return { page, state, strip, ids, stripSays, params: () => new URL(page.url()).searchParams };
}

for (const width of [1440, 390]) test(`my overdue tasks: visible filter, reload, one click, back (${width})`, async t => {
    const { page, state, strip, ids, stripSays, params } = await openTasks(t, 'dashboardFilter=my-overdue&businessContext=event_genix', { width });
    await stripSays(/^2 із 3 · Фільтр із дашборду .*строк яких минув Показати всі$/);
    assert.deepEqual(await ids(), [1, 2]);
    const box = await strip.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width, 'the strip fits the screen');
    assert.equal(await strip.getByRole('button', { name: 'Показати всі' }).isVisible(), true);
    if (process.env.DASH_PROOF_DIR) await page.screenshot({ path: path.join(process.env.DASH_PROOF_DIR, `tasks-filter-${width}.png`) });

    // The person narrows the list further; then only the filter of the dashboard goes away.
    if (width < 700) await page.locator('[data-task-phone-filters]').click();
    await page.locator('[data-task-center-query="search"]').fill('Задача');
    await page.waitForFunction(() => new URL(location.href).searchParams.get('search') === 'Задача');
    await stripSays(/^2 із 3 · /);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await stripSays(/^2 із 3 · /);
    assert.deepEqual(await ids(), [1, 2]);
    await strip.getByRole('button', { name: 'Показати всі' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#boardContent [data-task-id="3"]').length > 0);
    assert.deepEqual(await ids(), [1, 2, 3], 'my tasks, not the tasks of the whole team');
    assert.equal(params().has('dashboardFilter'), false);
    assert.equal(params().get('search'), 'Задача', 'the filter of the person stays');
    assert.equal(state.requests.at(-1).businessContext, 'event_genix');
    assert.doesNotMatch(await strip.innerText(), /дашборд/i);

    await page.goBack();
    await stripSays(/^2 із 3 · Фільтр із дашборду/);
    assert.deepEqual(await ids(), [1, 2]);
    assert.deepEqual(state.errors, []);
});

test('the counters follow the data and an empty list keeps the way out', async t => {
    const { page, state, strip, ids, stripSays } = await openTasks(t, 'dashboardFilter=my-overdue&businessContext=event_genix');
    await stripSays(/^2 із 3 · /);
    state.tasks = state.tasks.filter(task => task.id !== 1);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('crm:tasks-updated', { detail: {} })));
    await stripSays(/^1 із 2 · /);
    state.tasks = state.tasks.filter(task => task.id !== 2);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await stripSays(/^0 із 1 · Фільтр із дашборду/);
    assert.deepEqual(await ids(), []);
    await strip.getByRole('button', { name: 'Показати всі' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#boardContent [data-task-id="3"]').length > 0);
});

test('team overdue and booking preparation open their own lists', async t => {
    const team = await openTasks(t, 'dashboardFilter=team-overdue&businessContext=event_genix');
    await team.stripSays(/^4 із 6 · Фільтр із дашборду лише задачі, строк яких минув/);
    assert.deepEqual(await team.ids(), [1, 2, 4, 6]);
    const prep = await openTasks(t, 'source_type=booking&overdue=1&businessContext=event_genix');
    await prep.stripSays(/^1 із 6 · Фільтр із дашборду лише прострочена підготовка/);
    assert.deepEqual(await prep.ids(), [6]);
    await prep.strip.getByRole('button', { name: 'Показати всі' }).click();
    await prep.page.waitForFunction(() => document.querySelectorAll('#boardContent [data-task-id="5"]').length > 0);
    for (const key of ['source_type', 'overdue', 'dashboardFilter']) assert.equal(prep.params().has(key), false);
});

test('an unknown total does not become a wrong number', async t => {
    const { stripSays, ids, state } = await openTasks(t, 'dashboardFilter=my-overdue&businessContext=event_genix', { failTotal: true });
    await stripSays(/^2 · Фільтр із дашборду/);
    assert.deepEqual(await ids(), [1, 2]);
    assert.deepEqual(state.errors, []);
});
