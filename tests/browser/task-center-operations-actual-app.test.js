'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { Pool } = require('pg');
const { businessModulesForContext } = require('../../services/businessContext');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

async function loginTaskCenter(base, credentials = { username: process.env.TEST_USER, password: process.env.TEST_PASS }) {
    const response = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials)
    });
    assert.equal(response.status, 200);
    return response.json();
}

async function openTaskCenter(t, account) {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const session = account || await loginTaskCenter(base);
    const { chromium, webkit } = require('playwright');
    const narrow = process.env.TASK_CENTER_BROWSER === 'webkit';
    const browser = await (narrow ? webkit : chromium).launch();
    t.after(() => browser.close());
    const context = await browser.newContext({
        viewport: { width: narrow ? 320 : 375, height: 812 }, isMobile: true, hasTouch: true,
        locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block', reducedMotion: 'reduce'
    });
    await context.route(url => url.origin !== base, route => route.abort());
    await context.addInitScript(({ token, user }) => {
        localStorage.setItem('pzp_token', token);
        localStorage.setItem('pzp_access_token', token);
        localStorage.setItem('pzp_current_user', JSON.stringify(user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
    }, { token: session.accessToken || session.token, user: session.user });
    const page = await context.newPage();
    async function capture(name) {
        const directory = process.env.TASK_CENTER_EVIDENCE_DIR;
        if (!directory) return;
        await mkdir(directory, { recursive: true });
        await page.screenshot({ path: path.join(directory, name + '.png'), animations: 'disabled' });
    }
    async function fits() {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }
    return { page, base, session, fits, capture };
}

test('owner can use mobile Task Center navigation, query state and recurring template controls', { skip: !enabled }, async t => {
    const { page, base, fits, capture } = await openTaskCenter(t);
    const nav = page.getByRole('navigation', { name: 'Перегляди Центру задач' });
    const pick = name => nav.getByRole('button', { name, exact: true });
    const search = page.getByRole('searchbox', { name: 'Пошук', exact: true });
    await page.goto(base + '/tasks');
    await pick('Автоматизації').waitFor();
    await page.getByRole('link', { name: 'Нова задача' }).waitFor();
    await fits();
    await capture('mobile-team');

    await page.route(url => url.pathname === '/api/tasks/overview', route => route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }), { times: 1 });
    await pick('Огляд').press('Enter');
    await page.getByText('Не вдалося завантажити огляд.', { exact: true }).waitFor();
    assert.equal(await page.locator('.task-overview-count').count(), 0);
    await page.getByRole('button', { name: 'Повторити', exact: true }).click();
    await page.locator('.task-overview-count').first().waitFor();
    assert.equal(await page.locator('.task-overview-count').count(), 6);
    await capture('mobile-overview');

    await pick('Команда').click();
    await search.fill('Реквізит');
    await page.waitForURL(url => url.searchParams.get('search') === 'Реквізит');
    assert.equal(await search.evaluate(element => element === document.activeElement), true);
    const previousTeamUrl = page.url();
    await pick('Планування').click();
    await page.waitForURL(url => url.searchParams.get('mode') === 'planning');
    assert.equal(await pick('Планування').getAttribute('aria-pressed'), 'true');
    await page.getByRole('heading', { name: 'Планування навантаження' }).waitFor();
    await page.goBack();
    await page.waitForURL(previousTeamUrl);
    assert.equal(await search.inputValue(), 'Реквізит');
    await page.reload();
    assert.equal(await search.inputValue(), 'Реквізит');
    const filters = page.getByText('Додаткові фільтри', { exact: true });
    await page.locator('[data-task-phone-filters]').click();
    await filters.click();
    assert.equal(await page.locator('[data-task-center-query="status"] option[value="todo"]').textContent(), 'До виконання');

    await page.route(url => url.pathname === '/api/task-templates', route => route.fulfill({ status: 200, json: { invalid: true } }), { times: 1 });
    await pick('Бібліотека').click();
    await page.getByText('Сервер повернув некоректний список шаблонів.', { exact: true }).waitFor();
    const loaded = page.waitForResponse(result => new URL(result.url()).pathname === '/api/task-templates' && result.status() === 200);
    await page.getByRole('button', { name: 'Повторити завантаження' }).click();
    await loaded;
    await page.locator('#tplTitle').fill('Тест · щоденний реквізит');
    await page.locator('#addTemplateBtn').click();
    const row = page.locator('#templatesList .task-card').filter({ hasText: 'Тест · щоденний реквізит' });
    await row.getByRole('button', { name: 'Редагувати' }).click();
    assert.equal(await page.locator('#tplTitle').inputValue(), 'Тест · щоденний реквізит');
    await page.locator('#tplTitle').fill('Тест · оновлений шаблон');
    await page.getByRole('button', { name: 'Зберегти зміни' }).click();
    const edited = page.locator('#templatesList .task-card').filter({ hasText: 'Тест · оновлений шаблон' });
    await edited.getByRole('button', { name: 'Призупинити' }).click();
    await edited.getByText('Пауза', { exact: true }).waitFor();
    await page.reload();
    await edited.getByRole('button', { name: 'Увімкнути' }).waitFor();
    await fits();
    await capture('mobile-library');

    await page.getByRole('link', { name: 'Нова задача' }).click();
    await page.locator('#cabinetTaskTitle').fill('Тест · ручна задача');
    await page.locator('#cabinetTaskDate').fill('2099-07-05');
    const creation = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks' && result.request().method() === 'POST');
    await page.getByRole('button', { name: 'Додати задачу', exact: true }).click();
    const created = await creation;
    assert.equal(created.ok(), true);
    const payload = await created.json();
    const taskId = payload.task.id;
    await page.goto(base + '/tasks?mode=team&queue=team&search=' + encodeURIComponent('Тест · ручна задача'));
    const entry = page.getByRole('button', { name: 'Тест · ручна задача', exact: true });
    await entry.click();
    const taskDialog = page.getByRole('dialog').filter({ hasText: 'Тест · ручна задача' });
    await taskDialog.getByText('Ще', { exact: true }).click();
    await taskDialog.getByRole('button', { name: 'Перенести', exact: true }).click();
    await taskDialog.getByLabel('Нова дата', { exact: true }).fill('2099-07-06');
    const manipulation = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/' + taskId + '/reschedule');
    await taskDialog.getByRole('button', { name: 'Перенести на обрану дату' }).click();
    assert.equal((await manipulation).status(), 200);
    await page.reload();
    await taskDialog.locator('time[datetime="2099-07-06"]').waitFor();
    assert.equal(await taskDialog.getByText('Дедлайн', { exact: true }).count(), 0);
    await capture('mobile-rescheduled-detail');
    const completion = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/' + taskId + '/complete');
    await taskDialog.getByRole('button', { name: 'Виконати', exact: true }).click();
    assert.equal((await completion).status(), 200);
});

