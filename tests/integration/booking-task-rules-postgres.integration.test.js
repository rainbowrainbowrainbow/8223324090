'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('booking rules create one task per occurrence, preserve manual ownership and archive outcomes', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { saveBookingTaskRule } = require('../../services/bookingTaskRuleStore');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');
    const { completeTask, updateTaskStatus, reviewBookingTaskOutcome } = require('../../services/taskExecution');
    const context = 'event_genix';
    const date = '2099-11-29';
    const clock = time => Date.parse(`${date}T${time}:00+02:00`);
    const run = time => checkBookingTaskRules({ db, now: clock(time) });
    const { rows: [creator] } = await db.query('SELECT id, role, username, name FROM users WHERE username = $1', [process.env.TEST_USER]);
    assert.ok(creator);
    async function seedWaiter(suffix) {
        const { rows: [waiter] } = await db.query(
            "INSERT INTO users(username, password_hash, name, role) VALUES ($1, 'test-only', $2, 'waiter') RETURNING id, username, name, role",
            [`booking_rules_waiter_${suffix}`, `Fixture waiter ${suffix}`]
        );
        const { rows: [staff] } = await db.query(
            "INSERT INTO staff(name, department, position) VALUES ($1, 'service', 'waiter') RETURNING id", [waiter.name]
        );
        await db.query('INSERT INTO employee_profiles(user_id, staff_id, full_name) VALUES ($1, $2, $3)', [waiter.id, staff.id, waiter.name]);
        await db.query(`INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status,profession_key)
                        VALUES ($1,$2,'12:00','21:00','working','waiter')`, [staff.id, date]);
        return waiter;
    }
    const waiter = await seedWaiter('A');
    await seedWaiter('B');

    async function booking(id, { time = '17:00', program = 'pinata', category = 'pinata', mode = null, tables = null } = {}) {
        await db.query(
            `INSERT INTO bookings(id,business_context,date,time,line_id,program_id,program_code,label,program_name,category,
                                  duration,price,hosts,room,room_resource_id,status,created_by,pinata_mode,pinata_number,banquet_tables)
             VALUES ($1,$2,$3,$4,$1,$5,'TEST',$1,$1,$6,60,0,1,$1,'fixture-room','confirmed','isolated_test',$7,'12',$8)`,
            [id, context, date, time, program, category, mode, tables]
        );
    }
    await booking('rule-pinata', { mode: 'park' });
    await booking('rule-client-pinata', { mode: 'client' });
    await booking('rule-table-primary', { program: 'custom', category: 'banquet' });
    await booking('rule-table-kitchen', { program: 'custom', category: 'banquet', tables: 3 });
    await db.query("UPDATE bookings SET extra_data = jsonb_build_object('waiterResponsible', $1::text) WHERE id = 'rule-table-kitchen'", [waiter.name]);
    const { rows: [model] } = await db.query(
        `INSERT INTO catalog_items(catalog_id,name,image_url,extra_data)
         VALUES ('pinyata','Fixture pinata','/images/icon-pinata.png','{"catalog_number":"598"}') RETURNING id`
    );
    await db.query(`UPDATE bookings SET pinata_number = '598',
                    extra_data = jsonb_build_object('pinataCatalogQuote', jsonb_build_object('modelId', $1::int))
                    WHERE id = 'rule-pinata'`, [model.id]);
    await db.query(
        `WITH group_fixture AS (
            INSERT INTO banquet_groups(id,business_context,primary_booking_id,date,guest_arrival_time,room,room_resource_id)
            VALUES ('rule-banquet',$1,'rule-table-primary',$2,'16:30','rule-table-primary','fixture-room')
            RETURNING id
         )
         INSERT INTO banquet_group_bookings(group_id,business_context,booking_id,role)
         SELECT group_fixture.id,$1,m.booking_id,m.role FROM group_fixture
         CROSS JOIN (VALUES ('rule-table-primary','primary'),('rule-table-kitchen','kitchen')) m(booking_id,role)`, [context, date]
    );
    let revision = 0;
    async function activate(operation, assignment) {
        const input = { name: operation, operation, availableMinutesBefore: 120, dueMinutesBefore: 30, assignment };
        const draft = await saveBookingTaskRule(db, { businessContext: context, expectedRevision: revision, input, actorUserId: creator.id });
        const enable = () => saveBookingTaskRule(db, { businessContext: context, expectedRevision: draft.revision, id: draft.rule.id,
            input: { ...input, state: 'enabled' }, actorUserId: creator.id });
        if (operation === 'banquet_tables') {
            const { rows: [legacy] } = await db.query(
                `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions)
                 VALUES ('Fixture table rule', 'booking_confirm', '{}', '[{"type":"create_task","title":"Підготувати столи до банкету"}]')
                 RETURNING id`
            );
            await assert.rejects(enable, { code: 'BOOKING_TASK_RULE_LEGACY_TABLES_ACTIVE' });
            await db.query('UPDATE automation_rules SET is_active = false WHERE id = $1', [legacy.id]);
        }
        const active = await enable();
        revision = active.revision;
    }
    await activate('pinata_print', { mode: 'person', userId: creator.id });
    await activate('banquet_tables', { mode: 'shift', professionKey: 'waiter' });

    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    const authorization = 'Bearer ' + (loginBody.accessToken || loginBody.token);
    const ruleListResponse = await fetch(base + '/api/booking-task-rules?businessContext=event_genix', { headers: { authorization } });
    assert.equal(ruleListResponse.status, 200);
    const ruleList = await ruleListResponse.json();
    assert.equal(ruleList.rules.length, 2);
    assert.ok(ruleList.sources.some(entry => entry.source === 'booking_settings'));
    const preview = await fetch(base + '/api/booking-task-rules/preview?businessContext=event_genix', {
        method: 'POST', headers: { authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ruleList.rules[1].id, rule: ruleList.rules[1], bookingId: 'rule-table-primary' })
    });
    assert.equal(preview.status, 200);
    assert.equal((await preview.json()).decision.assignment.owner.id, waiter.id);

    const readTasks = async () => (await db.query(
        "SELECT *, deadline AT TIME ZONE 'UTC' AS deadline FROM tasks WHERE source_module = 'booking_task_rules' ORDER BY source_id, id"
    )).rows;
    await Promise.all([run('15:30'), run('15:30')]);
    const first = await readTasks();
    assert.deepEqual(first.map(row => row.source_id), ['rule-pinata', 'rule-table-primary']);
    const [print, tables] = first;
    assert.equal(print.owner_user_id, creator.id);
    assert.equal(print.control_meta.bookingRule.artworkUrl, '/images/icon-pinata.png');
    assert.equal(tables.owner_user_id, waiter.id);
    assert.equal(tables.control_meta.bookingRule.occurrenceId, 'rule-banquet');
    assert.match(tables.description, /Столів — 3/);

    const ordered = await updateTaskStatus(print.id, 'in_progress', creator, { pool: db, businessContext: context, markPrintOrdered: true });
    assert.ok(ordered.task.control_meta.bookingRule.orderedAt);
    await completeTask(print.id, creator, { pool: db, businessContext: context });
    await db.query('UPDATE tasks SET owner_user_id = $1 WHERE id = $2', [creator.id, tables.id]);
    await db.query("UPDATE banquet_groups SET guest_arrival_time = '17:00' WHERE id = 'rule-banquet'");
    await run('16:05');
    const [, moved] = await readTasks();
    assert.equal(moved.owner_user_id, creator.id);
    assert.equal(moved.deadline.toISOString(), new Date(clock('16:30')).toISOString());

    await booking('rule-table-late', { program: 'custom', category: 'banquet', tables: 2 });
    await db.query("UPDATE bookings SET extra_data = jsonb_build_object('waiterResponsible', $1::text) WHERE id = 'rule-table-late'", [waiter.name]);
    await run('16:35');
    const late = (await readTasks()).find(row => row.source_id === 'rule-table-late');
    assert.equal(late.owner_user_id, waiter.id);
    const ready = await completeTask(late.id, waiter, { pool: db, businessContext: context });
    assert.equal(ready.task.status, 'done');
    assert.equal(ready.historyEvent.actor.userId, waiter.id);

    await run('19:00');
    const final = await readTasks();
    const expired = final.find(row => row.id === tables.id);
    for (const id of [print.id, late.id]) {
        const completed = final.find(row => row.id === id);
        assert.equal(completed.status, 'done');
        assert.equal(completed.archive_reason, 'booking_rule_completed');
    }
    assert.equal(expired.status, 'archived');
    assert.equal(expired.archive_reason, 'booking_rule_expired');
    assert.ok(final.every(row => row.archived_at));
    const review = await reviewBookingTaskOutcome(tables.id, 'completed_in_fact', creator, { pool: db });
    assert.equal(review.task.archive_reason, 'booking_rule_expired');
    assert.equal(review.task.control_meta.bookingRule.review.outcome, 'completed_in_fact');
});
