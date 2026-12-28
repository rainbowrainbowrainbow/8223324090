'use strict';

// Clients audit 2026-12-11, stream S3: customer list, URL state and tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'customers.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'js/customers-page.js'), 'utf8');
const route = fs.readFileSync(path.join(root, 'routes/customers.js'), 'utf8');

function page(t, url = 'https://crm.test/customers?businessContext=dar') {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    context.PhoneNormalize = require('../js/phone-normalize');
    context.customerChannelIssue = require('../js/customer-channel-validation');
    const notices = [];
    const addEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type !== 'DOMContentLoaded') addEventListener(type, listener, options);
    };
    vm.runInContext(source + '\nthis.__state = () => CrmState;', context, { filename: 'js/customers-page.js' });
    dom.window.document.addEventListener = addEventListener;
    Object.assign(context, {
        AppState: { currentUser: { id: 1, role: 'manager' } },
        formatDateOnly: value => {
            const text = String(value || '').slice(0, 10);
            return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text.split('-').reverse().join('.') : '—';
        },
        formatDate: value => String(value || ''),
        formatMoney: value => `${value} грн`,
        showNotification: (...args) => notices.push(args),
        canAccess: () => true,
        customerBusinessContext: () => 'dar'
    });
    return { dom, context, doc: dom.window.document, state: context.__state(), notices };
}

test('EG-C31/32/33 switching channels starts an empty field, restores the draft and points at the invalid row', t => {
    const { context, doc, dom } = page(t);
    context.setCustomerEditingChannels([{channel: 'instagram', handle: '@trial'}]);
    context.renderCustomerEditChannels();
    context.bindCustomerChannelTools();
    const type = doc.querySelector('.customer-channel-type');
    type.value = 'email';
    type.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const input = doc.querySelector('.customer-channel-value');
    assert.equal(input.value, '');
    input.value = '@trial';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(context.validateCustomerContacts({ focus: true }), false);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(doc.getElementById(input.getAttribute('aria-describedby')).textContent);
    input.value = 'qa@example.com';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(input.hasAttribute('aria-invalid'), false);
    context.setCustomerEditingChannels([{channel: 'email', handle: input.value}, {channel: 'email', handle: 'QA@EXAMPLE.COM'}]);
    context.renderCustomerEditChannels();
    assert.equal(context.validateCustomerContacts({ focus: true }), false);
    assert.equal(doc.activeElement.id, 'editChannel1');
});

test('EG-C47/48 repeat groups restore page and order without copying a catalog query', t => {
    const { context, state, dom } = page(t, 'https://crm.test/customers?tab=repeat&segment=regular&repeatPage=2&repeatSort=last');
    state.activeTab = context.applyInitialCustomerQueryParams();
    state.filters.search = 'QA';
    context.syncCustomerUrl();
    assert.equal(state.repeatPage, 2);
    assert.equal(state.repeatSalesSegment, 'regular');
    assert.equal(state.repeatSort, 'last');
    assert.equal(searchOf(dom).has('q'), false);
    state.activeTab = 'list';
    context.syncCustomerUrl();
    assert.equal(searchOf(dom).get('q'), 'QA');
    assert.equal(searchOf(dom).has('repeatPage'), false);
});

const searchOf = dom => new URL(dom.window.location.href).searchParams;

test('C-02: filters, page and the open card live in the address; defaults stay out of it', t => {
    const { dom, context, state } = page(t, 'https://crm.test/customers?businessContext=dar&utm=keep');
    Object.assign(state.filters, { search: 'Test family', birthdayMonth: 10, source: 'instagram', sortBy: 'updated_at', dateFrom: '2026-01-01' });
    state.page = 2;
    state.openCustomerId = 41;
    context.syncCustomerUrl();
    const params = searchOf(dom);
    assert.equal(params.get('q'), 'Test family');
    assert.equal(params.get('month'), '10');
    assert.equal(params.get('source'), 'instagram');
    assert.equal(params.get('from'), '2026-01-01');
    assert.equal(params.get('page'), '2');
    assert.equal(params.get('open'), '41');
    assert.equal(params.get('businessContext'), 'dar');
    assert.equal(params.get('utm'), 'keep', 'foreign parameters survive');
    assert.equal(params.has('sort'), false, 'default sort is not written');
    assert.equal(params.has('tab'), false);
});

