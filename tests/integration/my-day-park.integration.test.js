'use strict';

if (process.env.RUN_MY_DAY_PARK_INTEGRATION === 'true'
    && process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true') {
    // Only the test process claims deliveries. The application under test stays off.
    process.env.TELEGRAM_WORK = 'on';
}

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Pool } = require('pg');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { effectiveTaskMode, isPersonalTask } = require('../../js/task-mode-policy');
const { effectiveTaskModeSql, taskIsPersonalSql } = require('../../services/taskModeSql');
const { loadEmployeeResults, employeeMonthRange } = require('../../services/profileEmployeeMonths');
const { request, getToken } = require('../helpers');
const { ROLE_HIERARCHY } = require('../../config/permissionRegistry');
const { listControlCompletions } = require('../../services/taskControlCompletionInbox');
const { ACCEPTANCE_SCENARIO, describePlan } = require('../../services/taskFixtureQa');
const { main: runTaskQa } = require('../../scripts/trusted-qa-task-run');
const { parkMonthlyPeriod, loadParkHrMonthlyReport } = require('../../services/parkHrMonthlyReportRead');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const { inventory } = require('../../scripts/my-day-legacy-task-inventory');
const { cancelledBookingAutoArchivePredicateSql } = require('../../services/taskLifecycle');
const { buildMachineTaskControlMetaPatch, MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING } = require('../../services/taskAutomationPolicy');

test('task mode classification matches in JavaScript and PostgreSQL', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const cases = [
        ['work', 'personal', 'team', 'action', 'work'],
        ['work', 'personal', 'me_only', 'idea', 'work'],
        ['personal', 'event', 'team', 'waiting', 'personal'],
        ['private', 'admin', 'private', 'action', 'private'],
        ['system', 'personal', 'team', 'action', 'system'],
        ['me_only', 'admin', 'team', 'action', 'personal'],
        ['\tWoRk\v', 'personal', 'team', 'action', 'work'],
        [null, 'personal', 'team', 'action', 'personal'],
        ['unknown', ' PERSONAL ', 'private', 'action', 'personal'],
        ['', 'admin', 'me_only', 'action', 'work'],
        [null, null, 'private', 'idea', 'work']
    ];
    try {
        const { rows } = await pool.query(`SELECT t.*, ${effectiveTaskModeSql()} AS mode_result,
            ${taskIsPersonalSql()} AS personal_result FROM jsonb_to_recordset($1::jsonb)
            AS t(task_mode text, category text, visibility text, task_kind text, expected text)`, [JSON.stringify(cases.map(
            ([task_mode, category, visibility, task_kind, expected]) => ({ task_mode, category, visibility, task_kind, expected })
        ))]);
        for (const row of rows) {
            assert.equal(row.mode_result, row.expected);
            assert.equal(effectiveTaskMode(row), row.expected);
            assert.equal(row.personal_result, isPersonalTask(row));
        }
    } finally { await pool.end(); }
});

test('team control applies task class before computing visible workload and planning totals', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    const { data: { user } } = await request('GET', '/api/auth/profile', undefined, token);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const fixtures = [
        ['Team class: explicit work takes precedence', 'work', 'personal', 'event_genix', 60],
        ['Team class: legacy personal', null, 'personal', 'event_genix', 25],
        ['Team class: personal from another context', 'personal', 'admin', 'dar', 100]
    ];
    try {
        const { rows } = await pool.query(
            `INSERT INTO tasks (title, task_mode, category, business_context, effort_minutes, owner_user_id,
                created_by_user_id, visibility, status, date, scheduled_start_at)
             SELECT t.title, t.mode, t.category, t.context, t.effort, $1, $1, 'team', 'todo', '2024-07-01',
                    '2024-07-01T09:00:00Z'
             FROM jsonb_to_recordset($2::jsonb) AS t(title text, mode text, category text, context text, effort int)
             RETURNING id, business_context`,
            [user.id, JSON.stringify(fixtures.map(([title, mode, category, context, effort]) => ({ title, mode, category, context, effort })))]
        );
        const workId = rows[0].id;
        const personalId = rows[1].id;
        for (const [scope, ids, effort] of [['', [workId, personalId], 85], ['work', [workId], 60], ['personal', [personalId], 25]]) {
            const query = new URLSearchParams({ businessContext: 'event_genix', ownerUserId: String(user.id), from: '2024-07-01', to: '2024-07-01' });
            if (scope) query.set('task_class', scope);
            const result = await request('GET', '/api/tasks/team-control?' + query, undefined, token);
            assert.equal(result.status, 200);
            const owner = result.data.owners.find(item => item.ownerUserId === user.id);
            assert.deepEqual(owner.tasks.map(row => row.task.id), ids);
            assert.equal(owner.metrics.active, ids.length);
            assert.equal(owner.metrics.knownEffortMinutes, effort);
            assert.deepEqual(owner.days[0].scheduledTasks.map(row => row.task.id), ids);
            assert.equal(owner.days[0].scheduledEffortMinutes, effort);
        }
    } finally {
        await pool.query('DELETE FROM tasks WHERE owner_user_id = $1 AND title = ANY($2::text[])', [user.id, fixtures.map(([title]) => title)]);
        await pool.end();
    }
});

test('Park keeps retired checklist links behind login and returns the retirement code for signed-in staff', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    const routes = [
        ['POST', 'decompose-draft'], ['POST', 'decomposition-draft'], ['GET', 'decomposition-templates'],
        ['GET', 'decomposition-saved-templates'], ['POST', 'decomposition-saved-templates'],
        ['PUT', 'decomposition-saved-templates/1'], ['DELETE', 'decomposition-saved-templates/1'],
        ['POST', 'decomposition-saved-templates/1/apply'], ['POST', 'decomposition-suggestions'],
        ['GET', '1/subtasks'], ['POST', '1/subtasks'], ['POST', '1/subtasks/reorder'],
        ['PATCH', '1/subtasks/1'], ['DELETE', '1/subtasks/1']
    ];
    for (const [method, suffix] of routes) {
        const url = '/api/tasks/' + suffix;
        const anonymous = await request(method, url);
        assert.equal(anonymous.status, 401, method + ' ' + url);
        const response = await request(method, url, undefined, token);
        assert.equal(response.status, 410, method + ' ' + url);
        assert.equal(response.data.code, 'TASK_CHECKLIST_RETIRED');
    }
});

test('Park retires gamification and Sales Copilot entry points over HTTP', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const { origin } = assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();

    for (const page of ['/game', '/quiz', '/room', '/shop']) {
        for (const url of [page, `${page}.html`, `/%${page.charCodeAt(1).toString(16)}${page.slice(2)}.html`]) {
            const result = await fetch(origin + url, { redirect: 'manual' });
            assert.equal(result.status, 302, url);
            assert.equal(result.headers.get('location'), '/profile?tab=myday', url);
            assert.equal(result.headers.get('cache-control'), 'no-store', url);
        }
    }
    for (const url of ['/copilot', '/copilot.html', '/%63opilot.html', '/js/copilot-page.js', '/css/' + 'copilot.css']) {
        const result = await fetch(origin + url, { redirect: 'manual' });
        assert.equal(result.status, 410, url);
        assert.equal(result.headers.get('cache-control'), 'no-store', url);
    }
    for (const [method, url] of [
        ['GET', '/api/minigame/status'],
        ['POST', '/api/minigame/complete'],
        ['GET', '/api/quiz/status'],
        ['POST', '/api/quiz/start'],
        ['GET', '/api/room'],
        ['GET', '/api/v1/room'],
        ['GET', '/api/copilot/interactions'],
        ['PATCH', '/api/copilot/interactions/1/followup'],
        ['POST', '/api/v1/copilot/coach']
    ]) {
        const result = await request(method, url, undefined, token);
        assert.equal(result.status, 410, url);
        assert.equal(result.data.code, 'MODULE_UNAVAILABLE', url);
    }
    for (const url of ['/api/auth/profile', '/api/leads/pipeline', '/api/omni/conversations']) {
        assert.equal((await request('GET', url, undefined, token)).status, 200, url);
    }
    const profile = await request('GET', '/api/auth/business-profile', undefined, token);
    assert.equal(profile.status, 200);
    assert.equal(profile.data.businessProfile.activeProfile.gamificationAvailable, false);
    const phone = await request('GET', '/api/omni/telephony/calls?startDate=2026-11-27&endDate=2026-11-27', undefined, token);
    assert.ok(phone.status === 200 || (phone.status === 503 && /^BINOTEL_/.test(phone.data?.code)), JSON.stringify(phone.data));
});

test('stores task text revisions and all per-task bulk events in PostgreSQL', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    const profile = await request('GET', '/api/auth/profile', undefined, token);
    assert.equal(profile.status, 200);
    const owner = profile.data.user;
    const suffix = randomBytes(5).toString('hex');
    const previousTitle = `Стара назва ${suffix}`;
    const title = `Нова назва ${suffix}`;
    const description = 'Перший рядок\nДругий рядок';
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    let ids = [];
    let nextOwnerId;
    try {
        const { rows } = await pool.query(`INSERT INTO tasks
            (title, description, status, priority, workflow_state, task_mode, visibility,
             owner_user_id, created_by_user_id, created_by, business_context)
            SELECT name, 'Старий опис', 'todo', 'normal', 'inbox', 'work', 'team',
                   $2, $2, $3, 'event_genix'
            FROM unnest($1::text[]) AS input(name) RETURNING id`, [[previousTitle, `Друга задача ${suffix}`], owner.id, owner.username]);
        ids = rows.map(row => row.id);
        const updated = await request('PUT', `/api/tasks/${ids[0]}`, { title, description }, token);
        assert.equal(updated.status, 200, JSON.stringify(updated.data));
        assert.equal((await request('PUT', `/api/tasks/${ids[0]}`, { title, description }, token)).status, 200);

        const user = await request('POST', '/api/users', {
            username: `history_${suffix}`,
            password: `Safe-${randomBytes(16).toString('base64url')}`,
            name: 'Відповідальний за тест',
            role: 'animator',
            businessContexts: ['event_genix'],
            defaultBusinessContext: 'event_genix'
        }, token);
        assert.equal(user.status, 200, JSON.stringify(user.data));
        nextOwnerId = user.data.user.id;
        for (const [action, extra] of [
            ['archive', {}], ['restore', {}], ['assign', { assignTo: nextOwnerId }],
            ['done', {}], ['priority', { priority: 'urgent' }]
        ]) {
            const bulk = await request('POST', '/api/tasks/bulk', { ids: [...ids, ids[0]], action, ...extra }, token);
            assert.equal(bulk.status, 200, `${action}: ${JSON.stringify(bulk.data)}`);
            assert.equal(bulk.data.affected, 2, action);
        }
        assert.equal((await request('POST', '/api/tasks/bulk', { ids, action: 'priority', priority: 'urgent' }, token)).status, 200);

        for (const id of ids) {
            const response = await request('GET', `/api/tasks/${id}/history`, undefined, token);
            assert.equal(response.status, 200, JSON.stringify(response.data));
            const events = response.data.history;
            const bulk = events.filter(event => event.meta?.bulk).reverse();
            assert.deepEqual(bulk.map(event => event.actionType), [
                'task_status_changed', 'task_status_changed', 'task_owner_reassigned', 'task_completed', 'task_priority_changed'
            ]);
            assert.deepEqual([bulk[0], bulk[1], bulk[3]].map(event => [event.oldValue.status, event.newValue.status]),
                [['todo', 'archived'], ['archived', 'todo'], ['todo', 'done']]);
            assert.equal(bulk[2].newValue.ownerUserId, nextOwnerId);
            assert.equal(bulk[3].newValue.ownerUserId, nextOwnerId);
            assert.deepEqual(bulk[4].oldValue, { priority: 'normal' });
            assert.deepEqual(bulk[4].newValue, { priority: 'urgent' });
            const content = events.filter(event => event.actionType === 'task_content_updated');
            assert.equal(content.length, Number(id === ids[0]));
            if (content.length) {
                assert.deepEqual(content[0].oldValue, { title: previousTitle, description: 'Старий опис' });
                assert.deepEqual(content[0].newValue, { title, description });
            }
        }
    } finally {
        try {
            if (ids.length) await pool.query('DELETE FROM tasks WHERE id = ANY($1::int[])', [ids]);
            if (nextOwnerId) await pool.query('DELETE FROM users WHERE id = $1', [nextOwnerId]);
        } finally {
            await pool.end();
        }
    }
});

