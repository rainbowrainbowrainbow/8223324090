'use strict';

// Run from the repo root with Playwright. The browser never contacts a server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
let browser;
before(async () => { browser = await chromium.launch({ timeout: 120000 }); });
after(async () => browser?.close());
const origin = 'https://fixture.test';
const leads = [
    [1, 'new', 49], [2, 'contacted', 60], [3, 'new', 48], [4, 'new', 4],
    [5, 'new', 80, 'spam'], [6, 'new', 80, 'quality', true],
    [7, 'completed', 60], [8, 'new', 60, 'quality', false, 'dar']
].map(([id, pipeline_stage, hours, lead_type = 'quality', is_test = false, business_context = 'event_genix']) => ({
    id, pipeline_stage, lead_type, hours, is_test, business_context, client_name: 'Fixture ' + id,
    source: is_test ? 'test' : 'direct', created_at: '2025-04-01T10:00:00.000Z'
}));

async function openDashboard(browser, width, mode = 'funnel', business = 'event_genix') {
    const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block', timezoneId: 'Europe/Kyiv' });
    page.setDefaultTimeout(45000);
    page.setDefaultNavigationTimeout(120000);
    const user = { id: 901, username: 'fixture', role: 'creator', business_contexts: ['event_genix', 'dar'], default_business_context: business };
    const errors = [];
    const requests = [];
    const registry = [
        ['quick_stats', 'Швидка статистика'], ['funnel', 'Воронка'], ['tasks', 'Задачі'],
        ['weather', 'Погода'], ['alerts', 'Сповіщення']
    ].map(([type, title]) => ({ type, title, available: type !== 'funnel' || mode === 'funnel' }));
    const widgets = mode === 'funnel' ? ['quick_stats', 'funnel'] : ['quick_stats'];
    page.on('pageerror', error => { errors.push(error.message); console.log('pageerror', error.message); });
    await page.addInitScript(({ account, denied }) => {
        localStorage.setItem('pzp_token', 'synthetic');
        localStorage.setItem('pzp_current_user', JSON.stringify(account));
        document.addEventListener('DOMContentLoaded', () => {
            window.apiVerifyToken = async () => ({ ...account, businessContext: account.default_business_context });
            window.hydrateBusinessOperatingProfile = window.hydrateActionPermissions = async () => ({});
            window.enforceCurrentPageAccess = window.canAccess = window.canAccessPage = () => true;
            window.resolveCapability = (_, key) => ({ allowed: !(denied && key === '/sales-funnel') });
        });
    }, { account: user, denied: mode === 'denied' });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        const q = url.searchParams;
        const routePath = url.pathname;
        if (routePath.startsWith('/api/')) {
            const json = { success: true, user, users: [], stats: {}, data: {} };
            if (routePath === '/api/dashboard/config') {
                json.config = { widgets, layout: {} };
                json.widgetCatalog = { registry, defaults: widgets };
                json.widgetAccess = registry.filter(entry => entry.available).map(entry => entry.type);
            }
            if (routePath === '/api/dashboard/widgets/funnel') {
                const waitingAction = business === 'dar' ? 1 : 2;
                const funnelInsights = { total: 4, waitingAction, href: '/sales-funnel',
                    stages: [{ stage: 'new', total: 3, waitingAction: 1 }, { stage: 'contacted', total: 1, waitingAction: 1 }] };
                json.data = { funnelInsights, meta: { funnelInsights, sourceStates: { funnel: 'ready' } } };
            }
            if (routePath === '/api/dashboard/widgets/quick_stats') {
                json.data = { bookingsToday: 3, coldLeads: 1, links: { coldLeads: '/sales-funnel?stage=new' } };
            }
            if (routePath === '/api/leads/stats') {
                json.salesOpenTotal = business === 'dar' ? 1 : 4;
                json.allTotal = business === 'dar' ? 1 : 6;
                json.classificationStats = { spam: business === 'dar' ? 0 : 1 };
            }
            if (routePath === '/api/leads') {
                requests.push(q);
                json.leads = leads.filter(l => l.business_context === q.get('businessContext')
                    && (!q.get('pipeline_stage') || l.pipeline_stage === q.get('pipeline_stage'))
                    && (!q.get('lead_type') || l.lead_type === q.get('lead_type'))
                    && (!q.has('attention') || (q.get('attention') === 'stale_contact_48h' && l.hours > 48))
                    && (q.get('lifecycle') !== 'active' || l.pipeline_stage !== 'completed')
                    && (!q.get('search') || l.client_name.includes(q.get('search')))
                    && (!q.has('exclude_test') || !l.is_test));
                json.pagination = { total: json.leads.length, hasMore: false };
            }
            return route.fulfill({ json });
        }
        const file = path.resolve(({ '/dashboard': 'dashboard.html', '/sales-funnel': 'leads.html' })[routePath] || routePath.slice(1));
        if (!file.startsWith(process.cwd() + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
        return route.fulfill({ path: file });
    });
    await page.goto(origin + '/dashboard?businessContext=' + business, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-kpi="bookings"] strong').getByText('3', { exact: true }).waitFor();
    return { page, requests, errors };
}