test('C-02: an address restores filters into the inputs', t => {
    const { context, doc, state } = page(t, 'https://crm.test/customers?businessContext=dar&q=Fixture&month=3&source=instagram&page=4&tab=nps');
    assert.equal(context.applyInitialCustomerQueryParams(), 'nps');
    assert.equal(state.filters.search, 'Fixture');
    assert.equal(state.filters.birthdayMonth, 3);
    assert.equal(state.page, 4);
    assert.equal(doc.getElementById('customerSearchInput').value, 'Fixture');
    context.renderTagFilters();
    assert.equal(doc.getElementById('birthdayMonthFilter').value, '3');
});

test('C-02: the result count is always shown and sort is not a chip', t => {
    const { context, doc, state } = page(t);
    state.total = 0;
    context.renderCustomerFilterControls();
    const chips = doc.getElementById('customerFilterChips');
    assert.equal(chips.querySelector('.customer-result-count').textContent, 'Знайдено: 0');
    assert.equal(chips.querySelectorAll('.customer-filter-chip').length, 0);
    state.total = 1234;
    state.filters.sortBy = 'name';
    state.filters.search = 'Fixture';
    context.renderCustomerFilterControls();
    assert.match(chips.querySelector('.customer-result-count').textContent, /^Знайдено: 1\s?234$/);
    assert.deepEqual([...chips.querySelectorAll('.customer-filter-chip > span')].map(el => el.textContent), ['Пошук: Fixture']);
    assert.ok(doc.getElementById('customerSearchInput'), 'the search box keeps the id the code reads');
});

test('C-07: the birthday month and a manual tag never apply together', async t => {
    const { context, state } = page(t);
    let reloads = 0;
    context.reloadCustomers = async () => { reloads++; return true; };
    await context.applyCustomerFilterChange('tag', 'Корпорат');
    await context.applyCustomerFilterChange('birthdayMonth', 2);
    assert.equal(state.filters.tag, '');
    assert.equal(context.customerListTagParam(), 'Іменинники лютого');
    await context.applyCustomerFilterChange('tag', 'Корпорат');
    assert.equal(state.filters.birthdayMonth, '');
    assert.equal(context.customerListTagParam(), 'Корпорат');
    assert.equal(reloads, 3);
});

test('C-07, C-08, C-19: a row shows 🎂 dates, channel icons and a tel link instead of auto-tags', t => {
    const { context, doc, state } = page(t);
    state.customers = [{
        id: 7, name: 'Test family', phone: '+380 (50) 000-00-01', businessContext: 'dar', source: 'instagram',
        instagram: 'family_test', totalBookings: 2, pastBookings: 1, plannedBookings: 1,
        lastVisit: '2026-05-01', nextBookingDate: '2027-01-15',
        tags: [{ tag: 'Іменинники березня', system: true, systemKey: 'birthday_month_03' }, { tag: 'Корпорат' }],
        children: [{ name: 'Test child', birthday: '2020-03-12' }],
        omniNavigation: { conversations: [{ id: 501, channel: 'telegram', status: 'open' }], links: {} }
    }];
    context.renderCustomerTable();
    const row = doc.querySelector('tr.customer-list-row');
    assert.doesNotMatch(row.textContent, /Іменинники березня/);
    assert.match(row.textContent, /Корпорат/);
    assert.match(row.querySelector('.customer-child-chip--birthday').textContent, /🎂 Test child · 12\.03/);
    const tel = row.querySelector('a.customer-tel-link');
    assert.equal(tel.getAttribute('href'), 'tel:+380500000001');
    const icons = [...row.querySelectorAll('.customer-channel-icon')];
    const telegram = icons.find(icon => icon.classList.contains('customer-channel-icon--telegram'));
    assert.match(telegram.getAttribute('href'), /^\/omni\?.*conversation=501/);
    assert.equal(telegram.getAttribute('target'), null, 'CRM conversations open in the same tab');
    assert.equal(telegram.getAttribute('aria-label'), 'Відкрити розмову: Telegram');
    const instagram = icons.find(icon => icon.classList.contains('customer-channel-icon--instagram'));
    assert.equal(instagram.getAttribute('href'), 'https://instagram.com/family_test');
    assert.equal(instagram.getAttribute('target'), '_blank');
    assert.match(row.textContent, /Найближче: 15\.01\.2027/);
});