test('monthly task KPI credits the historical primary owner once and hides inaccessible details', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    try {
        const suffix = randomBytes(4).toString('hex');
        const { rows: [primary, executor, second, author] } = await pool.query(`INSERT INTO users
            (username, name, password_hash, role)
            SELECT 'kpi_' || $1 || '_' || n, 'KPI fixture ' || n, 'unused-kpi-fixture', 'animator'
            FROM generate_series(1, 4) n RETURNING id`, [suffix]);
        const { rows: [profileStaff] } = await pool.query(`WITH employee AS (
            INSERT INTO staff (name, department, position, role_type, is_active)
            VALUES ('KPI primary fixture', 'QA', 'Animator', 'animator', true) RETURNING id
        )
        INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
        SELECT $1, id, 'KPI primary fixture', 'animator', true FROM employee RETURNING staff_id`, [primary.id]);
        const { rows: [task] } = await pool.query(`INSERT INTO tasks
            (title, created_at, status, workflow_state, task_mode, visibility, owner_user_id, created_by_user_id, business_context)
            VALUES ('KPI fixture at month boundary', '2024-06-30 20:45:00', 'todo', 'inbox', 'work', 'team', $1, $2, 'event_genix')
            RETURNING id`, [primary.id, author.id]);
        await pool.query(`INSERT INTO task_co_assignees (task_id, user_id, added_by)
            VALUES ($1, $2, $4), ($1, $3, $4)`, [task.id, executor.id, second.id, author.id]);
        const results = (id, month = '2024-07', activeContext = 'event_genix') =>
            loadEmployeeResults(pool, { id: 0 }, id, { activeContext }, employeeMonthRange(month),
                { now: new Date('2024-08-01T09:00:00Z'), viewer: { id, role: 'animator' } });
        const read = async (...args) => (await results(...args)).taskKpi;
        const chartDay = (result, date) => result.dailyTasks.monthDays.find(day => day.date === date);
        const finish = async () => {
            await pool.query(`UPDATE tasks SET status = 'done', workflow_state = 'done',
                completed_at = '2024-06-30 21:15:00' WHERE id = $1`, [task.id]);
            await pool.query(`INSERT INTO task_action_history
                (task_id, action_type, actor_user_id, actor_name_snapshot, created_at, new_value_json)
                SELECT $1, 'task_completed', $2, 'KPI closer fixture', '2024-06-30T21:15:00Z',
                    jsonb_build_object('status', 'done', 'ownerUserId', $3::int)
                FROM generate_series(1, 2)`, [task.id, executor.id, primary.id]);
        };
        await finish();
        const first = await read(primary.id);
        assert.equal(first.assigned, 1);
        assert.equal(first.done, 1);
        assert.deepEqual(first.details.map(row => [row.id, row.date, row.completedByYou]), [
            [task.id, '2024-07-01', false]
        ]);
        const creationMonth = await read(primary.id, '2024-06');
        assert.equal(creationMonth.assigned, 1);
        assert.equal(creationMonth.done, 0);
        assert.equal(creationMonth.rate, 0);
        assert.deepEqual(creationMonth.details, []);
        for (const actor of [executor, second, author]) assert.equal((await read(actor.id)).done, 0);
        assert.equal((await read(primary.id, '2024-07', 'dar')).done, 0);
        const inbox = await listControlCompletions(pool, { id: author.id, role: 'animator' }, 'event_genix');
        const authoredAlert = inbox.alerts.find(alert => alert.eventKey.startsWith(`${task.id}:`));
        assert.equal(authoredAlert?.kpiCredit, 'primary');
        assert.equal(authoredAlert?.message, 'Виконав(ла): KPI closer fixture');
        assert.equal((await listControlCompletions(pool, { id: executor.id, role: 'animator' }, 'event_genix')).unread, 0);
        await pool.query(`UPDATE tasks SET status = 'todo', workflow_state = 'inbox', completed_at = NULL
            WHERE id = $1`, [task.id]);
        assert.equal((await read(primary.id)).done, 0);
        await finish();
        assert.equal((await read(primary.id)).done, 1);
        await pool.query('UPDATE tasks SET owner_user_id = $2 WHERE id = $1', [task.id, second.id]);
        const transferred = await read(primary.id);
        assert.equal(transferred.done, 1);
        assert.deepEqual(transferred.details, []);
        assert.equal((await read(second.id)).done, 0);
        assert.deepEqual(chartDay(await results(executor.id), '2024-07-01'), { date: '2024-07-01', work: 1, personal: 0 });
        assert.deepEqual(chartDay(await results(second.id), '2024-07-01'), { date: '2024-07-01', work: 0, personal: 0 });
        assert.equal((await results(executor.id)).current.tasks.actuallyCompleted, 1);

        // Check the same historical task classifications in the profile, HR, and completion inbox.
        const { rows: [legacyPersonal, explicitWork, privateTask, legacyUndated] } = await pool.query(`INSERT INTO tasks
            (title, category, created_at, completed_at, status, workflow_state, task_mode, visibility, owner_user_id, created_by_user_id, business_context)
            VALUES ('KPI legacy personal fixture', 'personal', '2024-07-02', '2024-07-03', 'done', 'done', NULL, 'team', $1, $2, 'event_genix'),
                   ('KPI explicit work fixture', 'personal', '2024-07-02', '2024-07-03', 'done', 'done', 'work', 'team', $1, $2, 'event_genix'),
                   ('KPI private fixture', 'admin', '2024-07-02', '2024-07-03', 'done', 'done', 'private', 'private', $1, $2, 'event_genix'),
                   ('KPI legacy undated fixture', 'admin', '2024-06-30 21:05:00', NULL, 'done', 'done', 'work', 'team', $1, $2, 'event_genix')
            RETURNING id`, [primary.id, author.id]);
        const token = await getToken();
        for (const [month, expected] of [['2024-06', [1, 0, 0]], ['2024-07', [3, 3, 100]]]) {
            const profileResults = await results(primary.id, month);
            const kpi = profileResults.taskKpi;
            assert.equal(profileResults.current.tasks.completed, kpi.done);
            assert.deepEqual([kpi.assigned, kpi.done, kpi.rate], expected);
            const hr = await request('GET', '/api/hr/kpi?businessContext=event_genix&month=' + month, undefined, token);
            assert.equal(hr.status, 200);
            const staff = hr.data.data.find(row => Number(row.staff_id) === Number(profileStaff.staff_id));
            assert.ok(staff, 'HR report includes the same staff profile');
            assert.deepEqual([staff.task_kpi.tasks_assigned, staff.task_kpi.tasks_done, staff.task_completion_rate], expected);
        }
        const profileResults = await results(primary.id);
        assert.deepEqual(profileResults.taskKpi.details.map(row => [row.id, row.date]), [
            [explicitWork.id, '2024-07-03'], [legacyUndated.id, null]
        ]);
        assert.equal(chartDay(profileResults, '2024-07-03').work, 1, 'dated legacy completion falls back to its current owner');
        assert.equal(profileResults.current.tasks.actuallyCompleted, 0, 'unrecorded actors are excluded from the event-based count');
        assert.equal(chartDay(profileResults, '2024-07-01').work, 0, 'an undated completion cannot be assigned a chart day');
        const { alerts } = await listControlCompletions(pool, { id: author.id, role: 'animator' }, 'event_genix');
        const forTask = id => alerts.find(alert => alert.eventKey.startsWith(id + ':'));
        assert.ok(forTask(legacyPersonal.id));
        assert.equal(forTask(legacyPersonal.id).kpiCredit, undefined);
        assert.equal(forTask(explicitWork.id)?.kpiCredit, 'primary');
        assert.equal(forTask(privateTask.id), undefined);

        // Reopen and finish in the next Kyiv month with a new owner and actor.
        await pool.query("UPDATE tasks SET status = 'todo', workflow_state = 'inbox', completed_at = NULL WHERE id = $1", [task.id]);
        assert.equal((await read(primary.id)).done, 2);
        assert.equal((await results(executor.id)).current.tasks.actuallyCompleted, 0);
        await pool.query(`UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = '2024-07-31 21:00:00' WHERE id = $1`, [task.id]);
        await pool.query(`INSERT INTO task_action_history (task_id, action_type, actor_user_id, created_at, new_value_json)
            VALUES ($1, 'task_completed', $2::int, '2024-07-31T21:00:00Z', jsonb_build_object('ownerUserId', $2::int))`, [task.id, second.id]);
        assert.equal((await read(primary.id)).done, 2);
        assert.equal((await read(second.id, '2024-08')).done, 1);
        assert.equal(chartDay(await results(second.id, '2024-08'), '2024-08-01').work, 1);
    } finally {
        await pool.end();
    }
});

