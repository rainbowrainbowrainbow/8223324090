'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'customers.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'js/customers-page.js'), 'utf8');
function harness(t, revenue = true) {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://crm.test/customers?businessContext=dar&minVisits=2' });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    const calls = [];
    Object.assign(context, {
        CrmState: { activeTab: 'list', page: 3, customers: [{ id: 12 }], filters: { search: 'Test family', birthdayMonth: 10, tag: '', sortBy: 'updated_at' } },
        canViewCustomerRevenue: () => revenue, showNotification: value => calls.push(value),
        customerBusinessContext: () => 'dar',
        hasVisitBound: value => value !== null && value !== undefined && value !== '',
        loadRepeatSales: () => calls.push('repeat'),
        loadDuplicates: () => calls.push('duplicates'), loadNps: () => calls.push('nps'),
        loadChildrenReview: () => calls.push('children-review'), loadBulkTab: () => calls.push('bulk')
    });
    const urlStart = source.indexOf('const CUSTOMER_TABS =');
    const urlEnd = source.indexOf('function readCustomerFiltersFromUrl(', urlStart);
    const a = source.indexOf('const CUSTOMER_TOOL_DESCRIPTIONS');
    const b = source.indexOf('async function refreshData()', a);
    vm.runInContext(source.slice(urlStart, urlEnd) + source.slice(a, b), context);
    context.bindCustomerSectionNavigation();
    return { dom, context, calls };
}
test('tools are grouped under analytics and data quality without changing legacy tab IDs', t => {
    const { dom } = harness(t);
    const d = dom.window.document;
    assert.deepEqual([...d.querySelectorAll('[aria-label="Аналітика"] [data-tab]')].map(el => el.dataset.tab), ['repeat', 'nps']);
    assert.deepEqual([...d.querySelectorAll('[aria-label="Якість даних"] [data-tab]')].map(el => el.dataset.tab), ['children-review', 'duplicates']);
    for (const link of d.querySelectorAll('.crm-tab')) {
        const url = new URL(link.href);
        assert.equal(url.searchParams.get('tab'), link.dataset.tab);
        assert.equal(url.searchParams.get('businessContext'), 'dar');
        assert.equal(url.searchParams.get('minVisits'), '2');
        assert.ok(d.getElementById(link.getAttribute('aria-controls')));
    }
});
for (const tab of ['repeat', 'nps', 'children-review', 'duplicates', 'bulk']) {
    test(`${tab} returns to the same search, birthday filter and page, restoring focus`, t => {
        const { dom, context } = harness(t);
        const d = dom.window.document;
        d.querySelector(`[data-tab="${tab}"]`).click();
        assert.equal(context.CrmState.activeTab, tab);
        // C-02: the open tool is part of the address, so F5 returns to it.
        assert.equal(new URL(dom.window.location.href).searchParams.get('tab'), tab);
        assert.equal(d.getElementById('customerToolIntro').hidden, false);
        assert.equal(d.querySelector(`[data-tab="${tab}"]`).getAttribute('aria-current'), 'page');
        d.getElementById('customerReturnToList').click();
        assert.equal(context.CrmState.activeTab, 'list');
        assert.equal(context.CrmState.page, 3);
        assert.equal(context.CrmState.filters.search, 'Test family');
        assert.equal(context.CrmState.filters.birthdayMonth, 10);
        assert.equal(context.CrmState.customers[0].id, 12);
        const back = new URL(dom.window.location.href).searchParams;
        assert.equal(back.has('tab'), false);
        assert.equal(back.get('q'), 'Test family');
        assert.equal(back.get('month'), '10');
        assert.equal(back.get('page'), '3');
        assert.equal(back.get('businessContext'), 'dar');
        assert.equal(d.activeElement.id, 'customerSearchInput');
        assert.equal(d.getElementById('customerToolIntro').hidden, true);
    });
}
test('modified click retains browser link behavior instead of switching the current view', t => {
    const { dom, context } = harness(t);
    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    dom.window.document.querySelector('[data-tab="nps"]').dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(context.CrmState.activeTab, 'list');
});

test('links follow the selected business even if the address has an older context', t => {
    const { dom, context } = harness(t);
    context.customerBusinessContext = () => 'event_genix';
    context.syncCustomerSectionNavigation('nps');
    for (const link of dom.window.document.querySelectorAll('.crm-tab')) {
        assert.equal(new URL(link.href).searchParams.get('businessContext'), 'event_genix');
    }
});