test('C-06: the header shows only the customer count, the tiles are gone', t => {
    const { context, doc, state } = page(t);
    assert.equal(doc.getElementById('crmStats'), null);
    state.stats = { total: 1532 };
    context.renderStats();
    const count = doc.getElementById('customerTotalCount');
    assert.equal(count.hidden, false);
    assert.match(count.textContent, /^Клієнтів: 1\s?532$/);
});

test('C-09: switching business drops the open card, page, tool caches and business-only filters', t => {
    const { dom, context, state } = page(t, 'https://crm.test/customers?businessContext=dar&open=41&page=3&tag=X&q=Fixture');
    context.applyInitialCustomerQueryParams();
    Object.assign(state, { openCustomerId: 41, repeatSales: { counts: {} }, childrenReview: { items: [] }, stats: { total: 3 } });
    context.resetCustomerBusinessScopedState();
    context.syncCustomerUrl();
    assert.equal(state.page, 1);
    assert.equal(state.openCustomerId, null);
    assert.equal(state.repeatSales, null);
    assert.equal(state.childrenReview, null);
    assert.equal(state.filters.tag, '');
    assert.equal(state.filters.search, 'Fixture', 'the typed search survives');
    const params = searchOf(dom);
    assert.equal(params.has('open'), false);
    assert.equal(params.has('page'), false);
    assert.equal(params.get('q'), 'Fixture');
    assert.ok(source.includes('resetCustomerBusinessScopedState();') && !/onChange[\s\S]{0,400}openCustomerDeepLink\(\)/.test(source));
});

test('C-02: closing the card removes ?open= from the address', async t => {
    const { dom, context, doc, state } = page(t, 'https://crm.test/customers?businessContext=dar&open=41');
    context.bindCustomerDetailUrlSync();
    const modal = doc.getElementById('customerDetailModal');
    modal.classList.remove('hidden');
    state.openCustomerId = 41;
    modal.classList.add('hidden');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(state.openCustomerId, null);
    assert.equal(searchOf(dom).has('open'), false);
});

test('C-14: children review shows plain reasons and an inline editor, never raw JSON', t => {
    const { context, doc, state } = page(t);
    state.childrenReview = { items: [{
        customerId: 9, name: 'Test family', issueCodes: ['numeric_name', 'birthday_missing'],
        sources: [{ sourceKind: 'legacy_customer_child', originalText: '123', originalBirthday: '2019-05-02', sourcePayload: { raw: true } }]
    }] };
    context.renderChildrenReviewTab();
    const panel = doc.getElementById('tabChildrenReview');
    assert.match(panel.textContent, /Потребують уточнення: 1/);
    assert.match(panel.textContent, /Імʼя з одних цифр/);
    assert.match(panel.textContent, /Зі старої картки: «123» · дата народження 02\.05\.2019/);
    assert.doesNotMatch(panel.textContent, /[{}]|sourcePayload|raw|JSON|null/);
    assert.equal(panel.querySelector('[data-review-action="edit-review"]').textContent, 'Виправити');
    assert.equal(panel.querySelector('pre, details'), null);
});

