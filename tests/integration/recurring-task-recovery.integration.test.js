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

test('Park schedule deadlines assign by profession and affect KPI once per person and half-month', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());

    const { createParkScheduleDeadlineTasks, parkScheduleDeadlineWindows, createManualScheduleTask } = require('../../services/parkScheduleDeadlineTasks');
    const { loadParkScheduleTaskProgress } = require('../../services/parkScheduleTaskProgress');
    const { completeTask } = require('../../services/taskExecution');
    const { createTask } = require('../../services/kleshnya');
    const { loadMembershipAccess, applyMembershipAccess } = require('../../services/businessMembership');
    const { loadStaffScheduleScope, loadLockedTeamScheduleScope, preservesOtherScheduleSegments } =
        require('../../services/staffScheduleScope');
    const { taskKpiEligibleSql, taskKpiPeriodSql, taskKpiCreditInPeriodSql } = require('../../services/taskPerformancePolicy');

    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-19'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-20'),
        [{ from: '2027-01-01', through: '2027-01-15', due: '2026-12-27' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-28'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-29'),
        [{ from: '2027-01-16', through: '2027-01-31', due: '2027-01-05' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-02-26'), [
        { from: '2027-03-01', through: '2027-03-15', due: '2027-02-27' },
        { from: '2027-03-16', through: '2027-03-31', due: '2027-03-05' }
    ]);
    assert.deepEqual(parkScheduleDeadlineWindows('2028-02-27'), [
        { from: '2028-03-01', through: '2028-03-15', due: '2028-02-27' },
        { from: '2028-03-16', through: '2028-03-31', due: '2028-03-05' }
    ]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-06'), []);

    const { rows: [organization] } = await db.query(
        "INSERT INTO organizations (slug, name) VALUES ('qa-schedule-deadline', 'Schedule QA') RETURNING id"
    );
    const { rows: [business] } = await db.query(
        `INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode)
         VALUES ($1, 'event_genix', 'Park', 'Park', 'membership')
         ON CONFLICT (context_key) DO UPDATE SET access_mode = 'membership'
         RETURNING id, organization_id`, [organization.id]
    );
    async function staff(profession, position = 'QA position') {
        return (await db.query(
            "INSERT INTO staff (name, department, role_type, position) VALUES ('QA schedule', 'qa-schedule', $1, $2) RETURNING id",
            [profession, position]
        )).rows[0].id;
    }
    async function assignee(label, profession, accountRole = profession, member = true) {
        const staffId = await staff(profession);
        const username = 'qa_schedule_deadline_' + label;
        const { rows: [user] } = await db.query(
            "INSERT INTO users (username, password_hash, name, role) VALUES ($1, 'disabled-fixture-password', 'Schedule QA', $2) RETURNING id, role",
            [username, accountRole]
        );
        await db.query("INSERT INTO employee_profiles (staff_id, user_id, full_name) VALUES ($1, $2, 'QA schedule')", [staffId, user.id]);
        if (member) {
            await db.query('INSERT INTO organization_memberships (organization_id, user_id) VALUES ($1, $2)', [business.organization_id, user.id]);
            await db.query(
                'INSERT INTO business_memberships (business_id, organization_id, user_id, role) VALUES ($1, $2, $3, $4)',
                [business.id, business.organization_id, user.id, accountRole]
            );
        }
        return { ...user, staffId };
    }
    const manager = await assignee('manager', 'senior_manager');
    const instructor = await assignee('zones', 'senior_instructor');
    const artist = await assignee('artist', 'art_director');
    const firstAdmin = await assignee('admin1', 'admin');
    const secondAdmin = await assignee('admin2', 'admin');
    const chef = await assignee('chef', 'head_chef');
    await assignee('no_membership', 'admin', 'admin', false);
    await assignee('generic_cook', 'cook', 'head_chef');
    const kitchen = await staff('pizzaiolo');
    const multiProfession = await staff('waiter');
    await db.query("UPDATE staff SET secondary_professions = '[\"trampoline_instructor\"]' WHERE id = $1", [multiProfession]);
    const animator = await staff('animator');
    const lifeguard = await staff('trampoline_instructor');
    const managerTarget = await staff('manager');
    const waiter = await staff('waiter');
    const centerRegister = await staff('reception', 'Середня каса');
    const reception = await staff('reception', 'Рецепція');

    const expectedScope = [
        [manager, managerTarget, kitchen], [instructor, lifeguard, animator], [artist, animator, lifeguard],
        [firstAdmin, waiter, kitchen], [secondAdmin, centerRegister, reception], [chef, kitchen, waiter]
    ];
    for (const [actor, allowed, denied] of expectedScope) {
        const user = applyMembershipAccess(actor, await loadMembershipAccess(db, actor, 'event_genix'));
        const scope = await loadStaffScheduleScope(db, user);
        assert.equal(scope.scope, 'team');
        assert.ok(scope.editableStaffIds.includes(allowed), actor.role + ' can edit the expected roster');
        assert.ok(!scope.editableStaffIds.includes(denied));
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const locked = await loadLockedTeamScheduleScope(client, user, [allowed, denied]);
            assert.ok(locked.editableStaffIds.includes(allowed), actor.role + ' can edit the expected roster inside a transaction');
            assert.ok(!locked.editableStaffIds.includes(denied));
            await client.query('ROLLBACK');
        } finally {
            client.release();
        }
    }

    const zonesUser = applyMembershipAccess(instructor, await loadMembershipAccess(db, instructor, 'event_genix'));
    const zonesScope = await loadStaffScheduleScope(db, zonesUser);
    assert.ok(zonesScope.editableStaffIds.includes(multiProfession));
    const waiterSegment = { professionKey: 'waiter', shiftStart: '09:00', shiftEnd: '12:00' };
    const trampolineSegment = { professionKey: 'trampoline_instructor', shiftStart: '13:00', shiftEnd: '16:00' };
    const before = { status: 'working', segments: [waiterSegment, trampolineSegment] };
    const ownChange = { ...before, segments: [waiterSegment, { ...trampolineSegment, shiftEnd: '17:00' }] };
    const otherChange = { ...before, segments: [{ ...waiterSegment, shiftEnd: '11:00' }, trampolineSegment] };
    assert.equal(preservesOtherScheduleSegments(zonesScope, multiProfession, before, ownChange), true);
    assert.equal(preservesOtherScheduleSegments(zonesScope, multiProfession, before, otherChange), false);

    const writeTask = (task, options) => createTask(task, { ...options, skipNotifications: true, skipHermesOutbox: true });
    const generate = date => createParkScheduleDeadlineTasks(db, writeTask, date);
    assert.equal(await generate('2026-12-28'), 0);
    const counts = await Promise.all([generate('2026-12-29'), generate('2026-12-29')]);
    assert.deepEqual(counts.sort((a, b) => a - b), [0, 6]);
    assert.equal(await generate('2027-01-04'), 0);
    const { rows: tasks } = await db.query(`
        SELECT owner_user_id, source_id, date, deadline::text AS deadline, status FROM tasks
        WHERE source_module = 'park_schedule_deadline' ORDER BY owner_user_id`);
    assert.deepEqual(tasks.map(task => task.owner_user_id), expectedScope.map(([actor]) => actor.id).sort((a, b) => a - b));
    assert.ok(tasks.every(task => task.date === '2027-01-05' && task.deadline === '2027-01-05 21:59:59'));
    assert.equal(new Set(tasks.map(task => task.source_id)).size, 6);

    // A deterministic past deadline verifies KPI without depending on the runner's wall clock.
    await db.query(`UPDATE tasks SET
        deadline = '2020-01-05 21:59:59', created_at = '2019-12-29 00:00',
        completed_at = CASE WHEN owner_user_id = $1 THEN timestamp '2020-01-05 20:00'
                            WHEN owner_user_id = $2 THEN timestamp '2020-01-06 20:00' END,
        status = CASE WHEN owner_user_id IN ($1, $2) THEN 'done' ELSE 'todo' END
        WHERE source_module = 'park_schedule_deadline'`, [firstAdmin.id, secondAdmin.id]);
    const { rows: [kpi] } = await db.query(`
        SELECT COUNT(*) FILTER (WHERE ${taskKpiEligibleSql('t')})::int AS assigned,
            COUNT(*) FILTER (WHERE ${taskKpiCreditInPeriodSql('t', '$1::date', '$2::date')})::int AS done
        FROM tasks t WHERE t.source_module = 'park_schedule_deadline' AND ${taskKpiPeriodSql('t', '$1::date', '$2::date')}`,
    ['2020-01-01', '2020-01-31']);
    assert.deepEqual(kpi, { assigned: 6, done: 1 });

    const manualInput = {
        from: '2027-01-01', ownerUserId: chef.id,
        actor: { ...firstAdmin, username: 'qa_schedule_deadline_admin1' }
    };
    const manual = await createManualScheduleTask(db, writeTask, manualInput);
    assert.equal(manual.source_module, 'park_schedule_manual');
    assert.equal(manual.control_meta.parkScheduleProfession, 'head_chef');
    assert.equal(manual.owner_user_id, chef.id);
    await assert.rejects(createManualScheduleTask(db, writeTask, manualInput),
        { code: 'TASK_SCHEDULE_OWNER_OR_OCCURRENCE_UNAVAILABLE' });
    assert.equal(await generate('2026-12-20'), 5, 'manual occurrence prevents a duplicate automatic task');

    const chefUser = applyMembershipAccess(chef, await loadMembershipAccess(db, chef, 'event_genix'));
    const progress = () => loadParkScheduleTaskProgress(db, manual);
    const complete = async () => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await completeTask(manual.id, chefUser, { pool: client });
            await client.query('COMMIT');
            return result;
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    };
    assert.equal((await progress()).filled, 0);
    await assert.rejects(complete(), { code: 'TASK_SCHEDULE_INCOMPLETE' });
    await db.query(
        "INSERT INTO staff_schedule (staff_id, date, status) "
        + "SELECT s.id, day::date::text, 'day_off' FROM staff s "
        + "CROSS JOIN generate_series(date '2027-01-01', date '2027-01-15', interval '1 day') day "
        + "WHERE s.role_type IN ('cook','head_chef','head_cook','pizzaiolo') "
        + "AND (s.id <> $1 OR day::date <> date '2027-01-15')",
        [kitchen]
    );
    assert.deepEqual((await progress()).missingDays, [{ date: '2027-01-15', missing: 1 }]);
    await assert.rejects(complete(), { code: 'TASK_SCHEDULE_INCOMPLETE' });
    await db.query("INSERT INTO hr_shifts (staff_id, shift_date, planned_start, planned_end) VALUES ($1, '2027-01-15', '09:00', '18:00')", [kitchen]);
    assert.equal((await progress()).complete, true);
    assert.equal((await complete()).task.status, 'done');
});