test('old links: rfm opens repeat sales and birthday tags become the month filter', t => {
    const { dom, context } = harness(t);
    dom.reconfigure({ url: 'https://crm.test/customers?tab=rfm&businessContext=dar&q=Test&tag=' + encodeURIComponent('Іменинники жовтня') + '&page=2' });
    Object.assign(context, {
        dateInputValue: value => String(value || '').slice(0, 10),
        parseCustomerVisitBound: value => (value === null || value === '' ? null : Number(value)),
        renderCustomerFilterControls() {}, renderCustomerSourceOptions() {}
    });
    const pieces = [
        ['function defaultCustomerFilters()', 'function '],
        ['function readCustomerFiltersFromUrl(', 'function resetCustomerBusinessScopedState('],
        ['const BIRTHDAY_MONTH_NAMES =', 'const BIRTHDAY_SYSTEM_TAGS'],
        ['function customerBirthdayMonthFromTag(', 'function customerBirthdayTagForMonth('],
        ['const CUSTOMER_FILTER_INPUT_IDS', 'function getCustomerActiveFilterChips(']
    ];
    vm.runInContext(pieces.map(([from, to]) => {
        const start = source.indexOf(from);
        const end = source.indexOf(to, start + from.length);
        assert.ok(start >= 0 && end > start, from);
        return source.slice(start, end);
    }).join('\n'), context);
    assert.equal(context.applyInitialCustomerQueryParams(), 'repeat');
    assert.equal(context.CrmState.filters.search, 'Test');
    assert.equal(context.CrmState.filters.birthdayMonth, 10);
    assert.equal(context.CrmState.filters.tag, '');
    assert.equal(context.CrmState.page, 2);
    assert.equal(dom.window.document.getElementById('customerSearchInput').value, 'Test');
});

test('hidden tools reject deep links with a Ukrainian notice and unknown tabs return to the list', t => {
    const { dom, context, calls } = harness(t);
    dom.window.document.querySelector('[data-tab="bulk"]').style.display = 'none';
    context.switchTab('bulk');
    assert.equal(context.CrmState.activeTab, 'list');
    assert.equal(calls[0], 'Цей розділ вам недоступний');
    assert.equal(calls.includes('bulk'), false);
    context.switchTab('rfm');
    assert.equal(context.CrmState.activeTab, 'repeat');
    context.switchTab('invalid');
    assert.equal(context.CrmState.activeTab, 'list');
});

test('each report filter has its own accessible name', t => {
    const dom = new JSDOM(fs.readFileSync(path.join(root, 'reports.html'), 'utf8'));
    t.after(() => dom.window.close());
    const filters = [...dom.window.document.querySelectorAll('select[id$="Filter"]')];
    assert.equal(filters.length, 6);
    const names = filters.map(field => field.getAttribute('aria-label')?.trim());
    assert.ok(names.every(Boolean));
    assert.equal(new Set(names).size, names.length);
});

test('repeat sales failure is visible and retry loads the list again', async t => {
    const { dom, context } = harness(t);
    const pieces = [
        ['const REPEAT_SALES_SEGMENTS =', 'const BIRTHDAY_MONTH_TITLES'],
        ['function repeatSalesOmniHref(', 'let customerDetailRequestSeq']
    ];
    vm.runInContext(pieces.map(([from, to]) => {
        const start = source.indexOf(from);
        return source.slice(start, source.indexOf(to, start));
    }).join('\n'), context);
    Object.assign(context, {
        escapeHtml: value => String(value ?? ''), formatDateOnly: value => value || '—',
        renderCustomerPhoneLink: value => String(value || ''),
        customerContextualizeHref: href => href,
        customerCrmContextHref: (route, params) => route + '?' + new URLSearchParams(params)
    });
    context.CrmState.repeatSalesSegment = 'lapsed';
    let attempts = 0;
    context.fetchRepeatSales = async segment => {
        attempts++;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return { segment, counts: { lapsed: 1, regular: 0 }, page: 1, pages: 1,
            customers: [{ id: 5, name: 'Fixture', phone: '+380500000002', pastBookings: 2, lastVisit: '2025-12-01' }] };
    };
    context.bindRepeatSalesTools();
    context.switchTab('repeat');
    await new Promise(resolve => setImmediate(resolve));
    const panel = dom.window.document.getElementById('tabRepeat');
    assert.ok(panel.querySelector('[role="alert"]'));
    assert.match(panel.textContent, /Не вдалося завантажити список/);
    assert.doesNotMatch(panel.textContent, /Failed to fetch/);
    panel.querySelector('[data-repeat-action="retry"]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.match(panel.textContent, /Fixture/);
    const regular = panel.querySelector('[data-repeat-segment="regular"]');
    regular.focus();
    regular.click();
    assert.equal(dom.window.document.activeElement, regular);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dom.window.document.activeElement, regular);
    assert.equal(regular.getAttribute('aria-selected'), 'true');
    assert.equal(regular.querySelector('.repeat-sales-segment-count').textContent, '0');
    regular.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(dom.window.document.activeElement.dataset.repeatSegment, 'lapsed');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(panel.querySelector('a.repeat-sales-write').getAttribute('href'), /^\/omni\?search=/);
});

