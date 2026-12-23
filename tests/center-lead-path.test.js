'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { loadLeadPathStats } = require('../services/leadPathStats');

const ROOT = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(ROOT, 'js', 'center-page.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'center.html'), 'utf8');
const cut = (from, to) => {
    const start = page.indexOf(from);
    const end = page.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${from} exists`);
    return page.slice(start, end);
};

const STATS = {
    success: true,
    days: 30,
    businessScope: { mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] },
    current: { created: 120, answered: 96, offered: 60, booked: 34, rate: 28, timed: 80, medianMinutes: 38,
        buckets: { upTo15m: 20, upTo1h: 30, upTo4h: 15, upTo24h: 10, over24h: 5 } },
    previous: { created: 100, answered: 80, offered: 50, booked: 25, rate: 25, timed: 70, medianMinutes: 52, buckets: {} },
    waiting: { total: 16, overDay: 4 }
};

async function render(payload, { status = 200 } = {}) {
    const dom = new JSDOM('<div id="leadPathContent"></div>', { runScripts: 'outside-only' });
    const urls = [];
    Object.assign(dom.getInternalVMContext(), {
        console: { error() {} },
        CRM_BUSINESS_CONTEXTS: { event_genix: { label: 'Парк' } },
        getAuthHeaders: () => ({}),
        centerScopedApiUrl: url => url,
        fetch: async url => {
            urls.push(url);
            return { ok: status < 400, status, json: async () => payload };
        },
        escapeHtml: value => String(value),
        formatPrice: value => `${value} ₴`,
        setContainerLoading() {},
        centerStateHtml: title => `<p>${title}</p>`,
        setContainerState: (id, title, detail, tone) => {
            dom.window.document.getElementById(id).innerHTML = `<div class="center-state is-${tone}">${title}</div>`;
        }
    });
    dom.window.eval(`${cut('const CENTER_WEEKDAYS', 'async function loadCharts()')} window.run = loadLeadPath;`);
    await dom.window.run();
    return { root: dom.window.document.getElementById('leadPathContent'), urls };
}

const text = node => node.textContent.replace(/\s+/g, ' ').trim();

test('lead path shows the result, the change and a direct number on every bar', async () => {
    const { root, urls } = await render(STATS);
    assert.deepEqual(urls, ['/api/leads/path-stats']);
    const [booked, response, waiting] = [...root.querySelectorAll('.center-money-card')].map(text);
    assert.match(booked, /28 %.*\+3 в\. п\. \(було 25 %\).*34 з 120/);
    assert.match(response, /38 хв.*на 14 хв швидше \(було 52 хв\)/);
    assert.match(waiting, /16.*4 з них довше доби/);
    assert.equal(root.querySelector('.center-lead-link').getAttribute('href'), '/sales-funnel?pipeline_stage=new');

    const rows = [...root.querySelectorAll('.center-lead-bars > div')].map(text);
    assert.equal(rows.length, 9);
    assert.match(rows[0], /^Створено 120\s?100 %$/);
    assert.match(rows[3], /^Забронювали 34\s?28 %$/);
    assert.match(rows[8], /^понад добу 5\s?6 %$/);
    assert.doesNotMatch(text(root), /Оплатили|₴/, 'payments are not part of this block');
});

test('lead path never invents a comparison or a response time', async () => {
    const empty = { created: 0, answered: 0, offered: 0, booked: 0, rate: null, timed: 0, medianMinutes: null, buckets: {} };
    const { root } = await render({ ...STATS, previous: empty,
        current: { ...STATS.current, timed: 0, medianMinutes: null, buckets: { upTo15m: 0, upTo1h: 0, upTo4h: 0, upTo24h: 0, over24h: 0 } } });
    assert.equal(text(root).match(/немає з чим порівняти/g).length, 2);
    assert.match(text(root), /Немає записаних відповідей/);
    assert.doesNotMatch(root.innerHTML, /NaN|undefined|null/);

    const none = await render({ ...STATS, current: empty, previous: empty, waiting: { total: 0, overDay: 0 } });
    assert.equal(text(none.root), 'Лідів поки немає');
});

test('lead path separates no access from a failed load', async () => {
    assert.equal(text((await render({ success: false }, { status: 403 })).root), 'Ліди вам не відкриті');
    const failed = await render({ success: false }, { status: 500 });
    assert.ok(failed.root.querySelector('.is-error'), 'a failure must offer a retry, not zeros');
});

test('lead path section is on the page and loads with its section', () => {
    assert.match(html, /id="leadPathSection"/);
    assert.match(page, /leadPathSection: loadLeadPath,/);
});

test('lead path service keeps missing periods and medians honest', async () => {
    const queries = [];
    const queryable = {
        query: async (sql, params) => {
            queries.push({ sql, params });
            return sql.includes('WITH cohort')
                ? { rows: [{ is_current: true, created: 3, booked: 1, timed: 0, median_minutes: null }] }
                : { rows: [{ total: 2, over_day: 1 }] };
        }
    };
    const stats = await loadLeadPathStats(queryable, { scopeSql: 'l.business_context = $1', params: ['dar'] });
    assert.equal(stats.current.rate, 33);
    assert.equal(stats.current.medianMinutes, null);
    assert.equal(stats.previous.created, 0);
    assert.equal(stats.previous.rate, null);
    assert.deepEqual(stats.waiting, { total: 2, overDay: 1 });
    for (const { sql, params } of queries) {
        assert.match(sql, /l\.business_context = \$1/);
        assert.deepEqual(params, ['dar']);
    }
});
