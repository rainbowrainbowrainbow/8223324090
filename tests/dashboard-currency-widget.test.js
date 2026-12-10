'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const dashboard = require('../routes/dashboard');

const {
    CURRENCY_WIDGET_CODES,
    NBU_EXCHANGE_URL,
    fetchCurrency,
    loadCurrencyWidgetData,
    normalizeNbuCurrencyRows,
    resetCurrencyMemoryForTest
} = dashboard.__currencyTest;

function nbuRows() {
    return [
        { cc: 'AUD', rate: 29.7, exchangedate: '10.12.2026' },
        { cc: 'USD', rate: 41.3, exchangedate: '10.12.2026' },
        { cc: 'EUR', rate: 48.1, exchangedate: '10.12.2026' },
        { cc: 'PLN', rate: 11.2, exchangedate: '10.12.2026' },
        { cc: 'GBP', rate: 55.4, exchangedate: '10.12.2026' },
        { cc: 'CZK', rate: 1.9, exchangedate: '10.12.2026' }
    ];
}

// Minimal stand-in for dashboard_cache: honours expiry like the real query.
function memoryDb() {
    const rows = new Map();
    return {
        rows,
        expire(key) {
            const row = rows.get(key);
            if (row) row.expiresAt = 0;
        },
        async query(sql, params) {
            if (/^\s*SELECT/i.test(sql)) {
                const row = rows.get(params[0]);
                return { rows: row && row.expiresAt > Date.now() ? [{ data: JSON.parse(row.data) }] : [] };
            }
            rows.set(params[0], { data: params[1], ttl: params[2], expiresAt: Date.now() + params[2] * 1000 });
            return { rows: [] };
        }
    };
}

test('the widget reads the official NBU feed and keeps a short list of currencies', () => {
    assert.equal(NBU_EXCHANGE_URL, 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json');
    assert.deepEqual([...CURRENCY_WIDGET_CODES], ['USD', 'EUR', 'PLN', 'GBP', 'CZK']);
    const data = normalizeNbuCurrencyRows(nbuRows());
    assert.deepEqual(data.rates, { USD: 41.3, EUR: 48.1, PLN: 11.2, GBP: 55.4, CZK: 1.9 });
    assert.equal(data.usd, 41.3);
    assert.equal(data.eur, 48.1);
    assert.equal(data.date, '10.12.2026');
    assert.equal(data.names.PLN, 'Злотий');
    assert.equal(data.stale, false);
    assert.equal(normalizeNbuCurrencyRows([{ cc: 'USD', rate: 'x' }]), null);
    assert.equal(normalizeNbuCurrencyRows({ broken: true }), null);
});

test('fetchCurrency reports an error for a failed or empty NBU answer and passes a timeout signal', async () => {
    let seenSignal = null;
    const ok = await fetchCurrency({
        fetchImpl: async (url, options) => {
            seenSignal = options.signal;
            return { ok: true, json: async () => nbuRows() };
        }
    });
    assert.equal(ok.rates.USD, 41.3);
    assert.ok(seenSignal);
    assert.equal((await fetchCurrency({ fetchImpl: async () => ({ ok: false }) })).error, 'Currency API unavailable');
    assert.equal((await fetchCurrency({ fetchImpl: async () => ({ ok: true, json: async () => [] }) })).error, 'Currency API returned no rates');
    assert.equal((await fetchCurrency({ fetchImpl: async () => { throw new Error('offline'); } })).error, 'Currency fetch failed');
});

test('a failed NBU answer is never cached as the rate list and falls back to the last good list', async () => {
    resetCurrencyMemoryForTest();
    const db = memoryDb();
    let calls = 0;
    let fail = false;
    const fetchRates = async () => {
        calls++;
        return fail ? { error: 'Currency fetch failed' } : normalizeNbuCurrencyRows(nbuRows());
    };

    const first = await loadCurrencyWidgetData({ db, fetchRates });
    assert.equal(first.rates.EUR, 48.1);
    assert.equal(first.stale, false);
    assert.equal(db.rows.get('currency').ttl, 3600);
    assert.ok(db.rows.get('currency_last_good').ttl > 3600);

    const cached = await loadCurrencyWidgetData({ db, fetchRates });
    assert.equal(cached.rates.USD, 41.3);
    assert.equal(calls, 1, 'fresh cache is reused');

    db.expire('currency');
    fail = true;
    const fallback = await loadCurrencyWidgetData({ db, fetchRates });
    assert.equal(fallback.stale, true);
    assert.equal(fallback.rates.USD, 41.3);
    assert.equal(db.rows.get('currency').ttl, 300, 'NBU is retried soon after a failure');
    assert.equal(calls, 2);
});

test('with no last good list the widget answers with an explicit error and empty rates', async () => {
    resetCurrencyMemoryForTest();
    const db = memoryDb();
    const result = await loadCurrencyWidgetData({ db, fetchRates: async () => ({ error: 'Currency fetch failed' }) });
    assert.equal(result.error, 'Currency fetch failed');
    assert.deepEqual(result.rates, {});
    assert.equal(db.rows.has('currency'), false, 'errors are not cached');
});

test('a broken cache table does not break the widget', async () => {
    resetCurrencyMemoryForTest();
    const db = { query: async () => { throw Object.assign(new Error('no table'), { code: '42P01' }); } };
    const result = await loadCurrencyWidgetData({ db, fetchRates: async () => normalizeNbuCurrencyRows(nbuRows()) });
    assert.equal(result.rates.GBP, 55.4);
    const fallback = await loadCurrencyWidgetData({ db, fetchRates: async () => ({ error: 'x' }) });
    assert.equal(fallback.stale, true, 'process memory keeps the last good list');
});
