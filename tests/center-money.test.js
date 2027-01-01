'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(ROOT, 'js', 'center-page.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'center.html'), 'utf8');
const start = page.indexOf('const CENTER_WEEKDAYS');
const end = page.indexOf('async function loadCharts()', start);
assert.ok(start >= 0 && end > start, 'Center money source exists');

const plain = value => JSON.parse(JSON.stringify(value));

function createMoney(respond = async () => ({ ok: true, json: async () => ({ daily: [] }) })) {
    const dom = new JSDOM(`<button class="kpi-period-tab active" data-money-period="week"></button>
        <button class="kpi-period-tab" data-money-period="month"></button><div id="moneyContent"></div>`, { runScripts: 'outside-only' });
    const context = dom.getInternalVMContext();
    const urls = [];
    Object.assign(context, {
        console: { error() {} },
        API_BASE: '/api',
        CRM_BUSINESS_CONTEXTS: { event_genix: { label: 'Парк' } },
        getAuthHeaders: () => ({}),
        fetch: async url => { urls.push(url); return respond(url); },
        escapeHtml: value => String(value),
        formatPrice: value => `${value} ₴`,
        setContainerLoading() {},
        centerStateHtml: title => `<p>${title}</p>`,
        setContainerState: (id, title, detail, tone) => {
            dom.window.document.getElementById(id).innerHTML = `<div class="center-state is-${tone}">${title}</div>`;
        }
    });
    dom.window.eval(`${page.slice(start, end)}
        window.money = { centerMoneyRanges, centerMoneySum, centerMoneyCumulative, centerMoneySubtitle, centerMoneyDelta, centerMoneyScale, loadMoney, bindCenterMoney };`);
    return { ...dom.window.money, document: dom.window.document, urls };
}

test('money ranges compare the same number of days up to today', () => {
    const { centerMoneyRanges } = createMoney();
    const wednesday = plain(centerMoneyRanges(new Date('2026-12-23T10:00:00Z')));
    assert.deepEqual(wednesday.week, {
        current: { from: '2026-12-21', to: '2026-12-23' },
        previous: { from: '2026-12-14', to: '2026-12-16' }
    });
    assert.deepEqual(wednesday.month, {
        current: { from: '2026-12-01', to: '2026-12-23' },
        previous: { from: '2026-11-01', to: '2026-11-23' }
    });
    assert.deepEqual(wednesday.previousMonth, { from: '2026-11-01', to: '2026-11-30' });

    const sunday = centerMoneyRanges(new Date('2026-12-20T10:00:00Z'));
    assert.equal(sunday.week.current.from, '2026-12-14', 'Sunday closes the week that started on Monday');

    const longMonth = centerMoneyRanges(new Date('2027-03-31T10:00:00Z'));
    assert.equal(longMonth.month.previous.to, '2027-02-28', 'a shorter previous month is clamped');

    const newYear = centerMoneyRanges(new Date('2026-12-31T22:30:00Z'));
    assert.equal(newYear.today, '2027-01-01', 'today follows Kyiv time');
    assert.equal(newYear.previousMonth.from, '2026-12-01');
});

test('money sums use confirmed bookings only and never divide by zero', () => {
    const { centerMoneySum, centerMoneyCumulative } = createMoney();
    const daily = [
        { date: '2026-12-01', revenue: 900, confirmedRevenue: 500, confirmedCount: 1 },
        { date: '2026-12-03', revenue: 700, confirmedRevenue: 700, confirmedCount: 2 },
        { date: '2026-12-09', revenue: 999, confirmedRevenue: 999, confirmedCount: 1 }
    ];
    const range = { from: '2026-12-01', to: '2026-12-04' };
    assert.deepEqual(plain(centerMoneySum(daily, range)), { value: 1200, count: 3, average: 400 });
    assert.equal(centerMoneySum([], range).average, null);
    assert.deepEqual(plain(centerMoneyCumulative(daily, range)), [500, 500, 1200, 1200]);
});

