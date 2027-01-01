'use strict';

// Real app, disposable database: the owner walks the whole test round by clicks, from the settings to the report.
// Run: npm run test:browser:location-rounds:isolated

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { declineNotifications, requirePlaywright } = require('./chat-threads-layout-browser-smoke');
const { pool } = require('../../db');
const roundConfig = require('../../config/locationRounds');
const { createTask } = require('../../services/taskEngine');
const { kyivNow, runLocationRounds } = require('../../services/locationRounds');
const { runLocationRoundReminders } = require('../../services/locationRoundReminders');
const { runRepairReports } = require('../../services/repairReports');
const { companyDay, loadCompanyWorkingHours } = require('../../services/companyWorkingHours');

const OUTPUT = process.env.LOCATION_ROUNDS_SHOT_DIR || path.resolve(__dirname, '../../output/location-rounds');
const { provisionRounds } = require('../helpers/location-rounds-provision');
const SIZES = [
    { name: 'phone-390-light', viewport: { width: 390, height: 844 }, mobile: true, dark: false },
    { name: 'phone-390-dark', viewport: { width: 390, height: 844 }, mobile: true, dark: true },
    { name: 'desktop-1280', viewport: { width: 1280, height: 800 }, mobile: false, dark: true }
];
const minutes = (date, count) => new Date(new Date(date).getTime() + count * 60000);