test('registered profile KPI QA operator exercises both recipients and cleans only the exact fixtures', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const operator = await getToken();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const db = await pool.connect();
    const suffix = randomBytes(8).toString('hex');
    const contextQuery = 'businessContext=event_genix';
    const planDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-kpi-qa-'));
    const planFile = path.join(planDirectory, 'plan.json');

    async function actor(label) {
        const username = `task_kpi_qa_${label}_${suffix}`;
        const password = `Local-${randomBytes(12).toString('hex')}-Aa9`;
        const created = await request('POST', '/api/users', {
            username, password, name: `Task KPI QA ${label}`, role: 'animator',
            businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix'
        }, operator);
        assert.equal(created.status, 200);
        const { rows: [staff] } = await db.query(`WITH profile_staff AS (
            INSERT INTO staff (name, department, position, role_type, is_active)
            VALUES ($1, 'QA', 'Animator', 'animator', true) RETURNING id
        ) INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
            SELECT $2, id, $1, 'animator', true FROM profile_staff RETURNING staff_id`,
        [`Task KPI QA ${label}`, created.data.user.id]);
        const login = await request('POST', '/api/auth/login', { username, password });
        assert.equal(login.status, 200);
        return { id: login.data.user.id, username, password,
            token: login.data.accessToken || login.data.token, staffId: staff.staff_id };
    }

    try {
        const primary = await actor('primary');
        primary.peer = await actor('peer');
        const utcNow = new Date();
        const priorDay = offset => new Date(Date.UTC(utcNow.getUTCFullYear(), utcNow.getUTCMonth() - offset, 12))
            .toISOString().slice(0, 10);
        const plan = { scenario: ACCEPTANCE_SCENARIO, runId: `taskqa-${suffix}`, releaseSha: 'a'.repeat(40),
            accountId: primary.id, peerAccountId: primary.peer.id, olderDay: priorDay(2), newerDay: priorDay(1) };
        const { hash } = describePlan(plan);
        fs.writeFileSync(planFile, JSON.stringify(plan), { flag: 'wx' });
        const operatorEnvironment = { ...process.env, TEST_USER: primary.username, TEST_PASS: primary.password,
            TEST_PEER_USER: primary.peer.username, TEST_PEER_PASS: primary.peer.password };
        const runOperator = (mode, approvedHash = hash) => runTaskQa([
            '--local', '--mode', mode, '--plan-file', planFile,
            ...(mode === 'plan' ? [] : ['--approved-hash', approvedHash, '--confirm', 'EXECUTE_EXACT_TASK_FIXTURE_QA'])
        ], operatorEnvironment);
        const eligibleMonth = plan.newerDay.slice(0, 7);
        const profile = async who => {
            const result = await request('GET', `/api/auth/profile/me/results?month=${eligibleMonth}&${contextQuery}`,
                undefined, who.token);
            assert.equal(result.status, 200);
            assert.equal(result.data.state, 'ready');
            return result.data.taskKpi;
        };
        const inbox = async who => {
            const result = await request('GET', `/api/tasks/control-completions?${contextQuery}`, undefined, who.token);
            assert.equal(result.status, 200);
            return result.data.alerts;
        };
        assert.deepEqual(await runOperator('plan'), { runId: plan.runId, hash, ready: true });
        await assert.rejects(runOperator('create', 'wrong'), /exact reviewed plan hash/);
        const run = await runOperator('create');
        assert.equal(run.entities.length, 3);
        const ids = Object.fromEntries(run.entities.map(({ slot, id }) => [slot, id]));
        const shared = ids['shared-work'];
        const transferred = ids['transferred-work'];
        const kpi = await profile(primary);
        assert.deepEqual([kpi.assigned, kpi.done, kpi.rate], [2, 2, 100]);
        assert.deepEqual(kpi.details.map(task => [task.id, task.completedByYou]), [[shared, false]]);
        const peerKpi = await profile(primary.peer);
        assert.deepEqual([peerKpi.assigned, peerKpi.done, peerKpi.rate], [0, 0, null]);
        const hr = await loadParkHrMonthlyReport(pool, parkMonthlyPeriod({ month: eligibleMonth }));
        const row = hr.find(row => Number(row.staff_id) === Number(primary.staffId));
        assert.ok(row);
        assert.deepEqual([row.task_kpi.tasks_assigned, row.task_kpi.tasks_done, row.task_completion_rate], [2, 2, 100]);
        assert.equal((await request('GET', `/api/tasks/${transferred}?${contextQuery}`, undefined, primary.token)).status, 404);
        assert.equal((await request('GET', `/api/tasks/${shared}?${contextQuery}`, undefined, primary.token)).status, 200);
        const [ownAlert] = await inbox(primary);
        assert.equal(ownAlert.kpiCredit, 'self');
        assert.equal(ownAlert.read, true);
        assert.equal(ownAlert.message, 'Виконав(ла): Тестовий виконавець');
        // The peer authored and completed the transferred task (ACCESS-2026-12-26-task-author).
        assert.deepEqual(await inbox(primary.peer), []);

        const unexpected = await db.query("INSERT INTO task_action_history (task_id, action_type) VALUES ($1,'unexpected') RETURNING id", [shared]);
        await assert.rejects(runOperator('finish'), /unregistered related records/);
        assert.equal((await profile(primary)).done, 2, 'an unexpected row rolls back the entire cleanup');
        await db.query('DELETE FROM task_action_history WHERE id = $1 AND task_id = $2', [unexpected.rows[0].id, shared]);
        const cleaned = await runOperator('finish');
        assert.equal(cleaned.state, 'cleaned');
        assert.equal((await runOperator('finish')).idempotent, true);
        assert.equal((await profile(primary)).assigned, 0);
        assert.deepEqual(await inbox(primary), []);
        assert.deepEqual(await inbox(primary.peer), []);
        const taskIds = Object.values(ids);
        const deliveries = await db.query('SELECT 1 FROM telegram_crm_delivery_outbox WHERE task_id = ANY($1::int[])', [taskIds]);
        assert.equal(deliveries.rowCount, 0);
        const archived = await db.query("SELECT 1 FROM tasks WHERE id = ANY($1::int[]) AND status = 'archived'", [taskIds]);
        assert.equal(archived.rowCount, 3);
    } finally {
        db.release();
        await pool.end();
        if (fs.existsSync(planFile)) fs.unlinkSync(planFile);
        fs.rmdirSync(planDirectory);
    }
});

test('task search and Operations Center retain each task context across Park and Dar links', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    const profile = await request('GET', '/api/auth/profile', undefined, token);
    const owner = profile.data.user;
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const title = `Task context fixture ${randomBytes(6).toString('hex')}`;
    try {
        const { rows } = await pool.query(`
            INSERT INTO tasks (title, status, priority, task_mode, visibility, owner_user_id, created_by, business_context, deadline)
            SELECT $1, 'todo', 'urgent', 'personal', 'me_only', $2, $3, context, NOW() - INTERVAL '1 hour'
            FROM unnest(ARRAY['event_genix', 'dar']) AS context RETURNING id, business_context`, [title, owner.id, owner.username]);
        for (const row of rows) {
            const search = await request('GET', `/api/search?q=${encodeURIComponent(title)}&businessContext=${row.business_context}`, undefined, token);
            assert.equal(search.status, 200);
            const match = search.data.results.tasks.find(task => task.id === row.id);
            assert.ok(match, 'visible task is searchable');
            const link = new URL(match.href, process.env.TEST_URL);
            assert.equal(link.pathname, '/profile');
            assert.equal(link.searchParams.get('businessContext'), row.business_context);
            assert.equal(link.searchParams.get('open'), String(row.id));
            const detail = await request('GET', `/api/tasks/${row.id}?businessContext=${row.business_context}`, undefined, token);
            assert.equal(detail.status, 200);
            const otherContext = row.business_context === 'dar' ? 'event_genix' : 'dar';
            const mismatched = await request('GET', `/api/tasks/${row.id}?businessContext=${otherContext}`, undefined, token);
            assert.ok([403, 404].includes(mismatched.status), 'adding context to links must not weaken task scope checks');
        }
        for (const row of rows) {
            const operations = await request('GET', `/api/center/operations/today?businessContext=${row.business_context}`, undefined, token);
            assert.equal(operations.status, 200);
            assert.ok(!operations.data.openTasks.some(task => task.id !== row.id && rows.some(other => other.id === task.id)),
                'the task of the other business stays out');
            const task = operations.data.openTasks?.find(task => task.id === row.id);
            assert.ok(task, 'Operations Center includes the urgent fixture');
            assert.equal(task.businessContext, row.business_context);
            const incident = operations.data.incidents?.find(issue => issue.ref?.taskId === row.id);
            assert.ok(incident, 'Operations Center includes the overdue fixture incident');
            assert.equal(incident.ref.businessContext, row.business_context);
        }
    } finally {
        await pool.query('DELETE FROM tasks WHERE title = $1 AND owner_user_id = $2', [title, owner.id]);
        await pool.end();
    }
});