test('admin can open a morning walkthrough from Task Center and route one repair', { skip: !enabled }, async t => {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const supervisor = await loginTaskCenter(base);
    const runId = randomUUID().slice(0, 8);
    function request(session, endpoint, { method = 'GET', data, idempotencyKey } = {}) {
        return fetch(base + '/api' + endpoint, {
            method,
            headers: {
                Authorization: 'Bearer ' + (session.accessToken || session.token),
                'X-Business-Context': 'event_genix',
                ...(data && { 'Content-Type': 'application/json' }),
                ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey })
            },
            ...(data && { body: JSON.stringify(data) })
        });
    }
    async function createUser(username, name, role, password) {
        const response = await request(supervisor, '/users', {
            method: 'POST',
            data: { username, name, role, password, businessContexts: ['event_genix'], defaultBusinessContext: 'event_genix' }
        });
        assert.equal(response.ok, true, await response.text());
    }

    const adminName = 'qa_walk_admin_' + runId;
    const password = randomUUID();
    await createUser(adminName, 'Адміністратор тестового обходу', 'admin', password);
    const owners = async () => {
        const response = await request(supervisor, '/tasks/owners?q=');
        assert.equal(response.status, 200);
        return (await response.json()).users;
    };
    let nazar = (await owners()).find(person => person.name === 'Бугера Назар');
    if (!nazar) {
        await createUser('qa_walk_owner_' + runId, 'Бугера Назар', 'senior_instructor', randomUUID());
        nazar = (await owners()).find(person => person.name === 'Бугера Назар');
    }
    assert.ok(nazar);
    const session = await loginTaskCenter(base, { username: adminName, password });
    assert.equal(session.user.role, 'admin');

    const denied = await request(session, '/tasks', {
        method: 'POST',
        data: { title: 'Звичайне призначення ' + runId, ownerUserId: nazar.id, task_mode: 'work', visibility: 'team' }
    });
    assert.equal(denied.status, 400);
    assert.equal((await denied.json()).code, 'TASK_OWNER_NOT_ASSIGNABLE');

    const { page, fits, capture } = await openTaskCenter(t, session);
    const creation = () => page.waitForResponse(result =>
        new URL(result.url()).pathname === '/api/tasks' && result.request().method() === 'POST');
    await page.goto(base + '/tasks');
    await page.getByRole('link', { name: 'Нова задача' }).click();
    await page.getByText('Додати чек-лист', { exact: true }).click();
    await page.getByRole('button', { name: 'Ранковий обхід адміністратора', exact: true }).click();
    await page.getByLabel('Назва задачі', { exact: true }).fill('Тестовий ранковий обхід ' + runId);
    const [walkResponse] = await Promise.all([
        creation(), page.getByRole('button', { name: 'Додати задачу', exact: true }).click()
    ]);
    assert.equal(walkResponse.status(), 200);
    const walk = await walkResponse.json();
    const endpoint = '/tasks/' + walk.task.id;
    await page.goto(base + walk.taskHref);
    const inspection = page.getByRole('region', { name: 'Чек-лист' });
    const items = inspection.locator('[data-inspection-item]');
    await items.nth(9).waitFor();
    assert.equal(await items.count(), 10);
    const unfinished = await request(session, endpoint + '/complete', { method: 'POST', data: {} });
    assert.equal(unfinished.status, 409);
    assert.equal((await unfinished.json()).code, 'TASK_CHECKLIST_INCOMPLETE');

    const trampoline = inspection.getByRole('group', { name: 'Батутна зона', exact: true });
    await trampoline.getByText('Є проблема', { exact: true }).click();
    const owner = trampoline.getByLabel('Відповідальний', { exact: true });
    await owner.getByRole('option', { name: 'Бугера Назар', exact: true }).waitFor({ state: 'attached' });
    assert.equal(await owner.inputValue(), String(nazar.id));
    await trampoline.getByLabel('Коротка назва поломки').fill('Сітка біля входу ' + runId);
    await trampoline.getByLabel('Що і де поламалось').fill('Пошкоджено кріплення сітки');
    const [repairResponse] = await Promise.all([
        creation(), trampoline.getByRole('button', { name: 'Створити задачу на поломку' }).click()
    ]);
    assert.equal(repairResponse.status(), 200);
    const repair = await repairResponse.json();
    const replay = await request(session, '/tasks', {
        method: 'POST',
        data: repairResponse.request().postDataJSON(),
        idempotencyKey: repairResponse.request().headers()['idempotency-key']
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).task.id, repair.task.id);

    await page.reload();
    await trampoline.getByRole('link', { name: /Сітка біля входу/ }).waitFor();
    assert.equal(await trampoline.getByRole('link').count(), 1);
    await fits();
    await capture('mobile-walkthrough-repair');
    for (const index of [0, 1, 2, 3, 4, 5, 7, 8, 9]) {
        const item = items.nth(index);
        await item.getByRole('button', { name: 'Усе гаразд', exact: true }).click();
        await item.getByText('Відмітку збережено.', { exact: true }).waitFor();
    }
    const complete = await request(session, endpoint + '/complete', { method: 'POST', data: {} });
    assert.equal(complete.status, 200);
    const repairDetail = await request(supervisor, '/tasks/' + repair.task.id);
    assert.equal(repairDetail.status, 200);
    const persisted = await repairDetail.json();
    assert.equal(persisted.ownerUserId, nazar.id);
    assert.equal(persisted.status, 'todo');
});


