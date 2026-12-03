'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('owner can use mobile Task Center navigation, query state and recurring template controls', { skip: !enabled }, async t => {
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL).origin;
    const response = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.TEST_USER, password: process.env.TEST_PASS })
    });
    assert.equal(response.status, 200);
    const session = await response.json();
    const { chromium, webkit } = require('playwright');
    const narrow = process.env.TASK_CENTER_BROWSER === 'webkit';
    const browser = await (narrow ? webkit : chromium).launch();
    t.after(() => browser.close());
    const context = await browser.newContext({
        viewport: { width: narrow ? 320 : 375, height: 812 }, isMobile: true, hasTouch: true,
        locale: 'uk-UA', timezoneId: 'Europe/Kyiv', serviceWorkers: 'block', reducedMotion: 'reduce'
    });
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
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
    await page.setViewportSize({ width: 640, height: 450 });
    await page.goto(base + '/tasks?mode=overview');
    await page.locator('.task-overview').waitFor();
    await fits();
    await capture('desktop-reflow-640');
});