test('list lookup failure preserves filters/page, clears stale rows and offers explicit retry', async t => {
    const { dom, context } = harness(t);
    Object.assign(context, {
        customerApiUrl: value => value, hasVisitBound: () => false, customerListTagParam: () => '',
        AbortController, fetch: async () => ({ ok: false, json: async () => ({ error: 'Fixture unavailable' }) }),
        renderCustomerTable: () => assert.fail('Failure must not render a successful list'),
        renderPagination: () => assert.fail('Failure must not render successful pagination')
    });
    const a = source.indexOf('async function fetchCustomers()');
    const b = source.indexOf('async function fetchStats()', a);
    vm.runInContext('let customersRequestController=null, customersRequestSeq=0;\n' + source.slice(a, b), context);
    assert.equal(await context.reloadCustomers(), false);
    const d = dom.window.document;
    assert.ok(d.querySelector('#customerTableBody [role="alert"]'));
    assert.ok(d.querySelector('[data-customers-retry]'));
    assert.equal(context.CrmState.page, 3);
    assert.equal(context.CrmState.filters.search, 'Test family');
    assert.equal(context.CrmState.customers[0].id, 12);
    assert.doesNotMatch(d.getElementById('customerTableBody').textContent, /Клієнтів не знайдено/);
});

function customerInitHarness(t, { role = 'senior_manager', initialTab = 'rfm' } = {}) {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://crm.test/customers?tab=' + initialTab });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    const calls = { permissions: [], data: [], decisions: [], shells: [], recoveries: [] };
    const user = { id: 73, name: 'Fixture manager', role };
    let resolvePermissions;
    const permissionResponse = new Promise(resolve => { resolvePermissions = resolve; });
    let initialize;
    const addEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type === 'DOMContentLoaded') initialize = listener;
        else addEventListener(type, listener, options);
    };
    vm.runInContext(source + '\nthis.customerInitState = CrmState;', context, { filename: 'js/customers-page.js' });
    dom.window.document.addEventListener = addEventListener;
    assert.equal(typeof initialize, 'function', 'The real customer page registers its initialization entrypoint');
    Object.assign(context, {
        AppState: { currentUser: null },
        initDarkMode() {},
        apiVerifyToken: async () => user,
        async hydrateActionPermissions(verifiedUser) {
            calls.permissions.push(verifiedUser);
            const permissions = await permissionResponse;
            context.AppState.authPermissions = permissions;
            return permissions;
        },
        canAccess(action) {
            calls.decisions.push({ action, permissions: context.AppState.authPermissions });
            return context.AppState.authPermissions?.capabilities?.['action:' + action]?.allowed === true;
        },
        showAuthenticatedPageShell: options => calls.shells.push(options),
        initCustomerBusinessContext() {},
        reloadCustomers: async () => { calls.data.push('customers'); },
        fetchStats: async () => { calls.data.push('stats'); },
        fetchCustomerTags: async () => { calls.data.push('tags'); },
        loadRepeatSales: async () => { calls.data.push('repeat'); },
        loadBulkTab() { calls.data.push('bulk'); },
        showNotification() {},
        maybeOpenCustomerCreateFromUrl: () => false,
        permissionFailureMessage: () => 'Fixture permission service unavailable',
        _escHtml: value => String(value),
        ensureAuthSessionRecoverySurface() {
            let surface = dom.window.document.getElementById('fixture-permission-recovery');
            if (!surface) {
                surface = dom.window.document.createElement('div');
                surface.id = 'fixture-permission-recovery';
                dom.window.document.body.appendChild(surface);
            }
            return surface;
        }
    });
    for (const name of [
        'syncCustomerActionsMenu', 'syncCustomerReadOnlyUi', 'bindCustomerActionsMenu',
        'bindCustomerFilterControls', 'renderCustomerFilterControls', 'bindChildrenReviewTools',
        'bindCustomerIdentityTools', 'bindCustomerEditTagTools', 'bindCustomerEditChildrenTools',
        'bindEntityModalSafeClose', 'bindCustomerEntityEscapeClose', 'renderTagFilters',
        'renderStats', 'openCustomerDeepLink'
    ]) context[name] = () => {};
    const authSource = fs.readFileSync(path.join(root, 'js/auth.js'), 'utf8');
    const recoveryStart = authSource.indexOf('function renderPermissionBootstrapError(');
    const recoveryEnd = authSource.indexOf('async function hydrateActionPermissions(', recoveryStart);
    assert.ok(recoveryStart >= 0 && recoveryEnd > recoveryStart);
    vm.runInContext(authSource.slice(recoveryStart, recoveryEnd), context, { filename: 'js/auth.js' });
    const renderRecovery = context.renderPermissionBootstrapError;
    context.renderPermissionBootstrapError = options => {
        calls.recoveries.push(options);
        return renderRecovery(options);
    };
    return { dom, context, calls, user, initialize, resolvePermissions };
}