test('C-14: the server flags digit-only child names', () => {
    const start = route.indexOf('function customerChildNumericNameSql(');
    assert.ok(start >= 0);
    // EOL-agnostic: Windows checkouts with core.autocrlf=true read CRLF.
    const end = /\r?\n}\r?\n/.exec(route.slice(start));
    assert.ok(end, 'customerChildNumericNameSql must end with a closing-brace line');
    const fn = route.slice(start, start + end.index + end[0].length);
    const sandbox = {};
    vm.runInNewContext(fn + '\nthis.sql = customerChildNumericNameSql("cc");', sandbox);
    assert.match(sandbox.sql, /cc\.name/);
    assert.match(sandbox.sql, /\[0-9\[:space:\]\.,-\]\+\$/);
    assert.match(route, /THEN 'numeric_name'/);
});

test('C-12: reviews speak Ukrainian and colour groups through theme classes', async t => {
    const { context, doc } = page(t);
    context.customerApiUrl = value => value;
    context.fetch = async () => ({ ok: true, json: async () => ({
        success: true, npsScore: 40, totalResponses: 10, sentCount: 20, responseRate: 0.5,
        promoters: 6, passives: 2, detractors: 2, promoterPercent: 60, passivePercent: 20, detractorPercent: 20,
        distribution: [{ score: 10, count: 6 }, { score: 8, count: 2 }, { score: 3, count: 2 }],
        recentResponses: [{ customer_name: 'Test family', nps_score: 9, comment: 'Добре', created_at: '2026-12-01' }]
    }) });
    await context.loadNps();
    const panel = doc.getElementById('tabNps');
    assert.match(panel.textContent, /Індекс рекомендацій/);
    assert.match(panel.textContent, /Прихильники \(9–10\)/);
    assert.match(panel.textContent, /Критики \(0–6\)/);
    assert.doesNotMatch(panel.textContent, /\bNPS\b|Promoter|Detractor|Passive/);
    assert.ok(panel.querySelector('.nps-pill.nps-tone--promoter'));
    assert.equal(panel.querySelector('[style*="background:#"], [style*="color:#"]'), null, 'no hard-coded colours');
});