async function capture(page, name) {
    if (process.env.DASH_PROOF_DIR) await page.screenshot({ path: path.join(process.env.DASH_PROOF_DIR, name + '.png') });
}

async function widgetCheck(page, filter, expected) {
    const buttons = page.locator('[data-settings-widget-filter]');
    const visible = await page.locator('.settings-widget-item:visible').evaluateAll(items => items.map(item => item.dataset.widget));
    const count = await page.locator('#settingsWidgetActiveCount').innerText();
    const pressed = await buttons.evaluateAll(items => items.filter(item => item.getAttribute('aria-pressed') === 'true').map(item => item.dataset.settingsWidgetFilter));
    console.log({ filter, visible, count, pressed });
    assert.deepEqual(visible, expected);
    assert.equal(count, expected.length + '/5');
    assert.deepEqual(pressed, [filter]);
    assert.equal(await page.locator('#settingsWidgetEmptyState').isVisible(), !expected.length);
}

for (const width of [1440, 390]) {
    test('DASH-001 visible rows and keyboard filters at ' + width, async t => {
        const { page, errors } = await openDashboard(browser, width);
        t.after(() => page.close());
        await page.locator('#dashboardCustomizeButton').click();
        const select = key => page.locator('[data-settings-widget-filter="' + key + '"]');
        await select('active').press('Enter');
        await capture(page, 'widgets-' + width);
        await widgetCheck(page, 'active', ['quick_stats', 'funnel']);
        await select('inactive').click();
        await widgetCheck(page, 'inactive', ['tasks', 'weather', 'alerts']);
        const search = page.locator('#settingsWidgetSearch');
        await search.fill('пОг');
        await widgetCheck(page, 'inactive', ['weather']);
        await page.locator('[data-widget="weather"].settings-widget-item input[type="checkbox"]').click();
        await widgetCheck(page, 'inactive', []);
        await select('all').click();
        await widgetCheck(page, 'all', ['weather']);
        await search.clear();
        await widgetCheck(page, 'all', ['quick_stats', 'funnel', 'tasks', 'weather', 'alerts']);
        assert.equal(await page.locator('.settings-widget-item input:checked').count(), 3);
        assert.deepEqual(errors, []);
    });
}

