'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('task readback preserves exact Kyiv time, accepts date-only moves and rolls back a genuine mismatch', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(login.status, 200);
    const session = await login.json();
    async function call(endpoint, method = 'GET', body) {
        const response = await fetch(base + endpoint, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (session.accessToken || session.token) },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        return { status: response.status, data: await response.json() };
    }
    const { rescheduleTask } = require('../../services/taskReschedule');
    const { createTask } = require('../../services/taskEngine');
    const { id } = await createTask({ title: 'Synthetic due readback', date: '2099-07-03',
        task_mode: 'work', owner_user_id: session.user.id, created_by: 'isolated_test',
        created_by_user_id: session.user.id
    }, { pool: db, skipNotifications: true });
    const read = () => db.query(
        "SELECT date, deadline AT TIME ZONE 'UTC' AS deadline, version FROM tasks WHERE id=$1", [id]
    ).then(result => result.rows[0]);
    const rescheduled = await call('/api/tasks/' + id + '/reschedule', 'POST', { deadline: '2099-07-05T00:30:00+03:00' });
    assert.equal(rescheduled.status, 200, JSON.stringify(rescheduled.data));
    assert.equal((await read()).date, '2099-07-05');
    assert.equal((await read()).deadline.toISOString(), '2099-07-04T21:30:00.000Z');
    const exact = await call('/api/tasks/' + id);
    assert.equal(exact.status, 200);
    assert.equal(exact.data.deadline, '2099-07-04T21:30:00.000Z');

    await rescheduleTask(id, { date: '2099-07-06', deadline: null }, session.user, { pool: db, businessContext: 'event_genix' });
    const invalidDateOnly = await call('/api/tasks/' + id + '/reschedule', 'POST', { dateOnly: '2099-02-30' });
    assert.equal(invalidDateOnly.status, 400);
    const dateOnly = await call('/api/tasks/' + id + '/reschedule', 'POST', { dateOnly: '2099-07-08' });
    assert.equal(dateOnly.status, 200);
    assert.equal(dateOnly.data.meta.canonicalField, 'tasks.date');
    const before = await read();
    assert.equal(before.date, '2099-07-08');
    assert.equal(before.deadline, null);
    await db.query(`CREATE FUNCTION fixture_change_due_date() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.date = '2099-07-29'; RETURN NEW; END $$`);
    await db.query(`CREATE TRIGGER fixture_change_due_date BEFORE UPDATE OF date ON tasks
        FOR EACH ROW WHEN (NEW.date = '2099-07-07') EXECUTE FUNCTION fixture_change_due_date()`);
    try {
        const rejected = await call('/api/tasks/' + id + '/reschedule', 'POST', { deadline: '2099-07-07T11:00:00+03:00' });
        assert.equal(rejected.status, 409, JSON.stringify(rejected.data));
        assert.equal(rejected.data.code, 'READBACK_MISMATCH');
        assert.deepEqual(await read(), before);
    } finally {
        await db.query('DROP TRIGGER fixture_change_due_date ON tasks');
        await db.query('DROP FUNCTION fixture_change_due_date()');
    }
});
