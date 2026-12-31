'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Invoke real route functions in isolation. No listening sockets, DB or real auth/session.
function fixture(name, query) {
    const scope = { mode: 'single', activeContext: 'site-a', selectedContexts: ['site-a'] };
    const bind = (params, _, alias) => alias + '.business_context = $' + params.push('site-a');
    const noop = () => {};
    const deps = {
        express: require('express'), exceljs: require('exceljs'),
        '../utils/financeAmounts': require('../utils/financeAmounts'),
        '../utils/financeReporting': require('../utils/financeReporting'),
        '../db': { pool: { query } },
        '../utils/logger': { createLogger: () => ({ warn: noop, error: noop, info: noop }) },
        '../middleware/auth': { requireAction: () => noop, requirePageCapability: () => noop },
        '../middleware/businessScopeGuard': { requireParkRecords: () => noop },
        '../services/taskExecution': {}, '../services/payrollSettlement': {},
        '../services/taskEngine': { createTask: async () => null },
        '../services/businessContext': { DEFAULT_BUSINESS_CONTEXT: 'site-a', businessContextFromRequest: () => 'site-a',
            normalizeBusinessContext: x => x, resolveBusinessScope: () => scope, requireBusinessScope: () => true,
            pushBusinessScopeCondition: bind, pushBusinessContextCondition: bind }
    };
    const module = { exports: {} };
    vm.runInNewContext(read('routes/' + name + '.js'), { module, setImmediate, Buffer,
        require: id => { assert.ok(Object.hasOwn(deps, id), id); return deps[id]; } });
    return async (method, route, data = {}) => {
        const layer = module.exports.stack.find(x => x.route?.path === route && x.route.methods[method]);
        const chunks = [];
        const res = Object.assign(new (require('node:stream').PassThrough)(), { statusCode: 200, status(n) { this.statusCode = n; return this; },
            setHeader: noop, json(value) { this.body = value; }, send(value) { this.body = value; } });
        res.on('data', chunk => chunks.push(chunk));
        await layer.route.stack.at(-1).handle({ params: { id: 42 }, body: data, query: data, user: { id: 1 } }, res);
        await new Promise(resolve => setImmediate(resolve));
        if (chunks.length) res.body = Buffer.concat(chunks);
        return res;
    };
}

test('the list, count, totals, daily, category and status queries share a bound selection', async () => {
    const queries = [];
    const call = fixture('reports', async (sql, args) => {
        queries.push({ sql, args: Array.from(args) });
        return { rows: /SELECT COUNT\(\*\) FROM/.test(sql) ? [{ count: 0 }] : [] };
    });
    const selection = { dateFrom: '2099-01-01', dateTo: '2099-01-31', submittedBy: 'A_%', status: 'done',
        category: 'Офіс', hashtag: 'test', type: 'expense' };
    assert.equal((await call('get', '/', selection)).statusCode, 200);
    const summary = await call('get', '/summary', selection);
    assert.equal(summary.statusCode, 200);
    assert.equal(summary.body.totals.profit, 0);
    assert.equal(queries.length, 7);
    for (const { sql, args } of queries.slice(0, 6)) {
        assert.deepEqual(args.slice(0, 8), ['site-a', selection.dateFrom, selection.dateTo, 'expense', 'done', 'A_%', 'Офіс', '["test"]']);
        assert.match(sql, /r.business_context = \$1.*r.created_at >= \$2.*r.created_at < \(\$3/s);
        assert.match(sql, /r.status = \$5 AND BTRIM\(r.submitted_by\) = \$6 AND r.category = \$7 AND r.hashtags @> \$8/);
    }
    queries.length = 0;
    await call('get', '/summary', { dateFrom: selection.dateFrom, dateTo: selection.dateTo });
    for (const { sql } of queries.filter(x => x.sql.includes('SUM(amount)'))) {
        assert.match(sql, /hashtag_active IS NOT FALSE/s);
    }
});

test('summary changes author and status together, keeps today separate and handles empty results', async () => {
    const call = fixture('reports', async (sql, args) => {
        const [, start, , status, author] = args;
        const values = { 'done/A': 3200, 'new/B': 75 };
        const total = start === '2099-03-01' ? values[status + '/' + author] : 120;
        if (!total) return { rows: [] };
        return { rows: [{ type: 'income', total, count: 1, status, category: 'demo', day: start }] };
    });
    for (const [status, submittedBy, expected] of [['done', 'A', 3200], ['new', 'B', 75], ['new', 'A', 0]]) {
        const { body } = await call('get', '/summary', { status, submittedBy, dateFrom: '2099-03-01', dateTo: '2099-03-31' });
        assert.equal(body.today.income, 120);
        assert.equal(body.totals.profit, expected);
        for (const data of [body.daily, body.categories]) assert.equal(data.reduce((n, x) => n + x.total, 0), expected);
    }
});
