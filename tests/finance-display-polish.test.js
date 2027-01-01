'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const { addUah, averageUah, uahText } = require('../utils/financeAmounts');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('finance.html');
const financeSource = read('js/finance-page.js');
const widgetsSource = read('js/analytics-page.js');
const financeCss = read('css/finance-redesign.css');

const OVERVIEW = { finance: { income: 5000, expense: 1000, profit: 4000 }, bookings: { total: 3, revenue: 9000, confirmed: 2, preliminary: 1 }, customers: {}, hr: {} };
const CHARTS = { dailyFinance: [{ date: '2026-12-30', income: 5000, expense: 1000 }], dailyBookings: [{ date: '2026-12-30', revenue: 9000, count: 3 }],
    topPrograms: [], financeCategories: [], weekdayLoad: [], customerSegments: {} };

function response(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

// Real page and controllers; only auth, confirmation, notifications and transport are stubbed.
function fixture(t, { widgets = false } = {}) {
    const dom = new JSDOM(html, { url: 'http://localhost/finance', runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    t.after(() => dom.window.close());
    const { window } = dom;
    const add = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (name, listener, options) => { if (name !== 'DOMContentLoaded') add(name, listener, options); };
    window.setTimeout = () => 0;
    window.clearTimeout = () => {};
    let business = 'synthetic-business-a';
    let transport = async () => { throw new Error('Unexpected synthetic API request'); };
    const requests = [];
    window.AppState = { currentUser: { id: 1 } };
    window.getCrmBusinessContext = () => business;
    window.getCrmBusinessScope = () => null;
    window.canAccessPage = () => true;
    window.canUseAction = () => true;
    window.getAuthHeaders = () => ({});
    window.handleAuthError = () => false;
    window.confirmModal = async () => true;
    window.apiFetchWithAuthRetry = (url, options) => {
        requests.push({ url, path: url.split('?')[0], method: options.method });
        return transport({ url, path: url.split('?')[0], method: options.method });
    };
    const context = dom.getInternalVMContext();
    if (widgets) vm.runInContext(widgetsSource, context, { filename: 'js/analytics-page.js' });
    vm.runInContext(financeSource, context, { filename: 'js/finance-page.js' });
    const notifications = [];
    window.showNotification = (text, kind) => notifications.push({ text, kind });
    const state = vm.runInContext('FinState', context);
    state.categories = [
        { id: 1, name: 'Оренда', type: 'expense', icon: '🏠' },
        { id: 9, name: 'Бронювання', type: 'income', icon: '🎉' }
    ];
    return {
        window, state, requests, notifications,
        el: id => window.document.getElementById(id),
        transport: handler => { transport = handler; },
        business: value => { business = value; }
    };
}

function analytics(failed = []) {
    return async ({ path: url }) => {
        if (failed.some(name => url.endsWith(name))) return response({ error: 'Synthetic outage' }, 503);
        if (url.endsWith('/overview')) return response(OVERVIEW);
        if (url.endsWith('/charts')) return response(CHARTS);
        if (url.endsWith('/deals-lifecycle')) return response({ accepted: 1, closed: 0, trend: [] });
        return response({});
    };
}

test('each mode requests only its own data and switching adds only what is missing', async t => {
    const f = fixture(t, { widgets: true });
    f.transport(analytics());
    f.state.mode = 'overview';
    await f.window.fetchUnifiedOverview();
    assert.deepEqual(f.requests.map(r => r.path).sort(), ['/api/analytics/charts', '/api/analytics/overview']);
    f.requests.length = 0;
    f.window.setFinanceMode('insights');
    await settle();
    assert.deepEqual(f.requests.map(r => r.path).sort(), ['/api/analytics/comparison', '/api/analytics/deals-lifecycle']);
    assert.ok(f.el('financeInsightsMetrics'));
    f.requests.length = 0;
    f.window.setFinanceMode('overview');
    await settle();
    assert.equal(f.requests.length, 0, 'loaded data is reused');
    assert.equal(f.el('faExecutiveZone').querySelector('.fa-exec-value').textContent, f.window.formatMoney(5000));
});

test('switching the mode while data is loading neither repeats requests nor draws half a screen', async t => {
    const f = fixture(t, { widgets: true });
    const pending = [];
    f.transport(request => { const item = { request, ...deferred() }; pending.push(item); return item.promise; });
    f.state.mode = 'overview';
    f.window.fetchUnifiedOverview();
    f.window.setFinanceMode('insights');
    assert.equal(new Set(f.requests.map(r => r.path)).size, 4);
    assert.equal(f.requests.length, 4);
    const answer = analytics();
    for (const item of pending.slice(0, 2)) item.resolve(await answer(item.request));
    await settle();
    assert.equal(f.el('financeInsightsMetrics'), null);
    for (const item of pending.slice(2)) item.resolve(await answer(item.request));
    await settle();
    assert.ok(f.el('financeInsightsMetrics'));
});

test('a changed business never reuses loaded figures', async t => {
    const f = fixture(t, { widgets: true });
    f.transport(analytics());
    f.state.mode = 'overview';
    await f.window.fetchUnifiedOverview();
    f.requests.length = 0;
    f.business('synthetic-business-b');
    f.window.setFinanceMode('overview');
    await settle();
    assert.equal(f.requests.length, 2);
});

test('one failed source leaves the other blocks on screen and retries only itself', async t => {
    const f = fixture(t, { widgets: true });
    f.transport(analytics(['/comparison']));
    f.state.mode = 'insights';
    await f.window.fetchUnifiedOverview();
    assert.ok(f.el('comparisonContent').querySelector('[role="alert"]'));
    assert.equal(f.el('faWorkspace').querySelectorAll('[role="alert"]').length, 1);
    assert.match(f.el('financeInsightsMetrics').textContent, /2 підтверджено/);
    f.requests.length = 0;
    f.transport(analytics());
    f.el('comparisonContent').querySelector('button').click();
    await settle();
    assert.deepEqual(f.requests.map(r => r.path), ['/api/analytics/comparison']);
    assert.equal(f.el('faWorkspace').querySelector('[role="alert"]'), null);
});

test('failed totals show an error instead of zeros while the daily chart still renders', async t => {
    const f = fixture(t, { widgets: true });
    f.transport(analytics(['/overview']));
    f.state.mode = 'overview';
    await f.window.fetchUnifiedOverview();
    assert.ok(f.el('faExecutiveZone').querySelector('[role="alert"]'));
    assert.doesNotMatch(f.el('faExecutiveZone').textContent, /0 ₴/);
    assert.equal(f.el('faActionRail').textContent, '');
    assert.equal(f.el('faWorkspace').querySelector('[role="alert"]'), null);
    assert.match(f.el('faWorkspace').textContent, /30\.12/);
});

test('a slower transaction response cannot overwrite the newer filter result', async t => {
    const f = fixture(t);
    const pending = [];
    f.transport(() => { const item = deferred(); pending.push(item); return item.promise; });
    const first = f.window.fetchTransactions();
    const second = f.window.fetchTransactions();
    const row = (id, amount) => ({ id, amount, date: '2026-12-30', type: 'income' });
    pending[1].resolve(response({ transactions: [row(2, 200)], totalPages: 1 }));
    await second;
    pending[0].resolve(response({ transactions: [row(1, 100)], totalPages: 7 }));
    await first;
    assert.deepEqual(f.state.transactions.map(item => item.id), [2]);
    assert.equal(f.state.totalPages, 1);
});

test('pagination reaches every page', t => {
    const f = fixture(t);
    const labels = () => [...f.el('pagination').children].map(node => node.textContent);
    f.state.totalPages = 24;
    f.state.page = 12;
    f.window.renderPagination();
    assert.deepEqual(labels(), ['←', '1', '…', '11', '12', '13', '…', '24', '→']);
    assert.equal(f.el('pagination').querySelector('[aria-current="page"]').textContent, '12');
    f.state.page = 24;
    f.window.renderPagination();
    assert.deepEqual(labels(), ['←', '1', '…', '23', '24', '→']);
    f.state.totalPages = 3;
    f.state.page = 2;
    f.window.renderPagination();
    assert.deepEqual(labels(), ['←', '1', '2', '3', '→']);
});

test('an untouched expense form is not treated as edited', t => {
    const f = fixture(t);
    f.window.openTransModal(null, null, 'expense');
    assert.equal(f.el('editType').value, 'expense');
    assert.deepEqual([...f.el('editCategory').options].map(option => option.value), ['', '1']);
    assert.equal(f.window.isTransEditDirty(), false);
    f.el('editAmount').value = '10';
    assert.equal(f.window.isTransEditDirty(), true);
});

test('server refusals are explained in Ukrainian and technical text stays hidden', t => {
    const f = fixture(t);
    const text = err => f.window.financeErrorText(err, 'Запасний текст');
    assert.match(text({ status: 409, code: 'PAYROLL_PAYMENT_MANAGED', message: 'Payroll-linked finance transactions are managed by payroll' }), /зарплат/);
    assert.match(text({ status: 409, code: 'finance_transaction_changed', message: 'Transaction changed' }), /змінили/);
    assert.match(text({ status: 404, message: 'Transaction not found' }), /немає/);
    assert.equal(text({ status: 409, message: 'Рахунок керується вручну' }), 'Рахунок керується вручну');
    assert.equal(text({ status: 500, message: 'Internal server error' }), 'Запасний текст');
    assert.equal(text(new TypeError('Failed to fetch')), 'Запасний текст');
    assert.equal(text({ status: 403, message: 'Forbidden' }), 'Недостатньо прав для цієї дії');
});

test('deleting a payroll transaction shows the reason', async t => {
    const f = fixture(t);
    f.transport(async () => response({ success: false, code: 'PAYROLL_PAYMENT_MANAGED', error: 'Payroll-linked finance transactions are managed by payroll payment/reversal workflow' }, 409));
    await f.window.deleteTransaction(5);
    assert.match(f.notifications.at(-1)?.text || f.window.document.body.textContent, /виплата зарплати/);
});

test('dates and months read as Ukrainian day.month labels', t => {
    const f = fixture(t);
    assert.equal(f.window.formatDayMonth('2026-12-30'), '30.12');
    assert.equal(f.window.formatDayMonth(null), '');
    assert.equal(f.window.formatMonthShort('2026-12'), 'гру');
    assert.equal(f.window.formatMonthShort(''), '');
});

test('narrow-screen cards label every value of the wide tables', t => {
    const f = fixture(t);
    f.state.transactions = [{ id: 5, amount: 100, date: '2026-12-30', type: 'income', description: 'Опис' }];
    f.window.renderTransactionTable();
    const cells = [...f.el('transTableBody').querySelectorAll('td')];
    assert.deepEqual(cells.map(cell => cell.dataset.label || 'action'), ['Дата', 'Тип', 'Категорія', 'Опис', 'Сума', 'Оплата', 'Створив', 'action']);
    assert.ok(f.el('transTableBody').closest('.fin-table--cards'));
    assert.ok(f.el('shiftHistoryBody').closest('.fin-table--cards'));
    assert.match(financeCss, /\.fin-table--cards td\[data-label\]::before \{ content:attr\(data-label\)/);
});

test('income and expense sums keep their colours in the dark theme', t => {
    const f = fixture(t);
    const { document } = f.window;
    f.state.transactions = ['income', 'expense'].map((type, id) => ({ id, amount: 100, date: '2026-12-30', type, description: 'Опис' }));
    f.window.renderTransactionTable();
    f.window.renderMonthlyReport({ months: [], totals: { income: 1, expense: 1, profit: 0 } });
    const colours = () => ['transTableBody', 'monthlyTableFoot'].flatMap(id => ['income', 'expense']
        .map(type => f.window.getComputedStyle(f.el(id).querySelector(`.fin-amount-${type}`)).color));
    document.body.classList.remove('dark-mode');
    assert.deepEqual(colours(), ['rgb(16, 185, 129)', 'rgb(239, 68, 68)', 'rgb(16, 185, 129)', 'rgb(239, 68, 68)']);
    document.body.classList.add('dark-mode');
    assert.deepEqual(colours(), ['rgb(52, 211, 153)', 'rgb(248, 113, 113)', 'rgb(52, 211, 153)', 'rgb(248, 113, 113)']);
});

test('manager bookings and lead conversion are separate shares', () => {
    const route = read('routes/analytics.js');
    const start = route.indexOf('const managers = result.rows.map(');
    const body = route.slice(start, route.indexOf('});', start) + 3);
    const run = (rows, leadsMap) => new Function('result', 'leadsMap', `${body}; return managers;`)({ rows }, leadsMap);
    const row = { manager: 'm', total_bookings: 20, confirmed: 18, avg_check: 1, revenue: 2 };
    const [withLeads] = run([row], { m: { leads: 10, converted: 3 } });
    assert.equal(withLeads.conversion, 90, 'confirmed bookings of all bookings');
    assert.equal(withLeads.lead_conversion, 30);
    assert.equal(withLeads.leads, 10);
    assert.equal(withLeads.booked, 18);
    assert.equal(withLeads.total_bookings, 20);
    assert.equal(run([row], {})[0].lead_conversion, null, 'no leads is not zero percent');
});

test('a day with only a payment is named as received and every chart colour has a legend', async t => {
    const f = fixture(t, { widgets: true });
    const days = [
        { date: '2026-12-08', income: 0, received: 3000, expense: 0 },
        { date: '2026-12-09', income: 5000, received: 0, expense: 1000 },
        { date: '2026-12-10', income: 0, received: 0, expense: 0 }
    ];
    const expected = ['отримано 3 тис ₴', 'проведено 5 тис ₴ · витрати 1 тис ₴', '0 ₴'];
    const chips = id => [...f.window.document.querySelectorAll(`[data-chart="${id}"] > span > span`)]
        .map(chip => chip.textContent.replace(/\s+/g, ' ').trim());

    f.window.renderDailyChart(days);
    assert.deepEqual(chips('dailyFinanceLegacy'), expected);
    const legacyLegend = [...f.el('dailyChart').closest('.fin-chart').querySelectorAll('.an-legend-item')].map(item => item.textContent.trim());
    assert.deepEqual(legacyLegend, ['Проведено', 'Отримано', 'Витрати']);

    f.state.analyticsCharts = { ...CHARTS, dailyFinance: days };
    // The shared analytics widget still uses compact chips outside the overview.
    const charts = f.window.document.createElement('div');
    charts.id = 'chartsContent';
    f.window.document.body.append(charts);
    f.window.CrmAnalyticsWidgets.renderCharts(f.state.analyticsCharts);
    assert.deepEqual(chips('dailyFinance'), expected);
    charts.remove();

    const snapshot = JSON.stringify(days);
    f.window.renderOverviewWorkspace();
    const chart = f.el('dailyFinanceChart');
    const radios = [...chart.querySelectorAll('[role="radiogroup"] input[type="radio"]')];
    const amounts = [
        ['08.12.2026', 'Проведено: 0 ₴', 'Отримано: 3 000 ₴', 'Витрати: 0 ₴'],
        ['09.12.2026', 'Проведено: 5 000 ₴', 'Отримано: 0 ₴', 'Витрати: 1 000 ₴'],
        ['10.12.2026', 'Проведено: 0 ₴', 'Отримано: 0 ₴', 'Витрати: 0 ₴']
    ];
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    assert.equal(radios.length, amounts.length);
    assert.ok(radios[0].checked);
    radios.forEach((radio, index) => {
        assert.equal(normalize(radio.getAttribute('aria-label')), amounts[index].join(', '));
        radio.click();
        assert.deepEqual(radios.map(input => input.checked), radios.map(input => input === radio));
        const detail = chart.querySelector('.flow-detail');
        assert.deepEqual([...detail.children].map(item => normalize(item.textContent)), amounts[index]);
        assert.deepEqual([...detail.querySelectorAll('.an-legend-dot')].map(dot => dot.classList[1]),
            ['an-legend-dot--success', 'an-legend-dot--info', 'an-legend-dot--danger']);
    });
    assert.equal(JSON.stringify(days), snapshot);
    assert.equal(f.requests.length, 0);

    f.window.renderInsightsWorkspace();
    const bookingsLegend = [...f.el('dailyBookingsChart').closest('section').querySelectorAll('.an-legend-item')].map(item => item.textContent.trim());
    assert.deepEqual(bookingsLegend, ['Виручка', 'Кількість бронювань']);
});

test('the overview chart names a day to the kopeck, with both digits', t => {
    const f = fixture(t, { widgets: true });
    f.state.analyticsCharts = { ...CHARTS, dailyFinance: [
        { date: '2026-12-08', income: 88.38, received: 50.5, expense: 0 },
        { date: '2026-12-09', income: 4320, received: 0.01, expense: 1000 }
    ] };
    f.window.renderOverviewWorkspace();
    const chart = f.el('dailyFinanceChart');
    const text = node => node.replace(/\s+/g, ' ').trim();
    const expected = [
        ['08.12.2026', 'Проведено: 88,38 ₴', 'Отримано: 50,50 ₴', 'Витрати: 0 ₴'],
        ['09.12.2026', 'Проведено: 4 320 ₴', 'Отримано: 0,01 ₴', 'Витрати: 1 000 ₴']
    ];
    [...chart.querySelectorAll('input[type="radio"]')].forEach((day, index) => {
        day.click();
        assert.equal(text(day.getAttribute('aria-label')), expected[index].join(', '));
        assert.deepEqual([...chart.querySelector('.flow-detail').children].map(item => text(item.textContent)), expected[index]);
    });
});

test('journal categories do not assume planned bookings have income entries', t => {
    const f = fixture(t);
    const category = f.el('incomeCats').closest('.fin-cat-section');
    assert.match(category.textContent, /фінансового журналу за датою визнання/);
    f.window.renderIncomeCategoryNote({ planned: 15000 });
    assert.equal(f.el('incomeCatsNote').hidden, false);
    const note = f.el('incomeCatsNote').textContent.replace(/\s+/g, ' ');
    assert.match(note, /Майбутні події на 15 000 ₴ не входять до «Проведено»/);
    assert.match(note, /лише за наявності запису доходу/);
    f.window.renderIncomeCategoryNote({ planned: 0 });
    assert.equal(f.el('incomeCatsNote').hidden, true);
    assert.match(category.textContent, /Дохід може бути записаний до оплати/);
    f.window.renderInsightsWorkspace();
    assert.match(f.el('finCatsChart').closest('section').textContent, /фінансового журналу за датою операції/);
});

test('event value, received money and monthly journal income retain distinct labels and amounts', t => {
    const f = fixture(t);
    f.state.analyticsOverview = { finance: {
        income: 5300, otherIncome: 300, planned: 15000, plannedCount: 2, received: 1700
    } };
    f.window.renderExecutiveCards();
    const cards = [...f.el('faExecutiveZone').querySelectorAll('.fa-exec-card')].map(card =>
        card.textContent.replace(/\s+/g, ' ').trim());
    assert.match(cards[0], /Проведено 5 300 ₴ Вартість підтверджених подій до сьогодні включно/);
    assert.match(cards[0], /інші доходи 300 ₴ · окремо заплановано 15 000 ₴ \(2\)/);
    assert.match(cards[1], /Отримано 1 700 ₴ Фактичні надходження.*повернень/);
    assert.match(f.el('dailyChart').closest('.fin-chart').textContent, /фактичні надходження за вирахуванням повернень/);
    f.window.renderMonthlyChart([{ monthName: 'Січень', income: 7400, expense: 1800 }]);
    const monthly = f.el('tabMonthly');
    assert.match(monthly.textContent, /дата визнання.*дата операції/);
    assert.match(monthly.textContent, /Фактичні надходження.*«Отримано»/);
    assert.match(monthly.querySelector('.income').title.replace(/\s+/g, ' '), /доходи за обліком 7 400 ₴/);
    assert.match(monthly.querySelector('.expense').title.replace(/\s+/g, ' '), /витрати за обліком 1 800 ₴/);
});

// Every screen, text and printed form that owns a money formatter shows both kopeck digits and keeps whole sums short.
function functionSource(source, name) {
    const start = source.search(new RegExp(`(^|\\n) *function ${name}\\(`));
    assert.notEqual(start, -1, `${name} exists`);
    let depth = 0;
    const open = source.indexOf(') {', start) + 2;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    throw new Error(`${name} has no end`);
}

const FORMATTERS = [
    ['js/config.js', 'formatPrice', ['normalizePriceAmount', 'hiddenSumLabel'], '₴'],
    ['js/finance-page.js', 'formatMoney', [], '₴'],
    ['js/analytics-page.js', 'fmtMoney', [], '₴'],
    ['js/reports-page.js', 'formatAmount', [], '₴'],
    ['js/customers-page.js', 'formatMoney', [], '₴'],
    ['js/center-page.js', 'formatPrice', [], '₴'],
    ['js/center-page.js', 'formatCatalogPrice', [], '₴'],
    ['js/center-page.js', 'opsMoney', [], 'грн'],
    ['js/leads-page.js', 'workspaceMoney', [], '₴'],
    ['js/booking-summary-page.js', 'formatMoney', ['formatCurrencyLabel', 'summaryMoneyAmount'], '₴'],
    ['js/booking-tickets.js', 'money', ['hiddenSum'], 'грн'],
    ['js/assistant-foundation.js', 'formatMoney', ['numberValue'], 'грн'],
    ['js/dashboard-widgets/registry.js', 'formatCurrency', [], ''],
    ['services/banquetSummaryPdf.js', 'formatMoney', ['nullableNumber'], 'грн'],
    ['services/banquetSummary.js', 'formatOrderMoneyLabel', ['nullableNumber'], '₴'],
    ['services/report-bot.js', 'formatMoney', [], '₴']
];

for (const [file, name, helpers, currency] of FORMATTERS) {
    test(`${file} ${name} shows both kopeck digits`, () => {
        const source = read(file).replace(/\r\n/g, '\n');
        const format = new Function('canViewCenterRevenue', 'canViewLeadRevenue', 'uahText', 'CURRENCY',
            `${[...helpers, name].map(item => functionSource(source, item)).join('\n')}\nreturn ${name};`)(true, () => true, uahText, 'UAH');
        const shown = value => format(value).replace(/\s/g, ' ');
        // A numeric database column reaches the page as text, so the text form counts too.
        for (const [value, text] of [[4320, '4 320'], ['4320', '4 320'], [0, '0'], [90.9, '90,90'], ['88.40', '88,40'], [0.01, '0,01'], [265.64, '265,64']]) {
            assert.equal(shown(value), `${text} ${currency}`.trim(), `${typeof value} ${value}`);
        }
    });
}

// These texts are put together in place, so the line itself is run with a stored sum.
for (const [name, file, label, record, field, whole] of [
    ['the review task of a staff report', 'routes/reports.js', 'Сума:', 'report', 'amount', '4 320'],
    ['the debt in the shift overview', 'routes/center.js', 'Борг', 'booking', 'debtAmount', '4320']
]) {
    test(`${name} shows both kopeck digits`, () => {
        const line = read(file).match(new RegExp(`\`${label} .*? грн\``))[0];
        const text = amount => new Function(record, 'uahText', `return ${line}`)({ [field]: amount }, uahText).replace(/\s/g, ' ');
        assert.deepEqual([4320, 90.9, '100.50', null].map(text), [whole, '90,90', '100,50', '0'].map(sum => `${label} ${sum} грн`));
    });
}

test('a small dashboard tile shortens thousands only and keeps the kopecks of a small sum', () => {
    const format = new Function(`${functionSource(read('js/dashboard-widgets/registry.js'), 'formatCurrency')}
        ${functionSource(read('js/dashboard-widgets/money.js'), 'compactAmount')}\nreturn compactAmount;`)();
    assert.deepEqual([4320, 1000, 950, '90.90', 0, null].map(format), ['4.3k', '1k', '950', '90,90', '0', '0']);
});

test('the cash register names a discount to the kopeck, in the check and in the receipt', async t => {
    const dom = new JSDOM(read('cashier-payments.html'), { url: 'http://localhost/cashier-payments?saleMode=catalog&businessContext=event_genix', runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.canAccess = () => true;
    for (const file of ['js/config.js', 'js/catalog-discount-calculator.js']) window.eval(read(file));
    // The real page functions, without sign-in and start-up requests.
    window.eval(read('js/cashier-payments-page.js')
        .replace("document.addEventListener('DOMContentLoaded', () => { void initCashierPaymentsPage(); });", '')
        .replace('window.CashierPaymentsPage = {', 'window.CashierPaymentsPage = { addCatalogLine, bindCashierPromo, renderOrder,'));
    const page = window.CashierPaymentsPage;
    const text = id => window.document.getElementById(id).textContent.replace(/\s/g, ' ');
    Object.assign(page.state, {
        catalogReady: true, catalogItems: [{ itemCode: 'synthetic', name: 'Synthetic', category: 'Services', priceMinor: '10100' }],
        routeOptions: [{ id: page.PILOT_SCOPE.routeOptionId, businessContext: page.PILOT_SCOPE.crmProfileKey, configured: true }]
    });
    window.document.getElementById('paymentCashierBinding').innerHTML = '<option value="3">Synthetic cashier</option>';
    page.bindCashierPromo();
    page.addCatalogLine();
    window.document.getElementById('cashierPromoCode').value = 'SYNTHETIC';
    for (const [offer, saved, due, receipt] of [
        [{ originalPrice: 101, discountAmount: 12.1, finalPrice: 88.9 }, '12,10 ₴', '88,90 ₴', '101 ₴ − 12,10 ₴'],
        [{ originalPrice: 900, discountAmount: 90, finalPrice: 810 }, '90 ₴', '810 ₴', '900 ₴ − 90 ₴']
    ]) {
        window.fetch = async () => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => ({ reason: 'Знижка є.', ...offer }) });
        await window.document.getElementById('cashierPromoApply').onclick();
        assert.match(text('cashierPromoResult'), new RegExp(`^Знижка є\\. Знижка ${saved}\\. До оплати ${due}\\. `));
        page.renderOrder({ order: { id: 10, totalAmountMinor: '1', sourceSnapshot: { promotion: { code: 'SYNTHETIC', ...offer } } } });
        assert.equal(text('cashierPromoReceipt'), `SYNTHETIC · ${receipt}`);
    }
});

test('the sales window averages the chosen programs the way the server does', t => {
    const { window } = new JSDOM('<select id="productSalesProgram"></select><div id="productSalesStats"></div>'
        + '<table><tbody id="productSalesSummaryBody"></tbody><tbody id="productSalesDetailsBody"></tbody></table>', { url: 'http://localhost/', runScripts: 'outside-only' });
    t.after(() => window.close());
    window.escapeHtml = String;
    const app = read('js/app.js');
    const part = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
    window.eval([read('js/config.js'), part('const ProductSalesState', 'function '), part('function getProductSalesMonthValue', 'function resolveTimelineBootHandler'),
        'window.show = (data, key) => { syncProductSalesProgramOptions(data.summary, key); renderProductSalesReport(data); };'].join('\n'));
    const details = [['A', 90.9], ['A', 90.1], ['B', 101], ['B', 2200]].map(([key, price]) => ({ programKey: key, programId: key, name: key, price }));
    const prices = key => details.filter(row => row.programKey === key).map(row => row.price);
    const summary = ['A', 'B'].map(key => ({ programKey: key, programId: key, name: key, count: 2, revenue: prices(key).reduce(addUah, 0), avgPrice: averageUah(prices(key)) }));
    // 90.90 + 90.10 is a whole 181, so only the prices themselves say that the average has kopecks.
    for (const [key, count, revenue, average] of [['', '4', '2 482 ₴', '620,50 ₴'], ['A', '2', '181 ₴', '90,50 ₴'], ['B', '2', '2 301 ₴', '1 151 ₴']]) {
        window.show({ summary, details }, key);
        const shown = [...window.document.querySelectorAll('#productSalesStats strong')].map(item => item.textContent.replace(/\s/g, ' '));
        assert.deepEqual([shown[0], shown[1], shown[3]], [count, revenue, average], key || 'all programs');
    }
});

test('the briefing and the old statistics fallback add prices, never glue their digits', () => {
    const source = read('js/settings.js');
    const total = new Function(`${functionSource(source, 'calcRevenue')}\nreturn calcRevenue;`)();
    const booking = price => ({ status: 'confirmed', price });
    assert.equal(total(['91', 90.9, '88.38', null, 0].map(booking)), 270.28);
    assert.equal(total([0.1, 0.2].map(booking)), 0.3);
    assert.match(read('js/center-page.js'), /Math\.round\(Number\(x\.price \|\| 0\) \* 100\), 0\) \/ 100/);
});