test('C-10: the greetings tab is hidden unless the server would allow the preview', () => {
    assert.match(source, /greetingsTab\.style\.display = canManage \? '' : 'none'/);
    assert.match(route, /router\.post\('\/bulk-message', requireAction\('customers\.manage'\)/);
    // AC-22/AC-26 (S6b): the UI uses the same registry rights as the API.
    assert.match(source, /function canManageCustomerActions\(user = currentCustomerUser\(\)\) \{\s*return customerCapability\(user, 'customers\.manage'\);/);
    assert.match(source, /const canReviewChildren = customerCapability\(user, 'customers\.children\.review'\);/);
});

test('C-21: dead analytics code and inline styles are gone', () => {
    for (const dead of ['function renderRFM', 'function fetchRFM', 'RFM_SEGMENTS', 'CUSTOMER_LIFECYCLE_SEGMENTS', 'function mergeCustomers',
        'renderCustomerExplainability', 'customerChildrenInlineLabel', 'currentKyivBirthdayMonthTag', 'data-explain-clear']) {
        assert.equal(source.includes(dead), false, dead);
    }
    for (const dead of ['.crm-stats', '.stat-card', '.rfm-', 'nps-explainer', 'id="crmStats"', 'customerExplainability']) {
        assert.equal(html.includes(dead), false, dead);
    }
});

test('NEW-DOB: a saved future birthday is marked «Потрібно уточнити» in the list and the card, today is not', t => {
    const { context, doc, state } = page(t);
    const kyivToday = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
    const next = new Date(`${kyivToday}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    const customer = {
        id: 7, name: 'Test family', businessContext: 'dar',
        children: [{ name: 'Child A', birthday: tomorrow }, { name: 'Child B', birthday: kyivToday }, { name: 'Child C', birthday: '2020-02-29' }]
    };
    state.customers = [customer];
    context.renderCustomerTable();
    const chips = [...doc.querySelectorAll('.customer-child-chip')];
    assert.deepEqual(chips.map(chip => /потрібно уточнити/i.test(chip.textContent)), [true, false, false]);
    assert.doesNotMatch(chips[0].textContent, /🎂/, 'a date that needs checking is not announced as a birthday');
    assert.ok(chips[0].classList.contains('customer-child-chip--birthday'), 'the mark stays visible on phones');

    const card = doc.createElement('div');
    card.innerHTML = context.renderCustomerChildrenValue(customer);
    const marks = [...card.querySelectorAll('.customer-child-card')].map(item => item.querySelector('.customer-child-review')?.textContent || '');
    assert.deepEqual(marks, ['Потрібно уточнити', '', '']);
    assert.match(card.textContent, new RegExp(tomorrow.split('-').reverse().join('\\.')), 'the saved date is shown unchanged');
});

test('customer visit filters reject impossible URL days before loading and allow an equal leap day', async t => {
    const { context, state, doc } = page(t, 'https://crm.test/customers?from=2026-02-31&to=2026-03-01');
    let reads = 0;
    context.fetch = async () => {
        reads++;
        return { ok: true, status: 200, json: async () => ({ customers: [], total: 0 }) };
    };
    state.filters = context.readCustomerFiltersFromUrl();
    assert.equal(await context.fetchCustomers(), false);
    assert.equal(reads, 0);
    assert.equal(doc.getElementById('customerRangeError').hidden, false);
    state.filters.dateFrom = state.filters.dateTo = '2024-02-29';
    assert.equal(await context.fetchCustomers(), true);
    assert.equal(reads, 1);
    assert.equal(doc.getElementById('customerRangeError').hidden, true);
});

test('customer visit API checks the full calendar day without a past-only constraint', () => {
    const start = route.indexOf('function customerVisitDate(');
    assert.ok(start >= 0);
    const parse = vm.runInNewContext('(' + route.slice(start, route.indexOf('\n}', start) + 2) + ')');
    for (const bad of ['0000-01-01', '1900-02-29', '2026-02-31', '2024-01-01X', 'bad', ['2024-01-01']]) {
        assert.equal(parse(bad), null);
    }
    for (const day of ['2000-02-29', '2024-02-29', '2099-01-01', '']) assert.equal(parse(day), day);
    assert.equal(parse(undefined), '');
});

test('new customer channel stays below the title on focus and clears the keyboard without moving existing records', t => {
    const { context, doc, dom, state } = page(t);
    const win = dom.window;
    win.requestAnimationFrame = fn => fn();
    const view = Object.assign(new win.EventTarget(), { height: 390, offsetTop: 0 });
    Object.defineProperty(win, 'visualViewport', { value: view });
    context.bindCustomerChannelTools();
    const panel = doc.querySelector('#customerEditModal .customer-edit-dialog');
    panel.getBoundingClientRect = () => ({ bottom: 371 });
    doc.getElementById('customerEditTitle').getBoundingClientRect = () => ({ bottom: 94 });
    context.addCustomerEditChannel();
    const input = doc.querySelector('#editChannelsList .customer-channel-value');
    input.value = 'qa_channel';
    input.blur();
    input.getBoundingClientRect = () => ({ top: 332 - panel.scrollTop, bottom: 376 - panel.scrollTop, height: 44 });
    panel.scrollTop = 275;
    input.focus();
    assert.equal(panel.scrollTop, 230);
    view.height = 145;
    view.dispatchEvent(new win.Event('resize'));
    assert.equal(panel.scrollTop, 235);
    assert.equal(input.value, 'qa_channel');
    assert.equal(doc.activeElement, input);
    input.blur();
    state.editingId = 901;
    panel.scrollTop = 275;
    input.focus();
    assert.equal(panel.scrollTop, 275);
});
