'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('the registered QA booking defaults to 09:00 and cleans up exactly', { skip: !enabled }, t =>
    verifyBookingDayTask(t, '09:00'));

test('the registered QA booking creates one task at 14:00 with a working journal link', { skip: !enabled }, t =>
    verifyBookingDayTask(t, '14:00', { createTime: '14:00' }));

async function verifyBookingDayTask(t, createTime, timing = {}) {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { createTrustedQaRun, cleanupTrustedQaRun } = require('../../services/trustedQaRuns');
    const qa = require('../../services/bookingDayTaskQa');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');
    const { chromium, webkit } = require('playwright');
    const browser = await (process.env.TASK_CENTER_BROWSER === 'webkit' ? webkit : chromium).launch();
    t.after(() => browser.close());
    const context = 'event_genix';
    const hour = createTime.slice(0, 2);
    const date = hour === '09' ? '2099-02-03' : '2099-02-04';
    const tick = Date.parse(date + 'T' + createTime + ':00+02:00');
    const lineId = 'booking_day_trusted_qa_line_' + hour;
    const productId = 'booking-day-trusted-qa-' + hour;
    const productCode = 'QA-B-' + hour;
    const workerUsername = 'qa_booking_day_worker_' + hour;
    const bookingTime = '15:00';
    const runId = 'booking-task-qa-' + randomBytes(8).toString('hex');
    const title = 'Підготувати реквізит · QA';

    async function request(route, { session, method = 'GET', body, headers = {} } = {}) {
        const response = await fetch(base + route, {
            method, headers: { 'Content-Type': 'application/json', 'X-Business-Context': context,
                ...(session ? { Authorization: 'Bearer ' + session.token } : {}), ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        return { status: response.status, body: await response.json() };
    }
    async function login(username, password) {
        const response = await request('/api/auth/login', { method: 'POST', body: { username, password } });
        assert.equal(response.status, 200);
        return { token: response.body.accessToken || response.body.token, user: response.body.user };
    }
    async function openPage(session, viewport) {
        const page = await browser.newPage({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
        await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.addInitScript(({ token, user, context }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', context);
        }, { ...session, context });
        return page;
    }
    async function evidence(page, name) {
        const directory = process.env.TASK_CENTER_EVIDENCE_DIR;
        if (!directory) return;
        await mkdir(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, name + '-' + hour + '.png'), animations: 'disabled' });
    }
    async function transaction(fn) {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await fn(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    const creator = await login(process.env.TEST_USER, process.env.TEST_PASS);
    const workerPassword = 'Qa-' + randomBytes(15).toString('base64url');
    const createdUser = await request('/api/users', { session: creator, method: 'POST', body: {
        username: workerUsername, password: workerPassword, name: 'Тест QA · виконавець',
        role: 'animator', businessContexts: [context], defaultBusinessContext: context
    } });
    assert.equal(createdUser.status, 200);
    const worker = await login(workerUsername, workerPassword);
    const { rows: [customer] } = await db.query(`INSERT INTO customers (name, source, notes, business_context)
        VALUES ('Booking day QA synthetic customer','test','Codex QA only',$1) RETURNING id`, [context]);
    await db.query(`INSERT INTO products(id,business_context,code,timeline_code,label,name,category,duration,price,hosts,is_active)
        VALUES ($1,$2,$3,$3,$3,'Тестовий реквізит','quest',60,0,1,true)`, [productId, context, productCode]);
    await db.query(`INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet)
        VALUES ($1,$2,$3,'QA props line','#008060',false)`, [context, date, lineId]);
    await db.query(`INSERT INTO timeline_resources (business_context,resource_id,type,name,is_active)
        VALUES ($1,$2,'room','QA Props Room',true)`, [context, lineId]);

    const { run, token } = await transaction(async client => {
        const created = await createTrustedQaRun(client, {
            runId, businessContext: context, operatorUserId: creator.user.id, requiredUserId: creator.user.id,
            requiredCustomerId: customer.id, requiredProgramId: productId, requiredProductId: productId,
            requiredRoomResourceId: lineId, requiredLineId: lineId, allowedDate: date, allowedStartTime: bookingTime,
            allowedEndTime: '16:00', allowedEndpoints: ['POST /api/bookings'], maxEntityCount: 3,
            testCustomerMarker: qa.qaMarker(runId)
        });
        await qa.registerBookingDayTaskQaRule(client, created.run, {
            assigneeUserId: worker.user.id, bookingTime, duration: 60, ...timing
        });
        // Only the synthetic registry is extended for the deterministic worker clock.
        await client.query('UPDATE trusted_qa_runs SET expires_at = $2 WHERE id = $1',
            [created.run.id, new Date(tick + 45 * 60_000).toISOString()]);
        return created;
    });

    const payload = { date, time: bookingTime, lineId, room: 'QA Props Room', roomResourceId: lineId,
        programCode: productCode, programName: 'Тестовий реквізит', programId: productId, label: productCode, duration: 60,
        price: 0, category: 'quest', status: 'preliminary', customerId: customer.id };
    const qaHeaders = { 'X-QA-Run-Token': token, 'X-QA-Run-Request-Id': runId + '-booking' };
    const bookingRequest = body => request('/api/bookings', { session: creator, method: 'POST', body, headers: qaHeaders });
    const outsideWindow = await bookingRequest({ ...payload, time: '15:15' });
    assert.equal(outsideWindow.status, 403);
    assert.equal(outsideWindow.body.code, 'QA_RUN_TIME_WINDOW_MISMATCH');
    const booked = await bookingRequest(payload);
    assert.equal(booked.status, 200, JSON.stringify(booked.body));
    const bookingId = booked.body.booking.id;
    const replay = await bookingRequest(payload);
    assert.equal(replay.status, 403);
    assert.equal(replay.body.code, 'QA_RUN_TOKEN_REPLAYED');
    const readTasks = () => db.query('SELECT id, status, owner_user_id FROM tasks WHERE source_id = $1 ORDER BY id', [bookingId])
        .then(result => result.rows);
    const workerAt = now => checkBookingTaskRules({ db, now });
    const journal = () => request('/api/booking-task-rules/history', { session: creator })
        .then(response => {
            assert.equal(response.status, 200);
            return response.body.runs.find(row => row.booking_id === bookingId);
        });
    const planned = await journal();
    assert.equal(planned.rule_id, qa.qaRuleId(runId));
    assert.equal(planned.rule_name, 'Тестове правило о ' + createTime);
    assert.equal(planned.status, 'scheduled');
    assert.equal(Date.parse(planned.planned_at), tick);
    await workerAt(tick - 1);
    assert.deepEqual(await readTasks(), []);
    await Promise.all([workerAt(tick), workerAt(tick)]);
    await workerAt(tick + 60_000);
    const tasks = await readTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].owner_user_id, worker.user.id);
    const recorded = await journal();
    assert.equal(recorded.status, 'created');
    assert.equal(recorded.reason, 'on_time');
    assert.equal(Date.parse(recorded.executed_at), tick);
    assert.equal(Number(recorded.task_id), tasks[0].id);
    const { rows: [effects] } = await db.query(`SELECT
        EXISTS (SELECT 1 FROM outbox_events WHERE aggregate_id = $1) AS booking_outbox,
        EXISTS (SELECT 1 FROM event_queue WHERE payload->>'booking_id' = $1) AS event_queue,
        EXISTS (SELECT 1 FROM finance_transactions WHERE booking_id = $1) AS finance,
        EXISTS (SELECT 1 FROM telegram_crm_delivery_outbox WHERE task_id = $2) AS telegram`, [bookingId, tasks[0].id]);
    assert.deepEqual(effects, { booking_outbox: false, event_queue: false, finance: false, telegram: false });

    const ownerPage = await openPage(creator, { width: 1280, height: 860 });
    await ownerPage.goto(base + '/tasks?rules=1', { waitUntil: 'domcontentloaded' });
    await ownerPage.getByRole('button', { name: 'Журнал виконання' }).click();
    const journalLink = ownerPage.getByRole('link', { name: 'Відкрити задачу №' + tasks[0].id });
    await journalLink.waitFor();
    await evidence(ownerPage, 'trusted-qa-owner-journal');
    await journalLink.click();
    const taskDialog = page => page.locator(`dialog[open][data-my-day-task="${tasks[0].id}"]`);
    await taskDialog(ownerPage).getByRole('heading', { name: title, exact: true }).waitFor();
    const myDay = await request('/api/tasks/my-cabinet?planningView=my-day&bucket=focusDate&focusDate=' + date, { session: worker });
    assert.equal(myDay.status, 200);
    assert.deepEqual(myDay.body.tasks.filter(item => item.title === title).map(item => item.id), [tasks[0].id]);
    const workerPage = await openPage(worker, { width: 375, height: 812 });
    const { taskUrl } = require('../../js/task-links');
    await workerPage.goto(base + taskUrl(tasks[0].id, { date, businessContext: context }), { waitUntil: 'domcontentloaded' });
    await taskDialog(workerPage).getByRole('heading', { name: title, exact: true }).waitFor();
    await evidence(workerPage, 'trusted-qa-assignee-my-day');

    const { rows: registry } = await db.query(
        'SELECT entity_type FROM trusted_qa_run_entities WHERE run_id = $1 ORDER BY entity_type', [run.id]);
    assert.deepEqual(registry.map(row => row.entity_type), ['booking', qa.TASK_ENTITY, qa.RULE_ENTITY]);
    const clean = () => transaction(client => cleanupTrustedQaRun(client, run.id, { forUpdate: true }));
    await db.query("UPDATE tasks SET control_meta = control_meta - 'trustedQaBookingTask' WHERE id = $1", [tasks[0].id]);
    await assert.rejects(clean, { code: 'BOOKING_DAY_TASK_QA_SCOPE_MISMATCH' });
    const { rows: [unchanged] } = await db.query('SELECT status FROM bookings WHERE id = $1', [bookingId]);
    assert.equal(unchanged.status, 'preliminary');
    assert.notEqual((await readTasks())[0].status, 'archived');
    await db.query(`UPDATE tasks SET control_meta = control_meta || $2::jsonb WHERE id = $1`, [tasks[0].id,
        JSON.stringify({ trustedQaBookingTask: { runId, ruleId: qa.qaRuleId(runId) } })]);
    assert.equal((await clean()).state, 'cleaned');
    assert.equal((await clean()).idempotent, true);
    const { rows: [cancelled] } = await db.query('SELECT status FROM bookings WHERE id = $1', [bookingId]);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal((await readTasks())[0].status, 'archived');
    assert.equal(Number((await journal()).task_id), tasks[0].id);
}
