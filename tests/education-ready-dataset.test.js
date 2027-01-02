'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DATABASES, FIXED_ANCHOR, assertLocalTarget, buildPlan, kyivDate, roster, expectedReport, addDays } = require('../scripts/lib/education-ready-dataset');
const env = { NODE_ENV: 'test', EDU_READY_LOCAL_CONFIRM: 'SEED_OWNED_LOCAL_EDUCATION', PGHOST: '127.0.0.1', PGPORT: '55469', PGDATABASE: DATABASES.demo };
test('seed refuses remote, wrong port, unknown DB and production aliases', () => {
    assertLocalTarget('demo', env);
    for (const override of [{ PGHOST: 'example.com' }, { PGPORT: '5432' }, { PGDATABASE: 'production' },
        { DATABASE_URL: 'configured' }, { NODE_ENV: 'production' }, { RAILWAY_PROJECT_ID: 'configured' }])
        assert.throws(() => assertLocalTarget('demo', { ...env, ...override }));
    assert.throws(() => assertLocalTarget('fixed', { ...env, PGDATABASE: DATABASES.fixed }));
});
test('fixed fixture remains identical and Kyiv date handles midnight and DST boundaries', () => {
    assert.deepEqual(buildPlan('fixed'), buildPlan('fixed'));
    assert.equal(buildPlan('fixed').anchorDate, FIXED_ANCHOR);
    assert.equal(kyivDate(new Date('2026-10-03T21:30:00Z')), '2026-10-04');
    assert.equal(kyivDate(new Date('2026-01-03T21:30:00Z')), '2026-01-03');
    assert.throws(() => addDays('2026-02-30', 0));
});
test('fixture covers full/empty/archive, membership replacement and independent historical totals', () => {
    const plan = buildPlan('fixed');
    assert.equal(plan.lessons.filter(row => row.context === 'dar').length, 36);
    assert.equal(plan.children.filter(row => row.context === 'dar').length, 24);
    assert.deepEqual([...new Set(plan.lessons.map(row => row.duration))].sort((a, b) => a - b), [30, 45, 60, 90]);
    assert.equal(roster(plan, 'empty', plan.anchorDate).length, 0);
    assert.equal(roster(plan, 'english', plan.anchorDate).length, 6);
    assert.equal(roster(plan, 'archive', plan.anchorDate).length, 0);
    assert.ok(roster(plan, 'english', addDays(plan.anchorDate, -21)).includes('child-0'));
    assert.ok(!roster(plan, 'english', addDays(plan.anchorDate, -7)).includes('child-0'));
    const result = expectedReport(plan, 'dar', addDays(plan.anchorDate, -60), addDays(plan.anchorDate, -1));
    assert.deepEqual(result.summary, { held: 18, cancelled: 2, scheduled: 0, journalsNotStarted: 5, present: 38, absent: 13, excused: 9, unmarked: 18 });
});
test('retained manual name is rejected by the existing disposable reset guard', () => {
    const { assertSafeTestDatabaseUrl } = require('../scripts/test-db-safety');
    assert.throws(() => assertSafeTestDatabaseUrl(`postgres://localhost:55469/${DATABASES.demo}`, {
        TEST_DATABASE_RESET_CONFIRM: 'RESET_DISPOSABLE_TEST_DATABASE' }), /name must contain/);
});
test('preview subprocess blocks outbound HTTP, fetch and TCP while its environment excludes providers', () => {
    const { spawnSync } = require('node:child_process');
    const { safeEnvironment } = require('../scripts/start-education-ready-preview');
    const childEnv = safeEnvironment(DATABASES.demo);
    assert.equal(childEnv.BACKUP_OUTBOUND_HOLD, 'true');
    assert.equal(childEnv.OPENAI_API_KEY, undefined); assert.equal(childEnv.DATABASE_URL, undefined);
    const code = `const assert=require('node:assert/strict');
        assert.throws(()=>fetch('https://example.invalid'),/blocked outbound HTTP/);
        assert.throws(()=>require('node:https').get('https://example.invalid'),/blocked outbound HTTP/);
        assert.throws(()=>require('node:net').connect({host:'8.8.8.8',port:443}),/blocked outbound TCP/);
        console.log('Outbound guards PASS');`;
    const result = spawnSync(process.execPath, ['-e', code], { env: childEnv, windowsHide: true, encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    assert.match(result.stdout, /Outbound guards PASS/);
});

test('current isolated bootstrap is anonymized before inserting synthetic teachers', async t => {
    const { seedDataset } = require('../scripts/lib/education-ready-dataset');
    const fixedEnv = { ...env, PGDATABASE: DATABASES.fixed, ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER: 'true' };
    const staffIds = Array.from({ length: 67 }, (_, i) => i + 1);
    const stopAfterBaseline = new Error('Synthetic checkpoint at first teacher insert');
    function fakePool(staff, contractors) {
        const calls = [];
        let released = false;
        const client = {
            async query(source, params) {
                const sql = source.trim().replace(/\s+/g, ' ');
                calls.push({ sql, params });
                if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.startsWith('SELECT pg_advisory_xact_lock')) return {};
                if (sql === 'SELECT current_database() name, inet_server_port() port') {
                    return { rows: [{ name: DATABASES.fixed, port: 55469 }] };
                }
                if (sql === 'SELECT value FROM settings WHERE key=$1') return { rows: [] };
                if (/^SELECT count\(\*\)::int n FROM (customers|customer_children|education_groups|bookings)$/.test(sql)) {
                    return { rows: [{ n: 0 }] };
                }
                if (sql === 'SELECT id FROM staff ORDER BY id') return { rows: staff.map(id => ({ id })) };
                if (sql === 'SELECT id FROM contractors ORDER BY id') return { rows: contractors.map(id => ({ id })) };
                if (/^UPDATE staff SET /.test(sql)) return {};
                if (/^INSERT INTO staff\(/.test(sql)) throw stopAfterBaseline;
                assert.fail('Unexpected fixture SQL');
            },
            release() { released = true; },
        };
        return { pool: { connect: async () => client }, calls, released: () => released };
    }

    await t.test('exact 67-row baseline and empty contractor table reach teacher inserts', async () => {
        const db = fakePool(staffIds, []);
        await assert.rejects(seedDataset(db.pool, 'fixed', fixedEnv), err => err === stopAfterBaseline);
        const scrub = db.calls.find(call => /^UPDATE staff SET /.test(call.sql));
        assert.deepEqual(scrub.params, [staffIds]);
        assert.match(scrub.sql, /is_active=false,phone=NULL,emergency_phone=NULL,telegram_username=NULL,telegram_id=NULL/);
        assert.match(scrub.sql, /WHERE id=ANY\(\$1::int\[\]\)$/);
        assert.equal(db.calls.some(call => /^(?:INSERT INTO|UPDATE) contractors\b/.test(call.sql)), false);
        const teacher = db.calls.find(call => /^INSERT INTO staff\(/.test(call.sql));
        assert.deepEqual(teacher.params.slice(0, 2), buildPlan('fixed').teachers[0]);
        assert.doesNotMatch(teacher.sql, /phone|telegram/);
        assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
        assert.ok(db.released());
    });

    for (const [label, staff, contractors, expected] of [
        ['wrong staff set with the same count', [...staffIds.slice(0, -1), 68], [], /Unknown startup staff set/],
        ['unexpected contractor in target', staffIds, [1], /Unknown startup contractor set/],
    ]) {
        await t.test(label + ' fails before any writes', async () => {
            const db = fakePool(staff, contractors);
            await assert.rejects(seedDataset(db.pool, 'fixed', fixedEnv), expected);
            assert.equal(db.calls.some(call => /^(?:UPDATE|INSERT|DELETE)\b/.test(call.sql)), false);
            assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
            assert.ok(db.released());
        });
    }
});