for (const allowed of [true, false]) {
    test(`customer init waits for server revenue ${allowed ? 'allow' : 'deny'} and opens repeat sales from an old link`, async t => {
        const h = customerInitHarness(t);
        const initialized = h.initialize();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(h.calls.permissions, [h.user], 'Permissions are loaded for the verified account');
        assert.deepEqual(h.calls.decisions, [], 'Revenue visibility is not decided before server permissions arrive');
        assert.deepEqual(h.calls.data, [], 'Customer data requests wait for permission bootstrap');
        assert.deepEqual(h.calls.shells, [], 'The authenticated runtime is not marked ready while permissions are pending');
        const permissions = { capabilities: { 'action:view_revenue': { allowed } } };
        h.resolvePermissions(permissions);
        await initialized;
        await new Promise(resolve => setImmediate(resolve));
        const d = h.dom.window.document;
        // Repeat sales shows no money, so it no longer depends on revenue access.
        assert.equal(d.querySelector('[data-tab="repeat"]').style.display, '');
        assert.equal(d.getElementById('customerSpentHeader').style.display, allowed ? '' : 'none');
        assert.equal(h.context.customerInitState.activeTab, 'repeat');
        assert.deepEqual(h.calls.data, ['customers', 'stats', 'tags', 'repeat']);
        assert.equal(new URL(h.dom.window.location.href).searchParams.get('tab'), 'repeat');
        assert.ok(h.calls.decisions.every(decision => decision.permissions === permissions));
        assert.equal(h.calls.recoveries.length, 0);
    });
}

test('customer init permission failure stops data requests and renders the existing retry recovery', async t => {
    const h = customerInitHarness(t);
    const initialized = h.initialize();
    await new Promise(resolve => setImmediate(resolve));
    h.resolvePermissions(null);
    await initialized;
    assert.deepEqual(h.calls.permissions, [h.user]);
    assert.deepEqual(h.calls.decisions, [], 'Unavailable permissions must not masquerade as an authoritative deny');
    assert.deepEqual(h.calls.data, []);
    assert.equal(h.calls.shells.length, 1);
    assert.equal(h.calls.shells[0].markRuntimeReady, false);
    assert.equal(h.calls.recoveries.length, 1);
    assert.equal(h.calls.recoveries[0].overlay, true);
    assert.equal(typeof h.calls.recoveries[0].retry, 'function');
    const recovery = h.dom.window.document.querySelector('[data-permission-state="error"]');
    assert.ok(recovery);
    assert.equal(recovery.getAttribute('role'), 'alert');
    assert.match(recovery.textContent, /Fixture permission service unavailable/);
    assert.ok(recovery.querySelector('[data-permission-retry]'));
    assert.equal(h.context.customerInitState.activeTab, 'list');
});
test('C-10: reception does not see greetings or children review, and their deep links fall back to the list', async t => {
    const h = customerInitHarness(t, { role: 'reception', initialTab: 'bulk' });
    const initialized = h.initialize();
    await new Promise(resolve => setImmediate(resolve));
    h.resolvePermissions({ capabilities: { 'action:view_revenue': { allowed: false } } });
    await initialized;
    await new Promise(resolve => setImmediate(resolve));
    const d = h.dom.window.document;
    assert.equal(d.querySelector('[data-tab="bulk"]').style.display, 'none');
    assert.equal(d.querySelector('[data-tab="children-review"]').style.display, 'none');
    assert.equal(d.querySelector('[data-tab="repeat"]').style.display, '');
    assert.equal(h.context.customerInitState.activeTab, 'list');
    assert.equal(h.calls.data.includes('bulk'), false);
});