for (const [mode, width, business, ids] of [
    ['funnel', 1440, 'event_genix', [1, 2]], ['funnel', 390, 'dar', [8]],
    ['quick', 390, 'event_genix', [1]], ['denied', 1440, 'event_genix', []]
]) {
    test('DASH-003 ' + mode + ' at ' + width + ' in ' + business, async t => {
        const { page, requests, errors } = await openDashboard(browser, width, mode, business);
        t.after(() => page.close());
        const kpi = page.locator('[data-kpi="' + (mode === 'funnel' ? 'leads_waiting' : 'cold_leads') + '"]');
        await kpi.locator('strong').getByText(String(ids.length || 1), { exact: true }).waitFor();
        const href = await kpi.getAttribute('href');
        console.log({ mode, href });
        if (mode === 'denied') {
            assert.equal(href, null);
            return;
        }
        await kpi.click();
        await page.waitForURL('**/sales-funnel**', { waitUntil: 'domcontentloaded' });
        const q = new URL(page.url()).searchParams;
        const count = page.locator('#leadResultCount');
        await page.waitForFunction(() => /\d/.test(document.querySelector('#leadResultCount')?.textContent || ''));
        await capture(page, mode + '-' + width);
        console.log({ result: await count.textContent(), filters: (await page.locator('#leadsExplainability').innerText()).trim() });
        assert.equal(q.get('attention'), 'stale_contact_48h');
        assert.equal(q.get('lifecycle'), 'active');
        assert.equal(q.get('pipeline_stage'), mode === 'quick' ? 'new' : null);
        assert.equal(new URL(href, origin).searchParams.get('businessContext'), business);
        // The shell omits the implicit default business from the page URL.
        assert.equal(await page.evaluate(() => window.CrmBusinessContext.scope().activeContext), business);
        assert.equal(q.has('event_date'), false);
        assert.equal(q.get('dashboardFilter'), 'stale_contact_48h');
        assert.ok(requests.length && requests.every(p => p.get('lead_type') === 'quality' && p.get('attention') === q.get('attention')
            && p.get('lifecycle') === 'active' && p.get('exclude_test') === '1' && p.get('businessContext') === business));
        const cards = page.locator('.kanban-card[data-id]');
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(n => Number(n.dataset.id)).sort()), ids);
        assert.match(await count.textContent(), new RegExp(' ' + ids.length + '$'));
        const summary = page.locator('#leadsExplainability');
        assert.match(await summary.innerText(), /дашборд/i);
        assert.match(await summary.innerText(), /48 год/);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await cards.first().waitFor();
        assert.equal(await cards.count(), ids.length);
        if (ids.length > 1) {
            await page.locator('#leadsFiltersToggle').click();
            await page.locator('#leadsStageFilter').selectOption('new');
            await page.waitForFunction(() => document.querySelector('#leadResultCount')?.textContent.endsWith(' 1'));
            assert.equal(new URL(page.url()).searchParams.get('attention'), 'stale_contact_48h');
            assert.equal(await cards.count(), 1);
        }
        await summary.getByRole('button', { name: 'Показати всі' }).click();
        await page.waitForFunction(total => document.querySelectorAll('.kanban-card[data-id]').length === total, business === 'dar' ? 1 : 4);
        await page.locator('[data-lead-queue-summary-item="active"][aria-pressed="true"]').waitFor();
        const reset = new URL(page.url()).searchParams;
        for (const key of ['attention', 'lifecycle', 'dashboardFilter', 'pipeline_stage', 'lead_type']) assert.equal(reset.has(key), false);
        assert.equal(await page.evaluate(() => window.CrmBusinessContext.scope().activeContext), business);
        assert.equal(reset.has('lead_queue'), false, 'preserve the base sales queue');
        assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(n => Number(n.dataset.id)).sort()), business === 'dar' ? [8] : [1, 2, 3, 4]);
        // «Назад» returns the list of the dashboard number, «Вперед» the full one.
        const shows = (total, filtered) => page.waitForFunction(([wanted, named]) => document.querySelectorAll('.kanban-card[data-id]').length === wanted
            && /дашборд/i.test(document.querySelector('#leadsExplainability')?.textContent || '') === named, [total, filtered]);
        await page.goBack();
        await shows(1, true);
        assert.equal(new URL(page.url()).searchParams.get('dashboardFilter'), 'stale_contact_48h');
        assert.equal(requests.at(-1).get('attention'), 'stale_contact_48h');
        await page.goForward();
        await shows(business === 'dar' ? 1 : 4, false);
        // What was typed into the full list does not narrow the list of the number.
        await page.locator('#leadsSearch').fill('Nobody');
        await shows(0, false);
        await page.goBack();
        await shows(1, true);
        assert.equal(await page.locator('#leadsSearch').inputValue(), '');
        await page.goForward();
        await shows(0, false);
        assert.equal(await page.locator('#leadsSearch').inputValue(), 'Nobody');
        await page.locator('#leadsSearch').fill('');
        await shows(business === 'dar' ? 1 : 4, false);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await cards.first().waitFor();
        assert.equal(await cards.count(), business === 'dar' ? 1 : 4);
        assert.equal(requests.at(-1).get('businessContext'), business);
        assert.equal(requests.at(-1).has('attention'), false);
        assert.equal(requests.at(-1).get('exclude_test'), '1');
        await capture(page, 'clear-' + mode + '-' + width);
        assert.doesNotMatch(await summary.innerText(), /дашборд/i);
        assert.deepEqual(errors, []);
    });
}