test('the average booking keeps kopecks when a price has them and stays whole otherwise', () => {
    const { centerMoneySum } = createMoney();
    const range = { from: '2026-12-01', to: '2026-12-04' };
    const sum = (...days) => plain(centerMoneySum(days.map(([confirmedRevenue, confirmedCount, confirmedHasKopecks], index) =>
        ({ date: `2026-12-0${index + 1}`, confirmedRevenue, confirmedCount, confirmedHasKopecks })), range));
    // 90.90 and 90.10 in one day reach the page as a whole 181, so the server has to say that there were kopecks.
    assert.deepEqual(sum([181, 2, true]), { value: 181, count: 2, average: 90.5 });
    assert.deepEqual(sum([181, 2]), { value: 181, count: 2, average: 91 });
    assert.deepEqual(sum([101, 1], [88.38, 1, true], [90.9, 1, true]), { value: 280.28, count: 3, average: 93.43 });
    assert.deepEqual(sum([0.1, 1, true], [0.2, 1, true]), { value: 0.3, count: 2, average: 0.15 }, 'days are added in kopecks');
});

test('money change is honest about zero and missing previous values', () => {
    const { centerMoneyDelta } = createMoney();
    const text = (...args) => centerMoneyDelta(...args).text;
    assert.equal(text(84000, 75000), '+12 % (було 75000 ₴)');
    assert.equal(text(60, 100), '−40 % (було 100 ₴)');
    assert.equal(text(14, 13, { percent: false, format: String }), '+1 (було 13)');
    assert.equal(text(2, 0, { percent: false, format: String }), '+2 (було 0)');
    assert.equal(text(500, 0), 'було 0 ₴');
    assert.equal(text(500, 500), 'без змін (було 500 ₴)');
    assert.equal(text(100001, 100000), 'майже без змін (було 100000 ₴)');
    assert.equal(centerMoneyDelta(null, 500).tone, 'flat');
});

test('money chart scale always covers the maximum', () => {
    const { centerMoneyScale } = createMoney();
    for (const max of [1, 7, 999, 1000, 640000, 800000, 3210000]) {
        const { top, ticks } = centerMoneyScale(max);
        assert.ok(top >= max && ticks.length >= 3 && ticks.length <= 6, String(max));
    }
    assert.equal(centerMoneyScale(0).top, 1);
});

test('money subtitle names the business, the visibility and both periods', () => {
    const { centerMoneyRanges, centerMoneySubtitle } = createMoney();
    const data = { ranges: centerMoneyRanges(new Date('2026-12-23T10:00:00Z')), businessScope: { mode: 'single', selectedContexts: ['event_genix'] }, visibility: 'team' };
    assert.equal(centerMoneySubtitle(data, 'week'), 'Парк · уся команда · пн–ср, 21–23 грудня, порівняно з 14–16 грудня');
    assert.equal(centerMoneySubtitle({ ...data, visibility: 'own' }, 'month'), 'Парк · лише мої броні · 1–23 грудня, порівняно з 1–23 листопада');
});

test('money loads once, switches the period without a new request and offers retry on failure', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
    const money = createMoney(async () => ({ ok: true, json: async () => ({ daily: [{ date: today, confirmedRevenue: 300, confirmedCount: 1 }], visibility: 'team' }) }));
    money.bindCenterMoney();
    await money.loadMoney();
    assert.equal(money.document.querySelectorAll('.center-money-card').length, 3);
    const month = money.document.querySelector('[data-money-period="month"]');
    month.click();
    assert.equal(month.getAttribute('aria-pressed'), 'true');
    assert.equal(money.urls.length, 1);

    const broken = createMoney(async () => ({ ok: false, status: 500 }));
    await broken.loadMoney();
    assert.ok(broken.document.querySelector('.center-state.is-error'));
});

test('money section is closed for users without the revenue right and does not claim payments', () => {
    assert.match(page, /CENTER_FINANCIAL_ONLY_SECTIONS = new Set\(\[[^\]]*'moneySection'/);
    assert.match(html, /id="moneySection"/);
    assert.match(page.slice(start, end), /Сума цін, це ще не гроші в касі/);
});