test('park edition paginates all periods and disables legacy module writes', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    assert.ok(token);
    const profile = await request('GET', '/api/auth/profile', undefined, token);
    const owner = profile.data.user.id;
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    try {
        const current = await request('GET', '/api/tasks/my-cabinet', undefined, token);
        const today = current.data.meta.calendar.today;

        const seeded = await pool.query(`
            INSERT INTO tasks (title, date, status, workflow_state, visibility, task_mode, owner_user_id, business_context, created_by)
            SELECT 'Park pagination fixture ' || seq,
                   CASE WHEN seq <= 205 THEN NULL
                        WHEN seq <= 410 THEN ($2::date + 90)::text
                        ELSE $2::text END,
                   'todo', CASE WHEN seq % 2 = 0 THEN 'waiting' ELSE 'inbox' END,
                   CASE WHEN seq % 2 = 0 THEN 'private' ELSE 'team' END,
                   CASE WHEN seq % 2 = 0 THEN 'private' ELSE 'work' END,
                   $1, 'event_genix', $3
            FROM generate_series(1, 615) AS seq RETURNING id, date, visibility
        `, [owner, today, profile.data.user.username]);
        const expected = {
            noDate: seeded.rows.filter(r => !r.date),
            future: seeded.rows.filter(r => r.date && r.date !== today),
            today: seeded.rows.filter(r => r.date === today)
        };
        const initial = await request('GET', '/api/tasks/my-cabinet?planningRowLimit=35', undefined, token);
        assert.equal(initial.status, 200);
        for (const [bucket, rows] of Object.entries(expected)) {
            const found = new Set(initial.data.planning[bucket].map(task => task.id));
            const bucketMeta = initial.data.meta.planning.buckets[bucket];
            assert.ok(bucketMeta.total >= rows.length);
            let cursor = bucketMeta.nextCursor;
            while (cursor) {
                const page = await request('GET', `/api/tasks/my-cabinet?bucket=${bucket}&offset=${cursor.offset}&limit=70`, undefined, token);
                assert.equal(page.status, 200);
                for (const task of page.data.tasks) {
                    assert.equal(found.has(task.id), false, `${bucket}:${task.id} repeated`);
                    found.add(task.id);
                }
                cursor = page.data.meta.bucketPage.nextCursor;
            }
            assert.equal(found.size, bucketMeta.total);
            for (const row of rows) assert.ok(found.has(row.id), `${bucket}:${row.id} missing`);
        }
        async function testActor(label, business = 'event_genix', role = 'director') {
            const username = `park_${label}_${randomBytes(4).toString('hex')}`;
            const password = `Local-${randomBytes(12).toString('hex')}-Aa9`;
            const created = await request('POST', '/api/users', {
                username, password, name: `Local park ${label}`, role,
                actionAllowlist: [], actionDenylist: [],
                businessContexts: [business], defaultBusinessContext: business
            }, token);
            assert.equal(created.status, 200);
            const login = await request('POST', '/api/auth/login', { username, password });
            assert.equal(login.status, 200);
            return { id: created.data.user.id, token: login.data.token };
        }

        const legacyPrivate = expected.noDate.find(row => row.visibility === 'private').id;
        const [observer, peer, foreign] = await Promise.all([
            testActor('observer'), testActor('peer'), testActor('foreign', 'dar')
        ]);
        await pool.query('INSERT INTO task_observers (task_id, user_id, access_level) VALUES ($1, $2, $3)',
            [legacyPrivate, observer.id, 'watch']);
        for (const accessToken of [token, observer.token]) {
            assert.equal((await request('GET', `/api/tasks/${legacyPrivate}`, undefined, accessToken)).status, 200);
        }
        for (const accessToken of [peer.token, foreign.token]) {
            const inaccessible = await request('GET', `/api/tasks/${legacyPrivate}`, undefined, accessToken);
            assert.ok([403, 404].includes(inaccessible.status));
        }
        const observerCabinet = await request('GET', '/api/tasks/my-cabinet?bucket=noDate', undefined, observer.token);
        assert.ok(observerCabinet.data.tasks.some(task => task.id === legacyPrivate));
        const peerCabinet = await request('GET', '/api/tasks/my-cabinet?bucket=noDate', undefined, peer.token);
        assert.ok(!peerCabinet.data.tasks.some(task => task.id === legacyPrivate));

        const initialVersion = Number((await pool.query('SELECT version FROM tasks WHERE id = $1', [legacyPrivate])).rows[0].version || 1);
        const assignment = await request('PUT', `/api/tasks/${legacyPrivate}/co-assignees`, { userIds: [peer.id] }, token);
        assert.equal(assignment.status, 200, JSON.stringify(assignment.data));
        assert.equal(Number((await pool.query('SELECT version FROM tasks WHERE id = $1', [legacyPrivate])).rows[0].version), initialVersion + 1);
        const stale = await request('PUT', `/api/tasks/${legacyPrivate}/co-assignees`, { userIds: [], previousUserIds: [] }, token);
        assert.equal(stale.status, 409);

        const coAssigneesPath = `/api/tasks/${legacyPrivate}/co-assignees`;
        const replacements = [[], [observer.id]];
        const responses = await Promise.all(replacements.map(userIds => request('PUT', coAssigneesPath, {
            userIds, previousUserIds: [peer.id]
        }, token)));
        assert.deepEqual(responses.map(response => response.status).sort(), [200, 409], JSON.stringify(responses));
        const winner = responses.findIndex(response => response.status === 200);
        const storedCoAssignees = async () => {
            const { rows } = await pool.query('SELECT user_id FROM task_co_assignees WHERE task_id = $1', [legacyPrivate]);
            return rows.map(row => row.user_id);
        };
        assert.deepEqual(await storedCoAssignees(), replacements[winner]);

        const legacyReplacement = await request('PUT', coAssigneesPath, { userIds: [peer.id] }, token);
        assert.equal(legacyReplacement.status, 200, JSON.stringify(legacyReplacement.data));
        assert.deepEqual(await storedCoAssignees(), [peer.id]);

        const coDetail = await request('GET', `/api/tasks/${legacyPrivate}`, undefined, peer.token);
        assert.equal(coDetail.status, 200, JSON.stringify(coDetail.data));
        assert.equal(coDetail.data.drawer.actions.complete, true);
        assert.equal(coDetail.data.drawer.actions.save, false);
        const coCabinet = await request('GET', '/api/tasks/my-cabinet?bucket=noDate', undefined, peer.token);
        const coTask = coCabinet.data.tasks.find(task => task.id === legacyPrivate);
        assert.ok(coTask, 'co-assigned private task is present in My Day');
        assert.ok(coTask.viewerRoles.includes('executor'));
        assert.equal(coTask.actionPermissions.canChangeStatus, true);
        assert.equal(coTask.actionPermissions.canMutate, false);
        const coStart = await request('PATCH', `/api/tasks/${legacyPrivate}/status`, { status: 'in_progress' }, peer.token);
        assert.equal(coStart.status, 200, JSON.stringify(coStart.data));
        const coReset = await request('PATCH', `/api/tasks/${legacyPrivate}/status`, { status: 'todo' }, peer.token);
        assert.equal(coReset.status, 200, JSON.stringify(coReset.data));
        const versioned = await request('GET', `/api/tasks/${legacyPrivate}`, undefined, peer.token);
        const operation = { myDayOperationId: require('node:crypto').randomUUID(), version: versioned.data.version, sourceSurface: 'profile_my_cabinet' };
        const firstCompletion = await request('POST', `/api/tasks/${legacyPrivate}/complete`, operation, peer.token);
        assert.equal(firstCompletion.status, 200, JSON.stringify(firstCompletion.data));
        const replay = await request('POST', `/api/tasks/${legacyPrivate}/complete`, operation, peer.token);
        assert.equal(replay.status, 200, 'retrying the same My Day operation is idempotent');
        const crossSurfaceReplay = await request('PATCH', `/api/tasks/${legacyPrivate}/status`, { status: 'done' }, peer.token);
        assert.equal(crossSurfaceReplay.status, 409);
        const readDurableCompletions = async () => (await pool.query(`
            SELECT actor_user_id, source_surface FROM task_action_history
            WHERE task_id=$1 AND action_type='task_completed' ORDER BY id`, [legacyPrivate])).rows;
        assert.deepEqual(await readDurableCompletions(), [
            { actor_user_id: peer.id, source_surface: 'profile_my_cabinet' }
        ]);
        const persisted = await request('GET', `/api/tasks/${legacyPrivate}`, undefined, peer.token);
        assert.equal(persisted.data.version, versioned.data.version + 1);
        assert.equal(persisted.data.drawer.actions.complete, false);
        assert.equal(persisted.data.drawer.actions.save, false);
        const coReopen = await request('PATCH', `/api/tasks/${legacyPrivate}/status`, { status: 'todo' }, peer.token);
        assert.equal(coReopen.status, 200, JSON.stringify(coReopen.data));
        const coEdit = await request('PUT', `/api/tasks/${legacyPrivate}`, { title: 'Unauthorized edit' }, peer.token);
        assert.equal(coEdit.status, 403);
        const observedCompletion = await request('POST', `/api/tasks/${legacyPrivate}/complete`, {}, observer.token);
        assert.equal(observedCompletion.status, 403);
        const crmCompletion = await request('PATCH', `/api/tasks/${legacyPrivate}/status`, { status: 'done' }, peer.token);
        assert.equal(crmCompletion.status, 200, JSON.stringify(crmCompletion.data));
        assert.deepEqual(await readDurableCompletions(), [
            { actor_user_id: peer.id, source_surface: 'profile_my_cabinet' },
            { actor_user_id: peer.id, source_surface: 'task_detail' }
        ]);
        const unassign = await request('PUT', `/api/tasks/${legacyPrivate}/co-assignees`, { userIds: [], previousUserIds: [peer.id] }, token);
        assert.equal(unassign.status, 200, JSON.stringify(unassign.data));
        assert.equal((await request('GET', `/api/tasks/${legacyPrivate}`, undefined, peer.token)).status, 404);

        const { rows: [assigned, farFuture, own, otherBusiness] } = await pool.query(`
            INSERT INTO tasks (title, date, status, visibility, task_mode, owner_user_id, created_by_user_id, business_context)
            VALUES ('Assigned to colleague', ($3::date - 1)::text, 'todo', 'team', 'work', $2, $1, 'event_genix'),
                   ('Assigned after this month', ($3::date + 90)::text, 'todo', 'team', 'work', $2, $1, 'event_genix'),
                   ('Assigned to self', ($3::date - 1)::text, 'todo', 'team', 'work', $1, $1, 'event_genix'),
                   ('Assigned in another business', ($3::date - 1)::text, 'todo', 'team', 'work', $2, $1, 'dar')
            RETURNING id, date, version`, [owner, peer.id, today]);
        const control = await request('GET', '/api/tasks/my-cabinet?bucket=control&limit=1', undefined, token);
        assert.equal(control.status, 200);
        assert.equal(control.data.meta.bucketPage.total, 2);
        assert.deepEqual(control.data.tasks.map(task => task.id), [assigned.id]);
        const nextControl = await request('GET', '/api/tasks/my-cabinet?bucket=control&offset=1&limit=1', undefined, token);
        assert.deepEqual(nextControl.data.tasks.map(task => task.id), [farFuture.id]);
        assert.ok(![own.id, otherBusiness.id].includes(nextControl.data.tasks[0].id));
        const ownBoard = await request('GET', '/api/tasks/my-cabinet?planningView=my-day', undefined, token);
        assert.equal(ownBoard.data.stats.controlCount, 2);
        const boardPage = await request('GET', '/api/tasks/my-cabinet?bucket=overdue&planningView=my-day', undefined, token);
        for (const tasks of [ownBoard.data.planning.overdue, boardPage.data.tasks]) {
            assert.ok(tasks.some(task => task.id === own.id));
            assert.ok(!tasks.some(task => task.id === assigned.id));
        }

        const complete = await request('POST', `/api/tasks/${assigned.id}/complete`, {}, peer.token);
        assert.equal(complete.status, 200);
        const activeControl = await request('GET', '/api/tasks/my-cabinet?bucket=control', undefined, token);
        assert.deepEqual(activeControl.data.tasks.map(task => task.id), [farFuture.id]);

        await pool.query(`UPDATE tasks SET status = 'done', completed_at = NOW() AT TIME ZONE 'UTC' - INTERVAL '1 day'
            WHERE id = ANY($1::int[])`, [[own.id, otherBusiness.id]]);
        const archived = await pool.query(`INSERT INTO tasks
            (title, status, visibility, task_mode, owner_user_id, created_by_user_id, business_context, completed_at)
            VALUES ('Archived delegated fixture', 'archived', 'team', 'work', $2, $1, 'event_genix', NOW() AT TIME ZONE 'UTC'),
                   ('Private delegated fixture', 'done', 'me_only', 'work', $2, $1, 'event_genix', NOW() AT TIME ZONE 'UTC'),
                   ('Older completed fixture', 'done', 'team', 'work', $2, $1, 'event_genix', '2023-01-01 00:00:00')
            RETURNING id`, [owner, peer.id]);
        const older = archived.rows[2].id;
        // Simulate a completed task that predates installation of the inbox trigger.
        await pool.query('DELETE FROM task_control_completion_inbox WHERE task_id = $1', [older]);
        // «Завершені» on the profile covers the last 30 days; the 2023 completion stays in the bell only.
        const completed = await request('GET', '/api/tasks/my-cabinet?bucket=controlCompleted&offset=0&limit=1', undefined, token);
        assert.equal(completed.status, 200);
        assert.equal(completed.data.meta.bucketPage.total, 1);
        assert.deepEqual(completed.data.tasks.map(task => task.id), [assigned.id]);
        assert.ok(completed.data.tasks[0].completedAt);
        assert.equal(completed.data.meta.bucketPage.nextCursor ?? null, null);
        assert.notEqual(older, assigned.id);

        const authorAlerts = await request('GET', '/api/dashboard/alerts', undefined, token);
        assert.equal(authorAlerts.status, 200);
        const info = authorAlerts.data.alerts.filter(alert => alert.type === 'control_completion');
        assert.equal(info.length, 2);
        assert.equal(authorAlerts.data.controlCompletions.unread, 2);
        assert.equal(info[0].level, 'info');
        assert.equal(info[0].action, undefined);
        assert.equal(info[0].kpiCredit, undefined);
        assert.equal(info[0].link, `/profile?tab=myday&open=${assigned.id}&businessContext=event_genix`);
        for (const role of ROLE_HIERARCHY) {
            const actor = { id: owner, username: profile.data.user.username, role };
            const inbox = await listControlCompletions(pool, actor, 'event_genix');
            assert.equal(inbox.unread, 2, `Missing completions for ${role}`);
        }
        for (const actor of [{ id: owner, role: 'guest' }, { id: owner, is_active: false }]) {
            assert.equal((await listControlCompletions(pool, actor, 'event_genix')).unread, 0);
        }
        for (const actor of [peer, observer, foreign]) {
            const alerts = await request('GET', '/api/dashboard/alerts', undefined, actor.token);
            assert.equal(alerts.status, 200);
            assert.ok(!alerts.data.alerts.some(alert => alert.type === 'control_completion'));
        }

        // Reverse the author/executor pair and cover legacy author/owner names.
        const peerProfile = await request('GET', '/api/auth/profile', undefined, peer.token);
        const legacy = await pool.query(`INSERT INTO tasks
            (title, status, visibility, task_mode, assigned_to, created_by, business_context, completed_at)
            VALUES ('Legacy delegated completion', 'done', 'team', 'work', $1, $2, 'event_genix', NOW() AT TIME ZONE 'UTC')
            RETURNING id`, [profile.data.user.username, peerProfile.data.user.username]);
        const peerCompleted = await request('GET', '/api/tasks/my-cabinet?bucket=controlCompleted', undefined, peer.token);
        assert.deepEqual(peerCompleted.data.tasks.map(task => task.id), [legacy.rows[0].id]);
        const reverseAlerts = await request('GET', '/api/dashboard/alerts', undefined, peer.token);
        assert.equal(reverseAlerts.data.alerts.filter(alert => alert.type === 'control_completion').length, 1);

        // Reopening returns the task to active while retaining the prior completion event.
        const reopen = await request('PATCH', `/api/tasks/${assigned.id}/status`, { status: 'todo' }, peer.token);
        assert.equal(reopen.status, 200);
        const reopenedAlerts = await request('GET', '/api/dashboard/alerts', undefined, token);
        const retainedAlert = reopenedAlerts.data.alerts.find(alert => alert.id === info[0].id);
        assert.ok(retainedAlert);
        assert.equal(retainedAlert.kpiCredit, undefined);
        const allowedInbox = '/api/tasks/control-completions';
        const deniedRead = await request('POST', `${allowedInbox}/read`, { eventKey: info[0].eventKey }, observer.token);
        assert.equal(deniedRead.status, 200);
        assert.equal((await request('GET', allowedInbox, undefined, token)).data.unread, 2);
        for (let retry = 0; retry < 2; retry++) {
            assert.equal((await request('POST', `${allowedInbox}/read`, { eventKey: info[0].eventKey }, token)).status, 200);
        }
        assert.equal((await request('GET', allowedInbox, undefined, token)).data.unread, 1);
        const concurrent = await Promise.all([1, 2].map(() => request('POST', `/api/tasks/${assigned.id}/complete`, {}, peer.token)));
        assert.deepEqual(concurrent.map(res => res.status).sort(), [200, 409]);
        const recompletedAlerts = await request('GET', '/api/dashboard/alerts', undefined, token);
        const renewed = recompletedAlerts.data.alerts.find(alert => alert.type === 'control_completion');
        assert.ok(renewed);
        assert.equal(recompletedAlerts.data.alerts.filter(alert => alert.type === 'control_completion').length, 3);
        assert.notEqual(renewed.id, info[0].id);
        assert.equal((await request('POST', `/api/tasks/${assigned.id}/complete`, {}, peer.token)).status, 409);

        for (const role of ['manager', 'instructor', 'animator']) {
            const roleActor = await testActor(role, 'event_genix', role);
            const { rows: [roleTask] } = await pool.query(`INSERT INTO tasks
                (title, status, visibility, task_mode, owner_user_id, created_by_user_id, business_context, completed_at)
                VALUES ($1, 'done', 'team', 'work', $2, $3, 'event_genix', NOW() AT TIME ZONE 'UTC') RETURNING id`,
                [`Delegated completion by ${role}`, peer.id, roleActor.id]);
            const card = await request('GET', `/api/tasks/${roleTask.id}`, undefined, roleActor.token);
            assert.equal(card.status, 200);
            assert.equal(card.data.drawer.actions.edit, false);
            assert.equal(card.data.drawer.actions.reschedule, false);
            const forbidden = await request('POST', `/api/tasks/${roleTask.id}/complete`, {}, roleActor.token);
            assert.ok([403, 404].includes(forbidden.status));
            const visible = await request('GET', '/api/tasks/my-cabinet?bucket=controlCompleted', undefined, roleActor.token);
            assert.equal(visible.status, 200);
            assert.deepEqual(visible.data.tasks.map(task => task.id), [roleTask.id]);
            const roleAlerts = await request('GET', '/api/dashboard/alerts', undefined, roleActor.token);
            assert.equal(roleAlerts.status, 200);
            assert.equal(roleAlerts.data.alerts.filter(alert => alert.type === 'control_completion').length, 1);
        }

        // ACCESS-2026-12-26-task-author: the author follows a delegated task but gains no write rights.
        const [author, outsider, assignee] = await Promise.all([
            testActor('author', 'event_genix', 'animator'),
            testActor('outsider', 'event_genix', 'animator'),
            testActor('assignee', 'event_genix', 'animator')
        ]);
        const delegate = async (title, createdBy = author.id) => (await pool.query(`INSERT INTO tasks
            (title, status, visibility, task_mode, owner_user_id, created_by_user_id, created_by, business_context)
            VALUES ($1, 'todo', 'team', 'work', $2, $3, $4, 'event_genix') RETURNING id`,
        [title, assignee.id, createdBy, createdBy ? null : 'system'])).rows[0].id;
        const listed = async (query, actor) => {
            const reply = await request('GET', `/api/tasks?${query}`, undefined, actor.token);
            assert.equal(reply.status, 200, JSON.stringify(reply.data));
            return reply.data;
        };
        const noticesFor = async (actor, taskId) => {
            const reply = await request('GET', '/api/dashboard/alerts', undefined, actor.token);
            assert.equal(reply.status, 200);
            const inbox = await request('GET', allowedInbox, undefined, actor.token);
            const inInbox = inbox.data.alerts.filter(alert => alert.eventKey.startsWith(`${taskId}:`)).length;
            const inBell = reply.data.alerts.filter(alert => alert.type === 'control_completion'
                && alert.eventKey.startsWith(`${taskId}:`)).length;
            assert.equal(inBell, inInbox);
            return inInbox;
        };

        const delegatedId = await delegate('Delegated list fixture');
        await pool.query('INSERT INTO task_observers (task_id, user_id, access_level) VALUES ($1, $2, $3)',
            [delegatedId, observer.id, 'watch']);
        for (const query of ['mine=1', 'view=my']) {
            const row = (await listed(query, author)).find(task => task.id === delegatedId);
            assert.ok(row, `Author does not see the delegated task in ${query}`);
            assert.equal(Number(row.observer_count), 0);
            assert.ok(!(await listed(query, outsider)).some(task => task.id === delegatedId));
        }
        assert.ok(!(await listed('status=todo', author)).some(task => task.id === delegatedId),
            'the general list keeps the role scope');
        assert.equal((await request('GET', `/api/tasks/${delegatedId}`, undefined, author.token)).status, 200);
        assert.equal((await request('GET', `/api/tasks/${delegatedId}`, undefined, outsider.token)).status, 404);

        const snapshot = async () => (await pool.query(
            'SELECT title, status, priority, owner_user_id, deadline, version FROM tasks WHERE id = $1', [delegatedId]
        )).rows;
        const untouched = await snapshot();
        for (const [method, suffix, body] of [
            ['PUT', '', { title: 'Forbidden author edit' }],
            ['PATCH', '/status', { status: 'done' }],
            ['PATCH', '/priority', { priority: 'high' }],
            ['POST', '/complete', {}],
            ['POST', '/reassign', { ownerUserId: author.id }],
            ['POST', '/reschedule', { deadline: `${today}T18:00:00` }],
            ['DELETE', '', undefined]
        ]) {
            const refused = await request(method, `/api/tasks/${delegatedId}${suffix}`, body, author.token);
            assert.ok([403, 404].includes(refused.status), `${method} ${suffix}: ${refused.status}`);
        }
        const refusedBulk = await request('POST', '/api/tasks/bulk', { ids: [delegatedId], action: 'done' }, author.token);
        assert.ok([403, 404].includes(refusedBulk.status), `bulk: ${refusedBulk.status}`);
        assert.deepEqual(await snapshot(), untouched);

        const finished = await Promise.all([1, 2].map(() =>
            request('POST', `/api/tasks/${delegatedId}/complete`, {}, assignee.token)));
        assert.deepEqual(finished.map(res => res.status).sort(), [200, 409]);
        assert.ok((await listed('mine=1&status=done', author)).some(task => task.id === delegatedId));
        assert.ok(!(await listed('mine=1&status=done', outsider)).some(task => task.id === delegatedId));
        assert.equal((await request('GET', `/api/tasks/${delegatedId}`, undefined, author.token)).status, 200);
        assert.equal(await noticesFor(author, delegatedId), 1);
        assert.equal(await noticesFor(outsider, delegatedId), 0);

        // The author closes the task themselves as an additional assignee: nothing to announce.
        const selfClosed = await delegate('Delegated task closed by its author');
        await pool.query('INSERT INTO task_co_assignees (task_id, user_id) VALUES ($1, $2)', [selfClosed, author.id]);
        assert.equal((await request('POST', `/api/tasks/${selfClosed}/complete`, {}, author.token)).status, 200);
        assert.equal(await noticesFor(author, selfClosed), 0);
        // The full edit form records the same completion as a status change.
        const editingAuthor = await testActor('editing_author');
        const selfEdited = await delegate('Delegated task closed from the edit form', editingAuthor.id);
        const edited = await request('PUT', `/api/tasks/${selfEdited}`, {
            title: 'Delegated task closed from the edit form', status: 'done'
        }, editingAuthor.token);
        assert.equal(edited.status, 200, JSON.stringify(edited.data));
        assert.equal(await noticesFor(editingAuthor, selfEdited), 0);

        const systemTask = await delegate('System task without an author', null);
        assert.equal((await request('POST', `/api/tasks/${systemTask}/complete`, {}, assignee.token)).status, 200);
        // The only recipient is the technical "system" account (migration 098), never a person.
        assert.deepEqual((await pool.query(`SELECT u.username FROM task_control_completion_inbox i
            JOIN users u ON u.id = i.recipient_id WHERE i.task_id = $1`, [systemTask])).rows, [{ username: 'system' }]);

        await pool.query(`INSERT INTO tasks (title, status, visibility, task_mode, owner_user_id,
            created_by_user_id, business_context, completed_at)
            SELECT 'Paged completion ' || n, 'done', 'team', 'work', $1, $2, 'event_genix',
                '2020-01-01'::timestamp + n * INTERVAL '1 day' FROM generate_series(1, 30) n`, [peer.id, observer.id]);
        const first = await request('GET', allowedInbox, undefined, observer.token);
        assert.equal(first.data.unread, 30);
        assert.equal(first.data.alerts.length, 25);
        const second = await request('GET', `${allowedInbox}?cursor=${encodeURIComponent(first.data.nextCursor)}`, undefined, observer.token);
        assert.equal(second.data.alerts.length, 5);
        assert.equal(second.data.nextCursor, null);
        assert.equal(new Set([...first.data.alerts, ...second.data.alerts].map(alert => alert.id)).size, 30);
        assert.equal((await request('POST', `${allowedInbox}/read`, { all: true }, observer.token)).status, 200);
        assert.equal((await request('GET', allowedInbox, undefined, observer.token)).data.unread, 0);

        const { rows: [historical] } = await pool.query(`WITH fixtures AS (
            INSERT INTO tasks (title, status, visibility, task_mode, owner_user_id, created_by_user_id,
                               business_context, completed_at)
            VALUES ('Historical reopened task', 'todo', 'team', 'work', $1, $2, 'event_genix', NULL),
                   ('Historical closed task', 'done', 'team', 'work', $1, $2, 'event_genix', '2023-02-01'),
                   ('Historical self completion', 'done', 'team', 'work', $1, $2, 'event_genix', '2023-02-01'),
                   ('Historical private task', 'todo', 'private', 'work', $1, $2, 'event_genix', NULL)
            RETURNING id, title
        ) SELECT jsonb_object_agg(title, id) AS tasks FROM fixtures`, [peer.id, observer.id]);
        const reopenedId = historical.tasks['Historical reopened task'];
        const closedId = historical.tasks['Historical closed task'];
        const selfId = historical.tasks['Historical self completion'];
        const privateId = historical.tasks['Historical private task'];
        await pool.query('DELETE FROM task_control_completion_inbox WHERE task_id = ANY($1::int[])', [[closedId, selfId]]);
        await pool.query(`INSERT INTO task_action_history (task_id, action_type, new_value_json, created_at)
            SELECT task_id, 'task_completed', jsonb_build_object('status', 'done', 'ownerUserId', owner_id), happened_at
            FROM (VALUES ($1::int, $5::int, '2023-01-01 00:00:00+00'::timestamptz),
                         ($1, $5, '2023-02-01 00:00:00+00'), ($2::int, $5, '2023-02-01 00:00:00+00'),
                         ($3::int, $6::int, '2023-02-01 00:00:00+00'), ($4::int, $5, '2023-02-01 00:00:00+00'))
                         AS events(task_id, owner_id, happened_at)`,
        [reopenedId, closedId, selfId, privateId, peer.id, observer.id]);
        const beforeRead = await request('GET', allowedInbox, undefined, observer.token);
        assert.equal(beforeRead.status, 200);
        assert.equal(beforeRead.data.unread, 3);
        assert.deepEqual(beforeRead.data.alerts.filter(alert => !alert.read)
            .map(alert => Number(alert.eventKey.split(':')[0])).sort((a, b) => a - b), [reopenedId, reopenedId, closedId]);
        const historicalAlert = beforeRead.data.alerts.find(alert => alert.eventKey.startsWith(`${reopenedId}:`));
        assert.ok(historicalAlert);
        assert.equal((await request('POST', `${allowedInbox}/read`, { eventKey: historicalAlert.eventKey }, observer.token)).status, 200);
        const afterRead = await request('GET', allowedInbox, undefined, observer.token);
        assert.equal(afterRead.data.unread, 2);
        assert.deepEqual(afterRead.data.alerts.filter(alert => alert.id === historicalAlert.id), [{ ...historicalAlert, read: true }]);

        // Keep the existing reschedule fixture open for the rest of the scenario.
        await pool.query("UPDATE tasks SET status = 'todo', completed_at = NULL WHERE id = $1", [own.id]);

        const reschedulePath = `/api/tasks/${own.id}/reschedule`;
        const moveBody = { deadline: `${today}T18:00:00`, sourceSurface: 'profile_my_cabinet_overdue_to_today_button' };
        const move = await request('POST', reschedulePath, moveBody, token);
        assert.equal(move.status, 200, JSON.stringify(move.data));
        assert.equal(move.data.task.deadline, `${today}T18:00:00.000Z`);
        const undoPath = `${reschedulePath}/undo`;
        const undoBody = { eventId: move.data.historyEvent.id };
        assert.equal((await request('POST', undoPath, undoBody, token)).status, 200);
        assert.equal((await request('POST', undoPath, undoBody, token)).status, 200);
        const { rows: [restored] } = await pool.query('SELECT date, deadline, postponement_count, priority FROM tasks WHERE id = $1', [own.id]);
        assert.equal(restored.date, own.date);
        assert.equal(restored.deadline, null);
        assert.equal(restored.postponement_count, 0);
        const secondMove = await request('POST', reschedulePath, moveBody, token);
        assert.equal(secondMove.status, 200);
        await pool.query('UPDATE tasks SET version = version + 1 WHERE id = $1', [own.id]);
        assert.equal((await request('POST', undoPath, { eventId: secondMove.data.historyEvent.id }, token)).status, 409);

        await pool.query(`
            INSERT INTO tasks (title, status, task_mode, visibility, owner_user_id, business_context, completed_at)
            VALUES ('Result work fixture', 'done', 'work', 'team', $1, 'event_genix', '2023-02-08 12:00:00'),
                   ('Result private fixture', 'done', 'private', 'private', $1, 'event_genix', '2023-02-08 12:00:00'),
                   ('Result personal fixture', 'done', 'personal', 'me_only', $1, 'event_genix', '2023-02-08 12:00:00')
        `, [owner]);
        const performance = await loadEmployeeResults(pool, { id: 0 }, owner, { activeContext: 'event_genix' },
            employeeMonthRange('2023-02'), { now: new Date('2023-03-01T08:00:00Z') });
        assert.equal(performance.current.tasks.completed, 1);
        assert.equal(performance.taskKpi.assigned, 1);
        assert.equal(performance.taskKpi.done, 1);
        assert.equal(performance.taskKpi.rate, 100);
        assert.deepEqual(performance.taskKpi.details.map(row => [row.title, row.date]), [
            ['Result work fixture', '2023-02-08']
        ]);

        const daily = await pool.query(`
            INSERT INTO tasks (title, date, status, task_mode, visibility, owner_user_id, business_context, completed_at)
            VALUES ('Daily work', '2023-02-27', 'done', 'work', 'team', $1, 'event_genix', '2023-03-01 22:05:00'),
                   ('Daily personal', NULL, 'done', 'personal', 'me_only', $1, 'event_genix', '2023-03-01 21:45:00'),
                   ('Daily private', NULL, 'done', 'private', 'private', $1, 'event_genix', '2023-03-02 10:00:00'),
                   ('Daily done by someone else', NULL, 'done', 'work', 'team', $1, 'event_genix', '2023-03-02 10:00:00'),
                   ('Daily foreign business', NULL, 'done', 'work', 'team', $1, 'dar', '2023-03-02 10:00:00'),
                   ('Daily peer private', NULL, 'done', 'private', 'private', $2, 'event_genix', '2023-03-02 10:00:00'),
                   ('Daily overdue and open', '2023-02-27', 'todo', 'work', 'team', $1, 'event_genix', NULL)
            RETURNING id, title
        `, [owner, peer.id]);
        const idFor = name => daily.rows.find(row => row.title === name).id;
        await pool.query("UPDATE tasks SET category = 'personal', created_at = '2023-02-27 10:00:00' WHERE id = $1", [idFor('Daily work')]);
        await pool.query(`INSERT INTO tasks
            (title, category, status, task_mode, visibility, owner_user_id, business_context, completed_at)
            VALUES ('Legacy personal mode fixture', 'personal', 'done', NULL, 'team', $1, 'event_genix', '2023-03-02 10:00:00'),
                   ('Restricted work fixture', 'admin', 'done', 'work', 'me_only', $1, 'event_genix', '2023-03-01 10:00:00')`, [owner]);
        await pool.query(`INSERT INTO task_action_history (task_id, action_type, actor_user_id, created_at)
            VALUES ($1, 'task_completed', $2, '2023-03-01T22:05:00Z'),
                   ($1, 'task_completed', $2, '2023-03-01T22:05:00Z'),
                   ($3, 'task_completed', $4, '2023-03-02T10:00:00Z')`,
        [idFor('Daily work'), owner, idFor('Daily done by someone else'), peer.id]);
        const marchResults = await loadEmployeeResults(pool, { id: 0 }, owner, { activeContext: 'event_genix' },
            employeeMonthRange('2023-03'), { now: new Date('2023-03-02T12:00:00Z') });
        const updatedFebruary = await loadEmployeeResults(pool, { id: 0 }, owner, { activeContext: 'event_genix' },
            employeeMonthRange('2023-02'), { now: new Date('2023-03-03T08:00:00Z') });
        assert.equal(updatedFebruary.taskKpi.done, 1);
        assert.ok(!updatedFebruary.taskKpi.details.some(row => row.id === idFor('Daily work')));
        assert.equal(marchResults.taskKpi.done, 2);
        const dailyResults = marchResults.dailyTasks;
        assert.deepEqual(marchResults.taskKpi.details.map(row => [row.id, row.date, row.completedByYou]), [
            [idFor('Daily done by someone else'), '2023-03-02', false],
            [idFor('Daily work'), '2023-03-02', true]
        ]);
        assert.equal(dailyResults.days.length, 7);
        assert.deepEqual(dailyResults.days.slice(-3), [
            { date: '2023-02-28', work: 0, personal: 0 },
            { date: '2023-03-01', work: 1, personal: 1 },
            { date: '2023-03-02', work: 1, personal: 2 }
        ]);
        assert.equal(dailyResults.overdue, 1);

        const date = expected.future[0].date;
        const focused = await request('GET', `/api/tasks/my-cabinet?bucket=focusDate&focusDate=${date}&limit=12`, undefined, token);
        assert.equal(focused.status, 200);
        assert.ok(focused.data.meta.bucketPage.total >= 205);
        assert.equal(focused.data.tasks.length, 12);
        const [futureTask, taskWithActiveTimer] = expected.future;
        const unavailable = [
            ['POST', '/api/achievements/check'],
            ['POST', '/api/wallet/daily-login'],
            ['POST', '/api/quests/check-titles'],
            ['GET', '/api/inventory'],
            ['GET', '/api/gamification/leaderboard'],
            ['GET', '/api/my-day/habits'],
            ['GET', '/api/my-day/contribution'],
            ['POST', `/api/my-day/tasks/${futureTask.id}/classification/auto`],
            ['POST', '/api/my-day/timer/start']
        ];
        for (const [method, url] of unavailable) {
            const result = await request(method, url, method === 'POST' ? { taskId: futureTask.id } : undefined, token);
            assert.equal(result.status, 410, url);
            assert.equal(result.data.code, 'MODULE_UNAVAILABLE', url);
        }
        const empty = await request('GET', '/api/my-day/timer', undefined, token);
        assert.equal(empty.status, 200);
        assert.equal(empty.data.timer, null);
        await pool.query(`INSERT INTO my_day_time_entries (user_id, task_id, started_at, source)
            VALUES ($1, $2, NOW() - INTERVAL '5 minutes', 'timer')`, [owner, taskWithActiveTimer.id]);
        const active = await request('GET', '/api/my-day/timer', undefined, token);
        assert.equal(active.status, 200);
        assert.equal(active.data.timer.taskId, taskWithActiveTimer.id);
        const stop = await request('POST', '/api/my-day/timer/stop', {}, token);
        assert.equal(stop.status, 410);
        assert.equal(stop.data.code, 'MODULE_UNAVAILABLE');
        const stillActive = await request('GET', '/api/my-day/timer', undefined, token);
        assert.equal(stillActive.status, 200);
        assert.equal(stillActive.data.timer.id, active.data.timer.id);
        await pool.query(`INSERT INTO my_day_time_entries (user_id, task_id, started_at, ended_at, source)
            VALUES ($1, $2, '2026-01-15T10:00:00+02', '2026-01-15T10:30:00+02', 'timer')`, [owner, futureTask.id]);
        const { listTimeEntries, loadTaskTimeTotals } = require('../../services/myDayTimeTracking');
        const history = await listTimeEntries(pool, owner, { from: '2026-01-15', to: '2026-01-15' });
        const entry = history.find(row => row.taskId === futureTask.id && row.source === 'timer');
        assert.ok(entry?.endedAt);
        assert.equal(entry.durationSeconds, 1800);
        const totals = await loadTaskTimeTotals(pool, owner, [futureTask.id]);
        assert.equal(totals.get(futureTask.id), entry.durationSeconds);
        const { buildMyDayContribution } = require('../../services/myDayContribution');
        const report = await buildMyDayContribution({
            pool, user: profile.data.user, businessScope: 'event_genix',
            query: { from: '2026-01-15', to: '2026-01-15' }
        });
        assert.equal(report.totals.taskMinutes, 30);
        assert.equal(report.days[0].taskMinutes, 30);
    } finally {
        await pool.end();
    }
});

