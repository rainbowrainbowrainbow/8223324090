'use strict';

// Real clicks through the depremium test mode on the actual app with a Park membership account.
// Run: node scripts/run-isolated-postgres-tests.js depremium-test-browser
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const base = process.env.TEST_URL;
const output = path.resolve(__dirname, '../../output/playwright/depremium-test-mode');
const API = '/api/hr/salary/depremium-test';

async function request(route, token, method = 'GET', body, businessContext = 'event_genix') {
    const response = await fetch(new URL(route, base), {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Business-Context': businessContext, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body && JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
}

async function seed(db) {
    const actor = (await db.query('SELECT id FROM users WHERE username = $1', [process.env.TEST_USER])).rows[0];
    const organization = (await db.query("INSERT INTO organizations (slug, name) VALUES ('isolated-depremium', 'Synthetic') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [organization, actor.id]);
    for (const context of ['event_genix', 'dar']) {
        const business = (await db.query(
            `INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode)
             VALUES ($1, $2, $2, $2, 'membership') RETURNING id`, [organization, context])).rows[0].id;
        await db.query(
            `INSERT INTO business_memberships (business_id, organization_id, user_id, role, is_default)
             VALUES ($1, $2, $3, 'creator', $4)`, [business, organization, actor.id, context === 'event_genix']);
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
    const month = today.slice(0, 7);
    const staffId = (await db.query(
        `INSERT INTO staff (name, department, position, role_type, hourly_rate, rate_unit, is_active)
         VALUES ('Тестова Аніматорка', 'animators', 'Аніматор', 'animator', 150, 'hour', true) RETURNING id`)).rows[0].id;
    await db.query(
        `INSERT INTO hr_time_records (business_context, staff_id, record_date, clock_in, clock_out, total_worked_minutes, status)
         VALUES ('event_genix', $1, $2::date, $2::date + time '08:00', $2::date + time '18:00', 600, 'completed')`, [staffId, `${month}-01`]);
    await db.query(`INSERT INTO salary_adjustments (staff_id, month, type, amount, reason, status) VALUES ($1, $2, 'bonus', 300, 'Тест', 'applied'), ($1, $2, 'tip', 4200, 'Тест', 'applied')`, [staffId, month]);
    return { staffId, month };
}

async function openSalary(browser, auth, { viewport, dark = false }) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, serviceWorkers: 'block' });
    await context.route('https://www.clarity.ms/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
    await context.addInitScript(({ auth: session, dark: useDark }) => {
        localStorage.setItem('pzp_token', session.accessToken || session.token);
        localStorage.setItem('pzp_access_token', session.accessToken || session.token);
        localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
        localStorage.setItem('pzp_dark_mode', String(useDark));
    }, { auth, dark });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/hr#payroll`, { waitUntil: 'domcontentloaded' });
    // A fresh browser learns its business after the first request, and the tab then asks to reload.
    const details = page.locator('#depremiumTestPanel details');
    const retry = page.locator('[data-salary-retry]');
    await page.waitForLoadState('networkidle').catch(() => {});
    await details.or(retry).first().waitFor().catch(() => {});
    if (await retry.isVisible()) await retry.click();
    await details.waitFor().catch(async error => {
        await page.screenshot({ path: path.join(output, 'failure.png') });
        throw error;
    });
    return { context, page, errors };
}

async function assertFits(page, label) {
    const overflow = await page.evaluate(() => {
        const panel = document.querySelector('#depremiumTestPanel');
        return { panel: panel.scrollWidth - panel.clientWidth, page: document.documentElement.scrollWidth - window.innerWidth };
    });
    assert.ok(overflow.panel <= 1, `${label}: the panel scrolls sideways by ${overflow.panel}px`);
    assert.ok(overflow.page <= 1, `${label}: the page scrolls sideways by ${overflow.page}px`);
    const small = await page.locator('#depremiumTestPanel button:visible').evaluateAll(
        buttons => buttons.filter(button => button.getBoundingClientRect().height < 44).map(button => button.textContent));
    assert.deepEqual(small, [], `${label}: touch targets`);
}

async function run() {
    assert.equal(process.env.RUN_DEPREMIUM_TEST_MODE, 'true');
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(base);
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    const db = new Pool({ connectionString: target.url.toString(), ssl: target.isLocal ? false : { rejectUnauthorized: false } });
    fs.mkdirSync(output, { recursive: true });
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
        const { staffId, month } = await seed(db);
        const auth = (await request('/api/auth/login', null, 'POST', { username: process.env.TEST_USER, password: process.env.TEST_PASS })).body;
        const token = auth.accessToken || auth.token;
        assert.equal(auth.user.membershipMode, 'membership');
        const salary = async () => {
            const answer = await request(`/api/hr/salary?month=${month}`, token);
            assert.equal(answer.status, 200, JSON.stringify(answer.body));
            return { rows: answer.body.data, totals: answer.body.totals };
        };
        const before = await salary();
        // Park membership still keeps live adjustments closed; only the trial routes are new.
        const live = await request('/api/hr/salary/adjustment', token, 'POST', { staff_id: staffId, month, type: 'penalty', amount: 1, reason: 'x' });
        assert.equal(live.status, 403);
        assert.equal((await request(`${API}?month=${month}`, token, 'GET', undefined, 'dar')).status, 403);

        const desktop = await openSalary(browser, auth, { viewport: { width: 1440, height: 1000 } });
        const { page } = desktop;
        const panel = page.locator('#depremiumTestPanel');
        await panel.locator('summary').click();
        await panel.getByText('За цей місяць тестових депреміювань немає.').waitFor();
        await panel.screenshot({ path: path.join(output, 'desktop-empty.png') });

        await panel.getByRole('button', { name: '+ Спробувати депреміювання' }).click();
        const form = page.locator('.form-modal-overlay');
        await form.locator('.confirm-ok').click();
        await form.locator('.form-modal-validation-error').waitFor({ state: 'visible' });
        await form.locator('#fm_staffId').selectOption(String(staffId));
        await form.locator('#fm_templateId').selectOption('custom');
        await form.locator('#fm_reason').fill('Запізнення на свято');
        await form.locator('#fm_amount').fill('0');
        await form.locator('.confirm-ok').click();
        await form.getByText('Сума має бути цілим числом, більшим за 0').waitFor();
        await form.locator('#fm_amount').fill('500');
        await form.locator('#fm_source').selectOption('premium');
        await form.getByText('Рахуємо з премії').waitFor();
        await page.screenshot({ path: path.join(output, 'desktop-form.png') });
        await form.locator('.confirm-ok').click();
        await panel.getByRole('button', { name: 'Погодити' }).click();
        await form.locator('.confirm-ok').click();
        await panel.getByText('Як змінилася б зарплата за місяць').waitFor();
        await panel.getByText(/Зняли б з премії 300 ₴, із зарплати 200 ₴/).waitFor();
        await assertFits(page, 'desktop');
        await form.waitFor({ state: 'detached' });
        assert.deepEqual(await salary(), before);

        await panel.getByRole('button', { name: 'Налаштування' }).click();
        await form.locator('#fm_defaultSource').selectOption('premium');
        await form.locator('.confirm-ok').click();
        await form.waitFor({ state: 'detached' });
        assert.equal((await request(`${API}?month=${month}`, token)).body.data.settings.defaultSource, 'premium');
        assert.deepEqual(desktop.errors, []);
        await desktop.context.close();

        const light = await openSalary(browser, auth, { viewport: { width: 1440, height: 1000 } });
        await light.page.locator('#depremiumTestPanel summary').click();
        await light.page.screenshot({ path: path.join(output, 'desktop-light.png') });
        await light.context.close();

        for (const dark of [false, true]) {
            const phone = await openSalary(browser, auth, { viewport: { width: 390, height: 844 }, dark });
            const phonePanel = phone.page.locator('#depremiumTestPanel');
            await phonePanel.locator('summary').click();
            await assertFits(phone.page, `phone ${dark ? 'dark' : 'light'}`);
            await phonePanel.screenshot({ path: path.join(output, `phone-${dark ? 'dark' : 'light'}.png`) });
            if (dark) {
                await phonePanel.getByRole('button', { name: 'Скасувати' }).click();
                const phoneForm = phone.page.locator('.form-modal-overlay');
                await phoneForm.locator('#fm_reason').fill('Перевірка завершена');
                await phoneForm.locator('.confirm-ok').click();
                await phonePanel.getByText('Чому: Перевірка завершена').waitFor();
                assert.equal(await phonePanel.getByText('Як змінилася б зарплата за місяць').count(), 0);
            }
            assert.deepEqual(phone.errors, []);
            await phone.context.close();
        }
        const dark = await openSalary(browser, auth, { viewport: { width: 1440, height: 1000 }, dark: true });
        await dark.page.locator('#depremiumTestPanel summary').click();
        await dark.page.locator('#depremiumTestPanel').screenshot({ path: path.join(output, 'desktop-dark.png') });
        await dark.context.close();
        assert.deepEqual(await salary(), before);
        console.log('depremium test mode browser: PASS');
    } finally {
        await browser.close();
        await db.end();
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
