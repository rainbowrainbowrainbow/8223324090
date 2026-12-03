'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('recurring tasks recover a missed tick and partial failure once per business, template and day', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { checkRecurringTasks } = require('../../services/recurringTaskWorker');
    const { createTask } = require('../../services/kleshnya');
    const date = '2099-07-06';
    const check = (day, time) => checkRecurringTasks({ db, now: Date.parse(`${day}T${time}:00+03:00`) });
    const seed = async (title, context = 'event_genix', active = true) => (await db.query(
        `INSERT INTO task_templates (title,business_context,recurrence_pattern,is_active,created_by)
         VALUES ($1,$2,'daily',$3,'isolated_test') RETURNING id`, [title, context, active]
    )).rows[0].id;
    const first = await seed('QA recurring first');
    const failing = await seed('QA recurring write failure');
    const legacy = await seed('QA recurring terminal legacy');
    const other = await seed('QA recurring second business', 'intensiv');
    await seed('QA recurring paused', 'event_genix', false);
    const historic = await createTask({
        title: 'QA recurring terminal legacy', date, template_id: legacy, source_type: 'recurring', created_by: 'system'
    }, { pool: db, skipNotifications: true });
    await db.query("UPDATE tasks SET status = 'done' WHERE id = $1", [historic.id]);
    const tasks = () => db.query(
        "SELECT id, template_id, date, business_context FROM tasks WHERE title LIKE 'QA recurring%' ORDER BY template_id, date"
    ).then(result => result.rows);
    await check(date, '00:04');
    assert.equal((await tasks()).length, 1);

    await db.query("ALTER TABLE tasks ADD CONSTRAINT fixture_recurring_failure CHECK (title <> 'QA recurring write failure')");
    try {
        await Promise.all([check(date, '13:00'), check(date, '13:00')]);
        assert.deepEqual((await tasks()).map(task => task.template_id), [first, legacy, other]);
        const { rows } = await db.query(
            'SELECT template_id FROM recurring_task_occurrences WHERE occurrence_date = $1 ORDER BY template_id', [date]
        );
        assert.deepEqual(rows.map(row => row.template_id), [first, legacy, other]);
    } finally {
        await db.query('ALTER TABLE tasks DROP CONSTRAINT fixture_recurring_failure');
    }
    await check(date, '14:00');
    const recovered = await tasks();
    assert.deepEqual(recovered.map(task => task.template_id), [first, failing, legacy, other]);
    assert.equal(recovered.find(task => task.template_id === legacy).id, historic.id);
    assert.equal(recovered.find(task => task.template_id === other).business_context, 'intensiv');
    await db.query("UPDATE tasks SET status = 'done' WHERE template_id = $1", [first]);
    await check(date, '22:00');
    assert.deepEqual(await tasks(), recovered);
    await check('2099-07-07', '00:06');
    assert.equal((await tasks()).length, 8);
});