test('legacy flags cannot require a report; historical rows and references remain intact', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const token = await getToken();
    const created = await request('POST', '/api/tasks', {
        title: 'Legacy report fixture ' + randomBytes(4).toString('hex'), reportRequired: true,
        controlMeta: { reportRequired: true, requires_report: true }
    }, token);
    assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
    const { id } = created.data.task;
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const legacyFlag = async () => (await pool.query('SELECT control_meta FROM tasks WHERE id = $1', [id])).rows[0].control_meta;
    try {
        assert.equal((await legacyFlag()).reportRequired, undefined);
        assert.equal((await legacyFlag()).requires_report, undefined);
        await pool.query(`UPDATE tasks SET task_kind = 'checklist',
            control_meta = control_meta || '{"reportRequired":true}'::jsonb WHERE id = $1`, [id]);
        await pool.query("INSERT INTO task_subtasks (task_id, title, is_done) VALUES ($1, 'Unfinished historical step', false)", [id]);
        const edited = await request('PUT', `/api/tasks/${id}`, {
            title: 'Edited legacy report fixture ' + id, requires_report: true,
            controlMeta: { reportRequired: false, requiresReport: true }
        }, token);
        assert.equal(edited.status, 200, JSON.stringify(edited.data));
        assert.equal((await legacyFlag()).reportRequired, true);
        assert.equal((await legacyFlag()).requiresReport, undefined);
        const { rows: [typeOnly, linkedSystem] } = await pool.query(`
            INSERT INTO tasks (title, status, business_context, task_kind, source_type, source_id)
            VALUES ('Type-only legacy fixture', 'todo', 'event_genix', 'checklist', 'manual', NULL),
                   ('Linked system fixture', 'todo', 'event_genix', 'action', 'automation', 'QA-rule')
            RETURNING id`);
        await pool.query('UPDATE tasks SET duplicate_of_task_id = $1 WHERE id = $2', [id, linkedSystem.id]);
        const completed = await request('POST', `/api/tasks/${id}/complete`, { controlMeta: { reportRequired: true } }, token);
        assert.equal(completed.status, 200, JSON.stringify(completed.data));
        assert.equal(completed.data.task.status, 'done');
        const compatibility = await request('GET', `/api/tasks/${id}/subtasks`, undefined, token);
        assert.equal(compatibility.status, 410);
        assert.equal((await pool.query('SELECT is_done FROM task_subtasks WHERE task_id = $1', [id])).rows[0].is_done, false);
        const report = await inventory(pool);
        const record = taskId => report.tasks.find(task => task.id === Number(taskId));
        assert.equal(report.readOnly, true);
        assert.deepEqual(record(id).cohorts, ['hasSubtasks']);
        assert.ok(record(id).references.some(ref => ref.table === 'task_subtasks' && ref.action === 'cascade'));
        assert.ok(record(id).references.some(ref => ref.table === 'tasks' && ref.column === 'duplicate_of_task_id' && ref.action === 'set_null'));
        assert.equal(record(typeOnly.id).disposition, 'review-type-only');
        assert.deepEqual(record(linkedSystem.id).cohorts, ['linkedSystem']);
        assert.equal(record(linkedSystem.id).disposition, 'protect');
        const directory = path.join(__dirname, '../../output/qa');
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'legacy-task-inventory-isolated.json'), JSON.stringify(report, null, 2) + '\n');
    } finally {
        await pool.end();
    }
});

