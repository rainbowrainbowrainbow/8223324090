'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('an owner schedules one event-day task and the assignee and history show the same task', { skip: !enabled }, async t => {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const { chromium, webkit } = require('playwright');
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const { processOutbox, publishInTransaction, processEventRules } = require('../../services/eventBus');
    const { processBookingAutomation } = require('../../services/bookingAutomation');
    const { checkBookingTaskRules } = require('../../services/bookingTaskRuleWorker');
    const { taskUrl } = require('../../js/task-links');
    const browser = await (process.env.TASK_CENTER_BROWSER === 'webkit' ? webkit : chromium).launch();
    t.after(() => browser.close());
    const context = 'event_genix';
    const date = '2099-02-03';
    const scheduled = Date.parse(date + 'T09:00:00+02:00');
    const taskTitle = 'Підготувати реквізит';
    const ruleName = 'Реквізит о 09:00';
    const productId = 'qa-event-props';
    const readTasks = bookingId => db.query(
        "SELECT id, owner_user_id, date, deadline AT TIME ZONE 'UTC' AS deadline, control_meta FROM tasks WHERE source_module = 'booking_day_task_rules' AND source_id = $1",
        [bookingId]
    ).then(result => result.rows);
    async function request(url, session, method = 'GET', body, business = context) {
        const response = await fetch(base + url, {
            method, headers: {
                'Content-Type': 'application/json', 'X-Business-Context': business,
                ...(session && { Authorization: 'Bearer ' + session.token })
            },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        return { status: response.status, body: await response.json() };
    }
    async function login(username, password) {
        const response = await request('/api/auth/login', null, 'POST', { username, password });
        assert.equal(response.status, 200);
        return { token: response.body.accessToken || response.body.token, user: response.body.user };
    }
    async function openPage(session, viewport) {
        const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
        await ctx.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await ctx.addInitScript(({ token, user, context }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', context);
        }, { ...session, context });
        return ctx.newPage();
    }
    async function evidence(page, name) {
        const output = process.env.TASK_CENTER_EVIDENCE_DIR;
        if (!output) return;
        await mkdir(output, { recursive: true });
        await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    }
    async function bookingPayload(suffix, bookingDate = date, time = '14:00') {
        const line = 'day_task_' + suffix;
        await db.query(
            "INSERT INTO lines_by_date (business_context,date,line_id,name,color,from_sheet) VALUES ($1,$2,$3,'QA props line','#008060',false)",
            [context, bookingDate, line]
        );
        await db.query(
            "INSERT INTO timeline_resources (business_context,resource_id,type,name,is_active) VALUES ($1,$2,'room','QA Props Room',true)",
            [context, line]
        );
        return {
            date: bookingDate, time, lineId: line, room: 'QA Props Room', roomResourceId: line, programCode: 'QA-R',
            programName: 'QA реквізит', programId: productId, label: 'QA-R', duration: 60,
            price: 0, category: 'quest',
            status: 'confirmed'
        };
    }
    async function createBooking(owner, suffix, bookingDate, time) {
        const response = await request('/api/bookings', owner, 'POST', await bookingPayload(suffix, bookingDate, time));
        assert.equal(response.status, 200, JSON.stringify(response.body));
        return response.body.booking;
    }
    async function runAt(now) {
        await checkBookingTaskRules({ db, now });
    }
    async function publishFixtureBooking(id, bookingDate, business, receivedAt = null, parentId = null) {
        const transaction = await db.connect();
        try {
            await transaction.query('BEGIN');
            await transaction.query(`INSERT INTO timeline_resources(business_context,resource_id,type,name,is_active)
                VALUES ($1,$2,'room','QA Fixture Room',true)`, [business, id]);
            await transaction.query(`INSERT INTO bookings(id,business_context,date,time,line_id,program_id,category,status,room,room_resource_id)
                VALUES ($1,$2,$3,'14:00',$1,$4,'quest','preliminary','QA Fixture Room',$1)`, [id, business, bookingDate, productId]);
            await publishInTransaction(transaction, 'booking.created', {
                business_context: business, booking_id: id, ...(parentId && { banquet_parent_id: parentId })
            }, 'booking', id);
            if (receivedAt) {
                await transaction.query(
                    "UPDATE outbox_events SET occurred_at = $2::timestamptz AT TIME ZONE current_setting('TimeZone') WHERE aggregate_id = $1",
                    [id, receivedAt]
                );
            }
            await transaction.query('COMMIT');
        } catch (error) {
            await transaction.query('ROLLBACK');
            throw error;
        } finally {
            transaction.release();
        }
    }
    const owner = await login(process.env.TEST_USER, process.env.TEST_PASS);
    const staffPassword = 'Qa-' + randomBytes(15).toString('base64url');
    const staff = await request('/api/users', owner, 'POST', {
        username: 'booking_day_task_worker', password: staffPassword, name: 'Марія · тест',
        role: 'animator', businessContexts: [context], defaultBusinessContext: context
    });
    assert.equal(staff.status, 200, JSON.stringify(staff.body));
    const assignee = await login('booking_day_task_worker', staffPassword);
    await db.query(
        `INSERT INTO products(id,business_context,code,timeline_code,label,name,category,duration,price,hosts,is_active)
         VALUES ($1,$2,'QA-R','QA-R','QA-R','Тестовий реквізит','quest',60,0,1,true)`,
        [productId, context]
    );
    const page = await openPage(owner, { width: 1280, height: 860 });
    await page.goto(base + '/tasks');
    await page.locator('#taskCenterQueryControls').waitFor();
    const taskCenterUrl = page.url();
    await page.locator('#taskBookingRulesOpen').click();
    assert.equal(page.url(), taskCenterUrl);
    const dialog = page.locator('#taskBookingRulesDialog');
    await dialog.getByRole('button', { name: 'Створити правило' }).click();
    await dialog.locator('[name=ruleName]').fill(ruleName);
    await dialog.locator('[name=taskTitle]').fill(taskTitle);
    await dialog.locator('[name=products]').selectOption(productId);
    await dialog.locator('[name=categories]').selectOption('quest');
    await dialog.locator('[name=person]').selectOption(String(assignee.user.id));
    assert.equal(await dialog.locator('[name=createTime]').inputValue(), '09:00');
    const previewBooking = await createBooking(owner, 'preview', date, '15:30');
    await dialog.locator('[name=bookingId]').fill(previewBooking.id);
    await dialog.getByRole('button', { name: 'Перевірити на прикладі' }).click();
    await dialog.getByText(/09:00/).first().waitFor();
    assert.equal((await readTasks(previewBooking.id)).length, 0);
    await evidence(page, 'owner-preview');
    await dialog.getByRole('button', { name: 'Зберегти чернетку' }).click();
    const card = dialog.locator('.booking-rule-card').filter({ hasText: ruleName });
    page.once('dialog', prompt => prompt.accept());
    await card.getByRole('button', { name: 'Увімкнути' }).click();
    await card.getByRole('button', { name: 'Призупинити' }).waitFor();
    await page.goto(base + '/tasks?rules=1');
    await card.getByRole('button', { name: 'Редагувати' }).click();
    assert.equal(await dialog.locator('[name=createTime]').inputValue(), '09:00');
    assert.equal(await dialog.locator('[name=person]').inputValue(), String(assignee.user.id));
    await dialog.getByRole('button', { name: 'Зберегти зміни' }).click();
    await card.getByRole('button', { name: 'Призупинити' }).waitFor();

    // A preliminary booking is announced to the rules when it is confirmed.
    const preliminary = await request('/api/bookings', owner, 'POST', { ...await bookingPayload('main'), status: 'preliminary' });
    assert.equal(preliminary.status, 200, JSON.stringify(preliminary.body));
    const booking = preliminary.body.booking;
    await processOutbox();
    assert.equal((await db.query('SELECT 1 FROM booking_day_task_runs WHERE booking_id = $1', [booking.id])).rowCount, 0);
    const confirmation = await request('/api/bookings/' + booking.id + '/confirm', owner, 'POST', { source: 'booking_panel' });
    assert.equal(confirmation.status, 200, JSON.stringify(confirmation.body));
    await processOutbox();
    const journal = (id = booking.id) => request('/api/booking-task-rules/history', owner).then(response => {
        assert.equal(response.status, 200);
        return response.body.runs.find(run => run.booking_id === id);
    });
    const planned = await journal();
    assert.equal(planned?.status, 'scheduled');
    assert.equal(Date.parse(planned.planned_at), scheduled);
    assert.equal((await journal()).deadline_at, new Date(date + 'T14:00:00+02:00').toISOString());
    assert.ok(Date.parse(planned.event_received_at) < scheduled);
    assert.equal(planned.task_id, null);
    await runAt(scheduled - 1_000);
    assert.deepEqual(await readTasks(booking.id), []);
    await dialog.getByRole('button', { name: 'Журнал виконання' }).click();
    await dialog.locator('.booking-rule-card').filter({ hasText: booking.id }).getByText('Заплановано', { exact: true }).waitFor();
    await evidence(page, 'owner-scheduled');

    await Promise.all([runAt(scheduled), runAt(scheduled), processOutbox()]);
    await runAt(scheduled + 60_000);
    const [task, extra] = await readTasks(booking.id);
    assert.ok(task);
    assert.equal(extra, undefined);
    assert.equal(task.owner_user_id, assignee.user.id);
    assert.equal(task.date, date);
    assert.equal(task.control_meta.bookingRule.ruleName, ruleName);
    const recorded = await journal();
    assert.equal(recorded.status, 'created');
    assert.equal(Number(recorded.task_id), task.id);
    assert.equal(Date.parse(recorded.executed_at), scheduled);
    await dialog.getByRole('button', { name: 'До правил' }).click();
    await dialog.getByRole('button', { name: 'Журнал виконання' }).click();
    const taskLink = dialog.getByRole('link', { name: 'Відкрити задачу №' + task.id });
    await taskLink.waitFor();
    await evidence(page, 'owner-created');
    await taskLink.click();
    await page.getByText(taskTitle, { exact: true }).first().waitFor();

    assert.equal((await request('/api/booking-task-rules/history', assignee)).status, 403);
    const detail = await request('/api/tasks/' + task.id, assignee);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.deadline, recorded.deadline_at);
    const myDay = await request('/api/tasks/my-cabinet?planningView=my-day&bucket=focusDate&focusDate=' + date, assignee);
    assert.equal(myDay.status, 200, JSON.stringify(myDay.body));
    assert.deepEqual(myDay.body.tasks.filter(item => item.title === taskTitle).map(item => item.id), [task.id]);
    const workerPage = await openPage(assignee, { width: process.env.TASK_CENTER_BROWSER === 'webkit' ? 320 : 375, height: 812 });
    await workerPage.goto(base + '/tasks?mode=team&queue=team&search=' + encodeURIComponent(taskTitle));
    await workerPage.getByRole('button', { name: taskTitle, exact: true }).scrollIntoViewIfNeeded();
    await evidence(workerPage, 'assignee-task-center');
    await workerPage.goto(base + taskUrl(task.id, { date, businessContext: context }));
    await workerPage.getByText(taskTitle, { exact: true }).first().waitFor();
    await workerPage.getByText('Створено автоматично', { exact: true }).waitFor();
    await workerPage.getByText('Дедлайн', { exact: true }).waitFor();
    await workerPage.getByText(/14:00/).first().waitFor();
    await evidence(workerPage, 'assignee-my-day');
    const source = workerPage.getByRole('link', { name: 'Бронювання', exact: true });
    const summary = workerPage.waitForResponse(response => response.url().includes('/api/bookings/' + booking.id + '/banquet-summary'));
    await source.click();
    assert.equal((await summary).status(), 200);

    const staffId = (await db.query(
        "INSERT INTO staff(name,department,position) VALUES ('Synthetic task capacity','event','Animator') RETURNING id"
    )).rows[0].id;
    await db.query(
        `INSERT INTO employee_profiles(user_id,staff_id,full_name) VALUES ($1,$2,'Synthetic task capacity')
         ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id`,
        [assignee.user.id, staffId]
    );
    await db.query(
        "INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status) VALUES ($1,$2,'12:00','14:00','working')",
        [staffId, date]
    );
    await db.query(
        "UPDATE tasks SET scheduled_start_at = $2, scheduled_end_at = $3, effort_minutes = 180 WHERE id = $1",
        [task.id, date + 'T10:00:00Z', date + 'T13:00:00Z']
    );
    const planningUrl = '/api/tasks/team-control?mode=planning&from=' + date + '&to=' + date + '&ownerUserId=' + assignee.user.id;
    const withHr = await request(planningUrl, owner);
    assert.equal(withHr.status, 200, JSON.stringify(withHr.body));
    const knownDay = withHr.body.owners[0].days[0];
    assert.equal(knownDay.scheduledEffortMinutes, 180);
    assert.equal(knownDay.capacity.minutes, 120);
    assert.equal(knownDay.overloadMinutes, 60);
    await db.query("UPDATE users SET action_denylist = ARRAY['hr.schedule.view'] WHERE id = $1", [assignee.user.id]);
    const withoutHr = await request(planningUrl, assignee);
    assert.equal(withoutHr.status, 200, JSON.stringify(withoutHr.body));
    const unknownDay = withoutHr.body.owners[0].days[0];
    assert.equal(unknownDay.scheduledEffortMinutes, 180);
    assert.equal(unknownDay.capacity.status, 'unavailable');
    assert.equal(unknownDay.overloadMinutes, null);
    const visiblePlanning = '/tasks?mode=planning&queue=next&from=' + date + '&to=' + date + '&owner=' + assignee.user.id;
    await workerPage.goto(base + visiblePlanning);
    await workerPage.getByText('Місткість невідома', { exact: true }).first().waitFor();
    await workerPage.getByText('Навантаження: 180 хв', { exact: true }).waitFor();
    await evidence(workerPage, 'assignee-planning-without-hr');

    const overlap = { name: 'QA legacy overlap', trigger_type: 'booking_create', trigger_condition: { product_ids: [productId] },
        actions: [{ type: 'create_task', title: 'ПІДГОТУВАТИ  РЕКВІЗИТ' }], days_before: 0 };
    assert.equal((await request('/api/automation-rules', owner, 'POST', overlap)).status, 409);
    const inactive = await db.query(
        `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions, is_active)
         VALUES ($1, $2, $3, $4, false) RETURNING id`,
        [overlap.name, overlap.trigger_type, JSON.stringify(overlap.trigger_condition), JSON.stringify(overlap.actions)]
    );
    await page.goto(base + '/tasks?rules=1');
    await dialog.getByText('Інші джерела автоматичних задач', { exact: true }).click();
    await dialog.getByRole('link', { name: 'Налаштування бронювань' }).click();
    const addLegacy = page.locator('#addAutomationRuleBtn');
    await addLegacy.click();
    await page.waitForFunction(() => document.activeElement.id === 'arName');
    await page.keyboard.press('Escape');
    await page.locator('#automationRuleModal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'addAutomationRuleBtn');
    await addLegacy.click();
    await page.locator('#arName').fill('Зміни в чернетці');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Повернутись' }).click();
    assert.equal(await page.locator('#arName').inputValue(), 'Зміни в чернетці');
    await page.locator('#automationRuleModal').getByRole('button', { name: 'Закрити' }).click();
    await page.getByRole('button', { name: 'Закрити без збереження' }).click();
    await page.locator('#automationRuleModal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'addAutomationRuleBtn');
    const oldToggle = page.locator('#automationRulesList .automation-rule[data-id="' + inactive.rows[0].id + '"]');
    const rejection = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/automation-rules/'));
    await oldToggle.locator('label.toggle-switch').click();
    assert.equal((await rejection).status(), 409);
    await page.getByText('Увімкнене правило вже створює цю задачу.', { exact: true }).waitFor();
    assert.equal(await oldToggle.locator('input[type=checkbox]').isChecked(), false);
    assert.equal((await db.query('SELECT is_active FROM automation_rules WHERE id = $1', [inactive.rows[0].id])).rows[0].is_active, false);

    const movedLater = await createBooking(owner, 'later', date, '16:45');
    const movedEarlier = await createBooking(owner, 'earlier', '2099-02-05', '15:00');
    const cancelled = await createBooking(owner, 'cancelled', date, '18:00');
    const failed = await createBooking(owner, 'failure', date, '19:00');
    await processOutbox();
    await db.query("UPDATE bookings SET date = '2099-02-05' WHERE id = $1", [movedLater.id]);
    await db.query("UPDATE bookings SET date = '2099-02-03' WHERE id = $1", [movedEarlier.id]);
    await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [cancelled.id]);
    await db.query(`ALTER TABLE booking_day_task_runs ADD CONSTRAINT fixture_journal_write_failure
        CHECK (status <> 'created' OR booking_time <> '19:00')`);
    try {
        await runAt(scheduled);
        assert.equal((await journal(movedLater.id)).planned_at, '2099-02-05T07:00:00.000Z');
        assert.equal((await journal(movedEarlier.id)).status, 'created');
        assert.equal((await journal(cancelled.id)).reason, 'booking_cancelled');
        assert.equal((await journal(failed.id)).status, 'retrying');
        assert.equal((await readTasks(failed.id)).length, 0);
    } finally {
        await db.query('ALTER TABLE booking_day_task_runs DROP CONSTRAINT fixture_journal_write_failure');
    }
    const restartedWorker = new Pool({ connectionString: target.url.toString() });
    try {
        await checkBookingTaskRules({ db: restartedWorker, now: scheduled + 60_000 });
        assert.equal((await journal(failed.id)).status, 'created');
        assert.equal((await readTasks(failed.id)).length, 1);
    } finally {
        await restartedWorker.end();
    }
    await db.query("UPDATE tasks SET status = 'done' WHERE id = $1", [task.id]);
    await db.query('UPDATE outbox_events SET published_at = NULL WHERE aggregate_id = $1', [booking.id]);
    await processOutbox();
    await runAt(scheduled + 120_000);
    assert.deepEqual((await readTasks(booking.id)).map(row => row.id), [task.id]);

    const fullDate = '2099-02-04';
    const full = await request('/api/bookings/full', owner, 'POST', {
        main: await bookingPayload('full-main', fullDate),
        linked: [await bookingPayload('full-linked', fullDate, '15:30')]
    });
    assert.equal(full.status, 200, JSON.stringify(full.body));
    const fullId = full.body.mainBooking.id;
    const separatelyPublished = 'qa-related-booking';
    await publishFixtureBooking(separatelyPublished, fullDate, context, null, fullId);
    await processOutbox();
    await runAt(Date.parse(fullDate + 'T09:00:00+02:00'));
    assert.equal((await readTasks(fullId)).length, 1);
    assert.equal((await journal(fullId)).status, 'created');
    const { rows: linked } = await db.query('SELECT id FROM bookings WHERE linked_to = $1', [fullId]);
    assert.equal(linked.length, 1);
    assert.deepEqual(await readTasks(linked[0].id), []);
    assert.deepEqual(await readTasks(separatelyPublished), []);

    const ownerLost = await createBooking(owner, 'owner-lost', '2099-02-06');
    await processOutbox();
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [assignee.user.id]);
    try {
        await runAt(Date.parse('2099-02-06T09:00:00+02:00'));
        assert.equal((await journal(ownerLost.id)).reason, 'no_assignable_owner');
        assert.deepEqual(await readTasks(ownerLost.id), []);
    } finally {
        await db.query('UPDATE users SET is_active = true WHERE id = $1', [assignee.user.id]);
    }

    const lateId = 'late-test-booking';
    const afterStartId = 'after-start-test-booking';
    await publishFixtureBooking(lateId, '2099-02-07', context, '2099-02-07T09:50:00+02:00');
    await publishFixtureBooking(afterStartId, '2099-02-07', context, '2099-02-07T14:10:00+02:00');
    const pendingPause = await createBooking(owner, 'pause', '2099-02-08');
    await processOutbox();
    await runAt(Date.parse('2099-02-07T10:00:00+02:00'));
    assert.equal((await journal(lateId)).reason, 'late');
    assert.equal((await journal(lateId)).event_received_at, '2099-02-07T07:50:00.000Z');
    assert.equal((await readTasks(lateId)).length, 1);
    assert.equal((await journal(afterStartId)).reason, 'event_started');
    assert.deepEqual(await readTasks(afterStartId), []);
    const terminalId = 'terminal-fixture-booking';
    await publishFixtureBooking(terminalId, '2099-02-07', context);
    await processOutbox();
    await db.query(`ALTER TABLE booking_day_task_runs ADD CONSTRAINT fixture_terminal_run_failure
        CHECK (status <> 'created' OR booking_id <> 'terminal-fixture-booking')`);
    try {
        for (const moment of ['10:01', '10:02', '10:04']) await runAt(Date.parse('2099-02-07T' + moment + ':00+02:00'));
        const failedRun = await journal(terminalId);
        assert.equal(failedRun.status, 'failed');
        assert.equal(failedRun.attempts, 3);
        assert.equal(failedRun.reason, 'task_write_failed');
        assert.deepEqual(await readTasks(terminalId), []);
    } finally {
        await db.query('ALTER TABLE booking_day_task_runs DROP CONSTRAINT fixture_terminal_run_failure');
    }
    const catalog = await request('/api/booking-task-rules', owner);
    const enabledRule = catalog.body.rules.find(rule => rule.name === ruleName);
    const paused = await request('/api/booking-task-rules', owner, 'PUT', {
        id: enabledRule.id, expectedRevision: catalog.body.revision, rule: { ...enabledRule, state: 'paused' }
    });
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    const disabled = await createBooking(owner, 'disabled', '2099-02-09');
    await processOutbox();
    await runAt(Date.parse('2099-02-09T09:00:00+02:00'));
    assert.equal((await journal(pendingPause.id)).reason, 'rule_paused');
    assert.deepEqual(await readTasks(pendingPause.id), []);
    assert.deepEqual(await readTasks(disabled.id), []);
    assert.equal(await journal(disabled.id), undefined);
    await page.goto(base + '/tasks?rules=1');
    await dialog.getByRole('button', { name: 'Журнал виконання' }).click();
    await dialog.locator('.booking-rule-card').filter({ hasText: terminalId }).getByText('Помилка', { exact: true }).waitFor();
    await dialog.locator('.booking-rule-card').filter({ hasText: pendingPause.id }).getByText('Пропущено', { exact: true }).waitFor();
    await evidence(page, 'owner-history-with-outcomes');
    const legacyPath = '/api/automation-rules/' + inactive.rows[0].id;
    assert.equal((await request(legacyPath, owner, 'PUT', { ...overlap, is_active: true })).status, 200);
    const transitionPreview = await request('/api/booking-task-rules/preview', owner, 'POST', {
        id: enabledRule.id, rule: enabledRule, bookingId: booking.id
    });
    assert.equal(transitionPreview.status, 200);
    assert.equal(transitionPreview.body.conflict?.id, inactive.rows[0].id);
    assert.equal(transitionPreview.body.conflict?.source, 'booking_settings');
    assert.equal((await readTasks(booking.id)).length, 1);
    assert.equal((await request(legacyPath, owner, 'PUT', { ...overlap, is_active: false })).status, 200);

    const foreignContext = 'fixture_automation';
    const org = (await db.query("INSERT INTO organizations (slug,name) VALUES ('fixture-automation','Synthetic automation') RETURNING id")).rows[0].id;
    const businessId = (await db.query(
        `INSERT INTO businesses(organization_id,context_key,label,short_label,access_mode,modules)
         VALUES ($1,$2,'Synthetic automation','QA','membership','["timeline","tasks","settings"]') RETURNING id`, [org, foreignContext]
    )).rows[0].id;
    await db.query("INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ($1,$2,'owner')", [org, owner.user.id]);
    await db.query(
        "INSERT INTO business_memberships(organization_id,business_id,user_id,role) VALUES ($1,$2,$3,'creator')",
        [org, businessId, owner.user.id]
    );
    const mainLegacyRuleCode = 'fixture-event-genix-booking-rule';
    const { rows: [mainLegacyEvent] } = await db.query(`INSERT INTO rule_definitions(code,name,trigger_event,conditions,actions,is_active)
        VALUES ($1,'Synthetic Event Genix rule','booking.created','{"business_context":"event_genix"}',
                '[{"type":"create_task","title":"Synthetic legacy context"}]',false) RETURNING id`, [mainLegacyRuleCode]);
    const listForeign = await request('/api/booking-task-rules', owner, 'GET', undefined, foreignContext);
    assert.equal(listForeign.status, 200, JSON.stringify(listForeign.body));
    assert.deepEqual(listForeign.body.rules, []);
    assert.deepEqual(listForeign.body.sources, []);
    const legacySettingsRead = await request('/api/automation-rules', owner, 'GET', undefined, foreignContext);
    const legacyEventsRead = await request('/api/events/rules', owner, 'GET', undefined, foreignContext);
    assert.equal(legacySettingsRead.status, 200);
    assert.equal(legacySettingsRead.body.some(rule => rule.id === inactive.rows[0].id), false);
    assert.equal(legacyEventsRead.status, 200);
    assert.equal(legacyEventsRead.body.some(rule => rule.code === mainLegacyRuleCode), false);
    assert.equal((await request(legacyPath, owner, 'PUT', { ...overlap, is_active: true }, foreignContext)).status, 404);
    assert.equal((await request(legacyPath, owner, 'DELETE', undefined, foreignContext)).status, 200);
    const mainEventPath = '/api/events/rules/' + mainLegacyEvent.id;
    assert.equal((await request(mainEventPath, owner, 'PUT', {
        name: 'Wrong business', trigger_event: 'task.overdue', actions: []
    }, foreignContext)).status, 404);
    assert.equal((await request(mainEventPath, owner, 'DELETE', undefined, foreignContext)).status, 200);
    const mainSettings = await request('/api/automation-rules', owner);
    const mainEvents = await request('/api/events/rules', owner);
    assert.equal(mainSettings.body.find(rule => rule.id === inactive.rows[0].id).is_active, false);
    assert.equal(mainEvents.body.find(rule => rule.id === mainLegacyEvent.id).trigger_event, 'booking.created');

    const { rows: [oldSettings] } = await db.query(
        `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions, is_active)
         VALUES ('Historical second business settings rule','booking_create','{}',$1,false) RETURNING id`,
        [JSON.stringify([{ type: 'create_task', title: 'Historical task', businessContext: foreignContext }])]
    );
    const { rows: [oldEvent] } = await db.query(
        `INSERT INTO rule_definitions (code, name, trigger_event, conditions, actions, is_active)
         VALUES ('historical-second-business','Historical second business event rule','booking.created',$1,'[]',false) RETURNING id`,
        [JSON.stringify({ business_context: foreignContext })]
    );
    await db.query(await readFile(path.resolve(__dirname, '../../db/migrations/437_legacy_booking_rule_business_scope.sql'), 'utf8'));
    const previousRules = [
        { url: '/api/automation-rules', table: 'automation_rules', id: oldSettings.id, body: {
            name: 'Same settings owner', trigger_condition: {}, actions: [{ type: 'create_task', title: 'Historical task' }],
            is_active: false
        } },
        { url: '/api/events/rules', table: 'rule_definitions', id: oldEvent.id, body: {
            name: 'Same event owner', trigger_event: 'booking.created', conditions: {}, actions: [], is_active: false
        } }
    ];
    for (const { url, table, id, body } of previousRules) {
        const migrated = await request(url, owner, 'GET', undefined, foreignContext);
        const other = await request(url, owner);
        assert.equal(migrated.body.find(rule => rule.id === id)?.business_context, foreignContext);
        assert.equal(other.body.some(rule => rule.id === id), false);
        const storedOwner = () => db.query(`SELECT business_context FROM ${table} WHERE id = $1`, [id])
            .then(result => result.rows[0].business_context);
        assert.equal(await storedOwner(), null);
        const edited = await request(url + '/' + id, owner, 'PUT', body, foreignContext);
        assert.equal(edited.status, 200, JSON.stringify(edited.body));
        assert.equal(await storedOwner(), foreignContext);
        assert.equal((await request(url, owner)).body.some(rule => rule.id === id), false);
    }
    const foreignHistory = await request('/api/booking-task-rules/history', owner, 'GET', undefined, foreignContext);
    assert.equal(foreignHistory.status, 200, JSON.stringify(foreignHistory.body));
    assert.deepEqual(foreignHistory.body.runs, []);
    assert.equal((await request('/api/booking-task-rules/preview', owner, 'POST', {
        rule: enabledRule, bookingId: booking.id
    }, foreignContext)).status, 404);
    assert.equal((await request('/api/booking-task-rules', owner, 'PUT', {
        rule: { ...enabledRule, state: 'draft' }, expectedRevision: 0
    }, foreignContext)).status, 400);
    assert.equal((await request('/api/booking-task-rules/history', assignee, 'GET', undefined, foreignContext)).status, 403);

    const saveForeign = (rule, expectedRevision, id) => request('/api/booking-task-rules', owner, 'PUT',
        { rule, expectedRevision, id }, foreignContext);
    const draftForeign = await saveForeign({ ...enabledRule, state: 'draft',
        assignment: { mode: 'person', userId: owner.user.id } }, 0);
    assert.equal(draftForeign.status, 200, JSON.stringify(draftForeign.body));
    const enabledForeign = await saveForeign({ ...draftForeign.body.rule, state: 'enabled' },
        draftForeign.body.revision, draftForeign.body.rule.id);
    assert.equal(enabledForeign.status, 200, JSON.stringify(enabledForeign.body));
    const foreignBookingId = 'test-other-business-automation';
    await publishFixtureBooking(foreignBookingId, '2099-02-10', foreignContext);
    await processOutbox();
    await runAt(Date.parse('2099-02-10T09:00:00+02:00'));
    const foreignAfter = await request('/api/booking-task-rules/history', owner, 'GET', undefined, foreignContext);
    assert.equal(foreignAfter.body.runs[0]?.booking_id, foreignBookingId);
    assert.equal(foreignAfter.body.runs[0]?.status, 'created', JSON.stringify(foreignAfter.body.runs[0]));
    const foreignTasks = await readTasks(foreignBookingId);
    assert.equal(foreignTasks.length, 1);
    assert.equal(foreignTasks[0].id, foreignAfter.body.runs[0].task_id);
    assert.equal(await journal(foreignBookingId), undefined);
    assert.equal((await request('/api/tasks/' + foreignTasks[0].id, owner, 'GET', undefined, foreignContext)).status, 200);
    assert.equal((await request('/api/tasks/' + foreignTasks[0].id, owner)).status, 404);

    const ownLegacy = await request('/api/automation-rules', owner, 'POST', {
        name: 'Second business booking task', trigger_condition: { product_ids: [productId] },
        actions: [{ type: 'create_task', title: 'Legacy settings isolation QA' }]
    }, foreignContext);
    assert.equal(ownLegacy.status, 200, JSON.stringify(ownLegacy.body));
    assert.equal(ownLegacy.body.rule.business_context, foreignContext);
    await processBookingAutomation({ id: booking.id, date, programId: productId, business_context: context });
    await processBookingAutomation({ id: foreignBookingId, date, programId: productId, business_context: foreignContext });
    const { rows: settingsTasks } = await db.query(
        "SELECT source_id, business_context FROM tasks WHERE title = 'Legacy settings isolation QA'"
    );
    assert.deepEqual(settingsTasks, [{ source_id: foreignBookingId, business_context: foreignContext }]);

    const scopedEventRules = [];
    for (const trigger of ['booking.t24', 'booking.day_of']) {
        const input = { code: 'qa-other-' + trigger, name: 'Second business ' + trigger, trigger_event: trigger,
            conditions: { business_context: foreignContext }, actions: [{ type: 'log', message: 'Scoped legacy booking event' }] };
        const saved = await request('/api/events/rules', owner, 'POST', input, foreignContext);
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        scopedEventRules.push({ id: saved.body.rule.id, trigger });
    }
    const publishRoute = '/api/events/publish';
    assert.equal((await request(publishRoute, owner, 'POST', {
        event_type: 'booking.t24', payload: { booking_id: foreignBookingId }
    })).status, 404);
    assert.equal((await request(publishRoute, owner, 'POST', {
        event_type: 'booking.t24', payload: { booking_id: booking.id, bookingId: foreignBookingId }
    })).status, 404);
    async function runLegacyEvent(trigger, payload) {
        const { rows: [event] } = await db.query(
            'INSERT INTO event_queue (event_type,payload) VALUES ($1,$2) RETURNING *', [trigger, JSON.stringify(payload)]
        );
        await processEventRules(event);
        return event.id;
    }
    const mainExecutionIds = [];
    for (const rule of scopedEventRules) mainExecutionIds.push(await runLegacyEvent(rule.trigger, { booking_id: booking.id }));
    const beforeStats = await request('/api/events/overview', owner, 'GET', undefined, foreignContext);
    const beforeMainStats = await request('/api/events/overview', owner);
    const executionIds = [];
    for (const rule of scopedEventRules) {
        executionIds.push(await runLegacyEvent(rule.trigger, { booking_id: foreignBookingId, business_context: context }));
        executionIds.push(await runLegacyEvent(rule.trigger, { booking_id: foreignBookingId }));
    }
    const { rows: storedExecutions } = await db.query(
        'SELECT rule_id, event_id, business_context FROM rule_execution_log WHERE rule_id = ANY($1::int[]) ORDER BY id',
        [scopedEventRules.map(rule => rule.id)]
    );
    assert.deepEqual(storedExecutions, scopedEventRules.map((rule, index) => ({
        rule_id: rule.id, event_id: executionIds[index * 2 + 1], business_context: foreignContext
    })));
    const afterStats = await request('/api/events/overview', owner, 'GET', undefined, foreignContext);
    const afterMainStats = await request('/api/events/overview', owner);
    assert.equal(Number(afterStats.body.executions_24h.total) - Number(beforeStats.body.executions_24h.total), 2);
    assert.equal(afterMainStats.body.executions_24h.total, beforeMainStats.body.executions_24h.total);
    // Deleting a rule must not expose or erase its scoped execution history.
    assert.equal((await request('/api/events/rules/' + scopedEventRules[0].id, owner, 'DELETE', undefined, foreignContext)).status, 200);
    const ownLog = await request('/api/events/rules/log', owner, 'GET', undefined, foreignContext);
    const mainLog = await request('/api/events/rules/log', owner);
    assert.equal(ownLog.status, 200);
    assert.equal(mainLog.status, 200);
    assert.deepEqual(new Set(mainLog.body.filter(row => mainExecutionIds.includes(row.event_id)).map(row => row.event_id)),
        new Set(mainExecutionIds));
    assert.equal(ownLog.body.some(row => mainExecutionIds.includes(row.event_id)), false);
    assert.equal(ownLog.body.filter(row => executionIds.includes(row.event_id)).length, 2);
    assert.equal(mainLog.body.some(row => executionIds.includes(row.event_id)), false);

    const cancellationRule = await request('/api/events/rules', owner, 'POST', {
        code: 'qa-scoped-cancellation', name: 'Second business cancellation', trigger_event: 'booking.cancelled',
        actions: [{ type: 'log', message: 'Scoped legacy booking cancellation' }]
    }, foreignContext);
    assert.equal(cancellationRule.status, 200);
    const deletedId = 'qa-deleted-legacy-booking';
    const cancellation = { booking_id: deletedId, permanent: true, business_context: foreignContext };
    assert.equal((await request(publishRoute, owner, 'POST', {
        event_type: 'booking.cancelled', payload: cancellation
    }, foreignContext)).status, 404);
    await runLegacyEvent('booking.cancelled', cancellation);
    await db.query(`INSERT INTO history (action, data, business_context) VALUES ('permanent_delete', $1, $2)`,
        [JSON.stringify({ id: deletedId }), foreignContext]);
    const afterDeletion = await runLegacyEvent('booking.cancelled', cancellation);
    const { rows: cancellationExecutions } = await db.query(
        'SELECT event_id, business_context FROM rule_execution_log WHERE rule_id = $1 ORDER BY id', [cancellationRule.body.rule.id]);
    assert.deepEqual(cancellationExecutions, [{ event_id: afterDeletion, business_context: foreignContext }]);
});
