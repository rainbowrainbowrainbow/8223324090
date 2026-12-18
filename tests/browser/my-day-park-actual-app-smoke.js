'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const { requirePlaywright } = require('./timeline-room-summary-browser-smoke');
const { verifyLocales, verifySalary, verifySettings } = require('./profile-cleanup-checks');
const { benchmark } = require('./my-day-cleanup-benchmark');
const { taskKpiNow } = require('../helpers/my-day-task-kpi-clock');
const { trackPageErrors } = require('./page-error-tracker');
// PRF-04 renames «КПД» to «Виконання задач»; accept both until the profile stream ships.
const TASK_KPI_TITLE = /^(?:КПД за задачами|Виконання задач)$/;

async function verifyParkTaskDraftEntry(page, origin) {
    const path = '**/api/tasks/ai-draft/**';
    const calls = [];
    let enabled = false;
    await page.route(path, async route => {
        const req = route.request();
        const action = new URL(req.url()).pathname.slice('/api/tasks/ai-draft/'.length);
        calls.push({ action, method: req.method(), key: req.headers()['idempotency-key'] });
        if (action === 'status') return route.fulfill({ json: { success: true, feature: { enabled } } });
        if (!enabled) return route.fulfill({ status: 403, json: { success: false, code: 'TASK_AI_DRAFT_DISABLED' } });
        return route.fulfill({ json: { success: true } });
    });
    try {
        await page.goto(origin + '/tasks', { waitUntil: 'domcontentloaded' });
        const create = page.locator('#taskCenterCreateLink');
        await create.waitFor({ state: 'visible' });
        assert.equal(await page.locator('[data-task-ai-draft-preview]').count(), 0);
        await create.click();
        await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('tab') === 'myday');
        await page.locator('#cabinetTaskTitle').waitFor({ state: 'visible' });
        assert.equal(await page.locator('[data-task-ai-draft-preview]').count(), 0);
        assert.equal(await page.evaluate(() => typeof window.TaskAiDraft), 'undefined');
        assert.deepEqual(calls, [], 'opening manual creation does not contact AI');

        const disabled = await page.evaluate(async () => ({
            status: await window.TaskCreate.requestAiDraftStatus(),
            preview: await window.TaskCreate.requestAiDraftPreview({ title: 'Local fixture' })
        }));
        assert.equal(disabled.status.feature.enabled, false);
        assert.equal(disabled.preview.success, false);
        enabled = true;
        const active = await page.evaluate(async () => ({
            status: await window.TaskCreate.requestAiDraftStatus(),
            preview: await window.TaskCreate.requestAiDraftPreview({ title: 'Local fixture' }),
            single: await window.TaskCreate.commitAiDraft({ idempotencyKey: 'fixture-single' }),
            bundle: await window.TaskCreate.commitAiDraftBundle({ idempotencyKey: 'fixture-bundle' })
        }));
        assert.equal(active.status.feature.enabled, true);
        assert.ok(active.preview.success && active.single.success && active.bundle.success);
        assert.deepEqual(calls.map(({ method, action }) => method + ' ' + action),
            ['GET status', 'POST preview', 'GET status', 'POST preview', 'POST commit', 'POST bundle/commit']);
        assert.equal(calls[4].key, 'fixture-single');
        assert.equal(calls[5].key, 'fixture-bundle');
    } finally {
        await page.unroute(path);
    }
}

async function verifyTaskKpi(page, origin, session, staffId, evidence) {
    const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    await page.clock.setFixedTime(new Date(taskKpiNow));
    let creditedId;
    let personalId;
    let legacyId;
    try {
        const { rows } = await db.query(`INSERT INTO tasks
            (title, status, workflow_state, task_mode, visibility, owner_user_id, created_by_user_id,
                business_context, created_at, completed_at)
            VALUES ('КПД: робоча задача', 'done', 'done', 'work', 'team', $1, $1, 'event_genix',
                    (date_trunc('month', $2::timestamptz AT TIME ZONE 'Europe/Kyiv') - INTERVAL '12 hours')
                        AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC',
                    $2::timestamptz AT TIME ZONE 'UTC'),
                   ('КПД: незавершена задача', 'todo', 'inbox', 'work', 'team', $1, $1, 'event_genix', $2::timestamptz AT TIME ZONE 'UTC', NULL),
                   ('КПД: особиста задача', 'done', 'done', 'personal', 'me_only', $1, $1, 'event_genix',
                    $2::timestamptz AT TIME ZONE 'UTC', $2::timestamptz AT TIME ZONE 'UTC'),
                   ('КПД: стара задача без дати', 'done', 'done', 'work', 'team', $1, $1, 'event_genix',
                    $2::timestamptz AT TIME ZONE 'UTC', NULL)
            RETURNING id, title`, [session.user.id, taskKpiNow]);
        creditedId = rows.find(row => row.title === 'КПД: робоча задача').id;
        personalId = rows.find(row => row.title === 'КПД: особиста задача').id;
        legacyId = rows.find(row => row.title === 'КПД: стара задача без дати').id;
    } finally {
        await db.end();
    }
    await page.goto(origin + '/profile?tab=myday', { waitUntil: 'domcontentloaded' });
    const [response] = await Promise.all([
        page.waitForResponse(res => res.url().includes('/api/auth/profile/me/results?month=')),
        page.getByRole('link', { name: TASK_KPI_TITLE }).click()
    ]);
    assert.equal(response.status(), 200);
    const results = await response.json();
    async function compareHr(hrPage, result, openKpi = false) {
        const monthSelect = hrPage.locator('#kpiMonth');
        const [hrResponse] = await Promise.all([
            hrPage.waitForResponse(response => {
                const url = new URL(response.url());
                return url.pathname === '/api/hr/kpi' && url.searchParams.get('month') === result.month;
            }),
            openKpi ? hrPage.goto(origin + '/hr?tab=kpi&businessContext=event_genix', { waitUntil: 'domcontentloaded' })
                : monthSelect.selectOption(result.month)
        ]);
        assert.equal(hrResponse.status(), 200);
        assert.equal(await monthSelect.inputValue(), result.month);
        const hr = await hrResponse.json();
        const staff = hr.data.find(row => Number(row.staff_id) === Number(staffId));
        assert.ok(staff);
        assert.equal(result.taskKpi.assigned, staff.task_kpi.tasks_assigned);
        assert.equal(result.taskKpi.done, staff.task_kpi.tasks_done);
        assert.equal(result.taskKpi.rate, staff.task_completion_rate);
        const staffRow = hrPage.locator('#kpiList .hr-payroll-kpi-item').filter({ hasText: staff.staff_name });
        await staffRow.waitFor({ state: 'attached' });
        const group = hrPage.locator('#kpiList [data-payroll-group]')
            .filter({ has: hrPage.getByText(staff.staff_name, { exact: true }) });
        const groupToggle = group.locator('[data-payroll-group-toggle]');
        if (await groupToggle.getAttribute('aria-expanded') === 'false') await groupToggle.click();
        await staffRow.getByRole('button', { name: 'Деталі', exact: true }).click();
        await staffRow.getByText(`${result.taskKpi.done}/${result.taskKpi.assigned} виконано`, { exact: false }).waitFor();
        if (openKpi) {
            const engine = process.env.MY_DAY_BROWSER || 'chromium';
            await staffRow.screenshot({ path: path.join(evidence, `hr-task-kpi-${engine}.png`), animations: 'disabled' });
        }
    }
    assert.deepEqual(results.taskKpi.details.map(task => [task.id, task.date]), [[creditedId, '2026-11-15'], [legacyId, null]]);
    assert.equal(results.current.tasks.completed, results.taskKpi.done);
    // The chart counts work tasks only, up to today.
    const workTotal = result => String(result.dailyTasks.monthDays
        .filter(day => day.date <= result.dailyTasks.days.at(-1)?.date)
        .reduce((sum, day) => sum + day.work, 0));

    const kpi = page.getByRole('region', { name: TASK_KPI_TITLE });
    const chart = page.locator('.profile-results-chart');
    const chartDays = chart.locator('.profile-results-chart-days > li');
    const chartTotal = chart.locator('.profile-results-chart-legend .profile-results-work strong');
    await kpi.waitFor();
    assert.match(await kpi.textContent(), /2 з 3 задач виконано/);
    assert.equal(await chartDays.count(), results.dailyTasks.monthDays.length);
    assert.equal(await chartTotal.textContent(), workTotal(results));
    assert.equal(await chart.locator('.profile-results-personal').count(), 0);
    const [previousResponse] = await Promise.all([
        page.waitForResponse(res => res.url().includes(`/api/auth/profile/me/results?month=${results.previous.month}`)),
        page.getByRole('button', { name: 'Попередній місяць', exact: true }).click()
    ]);
    assert.equal(previousResponse.status(), 200);
    const previous = await previousResponse.json();
    assert.equal(previous.taskKpi.assigned, 1);
    assert.equal(previous.taskKpi.done, 0);
    assert.deepEqual(previous.taskKpi.details, []);
    await kpi.getByText(/0 з 1 задач виконано/).waitFor();
    assert.equal(await chartDays.count(), previous.dailyTasks.monthDays.length);
    assert.equal(await chartTotal.textContent(), workTotal(previous));

    await page.getByRole('button', { name: 'Наступний місяць', exact: true }).click();
    await kpi.getByText(/2 з 3 задач виконано/).waitFor();
    assert.equal(await chartTotal.textContent(), workTotal(results));
    await kpi.locator('summary').focus();
    await page.keyboard.press('Enter');
    const taskLink = kpi.getByRole('link', { name: 'КПД: робоча задача', exact: true });
    await taskLink.waitFor();
    await kpi.getByText('Дату завершення не зафіксовано', { exact: true }).waitFor();
    assert.equal(await kpi.locator(`a[href*="open=${personalId}&"]`).count(), 0);
    const engine = process.env.MY_DAY_BROWSER || 'chromium';
    for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 950 });
        await kpi.screenshot({ path: path.join(evidence, `profile-task-kpi-${engine}-${width}.png`), animations: 'disabled' });
    }
    await taskLink.click();
    await page.waitForURL(url => url.searchParams.get('open') === String(creditedId));
    // Playwright installs the fixed clock across this browser context, including new tabs.
    const hrPage = await page.context().newPage();
    await hrPage.setViewportSize({ width: 1440, height: 950 });
    await compareHr(hrPage, results, true);
    assert.equal(await hrPage.evaluate(() => new Date().toISOString()), taskKpiNow);
    await compareHr(hrPage, previous);
    await hrPage.close();
    console.log(`Profile and HR task KPI agree in ${engine}: 0 of 1 in the creation month, 2 of 3 in the completion month. Chart and arrows verified.`);
}