test('automatic archive eligibility preserves historical checklist work', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    try {
        const marker = buildMachineTaskControlMetaPatch('booking', {
            lifecycleAutoArchivePolicy: MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING
        });
        const { rows: [unprotected, historical] } = await pool.query(`
            INSERT INTO tasks (title, date, type, status, created_by, source_type, source_id, control_meta)
            VALUES ('Machine cleanup fixture', '2024-01-01', 'auto', 'todo', 'rule_engine', 'booking', 'qa-booking', $1),
                   ('Machine history fixture', '2024-01-01', 'auto', 'todo', 'rule_engine', 'booking', 'qa-booking', $1)
            RETURNING id
        `, [marker]);
        await pool.query("INSERT INTO task_subtasks (task_id, title, is_done) VALUES ($1, 'Historical work', false)", [historical.id]);
        const { rows } = await pool.query(`
            SELECT t.id, ${cancelledBookingAutoArchivePredicateSql('t', 'b', '$1')} AS eligible
            FROM tasks t CROSS JOIN (SELECT 'qa-booking' AS id, 'cancelled' AS status) b
            WHERE t.id = ANY($2::int[]) ORDER BY t.id
        `, ['2024-01-15', [unprotected.id, historical.id]]);
        assert.deepEqual(rows, [{ id: unprotected.id, eligible: true }, { id: historical.id, eligible: false }]);
    } finally {
        await pool.end();
    }
});


