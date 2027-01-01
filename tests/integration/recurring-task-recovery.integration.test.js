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
    const { createTask } = require('../../services/taskEngine');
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

test('B-R3 primary profession and readiness', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { resolveAttendancePlan, HR_ATTENDANCE_PLAN_SOURCES } = require('../../services/hrAttendance');
    const { loadPrimaryStaffShiftPreferencesBulk } = require('../../services/professions');
    const { projectParkStaffSchedulePayload } = require('../../services/parkStaffScheduleProjection');
    const { loadParkScheduleTaskProgress, assertParkScheduleTaskComplete } = require('../../services/parkScheduleTaskProgress');
    const { PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE } = require('../../services/taskAutomationPolicy');
    const version = (await db.query('SHOW server_version')).rows[0].server_version;
    t.diagnostic('PostgreSQL ' + version);
    assert.match(version, /^16\./);
    const from = '2099-01-01'; // Thursday
    const staffId = 20990011;

    for (const role of ['barista', 'waiter']) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            // A private scope key keeps seeded waiters and baristas out of this
            // one-person task. It has no assignment, shift or preference of its own.
            await client.query("INSERT INTO park_schedule_task_rule (business_context) VALUES ('event_genix')");
            await client.query(`INSERT INTO park_schedule_task_rule_groups
                (business_context, group_key, label, owner_profession, professions)
                VALUES ('event_genix', 'br3', 'QA BR3', 'admin', ARRAY['qa_br3_scope'])`);
            await client.query(`INSERT INTO staff (id, name, department, position, role_type, secondary_professions)
                VALUES ($1, 'QA_BR3_CAFE', 'cafe', 'QA', $2, $3::jsonb)`,
            [staffId, role, JSON.stringify([role === 'barista' ? 'waiter' : 'barista', 'qa_br3_scope'])]);
            await client.query(`INSERT INTO staff_role_assignments (staff_id, profession_key, is_primary, status)
                VALUES ($1, 'waiter', true, 'active'), ($1, 'barista', false, 'active')`, [staffId]);
            await client.query(`INSERT INTO staff_shift_preferences
                (staff_id, profession_key, day_type, start_time, end_time)
                VALUES ($1, 'waiter', 'weekday', '11:00', '17:30'), ($1, 'barista', 'weekday', '08:00', '14:00')`, [staffId]);
            const explicit = await client.query(`INSERT INTO staff_schedule (staff_id, date, status)
                SELECT $1, (DATE '2099-01-01' + n)::text, 'dayoff' FROM generate_series(1, 14) AS d(n)`, [staffId]);
            assert.equal(explicit.rowCount, 14);

            async function check(label, filled) {
                for (const source_module of [PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE]) {
                    const task = { business_context: 'event_genix', source_module, source_id: from + ':admin' };
                    const progress = await loadParkScheduleTaskProgress(client, task);
                    assert.equal(progress.label, 'QA BR3');
                    assert.equal(progress.from, from);
                    assert.equal(progress.through, '2099-01-15');
                    assert.equal(progress.total, 15);
                    assert.equal(progress.filled, filled);
                    assert.equal(progress.complete, filled === 15);
                    assert.deepEqual(progress.missingDays, filled === 15 ? [] : [{ date: from, missing: 1 }]);
                    // The completion guard re-reads the same period FOR SHARE on this transaction.
                    if (filled === 15) await assertParkScheduleTaskComplete(client, task);
                    else await assert.rejects(assertParkScheduleTaskComplete(client, task), error => {
                        assert.equal(error.statusCode, 409);
                        assert.equal(error.code, 'TASK_SCHEDULE_INCOMPLETE');
                        assert.deepEqual(error.meta.scheduleProgress, progress);
                        return true;
                    });
                    t.diagnostic([role, source_module, label, progress.filled + '/' + progress.total,
                        JSON.stringify(progress.missingDays), progress.complete ? 'complete' : '409 TASK_SCHEDULE_INCOMPLETE'].join(' '));
                }
            }

            const attendance = await resolveAttendancePlan(client, staffId, from);
            assert.equal(attendance.source, HR_ATTENDANCE_PLAN_SOURCES.PROFESSION_CARD);
            assert.deepEqual([attendance.professionKey, attendance.plannedStart, attendance.plannedEnd],
                ['waiter', '11:00', '17:30']);
            const plans = () => loadPrimaryStaffShiftPreferencesBulk(client, [staffId]);
            const typicalPlans = await plans();
            const expected = { professionKey: 'waiter', weekday: { startTime: '11:00', endTime: '17:30' } };
            assert.deepEqual(typicalPlans[staffId], expected);
            const rows = await client.query('SELECT * FROM staff_schedule WHERE staff_id = $1', [staffId]);
            assert.equal(rows.rows.length, 14);
            assert.equal(rows.rows.some(row => row.date === from), false);
            const projected = projectParkStaffSchedulePayload('staff', '/schedule',
                { success: true, data: rows.rows, typicalPlans }, { method: 'GET' });
            assert.deepEqual(projected.typicalPlans[staffId], expected);
            await check('waiter 11:00-17:30', 15);

            await client.query('SAVEPOINT active_plan');
            await client.query(`UPDATE staff_shift_preferences SET is_active = false
                WHERE staff_id = $1 AND profession_key = 'waiter'`, [staffId]);
            assert.equal((await plans())[staffId], undefined);
            assert.equal((await resolveAttendancePlan(client, staffId, from)).source, HR_ATTENDANCE_PLAN_SOURCES.UNSCHEDULED);
            await check('inactive waiter, no barista fallback', 14);
            await client.query('ROLLBACK TO SAVEPOINT active_plan');

            await client.query(`UPDATE staff_role_assignments SET profession_key = 'cook'
                WHERE staff_id = $1 AND is_primary`, [staffId]);
            await client.query(`INSERT INTO staff_shift_preferences (staff_id, profession_key, day_type, start_time, end_time)
                VALUES ($1, 'cook', 'weekday', '09:00', '15:00')`, [staffId]);
            assert.equal((await plans())[staffId].professionKey, 'cook');
            await check('profession outside card', 14);
            await client.query('ROLLBACK TO SAVEPOINT active_plan');

            for (const end of ['06:00', '00:00']) {
                await client.query(`INSERT INTO staff_schedule (staff_id, date, status, shift_start, shift_end)
                    VALUES ($1, '2098-12-31', 'working', '22:00', $2)`, [staffId, end]);
                const { rows: [shift] } = await client.query(`INSERT INTO hr_shifts
                    (staff_id, shift_date, profession_key, planned_start, planned_end)
                    VALUES ($1, '2098-12-31', 'waiter', '22:00', $2) RETURNING id`, [staffId, end]);
                await client.query(`INSERT INTO hr_shift_segments
                    (hr_shift_id, profession_key, planned_start, planned_end, start_day_offset, end_day_offset)
                    VALUES ($1, 'waiter', '22:00', $2, 0, 1)`, [shift.id, end]);
                await check('previous shift ends ' + end, end === '06:00' ? 14 : 15);
                await client.query('ROLLBACK TO SAVEPOINT active_plan');
            }
        } finally {
            try { await client.query('ROLLBACK'); } finally { client.release(); }
        }
        assert.equal((await db.query('SELECT 1 FROM staff WHERE id = $1', [staffId])).rowCount, 0);
    }
});