async function verifyTaskDetailActions(browser, origin, session) {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const suffix = require('node:crypto').randomBytes(4).toString('hex');
    const auth = { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' };
    async function actor(role, label, key = role) {
        const username = `detail_${key}_${suffix}`;
        const password = `Local-${suffix}-Test-A9`;
        const created = await fetch(origin + '/api/users', {
            method: 'POST', headers: auth, body: JSON.stringify({
                username, password, name: label, role, businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix'
            })
        });
        assert.equal(created.status, 200);
        const login = await fetch(origin + '/api/auth/login', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password })
        });
        assert.equal(login.status, 200);
        return login.json();
    }
    async function openFor(account) {
        const context = await browser.newContext({ viewport: { width: 360, height: 800 }, serviceWorkers: 'block' });
        await context.route('https://**/*', route => route.abort());
        await context.addInitScript(({ token, user }) => {
            localStorage.setItem('pzp_token', token);
            localStorage.setItem('pzp_access_token', token);
            localStorage.setItem('pzp_current_user', JSON.stringify(user));
            localStorage.setItem('pzp_crm_business_context', 'event_genix');
        }, account);
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        return { context, page };
    }
    async function openTask(page, id, alias) {
        await page.goto(origin + `/tasks.html?${alias}=${id}&businessContext=event_genix`, { waitUntil: 'domcontentloaded' });
        const dialog = page.locator('.park-task-dialog[open]');
        await dialog.locator('[data-dialog-view]').waitFor();
        assert.equal(new URL(page.url()).pathname, '/profile');
        assert.equal(await page.locator('#taskDetailOverlay').count(), 0);
        return dialog;
    }
    async function openAction(dialog, label) {
        await dialog.getByText('Ще', { exact: true }).click();
        await dialog.getByRole('button', { name: label, exact: true }).click();
    }
    try {
        const guest = await actor('animator', 'Працівник');
        const watcher = await actor('animator', 'Спостерігач', 'watcher');
        const accountant = await actor('accountant', 'Бухгалтер');
        const { rows: [deposit] } = await pool.query(`INSERT INTO banquet_deposits
            (client_name_snapshot, event_date, banquet_number_snapshot, amount, payment_method, business_context)
            VALUES ('Синтетичний клієнт', '2099-10-11', 'QA-01', 1200, 'cash', 'event_genix') RETURNING id`);
        const { rows: [task] } = await pool.query(`INSERT INTO tasks
            (title, status, task_mode, visibility, owner_user_id, created_by_user_id, business_context, control_meta)
            VALUES ($1, 'done', 'work', 'team', $2, $3, 'event_genix', jsonb_build_object('depositId', $4::bigint)) RETURNING id`,
        [`Дії картки ${suffix}`, guest.user.id, session.user.id, deposit.id]);
        const admin = await openFor(session);
        try {
            const dialog = await openTask(admin.page, task.id, 'highlight');
            await openAction(dialog, 'Оцінити виконання');
            await dialog.getByLabel('Оцінка (1–10)').fill('8');
            await dialog.getByLabel('Коментар', { exact: true }).fill('Локальна перевірка');
            await dialog.getByRole('button', { name: 'Зберегти', exact: true }).click();
            await dialog.getByText('8 / 10', { exact: true }).waitFor();
            assert.equal((await pool.query('SELECT review_score FROM tasks WHERE id = $1', [task.id])).rows[0].review_score, 8);

            await openAction(dialog, 'Змінити співвиконавців');
            await dialog.getByLabel('Знайти людину').fill('Бухгалтер');
            await dialog.getByRole('button', { name: 'Знайти', exact: true }).click();
            await dialog.locator(`[data-person-add="${accountant.user.id}"]`).click();
            await dialog.getByLabel('Знайти людину').fill('Інший пошук');
            await admin.page.keyboard.press('Escape');
            assert.equal(await dialog.isVisible(), true);
            await dialog.getByRole('button', { name: 'Зберегти', exact: true }).click();
            await dialog.getByText('Бухгалтер', { exact: true }).waitFor();
            assert.equal((await pool.query('SELECT user_id FROM task_co_assignees WHERE task_id = $1', [task.id])).rows[0].user_id, accountant.user.id);
            await openAction(dialog, 'Спостерігачі і матеріали');
            await dialog.getByLabel('Знайти людину').fill('Спостерігач');
            await dialog.getByRole('button', { name: 'Знайти', exact: true }).click();
            await dialog.locator(`[data-person-add="${watcher.user.id}"]`).click();
            await dialog.getByRole('button', { name: 'Зберегти', exact: true }).click();
            await dialog.locator('[data-dialog-view]').waitFor();
            assert.equal((await pool.query('SELECT user_id FROM task_observers WHERE task_id = $1', [task.id])).rows[0].user_id, watcher.user.id);
            await dialog.locator('[data-task-dialog-history] summary').click();
            const history = dialog.locator('[data-task-history-content][data-state="loaded"]');
            await history.waitFor();
            assert.match(await history.innerText(), /Спостерігач/i);
            await openAction(dialog, 'Спостерігачі і матеріали');
            await dialog.getByRole('button', { name: 'Зняти: Спостерігач', exact: true }).waitFor();
            await dialog.getByRole('button', { name: 'Назад до перегляду', exact: true }).click();

            await openAction(dialog, 'Розширені параметри');
            await dialog.getByLabel('SLA, хв', { exact: true }).fill('95');
            await dialog.getByLabel('Категорія', { exact: true }).selectOption('orders');
            await dialog.getByLabel('Підкатегорія', { exact: true }).selectOption('kitchen');
            await dialog.getByRole('button', { name: 'Зберегти', exact: true }).click();
            await dialog.locator('[data-dialog-view]').waitFor();
            assert.deepEqual((await pool.query('SELECT sla_minutes, category, subcategory FROM tasks WHERE id = $1', [task.id])).rows[0],
                { sla_minutes: 95, category: 'orders', subcategory: 'kitchen' });

            await pool.query("UPDATE tasks SET status = 'todo', workflow_state = 'todo' WHERE id = $1", [task.id]);
            await admin.page.reload();
            await dialog.locator('[data-dialog-view]').waitFor();
            await openAction(dialog, 'Запланувати точний час');
            await dialog.getByLabel('Тип часу').selectOption('manual');
            await dialog.getByLabel('Дата', { exact: true }).fill('2099-11-26');
            await dialog.getByLabel('Точний час (Київ)').fill('14:25');
            await dialog.getByLabel('Тривалість, хв').fill('35');
            const scheduling = admin.page.waitForResponse(response => response.request().method() === 'POST'
                && new URL(response.url()).pathname === `/api/tasks/${task.id}/schedule`);
            await dialog.getByRole('button', { name: 'Зберегти', exact: true }).click();
            const scheduled = await scheduling;
            assert.equal(scheduled.status(), 200, await scheduled.text());
            await dialog.locator('[data-dialog-view]').waitFor();
            const schedule = (await pool.query('SELECT scheduled_start_at, scheduled_end_at FROM tasks WHERE id = $1', [task.id])).rows[0];
            assert.equal(new Date(schedule.scheduled_start_at).toISOString(), '2099-11-26T12:25:00.000Z');
            assert.equal((new Date(schedule.scheduled_end_at) - new Date(schedule.scheduled_start_at)) / 60000, 35);
        } finally {
            await admin.context.close();
        }
        await pool.query(`UPDATE tasks SET status = 'todo', date = (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text,
            scheduled_start_at = NULL, scheduled_end_at = NULL, deadline = NULL WHERE id = $1`, [task.id]);
        const finance = await openFor(accountant);
        try {
            const dialog = await openTask(finance.page, task.id, 'taskId');
            await finance.page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'hidden' });
            await finance.page.locator(`.park-task-card[data-task-id="${task.id}"] [data-cabinet-task-action="done"]`).click();
            await dialog.locator('[data-dialog-view]').waitFor();
            await dialog.getByRole('button', { name: 'Виконати', exact: true }).click();
            await dialog.getByRole('alert').getByText(/Спочатку підтвердьте завдаток/).waitFor();
            assert.equal((await pool.query('SELECT status FROM tasks WHERE id = $1', [task.id])).rows[0].status, 'todo');
            await openAction(dialog, 'Підтвердити завдаток');
            assert.equal(await dialog.getByLabel('Сума', { exact: true }).inputValue(), '1200');
            await dialog.getByLabel('Сума', { exact: true }).fill('1250');
            const posted = finance.page.waitForResponse(r => r.request().method() === 'POST'
                && new URL(r.url()).pathname === `/api/banquet-deposits/${deposit.id}/confirm`);
            await dialog.getByRole('button', { name: 'Підтвердити завдаток', exact: true }).click();
            assert.equal((await posted).status(), 200);
            await dialog.locator('[data-dialog-view]').waitFor();
            const stored = (await pool.query('SELECT amount, verified_by FROM banquet_deposits WHERE id = $1', [deposit.id])).rows[0];
            assert.deepEqual(stored, { amount: 1250, verified_by: accountant.user.id });
            await openAction(dialog, 'Підтвердити завдаток');
            await dialog.getByText('Завдаток уже підтверджено.', { exact: true }).waitFor();
            assert.equal(await dialog.getByRole('button', { name: 'Підтвердити завдаток', exact: true }).isDisabled(), true);
            await dialog.getByRole('button', { name: 'Назад до перегляду' }).click();
            await dialog.getByRole('button', { name: 'Виконати', exact: true }).click();
            await dialog.locator('.park-task-dialog-status').getByText('Виконано', { exact: true }).waitFor();
            const { rows: [brokenDepositTask] } = await pool.query(`INSERT INTO tasks
                (title, status, task_mode, visibility, owner_user_id, business_context, source_type, source_id)
                VALUES ('Завдаток без посилання', 'todo', 'work', 'team', $1, 'event_genix', 'banquet_deposit', 'legacy-missing') RETURNING id`,
            [accountant.user.id]);
            const broken = await openTask(finance.page, brokenDepositTask.id, 'open');
            const completeRequests = [];
            finance.page.on('request', request => {
                if (new URL(request.url()).pathname === `/api/tasks/${brokenDepositTask.id}/complete`) completeRequests.push(request);
            });
            await broken.getByRole('button', { name: 'Виконати', exact: true }).click();
            await broken.getByText('У задачі немає коректного посилання на завдаток.', { exact: true }).waitFor();
            assert.deepEqual(completeRequests, []);
            assert.equal((await pool.query('SELECT status FROM tasks WHERE id = $1', [brokenDepositTask.id])).rows[0].status, 'todo');
        } finally {
            await finance.context.close();
        }
        const employee = await openFor(watcher);
        try {
            const financeCalls = [];
            employee.page.on('request', request => {
                if (new URL(request.url()).pathname.startsWith('/api/banquet-deposits')) financeCalls.push(request.url());
            });
            const dialog = await openTask(employee.page, task.id, 'task');
            assert.equal(await dialog.locator('[data-open-detail-action]').count(), 0);
            assert.equal(await dialog.getByLabel('Сума', { exact: true }).count(), 0);
            assert.deepEqual(financeCalls, []);
            for (const [method, endpoint, body] of [
                ['POST', `/api/banquet-deposits/${deposit.id}/confirm`, {}],
                ['POST', `/api/tasks/${task.id}/review`, { score: 1 }],
                ['PUT', `/api/tasks/${task.id}/co-assignees`, { userIds: [] }],
                ['PUT', `/api/tasks/${task.id}/observers`, { observerUserIds: [] }],
                ['PUT', `/api/tasks/${task.id}`, { sla_minutes: 50 }],
                ['POST', `/api/tasks/${task.id}/schedule`, { schedule: { date: '2099-11-26', slot: 'morning' } }]
            ]) {
                const unauthorized = await fetch(origin + endpoint + '?businessContext=event_genix', {
                    method, headers: { ...auth, authorization: `Bearer ${watcher.token}` }, body: JSON.stringify(body)
                });
                assert.equal(unauthorized.status, 403, endpoint);
            }
        } finally {
            await employee.context.close();
        }
        console.log('My Day detail actions: review, co-assignees, observers, exact Kyiv time, SLA, deposit and denied role verified.');
    } finally {
        await pool.end();
    }
}