test('period tasks reach My Day, turn overdue only after the last day, and bad dates or periods get a 400', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const {
        PARK_SCHEDULE_DEADLINE_SOURCE, taskAutomaticOriginSql, taskWorkloadOverdueSql
    } = require('../../services/taskAutomationPolicy');
    const token = await getToken();
    const profile = await request('GET', '/api/auth/profile', undefined, token);
    assert.equal(profile.status, 200, JSON.stringify(profile.data));
    const owner = profile.data.user.id;
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const day = (base, offset) => new Date(Date.parse(base + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
    const fixtureIds = [];
    try {
        const today = (await request('GET', '/api/tasks/my-cabinet', undefined, token)).data.meta.calendar.today;
        const insert = async (values) => {
            const { rows: [row] } = await pool.query(
                `INSERT INTO tasks (title, date, active_until, deadline, status, visibility, task_mode, owner_user_id,
                    created_by, created_by_user_id, source_type, source_module, source_id, business_context, control_meta)
                 VALUES ($1, $2, $3::date, $4::timestamp, 'todo', 'team', 'work', $5, $6, $7, $8, $9, $10, 'event_genix', $11::jsonb)
                 RETURNING id`,
                [values.title, values.date, values.activeUntil || null, values.deadline || null, owner,
                    values.createdBy || profile.data.user.username, values.createdByUserId === undefined ? owner : values.createdByUserId,
                    values.sourceType || 'manual', values.sourceModule || null, values.sourceId || null,
                    JSON.stringify(values.controlMeta || {})]
            );
            fixtureIds.push(row.id);
            return row.id;
        };

        // KT-02: the automatic "set the schedule" task with a period is in the owner's My Day today.
        const scheduleId = await insert({
            title: 'Period schedule fixture', date: day(today, -1), activeUntil: day(today, 3),
            deadline: day(today, 3) + 'T20:59:59', createdBy: 'system', createdByUserId: null,
            sourceType: 'recurring', sourceModule: PARK_SCHEDULE_DEADLINE_SOURCE, sourceId: 'period-fixture:animator',
            controlMeta: { ...buildMachineTaskControlMetaPatch(PARK_SCHEDULE_DEADLINE_SOURCE), parkScheduleProfession: 'animator' }
        });
        const { rows: [origin] } = await pool.query(
            `SELECT ${taskAutomaticOriginSql('t')} AS automatic FROM tasks t WHERE t.id = $1`, [scheduleId]);
        assert.equal(origin.automatic, true, 'the fixture must look like the scheduler-created task');
        // Earlier tests seed hundreds of tasks, so read every page of a My Day bucket.
        const bucketIds = async bucket => {
            const ids = new Set();
            let offset = 0;
            for (;;) {
                const page = await request('GET',
                    `/api/tasks/my-cabinet?bucket=${bucket}&planningView=my-day&offset=${offset}&limit=70`, undefined, token);
                assert.equal(page.status, 200, JSON.stringify(page.data));
                for (const task of page.data.tasks) ids.add(task.id);
                const next = page.data.meta.bucketPage.nextCursor;
                if (!next) return ids;
                offset = next.offset;
            }
        };
        const myDay = await request('GET', '/api/tasks/my-cabinet?planningView=my-day', undefined, token);
        assert.equal(myDay.status, 200, JSON.stringify(myDay.data));
        assert.ok((await bucketIds('today')).has(scheduleId), 'schedule task is in Today');
        assert.ok(!(await bucketIds('overdue')).has(scheduleId));

        // KT-03: the daily overdue check counts a period as overdue only after its last day.
        const ongoingId = await insert({ title: 'Ongoing period fixture', date: day(today, -2), activeUntil: day(today, 1) });
        const endedId = await insert({ title: 'Ended period fixture', date: day(today, -5), activeUntil: day(today, -1) });
        // KT-09: a stored impossible day must not break shared task queries.
        const impossibleId = await insert({ title: 'Impossible date fixture', date: '2026-02-31' });
        const { rows: overdue } = await pool.query(
            `SELECT t.id FROM tasks t WHERE t.id = ANY($2::int[]) AND ${taskWorkloadOverdueSql('t', '$1::date')} ORDER BY t.id`,
            [today, [scheduleId, ongoingId, endedId, impossibleId]]);
        assert.deepEqual(overdue.map(row => row.id), [endedId]);
        // The impossible day stays stored: My Day must still answer.
        const withBadDate =await request('GET', '/api/tasks/my-cabinet?planningView=my-day', undefined, token);
        assert.equal(withBadDate.status, 200, JSON.stringify(withBadDate.data));
        assert.ok((await bucketIds('overdue')).has(endedId));
        assert.ok((await bucketIds('today')).has(ongoingId));

        // KT-09: impossible calendar days are rejected on create and update.
        const badCreate = await request('POST', '/api/tasks', { title: 'Bad date fixture', date: '2026-02-31' }, token);
        assert.equal(badCreate.status, 400, JSON.stringify(badCreate.data));
        assert.equal(badCreate.data.code, 'INVALID_TASK_DATE');
        const badUpdate = await request('PUT', `/api/tasks/${ongoingId}`, { date: '2026-02-30' }, token);
        assert.equal(badUpdate.status, 400, JSON.stringify(badUpdate.data));
        assert.equal(badUpdate.data.code, 'INVALID_TASK_DATE');

        // KT-07: a period that ends before it starts is a clear 400, not a 500.
        const badPeriod = await request('POST', '/api/tasks', {
            title: 'Bad period fixture', date: today, activeUntil: day(today, -1)
        }, token);
        assert.equal(badPeriod.status, 400, JSON.stringify(badPeriod.data));
        assert.equal(badPeriod.data.code, 'INVALID_TASK_PERIOD');

        // KT-08: a task with its own deadline cannot get a period on update.
        const deadlineId = await insert({ title: 'Deadline fixture', date: today, deadline: today + 'T12:00:00' });
        const periodOnDeadline = await request('PUT', `/api/tasks/${deadlineId}`, { activeUntil: day(today, 2) }, token);
        assert.equal(periodOnDeadline.status, 400, JSON.stringify(periodOnDeadline.data));
        assert.equal(periodOnDeadline.data.code, 'INVALID_TASK_PERIOD');

        // KT-12: moving a period moves both ends; "to today" inside the period changes nothing.
        const inside = await request('POST', `/api/tasks/${ongoingId}/reschedule`, { dateOnly: today }, token);
        assert.equal(inside.status, 200, JSON.stringify(inside.data));
        let { rows: [stored] } = await pool.query('SELECT date, active_until::text AS active_until FROM tasks WHERE id = $1', [ongoingId]);
        assert.deepEqual(stored, { date: day(today, -2), active_until: day(today, 1) });
        const moved = await request('POST', `/api/tasks/${ongoingId}/reschedule`, { dateOnly: day(today, 3) }, token);
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        ({ rows: [stored] } = await pool.query('SELECT date, active_until::text AS active_until FROM tasks WHERE id = $1', [ongoingId]));
        assert.deepEqual(stored, { date: day(today, 3), active_until: day(today, 6) });

        // KT-11: moving only the last day keeps the reminder and snooze; moving the first day clears them.
        const remindedId = await insert({ title: 'Reminder period fixture', date: day(today, 1), activeUntil: day(today, 4) });
        await pool.query(`UPDATE tasks SET remind_at = NOW() + INTERVAL '2 days', snoozed_until = NOW() + INTERVAL '1 day'
            WHERE id = $1`, [remindedId]);
        const endOnly = await request('PUT', `/api/tasks/${remindedId}`, { activeUntil: day(today, 6) }, token);
        assert.equal(endOnly.status, 200, JSON.stringify(endOnly.data));
        ({ rows: [stored] } = await pool.query(`SELECT active_until::text AS active_until,
            remind_at IS NOT NULL AS has_reminder, snoozed_until IS NOT NULL AS has_snooze FROM tasks WHERE id = $1`, [remindedId]));
        assert.deepEqual(stored, { active_until: day(today, 6), has_reminder: true, has_snooze: true });
        const startMoved = await request('PUT', `/api/tasks/${remindedId}`, { date: day(today, 2), activeUntil: day(today, 6) }, token);
        assert.equal(startMoved.status, 200, JSON.stringify(startMoved.data));
        ({ rows: [stored] } = await pool.query(`SELECT active_until::text AS active_until,
            remind_at IS NOT NULL AS has_reminder, snoozed_until IS NOT NULL AS has_snooze FROM tasks WHERE id = $1`, [remindedId]));
        assert.deepEqual(stored, { active_until: day(today, 6), has_reminder: false, has_snooze: false });
    } finally {
        if (fixtureIds.length) {
            await pool.query('DELETE FROM task_action_history WHERE task_id = ANY($1::int[])', [fixtureIds]).catch(() => {});
            // Retire the fixtures so later tests (Park schedule control lists) never see them.
            await pool.query(`UPDATE tasks SET status = 'cancelled', date = NULL, source_module = NULL, archived_at = NOW()
                WHERE id = ANY($1::int[])`, [fixtureIds]);
        }
        await pool.end();
    }
});

test('Park schedule oversight lists both task origins only for holders of hr.schedule.supervise', {
    skip: process.env.RUN_MY_DAY_PARK_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const { businessModulesForContext } = require('../../services/businessContext');
    const operator = await getToken();
    assert.ok(!process.env.TELEGRAM_BOT_TOKEN);
    const epoch = require('../../services/telegramWork').telegramQueueEpoch();
    assert.match(epoch, /^[0-9a-f-]{36}$/);
    const pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: false,
        options: '-c eventgenix.queue_epoch=' + epoch
    });
    let granted = false;
    const context = 'businessContext=event_genix';
    const createUser = async label => {
        const username = 'schedule_control_' + label;
        const password = 'Local-' + randomBytes(12).toString('hex') + '-Aa9';
        const created = await request('POST', '/api/users', {
            username, password, name: username, role: 'animator',
            businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix'
        }, operator);
        assert.equal(created.status, 200);
        return { id: created.data.user.id, username, password };
    };
    try {
        const director = await createUser('director');
        const artDirector = await createUser('art_director');
        const executor = await createUser('executor');
        const colleague = await createUser('colleague');
        const { rows: [organization] } = await pool.query(
            "INSERT INTO organizations (slug,name) VALUES ('park-schedule-oversight','Schedule oversight QA') RETURNING id");
        const { rows: [park] } = await pool.query(
            "INSERT INTO businesses (organization_id,context_key,label,short_label,access_mode,modules) "
            + "VALUES ($1,'event_genix','Park','Park','membership',$2::jsonb) "
            + "ON CONFLICT (context_key) DO UPDATE SET access_mode='membership', modules=EXCLUDED.modules RETURNING id, organization_id",
            [organization.id, JSON.stringify(businessModulesForContext('event_genix'))]);
        for (const actor of [director, artDirector, executor, colleague]) {
            await pool.query('INSERT INTO organization_memberships (organization_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
                [park.organization_id, actor.id]);
            await pool.query("INSERT INTO business_memberships (business_id,organization_id,user_id,role) VALUES ($1,$2,$3,'animator') ON CONFLICT DO NOTHING",
                [park.id, park.organization_id, actor.id]);
            const login = await request('POST', '/api/auth/login', { username: actor.username, password: actor.password });
            assert.equal(login.status, 200);
            actor.token = login.data.accessToken || login.data.token;
        }
        await pool.query("INSERT INTO staff (id,name,department,position,role_type) VALUES "
            + "(770,'Федорова Наталія','admin','Director','director'),(751,'Шарлай Сергій','admin','Art director','art_director')");
        await pool.query("INSERT INTO employee_profiles (staff_id,user_id,full_name,role) VALUES "
            + "(770,$1,'Федорова Наталія','director'),(751,$2,'Шарлай Сергій','art_director')", [director.id, artDirector.id]);
        // AC-18: supervision is the registry action granted per Park membership.
        await pool.query(`UPDATE business_memberships SET action_allowlist = array_append(action_allowlist, 'hr.schedule.supervise')
            WHERE business_id = $1 AND user_id = ANY($2::int[])`, [park.id, [director.id, artDirector.id]]);
        const { rows } = await pool.query(
            "INSERT INTO tasks (title,owner_user_id,created_by_user_id,created_by,source_module,source_type,source_id,business_context,visibility,task_mode,status,deadline,date) "
            + "VALUES "
            + "('Manual schedule oversight',$1,$2,$3,'park_schedule_manual','manual','2027-01-01:1','event_genix','team','work','todo','2026-12-27T21:59:59Z','2026-12-27'),"
            + "('Recurring schedule oversight',$4,NULL,'system','park_schedule_deadline','recurring','2027-01-01:2','event_genix','team','work','todo','2026-12-27T21:59:59Z','2026-12-27'),"
            + "('Completed schedule oversight',$1,NULL,'system','park_schedule_deadline','recurring','2027-01-01:3','event_genix','team','work','done','2026-12-27T21:59:59Z','2026-12-27'),"
            + "('Private schedule omitted',$1,$2,$3,'park_schedule_manual','manual','2027-01-01:4','event_genix','private','work','todo','2026-12-27T21:59:59Z','2026-12-27'),"
            + "('Other work omitted',$1,$2,$3,'ordinary','manual','2027-01-01:5','event_genix','team','work','todo','2026-12-27T21:59:59Z','2026-12-27') RETURNING id",
            [executor.id, executor.id, executor.username, artDirector.id]);
        const [manualId, recurringId, completedId, privateId, ordinaryId] = rows.map(row => row.id);
        const bucket = (actor, name) => request('GET', '/api/tasks/my-cabinet?bucket=' + name + '&' + context, undefined, actor.token);
        const detail = (actor, id) => request('GET', '/api/tasks/' + id + '?' + context, undefined, actor.token);
        await pool.query('INSERT INTO task_co_assignees (task_id,user_id) VALUES ($1,$2)', [manualId, colleague.id]);
        await pool.query("UPDATE tasks SET date=(NOW() AT TIME ZONE 'Europe/Kyiv')::date::text, deadline=NOW() AT TIME ZONE 'UTC' WHERE id=$1", [manualId]);
        for (const actor of [executor, colleague]) {
            const today = await bucket(actor, 'today');
            assert.equal(today.status, 200);
            assert.equal(today.data.tasks.filter(task => task.id === manualId).length, 1);
            assert.equal((await detail(actor, manualId)).status, 200);
        }
        for (const actor of [director, artDirector]) {
            const active = await bucket(actor, 'control');
            assert.equal(active.status, 200, JSON.stringify(active.data));
            assert.deepEqual(new Set(active.data.tasks.map(task => task.id)), new Set([manualId, recurringId]));
            const completed = await bucket(actor, 'controlCompleted');
            assert.equal(completed.status, 200);
            assert.deepEqual(completed.data.tasks.map(task => task.id), [completedId]);
            const projection = await request('GET', '/api/tasks/my-cabinet?planningView=my-day&' + context, undefined, actor.token);
            assert.equal(projection.status, 200);
            assert.equal(projection.data.stats.controlCount, 2);
            assert.equal((await detail(actor, manualId)).status, 200);
            assert.equal((await detail(actor, privateId)).status, 404);
            assert.equal((await detail(actor, ordinaryId)).status, 404);
        }
        const denied = await request('POST', '/api/tasks/' + manualId + '/complete?' + context, {}, director.token);
        assert.ok([403, 404].includes(denied.status), JSON.stringify(denied.data));
        const other = await bucket(executor, 'control');
        assert.ok(!other.data.tasks.some(task => [manualId, recurringId].includes(task.id)));
        assert.equal((await detail(executor, recurringId)).status, 404);

        const names = ['Федорова Наталія', 'Шарлай Сергій'];
        assert.deepEqual((await detail(executor, manualId)).data.scheduleSupervisors, names);
        assert.deepEqual((await detail(director, recurringId)).data.scheduleSupervisors, names);
        assert.deepEqual((await detail(artDirector, completedId)).data.scheduleSupervisors, names);
        assert.equal((await detail(executor, ordinaryId)).data.scheduleSupervisors, undefined);

        await pool.query(`INSERT INTO telegram_crm_settings (singleton, mode, bot_username) VALUES (TRUE, 'read', 'park_schedule_qa_bot')
            ON CONFLICT (singleton) DO UPDATE SET mode=EXCLUDED.mode`);
        const telegramIds = ['71918427001', '71918427002'];
        await pool.query(`INSERT INTO telegram_crm_bindings (user_id,pilot_enabled,telegram_user_id,verified_at)
            VALUES ($1,TRUE,$2,NOW()),($3,TRUE,$4,NOW())`,
        [director.id, telegramIds[0], artDirector.id, telegramIds[1]]);
        await pool.query(`INSERT INTO telegram_queue_grants (company, generation, decision_ref, drained_at)
            VALUES ('event_genix', $1, 'synthetic oversight delivery', clock_timestamp())`, [epoch]);
        granted = true;
        // One controller also authored the manual task. That still queues only one delivery.
        await pool.query('UPDATE tasks SET created_by_user_id=$1 WHERE id=$2', [director.id, manualId]);
        await pool.query(`UPDATE tasks SET status='done', completed_at=NOW() AT TIME ZONE 'UTC'
            WHERE id=ANY($1::int[])`, [[manualId, recurringId, privateId, ordinaryId]]);
        await pool.query("UPDATE tasks SET status='done' WHERE id=$1", [manualId]);
        const { rows: queued } = await pool.query(`SELECT task_id, owner_user_id, queue_company, queue_epoch FROM telegram_crm_delivery_outbox
            WHERE event_kind='completion' AND task_id=ANY($1::int[])`,
        [[manualId, recurringId, completedId, privateId, ordinaryId]]);
        const deliveryKeys = [manualId, recurringId].flatMap(id => telegramIds.map(telegramId => id + ':' + telegramId));
        assert.equal(queued.length, deliveryKeys.length);
        for (const row of queued) {
            assert.equal(row.queue_company, 'event_genix');
            assert.equal(row.queue_epoch, epoch);
        }
        const receivedKeys = [];
        const { createTelegramCrmNotifications } = require('../../services/telegramCrmNotifications');
        const delivery = createTelegramCrmNotifications({
            pool,
            identity: { resolve: async telegramId => ({
                user: { id: telegramId === telegramIds[0] ? director.id : artDirector.id, role: 'animator' }
            }) },
            actorContext: async actor => ({ actor })
        });
        assert.deepEqual(await delivery.claim(randomUUID(), true), { event: null });
        assert.deepEqual(await delivery.claim(randomUUID(), true, false, randomUUID()), { event: null });
        for (const _ of deliveryKeys) {
            const lease = randomUUID();
            const { event } = await delivery.claim(lease, true, false, epoch);
            assert.equal(event?.kind, 'completion');
            receivedKeys.push(event.taskId + ':' + event.telegramId);
            await delivery.finish(event.id, { leaseId: lease, status: 'sent', messageId: receivedKeys.length });
        }
        assert.deepEqual(receivedKeys.sort(), deliveryKeys.sort());

        await pool.query(`UPDATE business_memberships SET action_allowlist = array_remove(action_allowlist, 'hr.schedule.supervise')
            WHERE business_id = $1 AND user_id = $2`, [park.id, director.id]);
        assert.equal((await detail(director, recurringId)).status, 404);
        assert.equal((await bucket(director, 'control')).data.tasks.length, 0);
    } finally {
        try {
            if (granted) {
                await pool.query(`UPDATE telegram_queue_grants SET revoked_at=clock_timestamp()
                    WHERE company='event_genix' AND generation=$1 AND revoked_at IS NULL`, [epoch]);
            }
        } finally {
            await pool.end();
        }
    }
});