test('Park schedule deadlines assign by profession and affect KPI once per person and half-month', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());

    // An empty database starts with a sample schedule from 7 days ago to 14 days ahead (db/index.js).
    // Around the new year it covers the January days that this test fills itself.
    await db.query('DELETE FROM staff_schedule');

    const { createParkScheduleDeadlineTasks, parkScheduleDeadlineWindows, createManualScheduleTask } = require('../../services/parkScheduleDeadlineTasks');
    const { loadParkScheduleTaskProgress } = require('../../services/parkScheduleTaskProgress');
    const { completeTask } = require('../../services/taskExecution');
    const { createTask } = require('../../services/taskEngine');
    const { loadMembershipAccess, applyMembershipAccess } = require('../../services/businessMembership');
    const { loadStaffScheduleScope, loadLockedTeamScheduleScope, preservesOtherScheduleSegments } =
        require('../../services/staffScheduleScope');
    const { taskKpiEligibleSql, taskKpiPeriodSql, taskKpiCreditInPeriodSql, taskKpiMissedDeadlineSql, taskKpiParticipantSql } = require('../../services/taskPerformancePolicy');

    // Г15 defaults: the 1–15 task appears on the 21st (due the last day), the 16–end task on the 4th (due the 15th).
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-20'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2026-12-21'),
        [{ from: '2027-01-01', through: '2027-01-15', due: '2026-12-31' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-03'), []);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-04'),
        [{ from: '2027-01-16', through: '2027-01-31', due: '2027-01-15' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2028-02-29'),
        [{ from: '2028-03-01', through: '2028-03-15', due: '2028-02-29' }]);
    assert.deepEqual(parkScheduleDeadlineWindows('2027-01-16'), []);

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
            // Profession scope comes only from hr.schedule.scope.profession (access audit AC-03); the fixture
            // removes the business-wide right so the profession narrowing is what is checked.
            await db.query(
                `INSERT INTO business_memberships (business_id, organization_id, user_id, role, action_allowlist, action_denylist)
                 VALUES ($1, $2, $3, $4, ARRAY['hr.schedule.scope.profession'], ARRAY['hr.schedule.scope.business'])`,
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
        assert.equal(scope.scope, 'profession');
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

    // These periods lie far ahead: a task whose deadline has already passed gets no evidence of a schedule filled in time,
    // so dates close to today would fail once the day comes.
    const writeTask = (task, options) => createTask(task, { ...options, skipNotifications: true, skipHermesOutbox: true });
    const generate = date => createParkScheduleDeadlineTasks(db, writeTask, date);
    assert.equal(await generate('2099-01-03'), 0);
    const counts = await Promise.all([generate('2099-01-04'), generate('2099-01-04')]);
    assert.deepEqual(counts.sort((a, b) => a - b), [0, 5]);
    assert.equal(await generate('2099-01-10'), 0, 'a later day of the same window reuses the period source');
    assert.equal(await generate('2099-01-16'), 0);
    const { rows: tasks } = await db.query(`
        SELECT owner_user_id, source_id, date, active_until::text AS active_until, deadline::text AS deadline, status FROM tasks
        WHERE source_module = 'park_schedule_deadline' ORDER BY owner_user_id`);
    assert.deepEqual(tasks.map(task => task.owner_user_id), expectedScope.map(([actor]) => actor.id).filter(id => id !== secondAdmin.id).sort((a, b) => a - b));
    // The task is visible in My Day from the day it is created through the due day.
    assert.ok(tasks.every(task => task.date === '2099-01-04' && task.active_until === '2099-01-15'
        && task.deadline === '2099-01-15 21:59:59'));
    assert.equal(new Set(tasks.map(task => task.source_id)).size, 5);

    const participants = await db.query(`SELECT t.owner_user_id, ca.user_id FROM tasks t
        JOIN task_co_assignees ca ON ca.task_id = t.id WHERE t.source_module = 'park_schedule_deadline'`);
    assert.deepEqual(participants.rows, [{ owner_user_id: firstAdmin.id, user_id: secondAdmin.id }]);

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
    assert.deepEqual(kpi, { assigned: 5, done: 1 });

    async function adminKpi() {
        return (await db.query(`SELECT u.id,
                COUNT(t.id)::int AS assigned,
                COUNT(t.id) FILTER (WHERE ${taskKpiCreditInPeriodSql('t', "'2020-01-01'::date", "'2020-01-31'::date")})::int AS done
            FROM users u LEFT JOIN tasks t ON ${taskKpiParticipantSql('u.id', 't', 't.owner_user_id')}
                AND ${taskKpiEligibleSql()} AND t.source_module = 'park_schedule_deadline'
            WHERE u.id = ANY($1::int[]) GROUP BY u.id ORDER BY u.id`, [[firstAdmin.id, secondAdmin.id]])).rows;
    }
    assert.deepEqual(await adminKpi(), [firstAdmin, secondAdmin].map(user => ({ id: user.id, assigned: 1, done: 1 })));
    await db.query("UPDATE tasks SET status='todo', completed_at=NULL WHERE source_module='park_schedule_deadline' AND owner_user_id=$1", [firstAdmin.id]);
    assert.deepEqual(await adminKpi(), [firstAdmin, secondAdmin].map(user => ({ id: user.id, assigned: 1, done: 0 })));

    const manualInput = {
        from: '2099-01-01', ownerUserId: chef.id,
        actor: { ...firstAdmin, username: 'qa_schedule_deadline_admin1' }
    };
    const manual = await createManualScheduleTask(db, writeTask, manualInput);
    assert.equal(manual.source_module, 'park_schedule_manual');
    assert.equal(manual.control_meta.parkScheduleProfession, 'head_chef');
    assert.equal(manual.owner_user_id, chef.id);
    await assert.rejects(createManualScheduleTask(db, writeTask, manualInput),
        { code: 'TASK_SCHEDULE_OWNER_OR_OCCURRENCE_UNAVAILABLE' });
    assert.equal(await generate('2098-12-21'), 4, 'manual occurrence prevents a duplicate automatic task');

    const sharedManual = await createManualScheduleTask(db, writeTask, {
        ...manualInput, from: '2099-02-01', ownerUserId: secondAdmin.id
    });
    assert.equal(sharedManual.owner_user_id, firstAdmin.id);
    assert.deepEqual(sharedManual.co_assignee_user_ids, [secondAdmin.id]);
    assert.equal(await generate('2099-01-21'), 4);
    await assert.rejects(createManualScheduleTask(db, writeTask, {
        ...manualInput, from: '2099-02-01', ownerUserId: firstAdmin.id
    }), { code: 'TASK_SCHEDULE_OWNER_OR_OCCURRENCE_UNAVAILABLE' });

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
        + "CROSS JOIN generate_series(date '2099-01-01', date '2099-01-15', interval '1 day') day "
        + "WHERE s.role_type IN ('cook','head_chef','head_cook','pizzaiolo') "
        + "AND (s.id <> $1 OR day::date <> date '2099-01-15')",
        [kitchen]
    );
    assert.deepEqual((await progress()).missingDays, [{ date: '2099-01-15', missing: 1 }]);
    await assert.rejects(complete(), { code: 'TASK_SCHEDULE_INCOMPLETE' });
    await db.query("INSERT INTO hr_shifts (staff_id, shift_date, planned_start, planned_end) VALUES ($1, '2099-01-15', '09:00', '18:00')", [kitchen]);
    assert.equal((await progress()).complete, true);
    const past = '2020-12-27T21:59:59Z';
    await db.query("UPDATE tasks SET deadline=$2::timestamptz AT TIME ZONE 'UTC' WHERE id=$1", [manual.id, past]);
    await db.query("UPDATE park_schedule_deadline_evidence SET due_at=$2 WHERE task_id=$1", [manual.id, past]);
    const credited = async () => (await db.query(`SELECT ${taskKpiCreditInPeriodSql('t', "'2020-12-01'::date", "'2020-12-31'::date")} AS value
        FROM tasks t WHERE id=$1`, [manual.id])).rows[0].value;
    assert.equal(await credited(), true, 'filled before the deadline while the card remains open');
    await db.query("UPDATE hr_shifts SET planned_end='19:00' WHERE staff_id=$1 AND shift_date='2099-01-15'", [kitchen]);
    assert.equal((await db.query('SELECT complete_at_deadline FROM park_schedule_deadline_evidence WHERE task_id=$1',
        [manual.id])).rows[0].complete_at_deadline, true);
    assert.equal((await complete()).task.status, 'done');
    assert.equal(await credited(), true, 'closing after the deadline preserves timely schedule credit');

    await db.query("UPDATE tasks SET deadline=$2::timestamptz AT TIME ZONE 'UTC' WHERE id=$1", [sharedManual.id, past]);
    await db.query("UPDATE park_schedule_deadline_evidence SET due_at=$2 WHERE task_id=$1", [sharedManual.id, past]);
    await db.query(`INSERT INTO staff_schedule (staff_id,date,status)
        SELECT s.id, day::date::text, 'day_off' FROM staff s
        CROSS JOIN generate_series(date '2099-02-01',date '2099-02-15',interval '1 day') day
        JOIN park_schedule_deadline_evidence e ON e.task_id=$1
        WHERE s.is_active AND (s.role_type=ANY(e.professions) OR s.secondary_professions ?| e.professions
            OR (s.role_type='reception' AND lower(s.position)='середня каса'))
        ON CONFLICT (staff_id,date) DO NOTHING`, [sharedManual.id]);
    assert.equal((await db.query('SELECT complete_at_deadline FROM park_schedule_deadline_evidence WHERE task_id=$1',
        [sharedManual.id])).rows[0].complete_at_deadline, false);
    const adminActor = applyMembershipAccess(secondAdmin, await loadMembershipAccess(db, secondAdmin, 'event_genix'));
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await completeTask(sharedManual.id, adminActor, { pool: client });
        await client.query('COMMIT');
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
    const late = await db.query(`SELECT u.id, ${taskKpiMissedDeadlineSql('t','FALSE')} AS missed
        FROM tasks t JOIN users u ON ${taskKpiParticipantSql('u.id','t','t.owner_user_id')}
        WHERE t.id=$1 ORDER BY u.id`, [sharedManual.id]);
    assert.deepEqual(late.rows, [firstAdmin, secondAdmin].map(user => ({ id: user.id, missed: true })));

    // Г15: an optional group stays visible in the task but never blocks completion or the deadline evidence.
    const { loadParkScheduleRule, saveParkScheduleRule } = require('../../services/parkScheduleRule');
    const filled = async id => (await db.query(
        'SELECT park_schedule_filled(e) AS value FROM park_schedule_deadline_evidence e WHERE task_id=$1', [id])).rows[0].value;
    await db.query("DELETE FROM staff_schedule WHERE staff_id=$1 AND date='2099-02-03'", [waiter]);
    const sharedProgress = () => loadParkScheduleTaskProgress(db, sharedManual);
    assert.equal((await sharedProgress()).complete, false);
    assert.equal(await filled(sharedManual.id), false);
    // Migration 472 stores no rule; until the first save the code default is read and the evidence scope is kept.
    assert.equal((await db.query('SELECT count(*)::int AS n FROM park_schedule_task_rule_groups')).rows[0].n, 0);
    const seeded = await loadParkScheduleRule(db, 'event_genix');
    assert.equal(seeded.updatedAt, null);
    const withWaiters = (rule, patch) => ({ ...rule, ...patch,
        groups: rule.groups.map(group => (group.key === 'waiters' ? { ...group, required: patch.waitersRequired } : group)) });
    const optional = await saveParkScheduleRule(db, withWaiters(seeded, { waitersRequired: false }), { actor: firstAdmin });
    assert.equal(optional.groups.find(group => group.key === 'waiters').required, false);
    const optionalProgress = await sharedProgress();
    assert.equal(optionalProgress.complete, true);
    assert.deepEqual(optionalProgress.optionalLabels, ['офіціанти']);
    assert.equal(await filled(sharedManual.id), true);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM park_schedule_task_rule_groups')).rows[0].n, 11);
    const stale = { ...withWaiters(optional, { waitersRequired: true }), updatedAt: '2000-01-01T00:00:00.000Z' };
    await assert.rejects(saveParkScheduleRule(db, stale, { actor: firstAdmin }),
        { code: 'PARK_SCHEDULE_RULE_CHANGED' });

    // A disabled rule creates nothing; the stored creation day decides the window.
    const disabled = await saveParkScheduleRule(db, { ...withWaiters(optional, { waitersRequired: true }), enabled: false },
        { actor: firstAdmin });
    assert.equal(await generate('2099-02-21'), 0);
    const restored = await saveParkScheduleRule(db, { ...disabled, enabled: true,
        firstHalf: { createDay: 23, dueDay: null } }, { actor: firstAdmin });
    assert.equal(await generate('2099-02-22'), 0);
    assert.equal(await generate('2099-02-23'), 5);
    const { rows: [march] } = await db.query("SELECT active_until::text AS active_until FROM tasks "
        + "WHERE source_module='park_schedule_deadline' AND source_id LIKE '2099-03-01:%' LIMIT 1");
    assert.equal(march.active_until, '2099-02-28');
    await saveParkScheduleRule(db, { ...restored, firstHalf: { createDay: 21, dueDay: null } }, { actor: firstAdmin });
});