test('Park schedule task form supports shared and single assignments', { skip: !enabled }, async t => {
    const { page, base, session, fits, capture } = await openTaskCenter(t);
    const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    const db = new Pool({ connectionString: testDb.url.toString() });
    t.after(() => db.end());
    const { rows: [organization] } = await db.query(
        "INSERT INTO organizations (slug,name) VALUES ('qa-task-center-schedule','Schedule QA') RETURNING id"
    );
    const { rows: [park] } = await db.query(
        "INSERT INTO businesses (organization_id,context_key,label,short_label,access_mode,modules) "
        + "VALUES ($1,'event_genix','Парк','Парк','membership',$2::jsonb) "
        + "ON CONFLICT (context_key) DO UPDATE SET access_mode='membership', modules=EXCLUDED.modules RETURNING id, organization_id",
        [organization.id, JSON.stringify(businessModulesForContext('event_genix'))]
    );
    await db.query(
        "INSERT INTO organization_memberships (organization_id,user_id,role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING",
        [park.organization_id, session.user.id]
    );
    await db.query(
        "INSERT INTO business_memberships (business_id,organization_id,user_id,role) VALUES ($1,$2,$3,'creator') ON CONFLICT DO NOTHING",
        [park.id, park.organization_id, session.user.id]
    );
    const { rows: [staff] } = await db.query(
        "INSERT INTO staff (name, role_type, department, position) VALUES ('Тестовий старший кухар','head_chef','kitchen','Старший кухар') RETURNING id"
    );
    const { rows: [owner] } = await db.query(
        "INSERT INTO users (username,password_hash,name,role) VALUES ('qa_task_center_schedule','disabled-fixture-password','Тестовий старший кухар','head_chef') RETURNING id"
    );
    await db.query("INSERT INTO employee_profiles (staff_id,user_id,full_name) VALUES ($1,$2,'Тестовий старший кухар')", [staff.id, owner.id]);
    await db.query('INSERT INTO organization_memberships (organization_id,user_id) VALUES ($1,$2)', [park.organization_id, owner.id]);
    await db.query("INSERT INTO business_memberships (business_id,organization_id,user_id,role) VALUES ($1,$2,$3,'head_chef')",
        [park.id, park.organization_id, owner.id]);

    await page.goto(base + '/tasks');
    const adminNames = ['Перша тестова адміністраторка', 'Друга тестова адміністраторка'];
    for (const [index, name] of adminNames.entries()) {
        const { rows: [card] } = await db.query(
            "INSERT INTO staff (name,role_type,department,position) VALUES ($1,'admin','qa','admin') RETURNING id", [name]);
        const { rows: [account] } = await db.query(
            "INSERT INTO users (username,password_hash,name,role) VALUES ($1,'disabled-fixture-password',$2,'admin') RETURNING id",
            ['qa_shared_schedule_' + index, name]);
        await db.query('INSERT INTO employee_profiles (staff_id,user_id,full_name) VALUES ($1,$2,$3)', [card.id, account.id, name]);
        await db.query('INSERT INTO organization_memberships (organization_id,user_id) VALUES ($1,$2)', [park.organization_id, account.id]);
        await db.query("INSERT INTO business_memberships (business_id,organization_id,user_id,role) VALUES ($1,$2,$3,'admin')",
            [park.id, park.organization_id, account.id]);
    }
    const ownersRequest = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/park-schedule/owners');
    await page.getByRole('button', { name: 'Задача на графік' }).click();
    const ownersResponse = await ownersRequest;
    assert.equal(ownersResponse.status(), 200, await ownersResponse.text());
    const teamOptions = await page.getByLabel('Відповідальні за графік').locator('option').allTextContents();
    assert.equal(teamOptions.filter(option => adminNames.every(name => option.includes(name))).length, 1);
    const sharedLabel = teamOptions.find(option => adminNames.every(name => option.includes(name)));
    await page.locator('#fm_ownerUserId').selectOption({ label: sharedLabel });
    await page.locator('#fm_from').fill('2099-08-01');
    await fits();
    assert.ok((await page.locator('#fm_participants').innerText()).includes(adminNames[1]));
    await capture('mobile-shared-schedule-create');
    const phoneViewport = page.viewportSize();
    await page.setViewportSize({ width: 1366, height: 900 });
    await fits();
    assert.ok((await page.locator('#fm_ownerUserId option:checked').textContent()).includes(adminNames[1]));
    await capture('desktop-shared-schedule-create');
    await page.setViewportSize(phoneViewport);
    const sharedCreation = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/park-schedule'
        && result.request().method() === 'POST');
    await page.getByRole('button', { name: 'Створити задачу', exact: true }).click();
    const sharedResponse = await sharedCreation;
    assert.equal(sharedResponse.status(), 201);
    await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.has('open'));
    const sharedTaskId = Number(new URL(page.url()).searchParams.get('open'));
    const participants = await db.query(
        'SELECT u.name FROM users u JOIN tasks t ON t.id=$1 WHERE u.id=t.owner_user_id OR EXISTS (SELECT 1 FROM task_co_assignees ca WHERE ca.task_id=t.id AND ca.user_id=u.id)',
        [sharedTaskId]);
    for (const name of adminNames) assert.ok(participants.rows.some(user => user.name === name));

    await page.goto(base + '/tasks');
    await page.getByRole('button', { name: 'Задача на графік' }).click();
    await page.locator('#fm_ownerUserId').selectOption(String(owner.id));
    await page.locator('#fm_from').fill('2099-07-16');
    await fits();
    await capture('mobile-schedule-create');
    const manualCreation = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/park-schedule'
        && result.request().method() === 'POST');
    await page.getByRole('button', { name: 'Створити задачу', exact: true }).click();
    const manualResponse = await manualCreation;
    assert.equal(manualResponse.status(), 201);
    await page.waitForURL(url => url.pathname === '/profile' && url.searchParams.has('open'));
    const scheduleTaskId = new URL(page.url()).searchParams.get('open');
    const progress = page.getByRole('progressbar', { name: 'Заповнення графіка' });
    await progress.waitFor();
    assert.equal(await progress.getAttribute('value'), '0');
    assert.ok(Number(await progress.getAttribute('max')) >= 16);
    await page.getByText('Дати з пропусками', { exact: true }).click();
    const missingDate = page.getByRole('listitem').locator('time[datetime="2099-07-16"]');
    await missingDate.waitFor();
    assert.equal(await missingDate.textContent(), '16 липня');
    await fits();
    await capture('mobile-schedule-progress');
    const blockedWrite = page.waitForResponse(result => new URL(result.url()).pathname === '/api/tasks/' + scheduleTaskId + '/complete');
    await page.getByRole('dialog').getByRole('button', { name: 'Виконати', exact: true }).click();
    const rejected = await blockedWrite;
    assert.equal(rejected.status(), 409);
    assert.equal((await rejected.json()).code, 'TASK_SCHEDULE_INCOMPLETE');

    await page.setViewportSize({ width: 640, height: 450 });
    await page.goto(base + '/tasks?mode=overview');
    await page.locator('.task-overview').waitFor();
    await fits();
    await capture('desktop-reflow-640');
});
