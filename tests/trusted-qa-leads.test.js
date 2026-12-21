'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { target } = require('../scripts/trusted-qa-leads');
const { RESET_CONFIRMATION } = require('../scripts/test-db-safety');

const env = {
    NODE_ENV: 'test', REQUIRE_ISOLATED_TEST_TARGET: 'true',
    ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER: 'true', BACKUP_OUTBOUND_HOLD: 'true',
    TEST_DATABASE_RESET_CONFIRM: RESET_CONFIRMATION, TEST_URL: 'http://127.0.0.1:4002',
    TEST_DATABASE_URL: 'postgres://fixture@127.0.0.1:5411/qa6_test_100000000000'
};

test('QA6 binds a single run ID to a local disposable database', () => {
    assert.equal(target(env).runId, 'qa6-100000000000');
    for (const key of Object.keys(env)) assert.throws(() => target({ ...env, [key]: '' }), key);
});

test('QA6 refuses production overrides, nonlocal peers, connection overrides and generic databases', () => {
    for (const extra of [
        { NODE_ENV: 'production' }, { DATABASE_URL: env.TEST_DATABASE_URL },
        { PGOPTIONS: '--search_path=other' }, { PGSERVICE: 'other' },
        { TEST_DATABASE_URL: env.TEST_DATABASE_URL + '?host=example.org' },
        { TEST_DATABASE_URL: env.TEST_DATABASE_URL.replace('127.0.0.1', 'example.org') },
        { TEST_DATABASE_URL: env.TEST_DATABASE_URL.replace('qa6_test_', 'test_') },
        { TEST_URL: 'https://example.org:4002' }, { TEST_URL: 'http://localhost:4002' }
    ]) assert.throws(() => target({ ...env, ...extra }));
});

const { connectionOptions, leadTrustedQa } = require('../middleware/leadTrustedQa');
const { scopedPool, runWithLeadQa, inLeadQa } = require('../services/leadQaScope');

test('dedicated target cannot be the main database or select a host from query parameters', () => {
    const options = { NODE_ENV: 'test', PGDATABASE: 'control', TRUSTED_LEAD_QA_DATABASE_URL: env.TEST_DATABASE_URL };
    assert.equal(connectionOptions(options).database, 'qa6_test_100000000000');
    assert.throws(() => connectionOptions({ ...options, PGDATABASE: 'qa6_test_100000000000' }));
    assert.throws(() => connectionOptions({ ...options, DATABASE_URL: env.TEST_DATABASE_URL }));
    assert.throws(() => connectionOptions({ ...options, TRUSTED_LEAD_QA_DATABASE_URL: env.TEST_DATABASE_URL + '?host=other' }));
    assert.throws(() => connectionOptions({ ...options, NODE_ENV: 'production' }));
    assert.throws(() => connectionOptions({ ...options, PGDATABASE: '' }));
});

test('QA prefix requires configured server and token, normal API requests pass through', async () => {
    const res = { set() {}, status(code) { this.code = code; return this; }, json() { return this.code; } };
    const req = { path: '/trusted-lead-qa/leads', get: () => undefined };
    assert.equal(await leadTrustedQa(req, res, () => 'normal'), 403);
    assert.equal(await leadTrustedQa({ ...req, path: '/leads' }, res, () => 'normal'), 'normal');
});

test('concurrent scoped and ordinary calls stay separate after async callbacks and failures', async () => {
    const primary = { query: () => 'primary', connect: () => 'primary' };
    const isolated = { query: () => 'sandbox', connect: () => 'sandbox' };
    const db = scopedPool(primary);
    const query = db.query;
    const later = () => new Promise(resolve => setImmediate(resolve));
    await Promise.all(Array.from({ length: 24 }, (_, i) => {
        const check = async expected => {
            await later();
            assert.equal(query(), expected);
            assert.equal(db.connect(), expected);
            assert.equal(inLeadQa(), expected === 'sandbox');
        };
        return i % 2 ? runWithLeadQa(isolated, () => check('sandbox')) : check('primary');
    }));
    await assert.rejects(runWithLeadQa(isolated, async () => { throw Error('injected'); }), /injected/);
    assert.equal(query(), 'primary');
});