async function openPage(browser, { viewport, mobile, dark }, actor) {
    const context = await browser.newContext({ locale: 'uk-UA', viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block', deviceScaleFactor: 2 });
    await context.addInitScript(({ session, theme }) => {
        localStorage.setItem('pzp_dark_mode', theme);
        // The printer dialog would stop the page.
        window.print = () => { window.printed = document.querySelectorAll('#roundSheets svg').length; };
        if (!session || localStorage.getItem('pzp_token')) return;
        localStorage.setItem('pzp_token', session.token);
        localStorage.setItem('pzp_access_token', session.token);
        localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
        localStorage.setItem('pzp_crm_business_context', 'event_genix');
        localStorage.setItem('pzp_crm_business_context_user', String(session.user.id));
    }, { session: actor && { token: actor.token, user: actor.user }, theme: String(dark) });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.errors = [];
    page.on('pageerror', error => page.errors.push(error.message));
    return page;
}

async function run() {
    // One person walks the test mode, which stays as the way back.
    roundConfig.TEAM_ACCESS = false;
    fs.mkdirSync(OUTPUT, { recursive: true });
    const f = await createParkWorkFixture(['admin']);
    const [admin] = f.actors;
    const today = kyivNow().date;
    const at = time => new Date(`${today}T${time}:00+02:00`);
    const one = async (sql, params = []) => (await f.db.query(sql, params)).rows[0];
    const browser = await requirePlaywright().chromium.launch({ headless: true });
    const noSideways = async (page, label) => assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label} scrolls sideways`);
    try {
        // Before the operator script: no link, and the settings say why. The page itself has nothing to press.
        for (const size of SIZES) {
            const early = await openPage(browser, size, f.root);
            await early.goto(f.origin + '/tasks', { waitUntil: 'networkidle' });
            assert.equal(await early.locator('#taskCenterRoundSettings').isVisible(), false);
            await early.goto(f.origin + '/round-settings', { waitUntil: 'domcontentloaded' });
            await early.getByText('Закритого чату для обходів ще немає.').waitFor();
            await noSideways(early, `${size.name} no chat yet`);
            await early.screenshot({ path: path.join(OUTPUT, `${size.name}-0-no-chat-yet.png`) });
            await early.context().close();
        }
        assert.equal((await provisionRounds(f.db, f.root)).rowCount, 1);
        const channel = await one("SELECT id, name FROM chat_channels WHERE slug = 'location-rounds-test'");
        const places = (await f.db.query('SELECT id, name, code FROM location_round_locations ORDER BY sort_order')).rows;

        for (const [index, size] of SIZES.entries()) {
            const shot = async (page, name, options = {}) => {
                await noSideways(page, `${size.name} ${name}`);
                await page.screenshot({ path: path.join(OUTPUT, `${size.name}-${name}.png`), ...options });
            };
            await f.db.query("DELETE FROM task_kpi_reminders");
            await f.db.query("DELETE FROM repair_report_deliveries");
            await f.db.query('DELETE FROM location_round_tasks');

            // 1. Settings are reached from the task centre and switched on there.
            const page = await openPage(browser, size, f.root);
            await page.goto(f.origin + '/tasks', { waitUntil: 'domcontentloaded' });
            const link = page.locator('#taskCenterRoundSettings');
            await link.waitFor({ state: 'attached' });
            await page.waitForFunction(() => !document.getElementById('taskCenterRoundSettings').hidden);
            await declineNotifications(page);
            if (size.mobile) await page.locator('#taskCenterToolsToggle').click();
            await link.scrollIntoViewIfNeeded();
            await shot(page, '1-tasks');
            await link.click();
            await page.waitForURL('**/round-settings');
            await page.getByText('Тестовий режим. Розділ, обходи й задачі з них бачиш лише ти.').waitFor();
            const row = name => page.locator(`[data-row="${name}"]`);
            await row('when').locator('summary').click();
            await row('when').locator('[name="enabled"]').setChecked(true);
            await row('when').getByRole('button', { name: 'Зберегти' }).click();
            await page.getByText('Збережено.', { exact: true }).waitFor();
            assert.equal(await row('people').count() + await row('zones').count(), 0, 'nobody else can be chosen in the test');
            for (const kind of ['daily', 'weekly']) {
                await row(`report-${kind}`).locator('summary').click();
                await row(`report-${kind}`).locator('[name="enabled"]').setChecked(true);
                await row(`report-${kind}`).getByRole('button', { name: 'Зберегти' }).click();
                await page.waitForFunction(key => document.querySelector(`[data-row="report-${key}"] small`).textContent.includes('у закритий чат'), kind);
            }
            await shot(page, '2-settings', { fullPage: true });
            await row('qr').locator('summary').click();
            await row('qr').getByRole('button', { name: 'Надрукувати всі' }).click();
            await page.waitForFunction(() => window.printed > 0);
            assert.equal(await page.evaluate(() => window.printed), places.length);
            await page.emulateMedia({ media: 'print' });
            if (!index) await page.pdf({ path: path.join(OUTPUT, 'print-qr.pdf'), format: 'A4', printBackground: true });
            await page.emulateMedia({ media: null });

            // 2. The worker of the site makes the round.
            const round = await runLocationRounds(pool, createTask, { now: at('08:30'), onError: error => { throw error; } });
            assert.equal(round, 1);

            // 3. The camera opens the code. The first phone is signed out: the code alone closes nothing.
            const place = places[index];
            const phone = await openPage(browser, size, index ? f.root : null);
            await phone.goto(`${f.origin}/round#${place.code}`, { waitUntil: 'domcontentloaded' });
            if (!index) {
                await phone.locator('#loginForm').waitFor();
                assert.equal((await one('SELECT count(*)::int AS n FROM location_round_scans')).n, 0, 'a guest scan closes nothing');
                await shot(phone, '3-login');
                await phone.locator('#username').fill(process.env.TEST_USER);
                await phone.locator('#password').fill(process.env.TEST_PASS);
                await phone.locator('#loginForm button[type="submit"]').click();
            }
            await phone.getByRole('heading', { name: `${place.name}: закрито` }).waitFor();
            assert.equal(new URL(phone.url()).pathname + new URL(phone.url()).hash, '/round', 'the working code leaves the address bar');
            await shot(phone, '4-scanned');

            // 4. A problem from the round becomes a repair task.
            await phone.getByRole('link', { name: 'Є проблема' }).click();
            const card = phone.locator('.location-round[data-inspection-root]');
            await card.getByText('Тестовий режим: обхід і задачі з нього бачиш лише ти.').waitFor();
            await shot(phone, '5-round');
            const item = card.locator('[data-round-item]').filter({ hasText: place.name }).first();
            await item.locator('summary').click();
            await item.getByRole('button', { name: 'Є проблема' }).click();
            await item.locator('option', { hasText: f.root.user.name }).waitFor({ state: 'attached' });
            assert.equal(await item.locator('select[name="owner"] option:not([value=""])').count(), 1, 'the owner is the only person to choose');
            // Nothing is sent while the form is not filled in.
            await item.getByRole('button', { name: 'Створити задачу' }).click();
            assert.equal(await item.locator('form[data-round-problem]:invalid').count(), 1);
            await item.getByText('Полагодити', { exact: true }).click();
            await item.locator('[name="title"]').fill('Не горить лампа');
            await item.locator('[name="note"]').fill('Друга лампа від входу, миготить і гасне');
            await shot(phone, '6-problem');
            await item.getByRole('button', { name: 'Створити задачу' }).click();
            await item.getByText('Задачу створено.').waitFor();
            await card.locator('[data-round-repair]').scrollIntoViewIfNeeded();
            await shot(phone, '7-repair');

            // 5. Reminders and both reports arrive in the closed chat and nowhere else.
            const { n: elsewhere } = await one('SELECT count(*)::int AS n FROM chat_messages WHERE channel_id <> $1', [channel.id]);
            const day = companyDay(await loadCompanyWorkingHours(pool), today);
            const { task_id: taskId } = await one('SELECT task_id FROM location_round_tasks WHERE round_date = $1', [today]);
            const { deadline } = await one('SELECT deadline FROM tasks WHERE id = $1', [taskId]);
            await f.db.query('UPDATE tasks SET created_at = $2 WHERE id = $1', [taskId, minutes(day.opensAt, -60)]);
            const start = new Date(Math.max(day.opensAt, new Date(deadline)));
            for (const now of [minutes(deadline, -60), minutes(start, 1), minutes(start, 15), minutes(start, 30)]) await runLocationRoundReminders(pool, { now, channelMode: 'both' });
            await f.db.query("UPDATE repair_report_settings SET updated_at = now() - interval '30 days'");
            const monday = new Date(at('12:30').getTime() + ((8 - at('12:30').getUTCDay()) % 7) * 86400000);
            for (const now of [minutes(day.opensAt, 45), monday]) await runRepairReports(pool, { now });
            assert.equal((await one('SELECT count(*)::int AS n FROM chat_messages WHERE channel_id <> $1', [channel.id])).n, elsewhere);

            await phone.evaluate(id => localStorage.setItem('chatLastActiveChannelId', String(id)), channel.id);
            await phone.goto(f.origin + '/chat', { waitUntil: 'domcontentloaded' });
            await phone.waitForSelector(`.chat-channel-item.active[data-channel-id="${channel.id}"]`, { state: 'attached' });
            const messages = phone.locator('#chatMessages');
            await messages.getByText('Ремонт: що чекає').last().waitFor();
            await messages.getByText('Ремонт: звіт за тиждень').last().waitFor();
            await declineNotifications(phone);
            await shot(phone, '8-chat-reports');
            await messages.getByText('Час обходу минув').last().scrollIntoViewIfNeeded();
            await shot(phone, '9-chat-reminders');

            assert.deepEqual([...page.errors, ...phone.errors], []);
            await page.context().close();
            await phone.context().close();
            console.log('PASS the whole way on ' + size.name);
        }

        // Another role: no link, no settings, no scan, no chat.
        const other = await openPage(browser, SIZES[0], admin);
        await other.goto(f.origin + '/tasks', { waitUntil: 'networkidle' });
        assert.equal(await other.locator('#taskCenterRoundSettings').isVisible(), false);
        await other.goto(f.origin + '/round-settings');
        await other.getByText('Цей розділ тобі недоступний.').waitFor();
        await other.screenshot({ path: path.join(OUTPUT, 'other-role-settings.png') });
        const scans = (await one('SELECT count(*)::int AS n FROM location_round_scans')).n;
        await other.goto(`${f.origin}/round#${places[5].code}`);
        await other.getByRole('heading', { name: 'Не вдалося закрити' }).waitFor();
        await other.screenshot({ path: path.join(OUTPUT, 'other-role-scan.png') });
        assert.equal((await one('SELECT count(*)::int AS n FROM location_round_scans')).n, scans);
        console.log('PASS another role sees and closes nothing');
    } finally {
        await browser.close();
        await f.db.end();
        await pool.end();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
