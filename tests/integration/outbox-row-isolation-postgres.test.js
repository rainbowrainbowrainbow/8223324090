'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Pool } = require('pg');

const url = process.env.OUTBOX_TEST_DATABASE_URL;

test('relay isolates PostgreSQL statement failures across retries and concurrent workers', {
    skip: !url, timeout: 30000
}, async t => {
    assert.notEqual(process.env.NODE_ENV, 'production');
    assert.ok(!process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_PROJECT_ID && !process.env.RAILWAY_SERVICE_ID);
    assert.notEqual(url, process.env.DATABASE_URL);
    const target = new URL(url);
    assert.equal(target.hostname, '127.0.0.1');
    assert.equal(target.pathname, '/outbox_test');
    const schema = 'relay_' + randomUUID().replaceAll('-', '');
    const pool = new Pool({
        host: target.hostname, port: Number(target.port), user: decodeURIComponent(target.username),
        password: decodeURIComponent(target.password), database: 'outbox_test', max: 2,
        options: '-c search_path=' + schema, statement_timeout: 5000, connectionTimeoutMillis: 3000
    });
    let created = false;

    t.after(async () => {
        try { if (created) await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await pool.end(); }
    });
    await pool.query('CREATE SCHEMA ' + schema);
    created = true;
    for (const [file, table] of [['015_v19_core_modules', 'event_queue'], ['125_security_hardening', 'outbox_events']]) {
        const sql = fs.readFileSync(path.join(__dirname, '../../db/migrations', file + '.sql'), 'utf8');
        const start = sql.indexOf('CREATE TABLE IF NOT EXISTS ' + table + ' (');
        assert.notEqual(start, -1);
        await pool.query(sql.slice(start, sql.indexOf(');', start) + 2));
    }

    // Load a fresh worker without external dispatch or real credentials.
    let dispatches = 0;
    const errors = [];
    function worker() {
        const context = {
            module: { exports: {} },
            setImmediate() { dispatches++; },
            require(id) {
                if (id === '../db') return { pool };
                if (id === '../utils/logger') return { createLogger: () => ({
                    info() {}, error(message, err) { if (err) errors.push(err.code || message); }
                }) };
                return {};
            }
        };
        vm.runInNewContext(fs.readFileSync(require.resolve('../../services/eventBus'), 'utf8'), context);
        return context.module.exports;
    }

    const first = worker();
    for (const size of [101, 99, 200, 100]) {
        await first.publishInTransaction(pool, 'fixture.created', { size }, 'fixture', 'same', 'k'.repeat(size));
    }
    assert.equal(await first.processOutbox(), 2);
    assert.deepEqual(errors, []);
    assert.equal(dispatches, 2);
    const restarted = worker();
    for (let i = 1; i <= 5; i++) assert.equal(await restarted.processOutbox(), 0);
    const rows = await pool.query('SELECT publish_attempts, published_at IS NOT NULL AS done, last_error FROM outbox_events ORDER BY id');
    assert.deepEqual(rows.rows.map(r => [r.publish_attempts, r.done, !!r.last_error]),
        [[5, false, true], [0, true, false], [5, false, true], [0, true, false]]);
    assert.deepEqual((await pool.query('SELECT length(idempotency_key) AS size FROM event_queue ORDER BY id')).rows,
        [{ size: 99 }, { size: 100 }]);
    for (let i = 0; i < 40; i++) {
        await first.publishInTransaction(pool, 'fixture.created', { i }, 'fixture', String(i), 'extra-' + i);
    }
    const results = await Promise.all([first.processOutbox(), restarted.processOutbox()]);
    assert.deepEqual(results, [20, 20]);
    assert.equal(await worker().processOutbox(), 0);
    assert.equal((await pool.query('SELECT COUNT(DISTINCT idempotency_key)::int AS n FROM event_queue')).rows[0].n, 42);
    assert.equal(dispatches, 42);
    assert.deepEqual(errors, []);
});
