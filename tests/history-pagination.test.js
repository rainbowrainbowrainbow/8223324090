'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');

test('history clamps pagination before binding SQL and preserves business and search parameters', async () => {
    const filename = require.resolve('../routes/history');
    const localRequire = createRequire(filename);
    const loaded = { exports: {} };
    const calls = [];
    const pool = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.startsWith('SELECT COUNT')) return { rows: [{ count: '0' }] };
            if (params.at(-2) < 0) throw new Error('LIMIT must not be negative');
            return { rows: [] };
        }
    };
    vm.runInNewContext(readFileSync(filename, 'utf8'), {
        module: loaded,
        require: id => id === '../db' ? { pool } : localRequire(id)
    }, { filename });
    const route = loaded.exports.stack.find(layer => layer.route?.methods.get).route;
    for (const [limit, expected] of [['-3', 1], ['0', 200], ['invalid', 200], ['35', 35], ['999', 500]]) {
        calls.length = 0;
        const req = {
            user: { id: 1, role: 'creator', business_contexts: ['event_genix'], default_business_context: 'event_genix' },
            headers: { 'x-business-context': 'event_genix' },
            query: { limit, offset: '-5', search: 'example' }, method: 'GET'
        };
        let body, status = 200;
        const res = { locals: {}, json(value) { body = value; }, status(code) { status = code; return this; } };
        await route.stack.at(-1).handle(req, res);
        assert.equal(status, 200);
        assert.equal(body.limit, expected);
        assert.equal(body.offset, 0);
        assert.equal(calls.length, 2);
        assert.match(calls[1].sql, /business_context/);
        assert.deepEqual([...calls[1].params], [...calls[0].params, expected, 0]);
        assert.deepEqual([...calls[0].params.slice(-2)], ['%example%', '%example%']);
    }
});