async function run() {
    assert.equal(process.env.RUN_MY_DAY_PARK_ACTUAL_BROWSER, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const origin = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const response = await fetch(origin + '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.ok(session.token && session.user);

    let profileStaffId;
    const setup = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    try {
        const existing = await setup.query('SELECT staff_id FROM employee_profiles WHERE user_id = $1 AND is_active = true', [session.user.id]);
        profileStaffId = existing.rows[0]?.staff_id;
        if (!profileStaffId) {
            const { rows: [staff] } = await setup.query(`
                INSERT INTO staff (name, department, position, role_type, is_active)
                VALUES ('Local QA Employee', 'QA', 'QA', 'animator', true) RETURNING id`);
            await setup.query(`
                INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
                VALUES ($1, $2, 'Local QA Employee', 'animator', true)`, [session.user.id, staff.id]);
            profileStaffId = staff.id;
        }
    } finally {
        await setup.end();
    }

    if (process.env.TASK_ENTRY_ONLY === '1') {
        const evidence = path.resolve(__dirname, '../../output/qa');
        fs.mkdirSync(evidence, { recursive: true });
        await require('./task-entry-checks').verifyTaskEntry({ origin, session, evidence });
        return;
    }
    const browserName = process.env.MY_DAY_BROWSER || 'chromium';
    assert.ok(['chromium', 'webkit'].includes(browserName), 'MY_DAY_BROWSER must be chromium or webkit');
    const browser = await requirePlaywright()[browserName].launch(process.env.TASK_CENTER_BROWSER_EXECUTABLE ? { executablePath: process.env.TASK_CENTER_BROWSER_EXECUTABLE } : {});
    const evidence = path.resolve(__dirname, '../../output/qa');
    fs.mkdirSync(evidence, { recursive: true });
    try {
        if (process.env.MY_DAY_DETAIL_ACTIONS_ONLY === '1') {
            await verifyTaskDetailActions(browser, origin, session);
            return;
        }
        const context = await browser.newContext({
            viewport: { width: 390, height: 844 },
            hasTouch: true,
            locale: 'uk-UA',
            timezoneId: 'Europe/Kyiv',
            serviceWorkers: 'block'
        });
        await context.route('https://**/*', route => route.abort());
        await context.addInitScript(session => {
            for (const [key, value] of Object.entries({
                pzp_token: session.token,
                pzp_access_token: session.token,
                pzp_current_user: JSON.stringify(session.user),
                pzp_crm_business_context: 'event_genix'
            })) if (!localStorage.getItem(key)) localStorage.setItem(key, value);
        }, session);
        if (process.env.MY_DAY_CLEANUP_BENCHMARK_ONLY === '1') {
            await benchmark(context, origin, session, evidence);
            return;
        }
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        if (process.env.MY_DAY_TASK_KPI_ONLY === '1') {
            await verifyTaskKpi(page, origin, session, profileStaffId, evidence);
            return;
        }
        if (process.env.MY_DAY_CO_ASSIGNEE_ONLY === '1') {
            page.setDefaultTimeout(60000);
            const fixture = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
            const unique = require('node:crypto').randomBytes(6).toString('hex');
            let ownerId, taskId;
            try {
                ownerId = (await fixture.query(`INSERT INTO users (username, name, password_hash, role)
                    VALUES ($1, 'Тестовий відповідальний', 'unused-browser-fixture', 'manager') RETURNING id`, [`co_owner_${unique}`])).rows[0].id;
                taskId = (await fixture.query(`INSERT INTO tasks (title, status, task_mode, visibility, owner_user_id, created_by_user_id, business_context, date)
                    VALUES ($1, 'todo', 'work', 'private', $2, $2, 'event_genix', (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text) RETURNING id`, [`Спільна задача ${unique}`, ownerId])).rows[0].id;
                await fixture.query('INSERT INTO task_co_assignees (task_id, user_id, added_by) VALUES ($1, $2, $2)', [taskId, session.user.id]);
                await page.goto(origin + '/profile?tab=myday', { waitUntil: 'domcontentloaded', timeout: 60000 });
                const card = page.locator(`.park-task-card[data-task-id="${taskId}"]`);
                await card.waitFor({ state: 'visible', timeout: 60000 });
                const parkDone = card.locator('[data-cabinet-task-action="done"]');
                assert.equal(await parkDone.isEnabled(), true);
                assert.equal(await card.locator('[data-cabinet-task-action="edit"]').count(), 0);
                assert.equal(await card.locator('[data-cabinet-task-priority-select]').count(), 0);
                await card.scrollIntoViewIfNeeded();
                await page.screenshot({ path: path.join(evidence, `my-day-co-assignee-mobile-${browserName}.png`), animations: 'disabled' });
                const isCompletion = response => new URL(response.url()).pathname === `/api/tasks/${taskId}/complete`;
                const [parkCompletion] = await Promise.all([page.waitForResponse(isCompletion), parkDone.click({ noWaitAfter: true })]);
                assert.equal(parkCompletion.ok(), true);
                await page.waitForFunction(id => !document.querySelector(`.park-task-card[data-task-id="${id}"]`), taskId);
                assert.equal((await fixture.query('SELECT status FROM tasks WHERE id = $1', [taskId])).rows[0].status, 'done');
                await page.locator('.cabinet-task-undo-toast')
                    .getByRole('button', { name: 'Скасувати', exact: true }).click({ noWaitAfter: true });
                await card.waitFor({ state: 'visible' });
                assert.equal((await fixture.query('SELECT status FROM tasks WHERE id = $1', [taskId])).rows[0].status, 'todo');

                await page.goto(origin + '/tasks?queue=my', { waitUntil: 'domcontentloaded' });
                const crmCard = page.locator(`.task-card[data-task-id="${taskId}"]`).first();
                await crmCard.locator('.task-card-title').click({ noWaitAfter: true });
                const dialog = page.locator('.park-task-dialog[open]');
                const done = dialog.getByRole('button', { name: 'Виконати', exact: true });
                await done.waitFor({ state: 'visible' });
                assert.equal(await dialog.locator('[data-dialog-edit], [data-dialog-editor]').count(), 0);
                const size = await done.boundingBox();
                assert.ok(size?.width >= 24 && size?.height >= 24);
                await page.screenshot({ path: path.join(evidence, `crm-co-assignee-mobile-${browserName}.png`), animations: 'disabled' });
                const [completion] = await Promise.all([page.waitForResponse(isCompletion), done.click({ noWaitAfter: true })]);
                assert.equal(completion.ok(), true);
                assert.equal((await fixture.query('SELECT status FROM tasks WHERE id = $1', [taskId])).rows[0].status, 'done');
                console.log(`${browserName}: completed a private co-assigned task from My Day and the CRM task list at 390px.`);
            } catch (error) {
                await page.screenshot({ path: path.join(evidence, `co-assignee-failure-${browserName}.png`), timeout: 5000 }).catch(() => {});
                throw error;
            } finally {
                if (taskId) await fixture.query('DELETE FROM tasks WHERE id = $1', [taskId]);
                if (ownerId) await fixture.query('DELETE FROM users WHERE id = $1', [ownerId]);
                await fixture.end();
                await context.close();
            }
            return;
        }
        for (const width of [390, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto(origin + '/room.html', { waitUntil: 'domcontentloaded' });
            assert.equal(new URL(page.url()).pathname, '/profile');
            await page.locator('[data-park-period=today]').waitFor();
            await page.locator('#sidebarLinks a[href]').first().waitFor({ state: 'attached' });
            if (width === 390) {
                const toggle = page.locator('#sidebarToggle');
                if (await toggle.isVisible()) await toggle.click();
            }
            assert.equal(await page.locator('#sidebarNav a:is([href="/game"], [href="/copilot"], [href="/profile?tab=achievements"])').count(), 0);
            await page.screenshot({ path: path.join(evidence, `release-cleanup-navigation-${width}.png`), animations: 'disabled' });
            const copilot = await page.goto(origin + '/copilot.html');
            assert.equal(copilot.status(), 410);
            assert.match(await page.locator('body').innerText(), /більше недоступний/);
        }
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof getNavigationIndex === 'function'
            && getNavigationIndex().some(item => item.href === '/sales-funnel'));
        const searchLinks = await page.evaluate(() => getNavigationIndex().map(item => item.href));
        assert.ok(searchLinks.includes('/omni'));
        assert.ok(!searchLinks.includes('/game') && !searchLinks.includes('/copilot'));
        await page.setViewportSize({ width: 390, height: 844 });
        await verifyParkTaskDraftEntry(page, origin);
        const taskBoot = [];
        const timerRequests = [];
        const gameRequests = [];
        const hermesRequests = [];
        // WebKit reports fetches cancelled by this test's navigations as page errors; every other error still fails.
        const pageErrors = trackPageErrors(page, { origin });
        page.on('console', message => {
            if (message.text().startsWith('[tasks:boot]')) taskBoot.push(message.text());
        });
        page.on('request', request => {
            const url = new URL(request.url());
            if (['/js/global-task-timer.js', '/css/global-task-timer.css', '/api/my-day/timer'].includes(url.pathname)) timerRequests.push(url.pathname);
            if (/(?:^|[.-])hermes(?:[.-]|$)/i.test(url.hostname) || /(?:^|\/)hermes(?:[/-]|$)/i.test(url.pathname)) {
                hermesRequests.push(url.pathname);
            }
            if (/^\/api\/(?:wallet|achievements|quests|gamification|minigame|quiz|room)(?:\/|$)/.test(url.pathname)) {
                gameRequests.push(url.pathname);
            }
        });
        await page.goto(origin + '/profile');
        const composer = page.locator('#cabinetTaskComposer');
        const titleInput = composer.locator('#cabinetTaskTitle');
        const mode = composer.locator('#cabinetTaskMode');
        const newTask = page.getByRole('button', { name: '+ Нова задача', exact: true });
        await page.locator('[data-park-period=today]').waitFor();
        await page.locator('[data-park-task-group=today]').getByText('На сьогодні задач немає.', { exact: true }).waitFor();
        assert.equal(await page.locator('[data-park-my-day-notice]').innerText(), '');
        await context.setOffline(true);
        await page.locator('[data-park-my-day-notice]').getByText(/Немає з’єднання/).waitFor();
        assert.equal(await page.locator('[data-park-period=today]').isVisible(), true);
        await context.setOffline(false);
        await page.waitForFunction(() => document.querySelector('[data-park-my-day-notice]')?.textContent.trim() === '');
        const cabinetApi = url => url.pathname === '/api/tasks/my-cabinet'
            && url.searchParams.get('planningView') === 'my-day' && !url.searchParams.has('bucket');
        let finishSlowRequest;
        const pendingFailure = new Promise(resolve => { finishSlowRequest = resolve; });
        await page.route(cabinetApi, async route => {
            await pendingFailure;
            await route.fulfill({ status: 503, json: { error: 'QA load retry' } });
        }, { times: 1 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        try {
            await page.locator('[data-park-my-day-notice]').getByText('Завантажую Мій день…', { exact: true }).waitFor();
        } finally {
            finishSlowRequest();
        }
        await page.locator('[data-cabinet-refresh]').click();
        await page.locator('[data-park-period=today]').waitFor();
        assert.equal(await page.locator('[data-park-my-day-notice]').innerText(), '');
        assert.equal(new URL(page.url()).searchParams.get('tab'), 'myday');
        assert.equal(await titleInput.isVisible(), false);
        await newTask.press('Enter');
        await titleInput.waitFor();
        assert.equal(await mode.inputValue(), 'work');
        assert.equal(await page.locator('[data-global-task-timer-panel-trigger]:visible').count(), 0);

        async function create(title, taskMode, { dayOffset = 0, priority = 'normal' } = {}) {
            await mode.selectOption(taskMode);
            if (priority !== 'normal') {
                const settings = composer.getByText('Параметри задачі', { exact: true });
                if (!(await composer.locator('#cabinetTaskPriority').isVisible())) await settings.click();
                await composer.locator('#cabinetTaskPriority').selectOption(priority);
            }
            if (dayOffset) {
                const date = await page.evaluate(offset => {
                    const day = new Date(`${window.TaskCreate.todayStr()}T12:00:00Z`);
                    day.setUTCDate(day.getUTCDate() + offset);
                    return day.toISOString().slice(0, 10);
                }, dayOffset);
                await composer.locator('#cabinetTaskDate').fill(date);
            }
            await titleInput.fill(title);
            const finished = page.waitForResponse(r => r.request().method() === 'POST'
                && new URL(r.url()).pathname === '/api/tasks');
            await composer.locator('button[type=submit]').click();
            const mutation = await finished;
            assert.ok(mutation.ok(), 'task creation failed: ' + mutation.status());
            await page.locator('#cabinetTaskComposer[data-cabinet-create-busy="false"] #cabinetTaskComposerStatus.success').waitFor();
            const body = await mutation.json();
            const id = Number(body.task?.id || body.id || body.data?.id);
            assert.ok(id > 0);
            const details = await fetch(origin + '/api/tasks/' + id, { headers: { authorization: 'Bearer ' + session.token }});
            assert.equal(details.status, 200);
            const payload = await details.json();
            const task = payload.task || payload;
            assert.equal(task.taskMode || task.task_mode, taskMode);
            assert.equal(task.visibility, taskMode === 'work' ? 'team' : 'me_only');
            assert.equal(task.priority, priority);
            const card = page.locator(`.park-task-card[data-task-id="${id}"]`);
            await card.waitFor();
            return card;
        }

        const suffix = Date.now();
        const overdue = await create('Узгодити макет афіші', 'work', { dayOffset: -2, priority: 'urgent' });
        assert.equal(await overdue.getByText('Прострочено: 2 дн.', { exact: true }).count(), 1);
        await overdue.getByLabel('Більше дій', { exact: true }).press('Enter');
        const moveToday = overdue.getByRole('button', { name: 'На сьогодні', exact: true });
        await moveToday.waitFor();
        const overdueId = await overdue.getAttribute('data-task-id');
        const moveTodayResponse = page.waitForResponse(response => response.request().method() === 'POST'
            && new URL(response.url()).pathname === `/api/tasks/${overdueId}/reschedule`);
        await moveToday.press('Enter');
        const rescheduleResponse = await moveTodayResponse;
        assert.equal(rescheduleResponse.status(), 200, await rescheduleResponse.text());
        const moved = page.locator('[data-park-period="today"]').getByText('Узгодити макет афіші', { exact: true });
        await moved.waitFor();
        assert.equal(await moveToday.count(), 0);
        const undoMove = page.locator('.cabinet-task-undo-toast').getByRole('button', { name: 'Скасувати' });
        await undoMove.waitFor();
        assert.ok(await undoMove.evaluate(node => document.activeElement === node));
        await undoMove.press('Enter');
        await page.locator('[data-park-period="overdue"]').getByText('Узгодити макет афіші', { exact: true }).waitFor();
        await create('Перевірити план монтажу', 'work', { dayOffset: 3 });
        const work = await create('Підготувати матеріали до зустрічі ' + suffix, 'work');
        const personal = await create('Оновити особистий список справ ' + suffix, 'personal');
        const personalTaskId = Number(await personal.getAttribute('data-task-id'));
        assert.equal(await mode.inputValue(), 'work');
        assert.equal(await work.locator('[data-park-task-mode]').textContent(), 'Робоча');
        assert.equal(await personal.locator('[data-park-task-mode]').textContent(), 'Особиста');
        assert.equal(await composer.getByRole('button', { name: 'Заповнити з AI', exact: true }).count(), 0);
        assert.equal(await page.locator('#cabinetDecompositionMode, [data-cabinet-my-day-view-mode]').count(), 0);

        const workTaskId = await work.getAttribute('data-task-id');
        const summaryDeniedPage = await context.newPage();
        try {
            const profileSummary = url => url.pathname === '/api/auth/profile';
            await summaryDeniedPage.route(profileSummary, route => route.fulfill({
                status: 403,
                json: { code: 'FRONTLINE_PILOT_SCOPE_DENIED' }
            }));
            const deniedSummary = summaryDeniedPage.waitForResponse(response => profileSummary(new URL(response.url())));
            await summaryDeniedPage.goto(origin + '/profile?tab=myday');
            assert.equal((await deniedSummary).status(), 403);
            const ownTask = summaryDeniedPage.locator(`.park-task-card[data-task-id="${workTaskId}"]`);
            await ownTask.waitFor();
            assert.equal(await ownTask.getByRole('button', { name: 'Виконати', exact: true }).isEnabled(), true);
        } finally {
            await summaryDeniedPage.close();
            await page.bringToFront();
        }

        const done = work.getByRole('button', { name: 'Виконати', exact: true });
        await done.focus();
        await page.keyboard.press('Enter');
        const undo = page.locator('.cabinet-task-undo-toast').getByRole('button', { name: 'Скасувати', exact: true });
        await undo.waitFor();
        assert.ok(await undo.evaluate(node => document.activeElement === node));
        await new Promise(resolve => setTimeout(resolve, 12500));
        await undo.press('Enter');
        await work.waitFor();

        assert.equal(await composer.locator('#cabinetTaskReportRequired').count(), 0);
        assert.equal(await composer.getByText('Видно команді згідно з її доступом до задач', { exact: true }).count(), 0);
        const reportTask = await create('Локальна задача зі звітом ' + suffix, 'work', { dayOffset: -2 });
        const centerTask = await create('Локальна задача з підпунктами ' + suffix, 'work', { dayOffset: -2 });
        const legacyIds = await Promise.all([reportTask, centerTask].map(async card => Number(await card.getAttribute('data-task-id'))));
        const fixtures = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
        let substitutionId;
        try {
            const { rows: [agreement] } = await fixtures.query(`INSERT INTO staff_substitutions
                (business_context, staff_id, work_date, source_type, source_id, slot_key, state, created_by,
                 version, input_json, quote_json, completion_json, source_snapshot)
                SELECT 'event_genix', staff_id, CURRENT_DATE, 'task', $1, 'primary', 'completed', 'synthetic',
                       1, '{}', '{}', '{}', '{}'
                FROM employee_profiles WHERE user_id = $2 AND is_active = true AND staff_id IS NOT NULL
                RETURNING id::text`, [await overdue.getAttribute('data-task-id'), session.user.id]);
            substitutionId = agreement.id;
            await fixtures.query(`UPDATE tasks SET control_meta = COALESCE(control_meta, '{}'::jsonb)
                || '{"reportRequired": true}'::jsonb WHERE id = ANY($1::int[])`, [legacyIds]);
            await fixtures.query(`INSERT INTO task_subtasks (task_id, title, is_done)
                SELECT id, 'Історичний підпункт', false FROM unnest($1::int[]) id`, [legacyIds]);
            await fixtures.query("UPDATE tasks SET status = 'in_progress', workflow_state = 'in_progress' WHERE id = $1", [legacyIds[1]]);
            await fixtures.query(`UPDATE tasks SET control_meta = control_meta || '{"canReschedule": false}'::jsonb WHERE id = $1`, [legacyIds[1]]);
        } finally {
            await fixtures.end();
        }
        await page.reload();
        await reportTask.waitFor();
        await overdue.getByText(`Підміна №${substitutionId} · Завершено`, { exact: true }).waitFor();
        assert.equal(await personal.locator('[data-task-substitution]').count(), 0);
        await overdue.screenshot({ path: path.join(evidence, 'my-day-substitution-mobile.png') });
        assert.equal(await centerTask.getByRole('button', { name: 'На сьогодні', exact: true }).count(), 0);
        assert.equal(await reportTask.getByText('Історичний підпункт').count(), 0);
        const completionPath = `**/api/tasks/${legacyIds[0]}/complete`;
        const completionError = 'Локальна перевірка помилки виконання';
        await page.route(completionPath, route => route.fulfill({ status: 409, json: { error: completionError } }), { times: 1 });
        await reportTask.getByRole('button', { name: 'Виконати', exact: true }).click();
        await page.getByText(completionError, { exact: true }).waitFor();
        await reportTask.getByRole('button', { name: 'Виконати', exact: true }).waitFor();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(() => {
            const start = document.startViewTransition?.bind(document);
            window.qaCompletionTransitions = 0;
            if (start) document.startViewTransition = (...args) => {
                window.qaCompletionTransitions += 1;
                return start(...args);
            };
        });
        const doneResponse = page.waitForResponse(r => r.request().method() === 'POST'
            && new URL(r.url()).pathname === `/api/tasks/${legacyIds[0]}/complete`);
        await reportTask.getByRole('button', { name: 'Виконати', exact: true }).click();
        const legacyMutation = await doneResponse;
        assert.ok(legacyMutation.ok());
        await reportTask.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.qaCompletionTransitions), 0);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const completion = page.locator('[data-cabinet-completion-pulse]');
        await completion.getByRole('heading', { name: 'Виконано сьогодні' }).waitFor();
        const completedRow = completion.locator(`.cabinet-completion-row[data-task-id="${legacyIds[0]}"]`);
        await completedRow.waitFor().catch(async error => {
            const { task } = await legacyMutation.json();
            const projectionResponse = await page.request.get(`${origin}/api/tasks/my-cabinet`, {
                headers: { authorization: `Bearer ${session.token}` }
            });
            const projection = await projectionResponse.json();
            const summarizeTask = ({ id, status, completedAt, completedParentToday } = {}) => ({ id, status, completedAt, completedParentToday });
            const diagnostics = { task: summarizeTask(task), calendar: projection.meta?.calendar,
                today: projection.completedTodayTasks?.map(summarizeTask), history: projection.completedHistory?.map(summarizeTask) };
            throw new Error(`${error.message}\nCompletion panel: ${await completion.innerText()}\n${JSON.stringify(diagnostics)}\nBrowser errors: ${pageErrors.messages.join('; ')}`, { cause: error });
        });
        await page.reload();
        await work.waitFor();
        await completedRow.waitFor();
        for (const [width, height, theme] of [
            [390, 844, 'light'], [390, 844, 'dark'],
            [1440, 1000, 'light'], [1440, 1000, 'dark']
        ]) {
            await page.setViewportSize({ width, height });
            if (width === 1440 && theme === 'light') {
                await page.reload();
                await work.waitFor();
                assert.equal(await titleInput.isVisible(), false);
                assert.equal(await newTask.getAttribute('aria-expanded'), 'false');
            }
            await page.evaluate(theme => window.applyCrmThemeMode(theme === 'dark'), theme);
            await page.locator('#cabinetMyDaySegmentPanel').waitFor();
            assert.deepEqual(await page.locator('[data-park-period]:visible').evaluateAll(nodes =>
                nodes.map(node => node.dataset.parkPeriod)), ['today', 'overdue', 'future']);
            if (width === 1440 && theme === 'light') {
                const entrance = await page.locator('#main-content').evaluate(async main => {
                    main.style.animationName = 'none';
                    void main.offsetWidth;
                    main.style.removeProperty('animation-name');
                    const name = getComputedStyle(main).animationName;
                    const animation = main.getAnimations().find(item => item.animationName === name);
                    if (!animation) throw new Error('Expected the profile entrance animation');
                    animation.pause();
                    await animation.ready;
                    try {
                        const duration = animation.effect.getComputedTiming().duration;
                        const frames = [];
                        for (const progress of [0.25, 0.6]) {
                            animation.currentTime = duration * progress;
                            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                            frames.push({ progress, right: main.getBoundingClientRect().right,
                                scrollWidth: document.documentElement.scrollWidth });
                        }
                        return { name, width: innerWidth, frames };
                    } finally {
                        animation.finish();
                    }
                });
                assert.ok(entrance.frames.every(frame => frame.right <= entrance.width + 0.5
                    && frame.scrollWidth <= entrance.width), JSON.stringify(entrance));
            }
            await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, null, { timeout: 2500 }).catch(() => {});
            const layout = await page.evaluate(() => ({
                width: innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
                main: ['width', 'marginLeft', 'maxWidth', 'transform'].map(key => getComputedStyle(document.querySelector('#main-content'))[key]),
                overflow: [...document.querySelectorAll('body *')]
                    .filter(node => node.getBoundingClientRect().right > innerWidth + 1 && node.offsetWidth)
                    .slice(0, 12).map(node => [node.localName, node.id, node.getAttribute('class')])
            }));
            assert.ok(layout.scrollWidth <= layout.width, JSON.stringify({ theme, ...layout }));
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: path.join(evidence, `my-day-${width}-${theme}.png`), animations: 'disabled' });
            await page.locator('.park-day-board').screenshot({ path: path.join(evidence, `my-day-board-${width}-${theme}.png`), animations: 'disabled' });
            if (width === 390) {
                await completion.screenshot({ path: path.join(evidence, `my-day-completion-${theme}.png`) });
                if (theme === 'light') await overdue.screenshot({ path: path.join(evidence, 'my-day-quick-today-390.png') });
            }
        }
        const sample = page.getByRole('region', { name: 'Майбутні', exact: true })
            .getByRole('button', { name: 'Перевірити план монтажу', exact: true });
        const sampleDialog = page.getByRole('dialog', { name: 'Перевірити план монтажу' });
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
            for (const panel of ['view', 'edit', 'schedule']) {
                await sample.click();
                const edit = sampleDialog.getByRole('button', { name: 'Редагувати', exact: true });
                await edit.waitFor();
                if (panel === 'edit') await edit.click();
                if (panel === 'schedule') {
                    await sampleDialog.getByText('Ще', { exact: true }).click();
                    await sampleDialog.getByRole('button', { name: 'Перенести', exact: true }).click();
                }
                assert.equal(await edit.isVisible(), panel === 'view');
                assert.equal(await sampleDialog.locator('[data-dialog-editor]').isVisible(), panel === 'edit');
                assert.equal(await sampleDialog.locator('[data-dialog-schedule]').isVisible(), panel === 'schedule');
                assert.ok(await sampleDialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
                await page.screenshot({ path: path.join(evidence, `task-card-${panel}-${width}.png`), animations: 'disabled' });
                if (panel !== 'view') {
                    const input = panel === 'edit' ? sampleDialog.getByLabel('Опис', { exact: true })
                        : sampleDialog.getByLabel('Нова дата', { exact: true });
                    const original = await input.inputValue();
                    const draft = panel === 'edit' ? 'Чернетка опису' : '2099-11-26';
                    await input.fill(draft);
                    await page.keyboard.press('Escape');
                    await sampleDialog.getByRole('button', { name: 'Відкинути зміни та закрити' }).waitFor();
                    assert.equal(await input.inputValue(), draft);
                    await input.fill(original);
                }
                await page.keyboard.press('Escape');
                await sampleDialog.waitFor({ state: 'hidden' });
                await page.waitForURL(url => !url.searchParams.has('open'));
                await sample.waitFor();
            }
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await completion.locator('[data-cabinet-completion-tab=today]').press('ArrowRight');
        const historyTab = completion.locator('[data-cabinet-completion-tab=history]');
        assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
        assert.ok(await historyTab.evaluate(node => node === document.activeElement));
        const historyRow = completion.locator('.park-completed-row').filter({ hasText: 'Локальна задача зі звітом ' + suffix });
        await historyRow.getByRole('button', { name: 'Відновити', exact: true }).click();
        await reportTask.waitFor();

        const titleButton = work.locator('[data-cabinet-task-action=open]');
        const workId = await work.getAttribute('data-task-id');
        const taskDialog = page.getByRole('dialog', { name: 'Підготувати матеріали до зустрічі ' + suffix });
        await titleButton.click();
        await page.waitForURL(url => url.pathname === '/profile'
            && url.searchParams.get('tab') === 'myday' && url.searchParams.get('open') === workId);
        await taskDialog.getByText('Виконую', { exact: true }).waitFor();
        assert.ok(await taskDialog.getByRole('button', { name: 'Закрити' }).evaluate(node => node === document.activeElement));
        const mobileDialogGeometry = await taskDialog.evaluate(dialog => ({
            bounds: dialog.getBoundingClientRect().toJSON(),
            viewport: [innerWidth, innerHeight],
            layoutViewport: [document.documentElement.clientWidth, document.documentElement.clientHeight],
            visualViewport: [window.visualViewport?.width, window.visualViewport?.height]
        }));
        // WebKit can reserve a non-overlay scrollbar, outside the layout viewport.
        const { bounds, layoutViewport: [viewportWidth, viewportHeight] } = mobileDialogGeometry;
        assert.ok(bounds.left >= 12 && bounds.right <= viewportWidth - 12
            && Math.abs(bounds.left + bounds.width / 2 - viewportWidth / 2) < 2
            && Math.abs(bounds.top + bounds.height / 2 - viewportHeight / 2) < 2,
        'The mobile task dialog is centered with room at the edges: ' + JSON.stringify(mobileDialogGeometry));
        await page.goBack();
        await taskDialog.waitFor({ state: 'hidden' });
        await titleButton.click();
        await taskDialog.getByRole('button', { name: 'Редагувати', exact: true }).click();
        await taskDialog.locator('[data-dialog-editor]').waitFor();
        assert.equal(new URL(page.url()).pathname, '/profile');
        await page.goBack();
        await taskDialog.waitFor({ state: 'hidden' });
        await work.waitFor();
        await page.goto(origin + '/profile?tab=myday&period=today');
        await work.waitFor();

        await work.getByLabel('Більше дій', { exact: true }).click();
        await work.getByRole('button', { name: 'Перенести' }).click();
        const dateDialog = page.locator('.confirm-dialog').filter({ hasText: 'Нова дата для задачі' });
        await dateDialog.locator('input[type=date]').waitFor();
        const futureDate = await dateDialog.locator('input[type=date]').inputValue();
        assert.match(futureDate, /^\d{4}-\d{2}-\d{2}$/);
        const rescheduled = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/reschedule'));
        await dateDialog.locator('.confirm-ok').click();
        assert.ok((await rescheduled).ok());
        await work.waitFor();
        await page.setViewportSize({ width: 1280, height: 800 });
        // Exercise a cold deep link: the dated board arrives after dismissal.
        await page.addInitScript(id => {
            if (new URL(location.href).searchParams.get('open') !== id) return;
            const fetchBoard = window.fetch.bind(window);
            const started = Promise.withResolvers();
            const dismissed = Promise.withResolvers();
            window.releaseDatedBoard = dismissed.resolve;
            window.fetch = async (...args) => {
                const response = fetchBoard(...args);
                const url = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
                if (url.pathname === '/api/tasks/my-cabinet' && url.searchParams.get('planningView') === 'my-day') {
                    if (url.searchParams.has('focusDate')) {
                        started.resolve();
                        await dismissed.promise;
                    } else await started.promise;
                }
                return response;
            };
        }, workId);
        await page.goto(origin + `/profile?tab=myday&period=future&open=${workId}&date=${futureDate}`, { waitUntil: 'domcontentloaded' });
        await taskDialog.getByText('Виконую', { exact: true }).waitFor();
        await taskDialog.locator(`time[datetime="${futureDate}"]`).waitFor();
        const probe = label => taskDialog.evaluate((dialog, label) => {
            const html = document.documentElement; const vv = window.visualViewport;
            return 'VIEWPORT_PROBE ' + label + ' ' + JSON.stringify({ innerHeight, innerWidth, clientHeight: html.clientHeight, clientWidth: html.clientWidth, scrollWidth: html.scrollWidth, scrollHeight: html.scrollHeight, vv: [vv.width, vv.height, vv.offsetTop, vv.scale], covered: html.classList.contains('eg-viewport-inset'), top: html.style.getPropertyValue('--eg-visible-top'), height: html.style.getPropertyValue('--eg-visible-height'), dialog: dialog.getBoundingClientRect().toJSON() });
        }, label);
        console.log(await probe('at-assertion'));
        await page.waitForTimeout(1500);
        console.log(await probe('settled'));
        assert.ok(await taskDialog.evaluate(dialog => {
            const bounds = dialog.getBoundingClientRect();
            return Math.abs(bounds.left + bounds.width / 2 - document.documentElement.clientWidth / 2) < 2
                && Math.abs(bounds.top + bounds.height / 2 - document.documentElement.clientHeight / 2) < 2;
        }), 'The desktop deep link opens a centered task dialog');
        await page.keyboard.press('Escape');
        await page.waitForURL(url => url.pathname === '/profile' && !url.searchParams.has('open'));
        await page.waitForFunction(() => myDayLinkedDate === null);
        await page.evaluate(() => window.releaseDatedBoard());
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('[data-park-task-group="future"]').locator(work).waitFor();
        await work.getByLabel('Більше дій', { exact: true }).click();
        await work.getByRole('button', { name: 'Редагувати' }).click();
        await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('mode') === 'edit');
        await taskDialog.locator('[data-dialog-editor]').waitFor();
        await page.goBack();
        await work.waitFor();
        const id = Number(await work.getAttribute('data-task-id'));
        await page.goto(origin + `/tasks?view=my&open=${legacyIds[1]}`);
        const centerComplete = page.locator('.park-task-dialog [data-dialog-complete]');
        await centerComplete.waitFor();
        assert.equal(new URL(page.url()).pathname, '/profile');
        const centerResponse = page.waitForResponse(r => r.request().method() === 'POST'
            && new URL(r.url()).pathname === `/api/tasks/${legacyIds[1]}/complete`);
        await centerComplete.click();
        assert.ok((await centerResponse).ok());
        const history = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
        try {
            const { rows } = await history.query(`SELECT s.task_id, s.is_done, t.status, t.control_meta->>'reportRequired' AS required
                FROM task_subtasks s JOIN tasks t ON t.id = s.task_id
                WHERE s.task_id = ANY($1::int[]) ORDER BY s.task_id`, [legacyIds]);
            assert.equal(rows.length, 2);
            assert.ok(rows.every(row => row.is_done === false && row.required === 'true'));
            assert.equal(rows.find(row => row.task_id === legacyIds[1]).status, 'done');
        } finally {
            await history.end();
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(origin + '/profile?tab=settings');
        const account = page.locator('.profile-settings-account');
        await account.getByText('Логін для входу', { exact: true }).waitFor();
        const favorites = page.locator('#sidebarDesignExtras');
        await favorites.locator('a[href="/profile?tab=myday"]').waitFor();
        assert.equal(await page.getByText('Особисте', { exact: true }).count(), 0);
        assert.equal(await page.locator('.sidebar-mini-rail a[href="/profile?tab=myday"]').count(), 1);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('#sidebarToggle').click();
        await favorites.locator('a[href="/profile?tab=myday"]').waitFor();
        await page.locator('#sidebarOverlay').click({ position: { x: 380, y: 400 } });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.evaluate(() => {
            localStorage.removeItem('eg_sidebar_favorites_productivity_merged_v1');
            localStorage.removeItem('eg_sidebar_extra_menu_items_v3');
            localStorage.setItem('eg_sidebar_productivity_menu_items_v1', JSON.stringify(['/profile.html?tab=myday', '/profile?tab=myday', '/tasks?view=my', '/tasks?view=today']));
        });
        await page.reload();
        await favorites.locator('a[href="/tasks?view=my"]').waitFor();
        assert.equal(await favorites.locator('a[href="/profile?tab=myday"]').count(), 1);
        await favorites.locator('a[href="/tasks?view=today"]').waitFor();
        await verifySettings(page, origin, evidence);
        const salaryPage = await context.newPage();
        try {
            await verifySalary(salaryPage, origin, evidence);
        } finally {
            await salaryPage.close();
        }
        await verifyLocales(browser, origin, session);
        await page.setViewportSize({ width: 390, height: 844 });

        const resultsFixtures = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
        try {
            await resultsFixtures.query(`WITH moved AS (UPDATE tasks
                SET status = 'done', workflow_state = 'done',
                    completed_at = (date_trunc('day', NOW() AT TIME ZONE 'Europe/Kyiv') - INTERVAL '1 day' + INTERVAL '12 hours')
                        AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC'
                WHERE id = $1 RETURNING id, completed_at)
                UPDATE task_action_history h SET created_at = moved.completed_at AT TIME ZONE 'UTC'
                FROM moved WHERE h.task_id = moved.id AND h.action_type = 'task_completed'
                  AND h.id = (SELECT MAX(id) FROM task_action_history
                      WHERE task_id = moved.id AND action_type = 'task_completed')`, [id]);
            await resultsFixtures.query(`WITH finished AS (UPDATE tasks
                SET status = 'done', workflow_state = 'done', completed_at = NOW() AT TIME ZONE 'UTC'
                WHERE id = $1 RETURNING id, completed_at)
                INSERT INTO task_action_history (task_id, action_type, actor_user_id, created_at)
                SELECT id, 'task_completed', $2, completed_at AT TIME ZONE 'UTC' FROM finished`,
            [personalTaskId, session.user.id]);
        } finally {
            await resultsFixtures.end();
        }
        await page.getByRole('button', { name: 'Мої результати', exact: true }).click();
        const chart = page.locator('.profile-results-chart');
        await chart.waitFor();
        const kyivDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
        const [year, month] = kyivDay.split('-').map(Number);
        assert.equal(await chart.locator('.profile-results-chart-days > li').count(), new Date(Date.UTC(year, month, 0)).getUTCDate());
        assert.equal(await chart.locator(`[data-results-day="${kyivDay}"]`).getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('.profile-results-highlights').count(), 0);
        const todayLabel = await chart.locator(`[data-results-day="${kyivDay}"]`).getAttribute('aria-label');
        assert.match(todayLabel, /Робочі задачі: 1$/);
        assert.doesNotMatch(todayLabel, /Особисті/);
        await page.screenshot({ path: path.join(evidence, 'profile-results-390.png'), animations: 'disabled' });
        await chart.screenshot({ path: path.join(evidence, 'profile-results-chart-390.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.screenshot({ path: path.join(evidence, 'profile-results-1440.png'), animations: 'disabled' });
        await chart.screenshot({ path: path.join(evidence, 'profile-results-chart-1440.png'), animations: 'disabled' });
        await page.goBack();
        await account.waitFor();

        const controlFixtures = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
        const assignedTitle = 'Узгодити кошторис на контролі';
        try {
            const { rows: [assignee] } = await controlFixtures.query(`INSERT INTO users (username, name, password_hash, role)
                VALUES ($1, 'Олена Тестова', 'unused-in-browser-qa', 'director') RETURNING id`, [`control_fixture_${suffix}`]);
            await controlFixtures.query(`WITH employee AS (
                INSERT INTO staff (name, department, position, role_type, is_active)
                VALUES ('Олена Тестова', 'QA', 'Animator', 'animator', true) RETURNING id
            )
            INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
            SELECT $1, id, 'Олена Тестова', 'animator', true FROM employee`, [assignee.id]);
            await controlFixtures.query(`INSERT INTO tasks (title, status, workflow_state, task_mode, visibility, owner_user_id, created_by_user_id, business_context, date)
                VALUES ($1, 'todo', 'todo', 'work', 'team', $2, $3, 'event_genix', ((NOW() AT TIME ZONE 'Europe/Kyiv')::date - 1)::text)`,
            [assignedTitle, assignee.id, session.user.id]);
        } finally {
            await controlFixtures.end();
        }
        const controlLink = page.getByRole('link', { name: /^На контролі/ });
        await controlLink.click();
        await page.waitForURL(url => url.searchParams.get('tab') === 'control');
        const controlPanel = page.locator('[data-profile-control-panel]');
        const authoredTask = controlPanel.getByRole('link', { name: assignedTitle });
        await authoredTask.waitFor();
        assert.match(await controlLink.textContent(), /На контролі 1/);
        await controlPanel.getByText('Виконує Олена Тестова').waitFor();
        assert.ok(await controlPanel.getByText(/Прострочено/).isVisible());
        assert.equal(await page.locator('[data-park-period]').count(), 0);
        await page.screenshot({ path: path.join(evidence, 'profile-control-1440.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
        const mobileNavRows = await page.locator('.profile-park-nav .profile-secondary-tabs').evaluate(nav =>
            getComputedStyle(nav).gridTemplateRows.split(' ').length);
        assert.equal(mobileNavRows, 2);
        await page.screenshot({ path: path.join(evidence, 'profile-control-390.png'), animations: 'disabled' });
        await authoredTask.click();
        await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.get('tab') === 'control' && url.searchParams.has('open'));
        await page.locator('.park-task-dialog').getByRole('heading', { name: assignedTitle, exact: true }).waitFor();
        const openedTaskId = new URL(page.url()).searchParams.get('open');
        const openedTask = await (await fetch(origin + '/api/tasks/' + openedTaskId, {
            headers: { authorization: 'Bearer ' + session.token }
        })).json();
        assert.equal(await page.locator('.park-task-dialog [data-dialog-complete]').count(),
            openedTask.drawer.actions.complete ? 1 : 0, 'dialog follows the server-derived action contract');
        await page.goBack();
        await page.locator('.park-task-dialog').waitFor({ state: 'hidden' });
        await authoredTask.waitFor();
        assert.equal(new URL(page.url()).searchParams.get('tab'), 'control');
        await page.reload();
        await authoredTask.waitFor();
        await page.getByRole('button', { name: 'Мій день', exact: true }).click();
        await page.locator('[data-park-period="today"]').waitFor();
        assert.equal(await page.getByText(assignedTitle, { exact: true }).count(), 0);
        await page.goBack();
        await authoredTask.waitFor();
        const completedFixtures = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
        try {
            await completedFixtures.query(`WITH finished AS (UPDATE tasks
                SET status = 'done', workflow_state = 'done', completed_at = NOW() AT TIME ZONE 'UTC'
                WHERE title = $1 AND created_by_user_id = $2 RETURNING id, owner_user_id, completed_at)
                INSERT INTO task_action_history (task_id, action_type, actor_user_id, actor_name_snapshot, new_value_json, created_at)
                SELECT id, 'task_completed', owner_user_id, 'Олена Тестова',
                    jsonb_build_object('status', 'done', 'ownerUserId', owner_user_id), completed_at AT TIME ZONE 'UTC'
                FROM finished`, [assignedTitle, session.user.id]);
        } finally {
            await completedFixtures.end();
        }
        await page.setViewportSize({ width: 320, height: 760 });
        // Simulate returning to the existing profile after the executor completes elsewhere.
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        const activeTab = controlPanel.getByRole('tab', { name: 'Активні' });
        const completedTab = controlPanel.getByRole('tab', { name: /Завершені/ });
        await controlPanel.getByText('Зараз немає відкритих задач на контролі.').waitFor();
        await completedTab.getByText('Нових: 1').waitFor();
        assert.doesNotMatch(await controlLink.textContent(), /Нових/, 'the profile tab shows the active count only');
        const secondDevice = await browser.newContext({ serviceWorkers: 'block' });
        try {
            await secondDevice.route('https://**/*', route => route.abort());
            await secondDevice.addInitScript(session => {
                for (const [key, value] of Object.entries({
                    pzp_token: session.token,
                    pzp_access_token: session.token,
                    pzp_current_user: JSON.stringify(session.user),
                    pzp_crm_business_context: 'event_genix'
                })) localStorage.setItem(key, value);
            }, session);
            const secondPage = await secondDevice.newPage();
            await secondPage.goto(origin + '/profile?tab=control');
            await secondPage.locator('[data-profile-control-new]:visible').first().waitFor();
            await page.bringToFront();
            await activeTab.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await completedTab.evaluate(tab => tab === document.activeElement), true);
            assert.equal(await activeTab.getAttribute('aria-selected'), 'true');
            await page.keyboard.press('Enter');
            await authoredTask.waitFor();
            assert.equal(await completedTab.getAttribute('aria-selected'), 'true');
            assert.equal(new URL(page.url()).searchParams.get('controlView'), 'completed');
            await completedTab.getByText('Нових: 1').waitFor({ state: 'hidden' });
            await controlPanel.getByText('Показано за 30 днів', { exact: true }).waitFor();
            await controlPanel.getByText(/Завершено ·/).waitFor();
            await secondPage.bringToFront();
            await secondPage.evaluate(() => window.dispatchEvent(new Event('online')));
            await secondPage.locator('[data-profile-control-new]:visible').first().waitFor({ state: 'hidden' });
            await page.bringToFront();
        } finally {
            await secondDevice.close();
        }
        await activeTab.click();
        assert.equal(await authoredTask.isVisible(), false);
        await completedTab.click();
        await authoredTask.waitFor();
        await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
        const [activeBox, completedBox] = await Promise.all([activeTab.boundingBox(), completedTab.boundingBox()]);
        assert.equal(activeBox.y, completedBox.y);
        assert.ok(activeBox.x >= 0 && completedBox.x + completedBox.width <= 320);
        assert.ok(completedBox.height >= 44);
        await controlPanel.screenshot({ path: path.join(evidence, 'profile-control-completed-320.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.evaluate(() => document.body.classList.remove('dark-mode'));
        await controlPanel.screenshot({ path: path.join(evidence, 'profile-control-completed-1440-light.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 320, height: 760 });

        await page.evaluate(() => toggleAlertsPanel());
        const completionAlert = page.locator('#alertsPanel').getByRole('link', { name: `Завершено: ${assignedTitle}` });
        await completionAlert.waitFor();
        const infoAlert = completionAlert.locator('xpath=ancestor::*[@data-alert-id][1]');
        await infoAlert.getByText('Виконав(ла): Олена Тестова', { exact: true }).waitFor();
        await infoAlert.getByText(/^Зараховано до (?:КПД основного виконавця|виконання задач основного виконавця)$/).waitFor();
        assert.equal(await infoAlert.getByText(/^Зараховано до (?:вашого КПД|виконання ваших задач)$/).count(), 0);
        assert.equal(await infoAlert.getByRole('button', { name: /Підтвердити|Створити/ }).count(), 0);
        await infoAlert.screenshot({ path: path.join(evidence, 'profile-control-completion-notification-320.png'), animations: 'disabled' });
        assert.equal(await infoAlert.getByRole('button', { name: 'Позначити сповіщення як прочитане' }).count(), 0,
            'opening «Завершені» already marked the completion as read');
        await page.reload();
        assert.equal(await page.getByRole('tab', { name: /Завершені/ }).getAttribute('aria-selected'), 'true');
        await authoredTask.waitFor();
        assert.equal(await page.locator('[data-profile-control-new]:visible').count(), 0);

        await require('./task-entry-checks').verifyTaskEntry({ origin, session, evidence, taskId: Number(workId) });
        await verifyTaskDetailActions(browser, origin, session);
        const cancelledFetches = pageErrors.tolerated();
        if (cancelledFetches.length) console.log('WebKit fetches cancelled by navigation (not page errors):', cancelledFetches.join(', '));
        assert.deepEqual(pageErrors.unexpected(), []);
        assert.deepEqual(timerRequests, [], 'Park must not load or poll the global timer');
        assert.deepEqual(gameRequests, []);
        assert.deepEqual(hermesRequests, []);
        console.log('Park local app / PostgreSQL browser: fixed board layout, legacy-link completion in My Day, keyboard undo, history restore, date reschedule, in-place editing, server action contracts, and no Park timer polling.');
    } finally {
        await browser.close();
    }
}
run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
