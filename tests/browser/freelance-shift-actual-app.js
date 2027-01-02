'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');
const { recordAttendanceClockIn, recordAttendanceClockOut } = require('../../services/hrAttendance');
const { lockAttendanceWriteTarget } = require('../../services/attendanceWriteLock');
const { chromium, webkit } = require('../helpers/playwright')();
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

// Toolbar (K-2 A): on the phone the department chips live in the «Фільтри» sheet.
// Г8: a filled cell opens the same quick dialog as an empty one; «Детальніше» leads to the full day plan.
async function continueToFullDayPlan(page) {
    const quick = page.locator('#scheduleFreelanceStaffDialog[open]');
    const overlay = page.locator('#schModalOverlay.visible');
    await quick.or(overlay).first().waitFor({ state: 'visible' });
    if (await overlay.isVisible()) return;
    await quick.locator('[data-full-day-editor]').click();
    await overlay.waitFor({ state: 'visible' });
}

async function clickScheduleDept(page, department) {
    const chip = page.locator(`#deptFilter [data-dept="${department}"]`);
    const inSheet = !await chip.isVisible() && await page.locator('#scheduleFiltersBtn').isVisible();
    if (inSheet) await page.locator('#scheduleFiltersBtn').click();
    await chip.click();
    if (inSheet) {
        await page.locator('#scheduleFiltersPanel [data-schedule-popover-close]').click();
        await page.locator('#scheduleFiltersPanel').waitFor({ state: 'hidden' });
    }
}

// Toolbar (K-6 A): the work-mode filter lives in the «Фільтри» popover on every width.
async function setScheduleWorkMode(page, value) {
    const select = page.locator('#scheduleWorkModeFilter');
    const opened = !await select.isVisible();
    if (opened) await page.locator('#scheduleFiltersBtn').click();
    await select.selectOption(value);
    if (opened) {
        await page.locator('#scheduleFiltersPanel [data-schedule-popover-close]').click();
        await page.locator('#scheduleFiltersPanel').waitFor({ state: 'hidden' });
    }
}

async function openPeriod(card) {
    if (!await card.evaluate(node => node.open)) await card.locator(':scope > summary').press('Enter');
    const more = card.locator('[data-segment-more]');
    if (await more.count() && !await more.evaluate(node => node.open)) await more.locator(':scope > summary').click();
}

async function periodActions(card) {
    await openPeriod(card);
    return card.locator('.sch-segment-row-actions');
}

async function selectScheduleStatus(page, value) {
    await page.locator(`#schModalOverlay [data-status-switch] label:has(input[value="${value}"])`).click();
}

async function openDayReplacement(page) {
    const more = page.locator('#schPlanMore');
    if (!await more.evaluate(node => node.open)) await more.locator(':scope > summary').click();
    await page.locator('#schReplaceBtn').click();
}

async function freelanceCancelButton(card) {
    await openPeriod(card);
    return card.getByRole('button', { name: 'Скасувати фріланс-зміну' });
}

async function rejectCancellationInEditor(page, segmentId, screenshotPath) {
    const segmentIds = [segmentId].flat().map(String);
    const note = page.locator('#schNote');
    if (!await note.isVisible()) await page.locator('#schPlanExtra > summary').click();
    const memo = 'Synthetic note retained after rejection';
    await note.fill(memo);
    const reject = route => route.request().method() !== 'PUT' ? route.continue()
        : route.fulfill({ status: 409, json: {
            success: false, code: 'FREELANCE_CANCELLATION_AFTER_START', error: 'Synthetic cancellation refusal'
        } });
    await page.route('**/api/staff/schedule', reject);
    try {
        for (const id of segmentIds) {
            await (await freelanceCancelButton(page.locator(`#schSegmentsList [data-segment-id="${id}"]`))).press('Enter');
            await page.locator('.confirm-overlay[data-confirm-kind="confirm"]')
                .getByRole('button', { name: 'Позначити для скасування' }).click();
        }
        const [response] = await Promise.all([
            page.waitForResponse(res => new URL(res.url()).pathname === '/api/staff/schedule' && res.request().method() === 'PUT'),
            page.locator('#schSaveBtn').click()
        ]);
        assert.deepEqual(response.request().postDataJSON().cancelFreelanceSegmentIds, segmentIds);
        for (const id of segmentIds) await page.locator(`#schSegmentsList [data-segment-id="${id}"]`).waitFor();
        assert.equal(await note.inputValue(), memo);
        await page.waitForFunction(() => document.activeElement?.matches('#schSegmentsList .sch-segment-card > summary'));
        assert.equal(await page.locator('.sch-restored-shift-feedback')
            .filter({ hasText: 'Synthetic cancellation refusal' }).count(), segmentIds.length);
        await page.screenshot({ path: screenshotPath });
        return memo;
    } finally {
        await page.unroute('**/api/staff/schedule', reject);
    }
}

async function run() {
    assert.equal(process.env.RUN_FREELANCE_SHIFT_BROWSER, 'true');
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString(), ssl: false });
    const membership = process.env.FREELANCE_BROWSER_MEMBERSHIP === 'true';
    const engine = process.env.FREELANCE_BROWSER || 'chromium';
    assert.ok(['chromium', 'webkit'].includes(engine));
    const out = path.resolve(__dirname, '../../output/playwright', membership ? 'freelance-shift-park' : 'freelance-shift');
    fs.mkdirSync(out, { recursive: true });
    const suffix = randomUUID().slice(0, 8);
    const kyivDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
    const date = kyivDate.format(new Date());
    const laterDate = offset => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86_400_000).toISOString().slice(0, 10);
    // In the first hour of the Kyiv day, UTC is still on the previous date.
    const browserTime = new Date(Date.parse(date + 'T00:00:00Z') - 90 * 60_000);
    assert.equal(kyivDate.format(browserTime), date);
    const businesses = {};
    const login = async (role, { identity = role, deniedActions = [] } = {}) => {
        const username = `freelance_qa_${identity}_${suffix}`;
        const password = randomUUID() + randomUUID();
        const { rows: [user] } = await db.query(
            `INSERT INTO users (username, password_hash, role, name, business_contexts, default_business_context)
             VALUES ($1, $2, $3, 'Synthetic Freelance QA', ARRAY['event_genix'], 'event_genix') RETURNING id`,
            [username, await bcrypt.hash(password, 10), role]
        );
        if (membership) {
            await db.query('INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1,$2,$3)',
                [businesses.event_genix.organization_id, user.id, role === 'creator' ? 'owner' : 'member']);
            for (const [context, business] of Object.entries(businesses)) {
                await db.query(`INSERT INTO business_memberships (business_id, organization_id, user_id, role, is_default, action_denylist)
                    VALUES ($1,$2,$3,$4,$5,$6)`, [business.id, business.organization_id, user.id, role,
                    context === 'event_genix', context === 'event_genix' ? deniedActions : []]);
            }
        }
        const response = await fetch(new URL('/api/auth/login', base), {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Business-Context': 'event_genix' },
            body: JSON.stringify({ username, password })
        });
        assert.equal(response.status, 200, `Synthetic ${role} login`);
        return response.json();
    };
    const request = async (auth, route, { method = 'GET', context = 'event_genix', scope = 'single', body } = {}) => fetch(new URL(route, base), {
        method,
        ...(body && { body: JSON.stringify(body) }),
        headers: { Authorization: 'Bearer ' + (auth.accessToken || auth.token), 'X-Business-Context': context,
            'X-Business-Scope': scope, ...(body && { 'Content-Type': 'application/json' }) }
    });
    let browser;
    let restoreDayLock = null;
    let stage = 'fixture';
    try {
        if (membership) {
            const { rows: [organization] } = await db.query(`INSERT INTO organizations (slug, name)
                VALUES ('isolated-freelance-browser', 'Synthetic Freelance QA')
                ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`);
            for (const context of ['event_genix', 'dar']) {
                const { rows: [business] } = await db.query(`INSERT INTO businesses
                    (organization_id, context_key, label, short_label, access_mode)
                    VALUES ($1,$2,$2,$2,'membership') ON CONFLICT (context_key) DO NOTHING RETURNING id, organization_id`,
                [organization.id, context]);
                businesses[context] = business || (await db.query(`SELECT id, organization_id FROM businesses
                    WHERE organization_id = $1 AND context_key = $2 AND access_mode = 'membership'`, [organization.id, context])).rows[0];
                assert.ok(businesses[context], 'Use an isolated registry owned by this browser fixture');
            }
        }
        const auth = await login('creator');
        const viewer = await login('animator');
        // The journey plans days that are already past; the past-day lock (Г21) has its own tests.
        const dayLockRoute = '/api/settings/schedule-day-lock';
        const dayLockBefore = await (await request(auth, dayLockRoute)).json();
        const dayLockOff = await request(auth, dayLockRoute, { method: 'PUT', body: { enabled: false } });
        assert.equal(dayLockOff.status, 200, await dayLockOff.clone().text());
        restoreDayLock = () => request(auth, dayLockRoute, { method: 'PUT', body: { enabled: dayLockBefore.enabled !== false } });
        if (membership) assert.equal(auth.user.membershipMode, 'membership');
        const endpoint = `/api/payroll/freelance/day?date=${date}`;
        assert.equal((await request(viewer, endpoint)).status, 403, 'Schedule user cannot read rates');
        const authorized = await request(auth, endpoint);
        assert.equal(authorized.status, 200, `Payroll read in ${auth.user.membershipMode || 'compatibility'} mode`);
        if (membership) {
            stage = 'membership boundaries';
            const pay = '/api/payroll/freelance/payments';
            assert.equal((await request(auth, '/api/payroll/payment-options')).status, 403);
            assert.equal((await request(auth, pay, { method: 'POST', context: 'dar' })).status, 403);
            assert.equal((await request(auth, pay, { method: 'POST', scope: 'all' })).status, 403);
            const [owner] = (await db.query('SELECT id FROM users WHERE username = $1', [`freelance_qa_creator_${suffix}`])).rows;
            const membershipParams = [businesses.event_genix.id, owner.id];
            try {
                for (const [action, route, method] of [
                    ['view_payroll', endpoint, 'GET'],
                    ['manage_payroll_rules', '/api/payroll/freelance/rates', 'GET'],
                    ['manage_payroll_accrual', '/api/payroll/freelance/attendance', 'POST'],
                    ['confirm_payroll_payment', pay, 'POST'],
                    ['reverse_payroll_payment', '/api/payroll/freelance/reversals', 'POST']
                ]) {
                    await db.query('UPDATE business_memberships SET action_denylist = ARRAY[$3] WHERE business_id = $1 AND user_id = $2',
                        [...membershipParams, action]);
                    assert.equal((await request(auth, route, { method })).status, 403, action);
                    if (action === 'confirm_payroll_payment') {
                        assert.equal((await request(auth, '/api/payroll/freelance/payment-options')).status, 200);
                    }
                }
                await db.query('UPDATE business_memberships SET is_active = false WHERE business_id = $1 AND user_id = $2', membershipParams);
                assert.equal((await request(auth, endpoint)).status, 403);
            } finally {
                await db.query("UPDATE business_memberships SET is_active = true, action_denylist = '{}' WHERE business_id = $1 AND user_id = $2",
                    membershipParams);
            }
        }
        const staffName = `Synthetic Freelance Oleksandra Verylongsyntheticdoublefamilyname ${suffix}`;
        const { rows: [staff] } = await db.query(
            `INSERT INTO staff (name, department, position, role_type, rate_unit, hourly_rate, is_active)
             VALUES ($1, 'animators', 'Synthetic QA', 'animator', 'hour', 120, true) RETURNING id`,
            [staffName]
        );
        await db.query(
            `INSERT INTO finance_categories (name, type, business_context)
             VALUES ($1, 'expense', 'event_genix'), ($2, 'income', 'event_genix')`,
            [`Freelance expense ${suffix}`, `Freelance reversal ${suffix}`]
        );
        await db.query(
            `INSERT INTO finance_accounts (name, business_context)
             VALUES ($1, 'event_genix')`, [`Freelance account ${suffix}`]
        );
        stage = 'launch';
        browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ headless: true,
            executablePath: process.env.FREELANCE_CHROMIUM_PATH, args: ['--disable-dev-shm-usage'] });
        const context = await browser.newContext({
            viewport: { width: 1440, height: 1000 }, locale: 'uk-UA', timezoneId: 'UTC', serviceWorkers: 'block'
        });
        const initializeBrowserSession = async (browserContext, auth) => {
            browserContext.setDefaultTimeout(15_000);
            await browserContext.addInitScript(auth => {
                localStorage.setItem('pzp_token', auth.accessToken || auth.token);
                localStorage.setItem('pzp_access_token', auth.accessToken || auth.token);
                localStorage.setItem('pzp_current_user', JSON.stringify(auth.user));
                if (auth.refreshToken) localStorage.setItem('pzp_refresh_token', auth.refreshToken);
                localStorage.setItem('pzp_staff_schedule_expanded_groups', JSON.stringify(['animators']));
            }, auth);
        };
        await initializeBrowserSession(context, auth);
        const financePage = await context.newPage();
        let page = financePage;
        await page.clock.setFixedTime(browserTime);
        const setWidth = width => page.setViewportSize({ width, height: width > 768 ? 1000 : 844 });
        const assertFits = async () => {
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
                'The schedule or finance page must fit the viewport');
        };
        const saveScreenshot = async name => {
            const width = page.viewportSize().width;
            const height = await page.evaluate(() => document.documentElement.scrollHeight);
            await page.screenshot({
                path: path.join(out, name + '.png'), fullPage: true, animations: 'disabled',
                clip: { x: 0, y: 0, width, height }
            });
        };
        const moneyMenu = '#sidebarLinks [data-group-key="money"]';
        const menuFinanceSelector = `${moneyMenu} a[href="/finance"]`;
        const menuFinance = page.locator(menuFinanceSelector);
        const revealFinanceMenu = async () => {
            const moneyToggle = page.locator(`${moneyMenu} .sbn-group-head`);
            await moneyToggle.waitFor();
            if (await moneyToggle.getAttribute('aria-expanded') !== 'true') await moneyToggle.click();
            await page.locator(`${menuFinanceSelector}[aria-current="page"]`).waitFor({ state: 'visible' });
            await page.waitForFunction(selector => {
                const link = document.querySelector(selector);
                if (!link?.getClientRects().length) return false;
                link.scrollIntoView({ block: 'nearest' });
                return true;
            }, `${menuFinanceSelector}[aria-current="page"]`);
        };

        const openStandaloneScheduleControls = async currentPage => {
            if (new URL(currentPage.url()).pathname !== '/staff' || currentPage.viewportSize().width > 700) return;
            await currentPage.waitForFunction(() => document.querySelector('#staffScheduleShell')?.hasAttribute('data-mobile-schedule'));
        };

        // Г7: phones open on the team table; the day list needs an explicit tap.
        const showDayListLayout = async currentPage => {
            const dayButton = currentPage.locator('#scheduleDisplayMode [data-layout="day"]');
            if (await dayButton.isVisible() && !await currentPage.locator('#scheduleDayList').isVisible()) await dayButton.click();
        };

        // Wide screens have only the table, so there is no «Список / Таблиця» switch to press.
        const showScheduleTable = async currentPage => {
            const tableButton = currentPage.locator('#scheduleDisplayMode [data-layout="week"]');
            if (await tableButton.isVisible()) await tableButton.click();
        };

        // Г2: the phone search row is folded behind a header button until opened.
        const fillScheduleSearch = async (currentPage, value) => {
            const field = currentPage.locator('#scheduleStaffSearch');
            const toggle = currentPage.locator('#scheduleSearchToggle');
            if (await toggle.isVisible() && !await field.isVisible()) await toggle.dispatchEvent('click');
            await field.fill(value);
        };

        const openSchedule = async (workDate = date, route = '/staff') => {
            await page.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
            await openStandaloneScheduleControls(page);
            await showScheduleTable(page);
            await setScheduleWorkMode(page, 'all');
            if (await page.locator('#weekLabel').getAttribute('aria-expanded') === 'false') await page.locator('#weekLabel').click();
            await page.locator('#scheduleDateFrom').fill(workDate);
            await page.locator('#scheduleDateTo').fill(workDate);
            await page.locator('#applyScheduleRangeBtn').click();
            await page.locator('#scheduleWrapper[aria-busy="false"]:not([inert])').waitFor();
            await clickScheduleDept(page, 'animators');
            const toggle = page.locator('[data-schedule-group-toggle="animators"]');
            if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
            const cell = page.locator(`.sch-cell[data-staff="${staff.id}"][data-date="${workDate}"]`).first();
            await cell.waitFor().catch(async error => {
                const visibleDates = await page.locator(`.sch-cell[data-staff="${staff.id}"]`)
                    .evaluateAll(cells => cells.map(node => node.dataset.date));
                const shownRange = await Promise.all(['#scheduleDateFrom', '#scheduleDateTo']
                    .map(selector => page.locator(selector).inputValue()));
                throw new Error(`Schedule range ${shownRange.join('–')}, visible staff dates ${visibleDates.join(', ')}: ${error.message}`);
            });
            return cell;
        };
        if (membership && !process.env.FREELANCE_FIRST_DATE_ONLY) {
            stage = 'replace a scheduled shift from its day card';
            const scheduleAdmin = await login('admin', {identity:'park_schedule_admin'});
            const adminContext = await browser.newContext({viewport:{width:1440,height:900}, locale:'uk-UA',
                timezoneId:'Europe/Kyiv', serviceWorkers:'block'});
            await initializeBrowserSession(adminContext, scheduleAdmin);
            page = await adminContext.newPage();
            await page.clock.setFixedTime(browserTime);
            const workDate = laterDate(41);
            const { rows: [replacement] } = await db.query(
                "INSERT INTO staff (name, department, position, role_type, is_active, rate_unit, hourly_rate) VALUES ($1,'animators','QA','animator',true,'hour',120) RETURNING id",
                ['Катерина (демо) ' + suffix]
            );
            // Older schedules contain a day entry without a synchronized HR plan.
            await db.query("INSERT INTO staff_schedule (staff_id,date,status,profession_key,shift_start,shift_end) VALUES ($1,$2,'working','animator','09:00','13:00')",
                [staff.id,workDate]);
            const cell = await openSchedule(workDate);
            await cell.scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(out, 'replacement-before.png') });
            await cell.press('Enter');
            await continueToFullDayPlan(page);
            const extra = page.locator('#schPlanMore');
            if (!await extra.evaluate(el => el.open)) await extra.locator(':scope > summary').click();
            const availability = page.waitForResponse(res => res.url().endsWith('/replace') && res.request().postDataJSON()?.preview === true);
            await page.locator('#schReplaceBtn').click();
            const initialAvailability = await availability;
            const initialList = await initialAvailability.json();
            assert.equal(initialAvailability.status(),200,JSON.stringify(initialList));
            assert.ok(initialList.candidates.some(row => Number(row.staffId) === replacement.id && !row.conflict));
            const modal = page.locator('#scheduleTransferDialog');
            await modal.getByLabel('Кого поставити').selectOption(String(replacement.id));
            await modal.locator('[data-transfer-note] summary').click();
            await modal.getByLabel('Причина', {exact:true}).fill('Погоджено з командою (демо)');
            await modal.getByRole('button', { name: 'Зберегти заміну' }).click();
            await page.locator('#schModalOverlay').waitFor({state:'hidden'});
            await openSchedule(workDate);
            const assigned = page.locator('.sch-cell[data-staff="' + replacement.id + '"][data-date="' + workDate + '"]').first();
            // Redesigned cell (2026-12-11): compact time on the cell, the full range in its aria-label.
            assert.match(await assigned.innerText(), /09–13/);
            assert.match(await assigned.getAttribute('aria-label'), /09:00–13:00/);
            await assigned.locator('.sch-replacement-badge').waitFor();
            const reason = await db.query('SELECT replacement_reason FROM hr_shifts WHERE staff_id=$1 AND shift_date=$2',[replacement.id,workDate]);
            assert.equal(reason.rows[0].replacement_reason,'Погоджено з командою (демо)');
            await assigned.scrollIntoViewIfNeeded();
            await page.screenshot({ path: path.join(out, 'replacement-after.png') });

            stage = 'add freelance beside an existing shift from the schedule row';
            await clickScheduleDept(page, 'all');
            const scheduleWrites = [];
            const countAddRequest = req => {
                if (new URL(req.url()).pathname === '/api/staff/schedule' && req.method() === 'PUT') scheduleWrites.push(req.postDataJSON());
            };
            page.on('request', countAddRequest);
            // Г18: «+ фріланс» sits next to the department name; the dialog asks for the date.
            const addFreelance = page.locator('#scheduleFreelanceAdd-animators');
            await addFreelance.press('Enter');
            const picker = page.getByRole('dialog', {name: 'Додати фріланс'});
            await picker.locator('#scheduleFreelanceDate').fill(workDate);
            await picker.getByRole('searchbox').click();
            await picker.locator('input[value="' + replacement.id + '"]').check();
            assert.match(await picker.locator('[data-existing-shifts]').innerText(), /09–13 /);
            assert.equal(await picker.locator('[name="workMode"]').inputValue(), 'freelance');
            await picker.getByLabel('Початок').fill('14:00');
            await picker.getByLabel('Завершення').fill('18:00');
            await picker.getByRole('button', {name:'Зберегти зміну'}).click();
            await picker.waitFor({state:'hidden'});
            page.off('request',countAddRequest);
            assert.equal(scheduleWrites.length,1);
            assert.equal(scheduleWrites[0].date,workDate);
            assert.equal(await page.locator('#schModalOverlay').isVisible(),false);
            console.log('A · park admin · one add dialog, zero repeated fields, one PUT');
            await openSchedule(workDate);
            await assigned.press('Enter');
            const blocks = page.locator('#schSegmentsList .sch-segment-card');
            assert.equal(await blocks.count(), 2);
            assert.deepEqual(await blocks.locator('[data-segment-field="work-mode"]').evaluateAll(inputs => inputs.map(el => el.value)), ['regular','freelance']);
            assert.deepEqual(await blocks.locator('[data-segment-field="start"]').evaluateAll(inputs => inputs.map(el => el.value)), ['09:00','14:00']);
            assert.deepEqual(await blocks.locator('[data-segment-field="end"]').evaluateAll(inputs => inputs.map(el => el.value)), ['13:00','18:00']);
            await page.screenshot({path:path.join(out, 'freelance-with-regular-after-reload.png')});
            await page.locator('#schCancelBtn').click();

            stage = 'transfer 12–14 within one shift, preserving a disjoint shift';
            const transferDate = laterDate(42);
            let candidatePlan;
            const {rows:[busy, adjacent]} = await db.query("INSERT INTO staff (name,department,position,role_type,is_active) VALUES ($1,'animators','QA','animator',true),($2,'animators','QA','animator',true) RETURNING id",
                ['Зайнята до 15 · демо ' + suffix,'Суміжна зміна · демо ' + suffix]);
            for (const [id, from, to] of [[staff.id,'09:00','18:00'], [replacement.id,'08:00','10:00'],
                [busy.id,'10:00','15:00'],[adjacent.id,'10:00','14:00']]) {
                const seeded = await request(auth, '/api/staff/schedule', {method:'PUT', body:{
                    staffId:id, date:transferDate, status:'working', primaryProfessionKey:'animator',
                    segments:[{professionKey:'animator', workMode:'regular', shiftStart:from, shiftEnd:to}]
                }});
                const seededPlan = await seeded.json();
                assert.equal(seeded.status, 200, JSON.stringify(seededPlan));
                if (id === replacement.id) candidatePlan = seededPlan.data;
            }
            const {rows:[nightWorker, onLeave, sickWorker]} = await db.query("INSERT INTO staff(name,department,position,role_type,is_active) SELECT name,'animators','QA','animator',true FROM unnest($1::text[]) name RETURNING id",
                [['Нічна зміна · демо ','Відпустка · демо ','Лікарняний · демо '].map(label => label + suffix)]);
            for (const payload of [
                {staffId:nightWorker.id,date:laterDate(41),status:'working',primaryProfessionKey:'animator',segments:[{professionKey:'animator',shiftStart:'22:00',shiftEnd:'15:00'}]},
                {staffId:onLeave.id,date:transferDate,status:'vacation',segments:[]},
                {staffId:sickWorker.id,date:transferDate,status:'sick',segments:[]}
            ]) {
                const seeded = await request(auth,'/api/staff/schedule',{method:'PUT',body:payload});
                assert.equal(seeded.status,200,await seeded.text());
            }
            const originalCell = await openSchedule(transferDate);
            await originalCell.click();
            await continueToFullDayPlan(page);
            const expandBlock = async index => {
                const card = page.locator('#schSegmentsList .sch-segment-card').nth(index);
                if (!await card.evaluate(node => node.open)) await card.locator(':scope > summary').click();
            };
            await expandBlock(0);
            await openDayReplacement(page);
            await modal.getByLabel('Тільки частину').check();
            await modal.getByLabel('Початок', {exact:true}).fill('14:00');
            await modal.getByLabel('Кого поставити').focus();
            await modal.locator('option[value="' + adjacent.id + '"]:enabled').waitFor({state:'attached'});
            assert.match(await modal.locator('option[value="' + busy.id + '"]:disabled').innerText(),/10:00–15:00/);
            assert.ok(await modal.locator('option[value="' + replacement.id + '"]').isEnabled());
            for (const [id, reason] of [[nightWorker.id,'22:00–15:00'],[onLeave.id,'Відпустка'],[sickWorker.id,'Лікарняний']]) {
                assert.ok((await modal.locator('option[value="' + id + '"]:disabled').innerText()).includes(reason));
            }
            await modal.screenshot({path:path.join(out, 'admin-candidates-14-18.png')});
            await modal.getByLabel('Початок', {exact:true}).fill('12:00');
            await modal.getByLabel('Завершення', {exact:true}).fill('14:00');
            await modal.getByLabel('Кого поставити').selectOption(String(replacement.id));
            const preview = modal.locator('[data-transfer-preview] li');
            assert.deepEqual((await preview.allTextContents()).map(row => row.split(' · ')[0]), ['09:00–12:00','12:00–14:00','14:00–18:00']);
            await modal.screenshot({path:path.join(out, 'segment-transfer-preview.png')});
            const concurrent = await request(auth, '/api/staff/schedule', {method:'PUT',body:{
                staffId:replacement.id, date:transferDate, status:'working', primaryProfessionKey:'animator',
                expectedUpdatedAt:candidatePlan.planUpdatedAt, segments:candidatePlan.segments.map(item => ({...item,shiftStart:'08:15'}))
            }});
            assert.equal(concurrent.status,200,await concurrent.text());
            const rejected = page.waitForResponse(res => res.url().endsWith('/replace') && !res.request().postDataJSON().preview);
            await modal.getByRole('button',{name:'Зберегти заміну'}).click();
            assert.equal((await rejected).status(),409);
            await modal.getByRole('button',{name:'Оновити доступність'}).click();
            await modal.getByLabel('Кого поставити').selectOption(String(replacement.id));
            const transferWrite = page.waitForResponse(res => res.url().endsWith('/replace') && !res.request().postDataJSON().preview);
            await modal.getByRole('button', {name:'Зберегти заміну'}).click();
            const transferred = await transferWrite;
            assert.equal(transferred.status(), 200, await transferred.text());
            await modal.waitFor({state:'hidden'});
            await openSchedule(transferDate);
            await originalCell.click();
            await continueToFullDayPlan(page);
            const verifiedHours = () => page.locator('#schSegmentsList [data-period-title]').allTextContents();
            assert.deepEqual(await verifiedHours(), ['09:00–12:00','14:00–18:00']);
            await page.locator('#schCancelBtn').click();
            await page.locator('.sch-cell[data-staff="' + replacement.id + '"][data-date="' + transferDate + '"]').first().click();
            await continueToFullDayPlan(page);
            assert.deepEqual(await verifiedHours(), ['08:15–10:00','12:00–14:00']);
            assert.equal(await page.locator('#schSegmentsList .sch-segment-card').first().getAttribute('data-segment-id'),
                String(candidatePlan.segments[0].id));
            await page.screenshot({path:path.join(out,'admin-transfer-after-reload.png')});
            console.log('B/C · park admin · candidate conflicts, preview, concurrent edit, retry and persisted intervals passed');
            await page.locator('#schCancelBtn').click();

            stage = 'move just the second remaining block';
            await originalCell.click();
            await continueToFullDayPlan(page);
            await expandBlock(1);
            await openDayReplacement(page);
            await modal.getByLabel('Кого поставити').selectOption(String(replacement.id));
            assert.deepEqual((await preview.allTextContents()).map(row => row.split(' · ')[0]), ['09:00–12:00','14:00–18:00']);
            await modal.getByRole('button',{name:'Скасувати'}).click();
            assert.deepEqual(await verifiedHours(), ['09:00–12:00','14:00–18:00']);
            await openDayReplacement(page);
            await modal.getByLabel('Кого поставити').selectOption(String(replacement.id));
            await modal.getByRole('button',{name:'Зберегти заміну'}).press('Enter');
            await modal.waitFor({state:'hidden'});
            await openSchedule(transferDate);
            await originalCell.click();
            await continueToFullDayPlan(page);
            assert.deepEqual(await verifiedHours(), ['09:00–12:00']);
            await page.locator('#schCancelBtn').click();
            stage = 'find the Saturday reception shift on the phone';
            const saturday = laterDate((6 - new Date(date + 'T12:00:00Z').getUTCDay() + 7) % 7);
            const {rows:[desk]} = await db.query("INSERT INTO staff(name,department,position,role_type,is_active) VALUES($1,'admin','QA','reception',true) RETURNING id",
                ['Оля · тестова рецепція ' + suffix]);
            const deskPlan = await request(auth, '/api/staff/schedule', {method:'PUT',body:{staffId:desk.id,date:saturday,
                status:'working',primaryProfessionKey:'reception',segments:[{professionKey:'reception',shiftStart:'16:00',shiftEnd:'20:00'}]}});
            assert.equal(deskPlan.status,200,await deskPlan.text());
            await page.setViewportSize({width:390,height:844});
            await page.reload();
            await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
            await openStandaloneScheduleControls(page);
            await showDayListLayout(page);
            const dayList = page.locator('#scheduleDayList');
            await dayList.waitFor();
            await clickScheduleDept(page, 'reception');
            if (!await dayList.locator('[data-day-strip] [data-day="' + saturday + '"]').count()) {
                if (await page.locator('#weekLabel').getAttribute('aria-expanded') === 'false') await page.locator('#weekLabel').click();
                await page.locator('#scheduleDateFrom').fill(saturday);
                await page.locator('#scheduleDateTo').fill(saturday);
                await page.locator('#applyScheduleRangeBtn').click();
            }
            await dayList.locator('[data-day-strip] [data-day="' + saturday + '"]').click();
            const receptionRow = dayList.locator('[data-day-staff="' + desk.id + '"]');
            // Day list: the staff name precedes the saved reception shift label and its compact hours.
            assert.match(await receptionRow.innerText(), /^Оля · тестова рецепція [^\r\n]+\r?\nРецепція · Призначена · 16–20(?:\r?\n|$)/);
            await receptionRow.scrollIntoViewIfNeeded();
            await page.screenshot({path:path.join(out,'admin-saturday-reception-390.png')});
            await receptionRow.press('Enter');
            const mobileEditor = page.locator('#scheduleFreelanceStaffDialog[open]');
            assert.equal(await mobileEditor.locator('[name="shiftStart"]').inputValue(), '16:00');
            await mobileEditor.screenshot({path:path.join(out,'admin-edit-saturday-390.png')});
            await mobileEditor.locator('[name="shiftEnd"]').fill('20:30');
            await mobileEditor.getByRole('button', {name:'Зберегти зміну'}).click();
            await mobileEditor.waitFor({state:'hidden'});
            assert.match(await receptionRow.innerText(), /16:00–20:30/);
            await receptionRow.press('Enter');
            await mobileEditor.press('Escape');
            assert.equal(await receptionRow.evaluate(node => node === document.activeElement),true);
            assert.equal(await dayList.getAttribute('data-selected-date'),saturday);
            stage = 'partial transfer between two pre-existing unsynchronized days';
            const legacyDate = laterDate(62);
            const {rows:[legacy]} = await db.query(
                "INSERT INTO staff_schedule(staff_id,date,status,profession_key,shift_start,shift_end) VALUES ($1,$2,'working','animator','09:00','17:00'), ($3,$2,'working','animator','07:00','08:00') RETURNING id",
                [staff.id,legacyDate,replacement.id]);
            const legacyUrl = '/api/staff/schedule/' + legacy.id + '/replace';
            const legacySelection = {segmentId:0,start:'12:00',end:'14:00'};
            const proposed = await request(scheduleAdmin,legacyUrl,{method:'POST',body:{preview:true,
                replacement_staff_id:replacement.id,staff:[replacement.id],selection:legacySelection}});
            const proposal = await proposed.json();
            assert.equal(proposed.status,200,JSON.stringify(proposal));
            assert.equal(proposal.candidates[0].conflict,null);
            assert.equal((await db.query('SELECT id FROM hr_shifts WHERE staff_id=ANY($1::int[]) AND shift_date=$2',
                [[staff.id,replacement.id],legacyDate])).rowCount,0);
            const legacyResponse = await request(scheduleAdmin,legacyUrl,{method:'POST',body:{
                replacement_staff_id:replacement.id,selection:{...legacySelection,version:proposal.version,
                    destinationVersion:proposal.candidates[0].version}}});
            const legacyResult = await legacyResponse.json();
            assert.equal(legacyResponse.status,200,JSON.stringify(legacyResult));
            const hours = plan => plan.segments.map(item => [item.shiftStart,item.shiftEnd]);
            assert.deepEqual(hours(legacyResult.original),[['09:00','12:00'],['14:00','17:00']]);
            assert.deepEqual(hours(legacyResult.data),[['07:00','08:00'],['12:00','14:00']]);
            await adminContext.close();
            page = financePage;
        }
        if (process.env.EG_FREELANCE_CANCELLATION_ONLY !== '1' && process.env.FREELANCE_FIRST_DATE_ONLY !== '1') {
            stage = 'compact day editor and draft';
            const focusOnly = process.env.EG_DAY_PLAN_EDITOR_ONLY === '1';
            const workDate = laterDate(focusOnly ? 7 : 24);
            await db.query('UPDATE staff SET name = $2, secondary_professions = $3 WHERE id = $1',
              [staff.id, 'Олена Коваль (демо)', JSON.stringify(['trampoline_instructor'])]);
            const initial = await request(auth, '/api/staff/schedule', {
                method: 'PUT',
                body: {
                    staffId: staff.id,
                    date: workDate,
                    status: 'working',
                    primaryProfessionKey: 'animator',
                    segments: [
                        { workMode: 'regular', professionKey: 'animator', shiftStart: '09:00', shiftEnd: '11:00' },
                        { workMode: 'freelance', professionKey: 'trampoline_instructor', shiftStart: '12:00', shiftEnd: '16:00' }
                    ]
                }
            });
            assert.equal(initial.status, 200);
            const ids = (await initial.json()).data.segments.map(segment => String(segment.id));
            await setWidth(320);
            await (await openSchedule(workDate, '/staff')).press('Enter');
            // The animators row opens its own regular shift only; the trampoline freelance stays listed as other work.
            const ownShift = page.locator('#scheduleFreelanceStaffDialog[open]');
            await ownShift.waitFor();
            assert.deepEqual([await ownShift.locator('[name="shiftStart"]').inputValue(),
                await ownShift.locator('[name="shiftEnd"]').inputValue()], ['09:00', '11:00']);
            await continueToFullDayPlan(page);
            const list = page.locator('#schSegmentsList');
            const cards = list.locator('.sch-segment-card');
            const save = page.locator('#schSaveBtn');
            const close = page.locator('#schCancelBtn');
            const period = index => cards.nth(index).locator(':scope > summary');
            const note = index => cards.nth(index).locator('[data-segment-field="note"]');
            await period(1).waitFor();
            assert.deepEqual(await list.locator('.sch-segment-card[open]').evaluateAll(nodes => nodes.map(node => node.dataset.segmentId)),
                [ids[0]], 'The day plan opens on the shift the manager came from');
            await period(0).press('Enter');
            assert.equal(await list.locator('.sch-segment-card[open]').count(), 0);
            assert.equal(await save.isVisible(), false);
            const visible = await list.evaluate(el => {
                const bounds = el.closest('.sch-modal-scroll').getBoundingClientRect();
                return [...el.querySelectorAll('.sch-period-title')].every(row => {
                    const rect = row.getBoundingClientRect();
                    return rect.top >= bounds.top && rect.bottom <= bounds.bottom && rect.height >= 44;
                });
            });
            assert.ok(visible, 'Both full-size period headers fit before scrolling');
            await page.screenshot({ path: path.join(out, 'current-320.png'), animations: 'disabled' });
            await period(1).press('Enter');
            await openPeriod(cards.nth(1));
            await note(1).fill('Чернетка другого періоду');
            await period(0).press('Enter');
            assert.equal(await list.locator('.sch-segment-card[open]').count(), 1);
            await openPeriod(cards.nth(0));
            await note(0).fill('Перша примітка');
            await period(1).press('Enter');
            assert.equal(await note(1).inputValue(), 'Чернетка другого періоду');
            assert.equal(await note(0).inputValue(), 'Перша примітка');
            assert.equal(await list.getByRole('button', { name: /Перемістити (вище|нижче)/ }).count(), 0,
                'day plan keeps blocks in time order without manual reordering');
            const add = page.locator('#schModalOverlay').getByRole('button', { name: 'Додати зміну', exact:true });
            await add.press('Space');
            const draft = cards.nth(2);
            const start = draft.locator('[data-segment-field="start"]');
            const end = draft.locator('[data-segment-field="end"]');
            assert.equal(await start.inputValue(), '16:00');
            assert.equal(await end.inputValue(), '');
            assert.equal(await draft.locator('[data-end-date]').textContent(), '');
            assert.equal(await end.getAttribute('aria-invalid'), null);
            assert.equal(await save.isDisabled(), true);
            assert.equal(await end.evaluate(el => el === document.activeElement), true);
            await page.screenshot({ path: path.join(out, 'add-period-320.png'), animations: 'disabled' });
            await start.fill('15:30');
            await end.fill('17:00');
            assert.match(await draft.locator('[data-field-error="start"]').textContent(), /Перетинається зі зміною 12:00–16:00/);
            await (await periodActions(draft)).getByRole('button', { name: 'Прибрати зміну' }).click();

            const cancel = await freelanceCancelButton(cards.nth(1));
            assert.equal(await cards.nth(1).locator('.sch-period-menu').count(), 0);
            await cancel.scrollIntoViewIfNeeded();
            assert.ok((await cancel.boundingBox()).height >= 44);
            await page.screenshot({ path: path.join(out, 'cancel-action-320.png'), animations: 'disabled' });
            await cancel.click();
            const confirm = page.locator('.confirm-overlay[data-confirm-kind="confirm"]');
            const confirmAction = confirm.getByRole('button', { name: 'Позначити для скасування' });
            await confirmAction.waitFor();
            await page.screenshot({ path: path.join(out, 'confirm-cancel-320.png'), animations: 'disabled' });
            await confirmAction.click();
            const restore = list.getByRole('button', { name: 'Повернути зміну' });
            await restore.waitFor();
            assert.equal(await restore.evaluate(el => el === document.activeElement), true);
            await confirm.waitFor({ state: 'hidden' });
            await page.screenshot({ path: path.join(out, 'staged-cancel-320.png'), animations: 'disabled' });
            await restore.press('Enter');
            assert.equal(await cards.nth(1).getAttribute('data-segment-id'), ids[1]);

            await close.press('Enter');
            const continueEditing = confirm.getByRole('button', { name: 'Продовжити редагування' });
            await continueEditing.waitFor();
            await page.waitForFunction(button => button === document.activeElement, await continueEditing.elementHandle());
            await page.screenshot({ path: path.join(out, 'discard-draft-320.png'), animations: 'disabled' });
            await continueEditing.press('Enter');
            assert.equal(await note(1).inputValue(), 'Чернетка другого періоду');
            const writes = [];
            const isSaveRequest = req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/staff/schedule';
            const trackSave = req => {
                if (isSaveRequest(req)) writes.push(req);
            };
            page.on('request', trackSave);
            const [saved] = await Promise.all([
                page.waitForResponse(response => isSaveRequest(response.request())),
                save.click()
            ]);
            await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
            page.off('request', trackSave);
            assert.equal(writes.length, 1);
            assert.equal(saved.status(), 200);
            assert.deepEqual((await saved.json()).data.segments.map(segment => String(segment.id)), ids);
            await (await openSchedule(workDate, '/staff')).press('Enter');
            await continueToFullDayPlan(page);
            assert.equal(await note(1).inputValue(), 'Чернетка другого періоду');
            assert.equal(await save.isVisible(), false);
            await close.click();
            await db.query("UPDATE staff SET name = $2, secondary_professions = '[]' WHERE id = $1", [staff.id, staffName]);
            if (focusOnly) return;
        }
        if (process.env.EG_FREELANCE_CANCELLATION_ONLY === '1') {
            stage = 'focused cancellation and recovery';
            const future = laterDate(7);
            const scheduleUrl = '/api/staff/schedule';
            const body = { staffId: staff.id, date: future, status: 'working', primaryProfessionKey: 'animator' };
            const initial = await request(auth, scheduleUrl, { method: 'PUT', body: { ...body, segments: [
                { workMode: 'regular', professionKey: 'animator', shiftStart: '09:00', shiftEnd: '11:00' },
                { workMode: 'freelance', professionKey: 'animator', shiftStart: '14:00', shiftEnd: '17:00' },
                { workMode: 'freelance', professionKey: 'animator', shiftStart: '18:00', shiftEnd: '19:00' }
            ] } });
            assert.equal(initial.status, 200, await initial.clone().text());
            const { data: entry } = await initial.json();
            const [regular, freelance, laterFreelance] = entry.segments;
            const terms = await request(auth, '/api/payroll/freelance/terms', { method: 'POST', body: {
                staffId: staff.id, date: future, segmentId: freelance.id, rateUnit: 'hour', rate: '120', reason: 'Synthetic QA'
            } });
            assert.equal(terms.status, 201, await terms.clone().text());
            for (const [route, width] of [['/staff', 1440], ['/staff', 320]]) {
                await setWidth(width);
                await (await openSchedule(future, route)).press('Enter');
                await continueToFullDayPlan(page);
                const memo = await rejectCancellationInEditor(page, freelance.id,
                    path.join(out, `freelance-cancellation-rejected-draft-${width}.png`));
                const updatedNote = `${memo} (${width})`;
                await page.locator('#schNote').fill(updatedNote);
                const [saved] = await Promise.all([
                    page.waitForResponse(response => new URL(response.url()).pathname === scheduleUrl && response.request().method() === 'PUT'),
                    page.locator('#schSaveBtn').click()
                ]);
                assert.equal(saved.status(), 200, await saved.text());
                assert.equal(saved.request().postDataJSON().cancelFreelanceSegmentIds, undefined);
                assert.equal(saved.request().postDataJSON().note, updatedNote);
                await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
            }
            const getPlan = async () => (await (await request(auth, `${scheduleUrl}?from=${future}&to=${future}`)).json())
                .data.find(plan => plan.staff_id === staff.id);
            await db.query(`INSERT INTO hr_time_records (staff_id, record_date, clock_in, status, business_context)
                VALUES ($1, $2, ($2::date + time '09:00') AT TIME ZONE 'Europe/Kyiv', 'present', 'event_genix')`,
            [staff.id, future]);
            const current = await getPlan();
            await (await openSchedule(future, '/staff')).press('Enter');
            await continueToFullDayPlan(page);
            const cancelAction = await freelanceCancelButton(page.locator(`#schSegmentsList [data-segment-id="${freelance.id}"]`));
            await cancelAction.scrollIntoViewIfNeeded();
            assert.equal(await page.locator('#schSaveBtn').isVisible(), false);
            await page.screenshot({ path: path.join(out, 'direct-cancel-action-320.png'), animations: 'disabled' });
            await cancelAction.click();
            const confirm = page.locator('.confirm-overlay[data-confirm-kind="confirm"]');
            const keep = confirm.getByRole('button', { name: 'Залишити зміну' });
            await page.waitForFunction(button => button === document.activeElement, await keep.elementHandle());
            await page.keyboard.press('Escape');
            await confirm.waitFor({ state: 'hidden' });
            assert.equal(await cancelAction.evaluate(button => button === document.activeElement), true);
            assert.deepEqual((await getPlan()).segments.map(segment => segment.id), current.segments.map(segment => segment.id));

            await cancelAction.press('Enter');
            const confirmCancellation = confirm.getByRole('button', { name: 'Скасувати зміну', exact: true });
            await confirmCancellation.waitFor();
            await page.screenshot({ path: path.join(out, 'direct-cancel-confirm-320.png'), animations: 'disabled' });
            const [cancelled] = await Promise.all([
                page.waitForResponse(res => new URL(res.url()).pathname === scheduleUrl && res.request().method() === 'PUT'),
                confirmCancellation.click()
            ]);
            assert.equal(cancelled.status(), 200, await cancelled.text());
            assert.deepEqual(cancelled.request().postDataJSON().cancelFreelanceSegmentIds, [String(freelance.id)]);
            assert.equal(cancelled.request().postDataJSON().expectedUpdatedAt, current.planUpdatedAt);
            await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
            const remaining = await getPlan();
            assert.deepEqual(remaining.segments.map(segment => String(segment.id)), [String(regular.id), String(laterFreelance.id)]);
            assert.equal(remaining.note, current.note);
            assert.equal((await db.query('SELECT clock_in FROM hr_time_records WHERE staff_id = $1 AND record_date = $2',
                [staff.id, future])).rows[0].clock_in instanceof Date, true);
            const { id: previousId, ...cancelledSlot } = freelance;
            const reassign = segments => request(auth, scheduleUrl, { method: 'PUT',
                body: { ...body, expectedUpdatedAt: remaining.planUpdatedAt, segments: [regular, laterFreelance, ...segments] } });
            const differentSlot = await reassign([{ ...cancelledSlot, shiftEnd: '18:00' }]);
            assert.equal(differentSlot.status, 409);
            assert.equal((await differentSlot.json()).code, 'FREELANCE_PLAN_IN_USE');
            const restored = await reassign([cancelledSlot]);
            assert.equal(restored.status, 200, await restored.clone().text());
            const { data: restoredPlan } = await restored.json();
            assert.notEqual(String(restoredPlan.segments[1].id), String(previousId));

            const onlyFreelanceDate = laterDate(10);
            const onlyFreelance = await request(auth, scheduleUrl, { method: 'PUT', body: {
                ...body, date: onlyFreelanceDate, segments: [
                    { workMode: 'freelance', professionKey: 'animator', shiftStart: '14:00', shiftEnd: '17:00' },
                    { workMode: 'freelance', professionKey: 'animator', shiftStart: '18:00', shiftEnd: '19:00' }
                ]
            } });
            assert.equal(onlyFreelance.status, 200, await onlyFreelance.clone().text());
            const { data: onlyFreelancePlan } = await onlyFreelance.json();
            const ids = onlyFreelancePlan.segments.map(segment => String(segment.id));
            await (await openSchedule(onlyFreelanceDate, '/staff')).press('Enter');
            const status = page.locator('#schStatus');
            const originalStatus = await status.inputValue();
            const allCancelledMemo = await rejectCancellationInEditor(page, ids,
                path.join(out, 'freelance-cancellation-rejected-last-block-320.png'));
            assert.equal(await status.inputValue(), originalStatus);
            const [savedAll] = await Promise.all([
                page.waitForResponse(res => new URL(res.url()).pathname === scheduleUrl && res.request().method() === 'PUT'),
                page.locator('#schSaveBtn').click()
            ]);
            assert.equal(savedAll.status(), 200, await savedAll.text());
            assert.equal(savedAll.request().postDataJSON().cancelFreelanceSegmentIds, undefined);
            assert.equal(savedAll.request().postDataJSON().note, allCancelledMemo);
            assert.deepEqual((await savedAll.json()).data.segments.map(segment => String(segment.id)), ids);
            await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
            await (await openSchedule(onlyFreelanceDate, '/staff')).press('Enter');
            await (await freelanceCancelButton(page.locator(`#schSegmentsList [data-segment-id="${ids[0]}"]`))).press('Enter');
            const confirmUncertain = page.locator('.confirm-overlay[data-confirm-kind="confirm"]')
                .getByRole('button', { name: 'Скасувати зміну', exact: true });
            let savedStatus;
            await page.route('**/api/staff/schedule', async route => {
                if (route.request().method() !== 'PUT') return route.continue();
                savedStatus = (await route.fetch()).status();
                await route.abort('connectionreset');
            });
            const [reconciled] = await Promise.all([
                page.waitForResponse(res => new URL(res.url()).pathname === scheduleUrl && res.request().method() === 'GET'),
                confirmUncertain.click()
            ]);
            assert.equal(savedStatus, 200);
            const plan = (await reconciled.json()).data.find(row => Number(row.staff_id) === Number(staff.id));
            assert.deepEqual(plan.segments.map(segment => String(segment.id)), [ids[1]]);
            await page.getByRole('button', { name: 'Оновити з сервера' }).waitFor();
            const cancelSingle = (date, id, expectedUpdatedAt) => request(auth, scheduleUrl, {
                method: 'PUT', body: { staffId: staff.id, date, cancelFreelanceSegmentId: id, expectedUpdatedAt }
            });
            const latestMixed = await getPlan();
            const mixedTarget = latestMixed.segments.find(segment => segment.workMode === 'freelance');
            const keepOtherShifts = await cancelSingle(future, mixedTarget.id, latestMixed.planUpdatedAt);
            assert.equal(keepOtherShifts.status, 200, await keepOtherShifts.clone().text());
            const withStringId = segment => ({ ...segment, id: String(segment.id) });
            assert.deepEqual((await keepOtherShifts.json()).data.segments.map(withStringId),
                latestMixed.segments.filter(segment => segment.id !== mixedTarget.id).map(withStringId));
            const emptyDay = await cancelSingle(onlyFreelanceDate, ids[1], plan.planUpdatedAt);
            assert.equal(emptyDay.status, 200, await emptyDay.clone().text());
            assert.equal((await emptyDay.json()).data, null);
            const dayRows = await db.query('SELECT status FROM staff_schedule WHERE staff_id = $1 AND date = $2',
                [staff.id, onlyFreelanceDate]);
            assert.equal(dayRows.rowCount, 0);
            assert.equal((await cancelSingle(onlyFreelanceDate, ids[1], plan.planUpdatedAt)).status, 409);
            console.log('Focused cancellation, reassignment and draft recovery passed on both schedule entries');
            return;
        }
        const controlName = 'Synthetic 230-minute freelance ' + suffix;
        const { rows: [control] } = await db.query(
            `INSERT INTO staff (name, department, position, role_type, rate_unit, hourly_rate, is_active)
             VALUES ($1, 'animators', 'Synthetic QA', 'animator', 'hour', 120, true) RETURNING id`,
            [controlName]
        );
        const { rows: [reserve, blacklisted, trampolineReserve, dismissed] } = await db.query(
            `INSERT INTO staff (name, department, position, role_type, secondary_professions, rate_unit, hourly_rate,
                                is_active, hr_pool_status, termination_date)
             VALUES ($1, 'animators', 'Synthetic QA', 'animator', '["waiter"]', 'hour', 120, true, 'reserve', NULL),
                    ($2, 'animators', 'Synthetic QA', 'animator', '[]', 'hour', 120, false, 'blacklisted', $3::date - 1),
                    ($4, 'trampoline', 'Synthetic QA', 'trampoline_instructor', '[]', 'hour', 120, true, 'reserve', NULL),
                    ($5, 'animators', 'Synthetic QA', 'animator', '[]', 'hour', 120, false, 'reserve', $3::date - 1)
             RETURNING id, name`,
            ['Synthetic Reserve ' + suffix, 'Synthetic Blacklist ' + suffix, date, 'Synthetic Trampoline Reserve ' + suffix,
                'Synthetic Dismissed ' + suffix]
        );
        const chooser = page.locator('#scheduleFreelanceStaffDialog');
        const namesake = 'Synthetic Reserve Марія Довгопрізвищенко-Коваленко ' + suffix;
        const { rows: namesakes } = await db.query(
            `INSERT INTO staff (name, department, position, role_type, is_active, hr_pool_status)
             SELECT $1, 'animators', 'Synthetic QA', 'animator', true, 'reserve' FROM generate_series(1, 2)
             RETURNING id`, [namesake]
        );
        const staffPicker = chooser.getByRole('group', { name: 'Співробітник' });
        const candidateSearch = chooser.getByRole('searchbox', { name: 'Пошук за іменем або професією' });
        const pickerDate = chooser.getByLabel('Дата виходу');
        const openPlan = chooser.getByRole('button', { name: 'Зберегти зміну' });
        const saveFromChooser = async () => {
            const saved = page.waitForResponse(res => new URL(res.url()).pathname === '/api/staff/schedule'
                && res.request().method() === 'PUT');
            await openPlan.click();
            const response = await saved;
            assert.equal(response.status(), 200, await response.text());
            await chooser.waitFor({state: 'hidden'});
            return response.request().postDataJSON();
        };
        const emptyAdd = page.getByRole('button', { name: 'Додати зміну', exact: true });
        const verifyInvalidFirstDate = async start => {
            await emptyAdd.click();
            await chooser.getByText('Аніматори', { exact: true }).waitFor();
            assert.equal(await pickerDate.inputValue(), start);
            assert.equal(await pickerDate.evaluate(input => input === document.activeElement), true, 'The chooser initially focuses the date');
            const option = String(staff.id);
            await staffPicker.locator(`input[value="${option}"]`).waitFor({ state: 'attached' });
            await staffPicker.locator(`input[value="${option}"]`).check();
            await pickerDate.fill(laterDate(45));
            const bounds = await pickerDate.evaluate(input => ({ value: input.value, max: input.max,
                valid: input.validity.valid }));
            assert.ok(bounds.value > bounds.max && !bounds.valid, `The date exceeds the loaded range: ${JSON.stringify(bounds)}`);
            assert.match(await chooser.locator('#scheduleFreelanceDateHint').innerText(), /Дати графіка:/);
            assert.equal(await openPlan.isEnabled(), true, 'Selecting an employee enables plan validation');
            await openPlan.click();
            assert.equal(await chooser.isVisible(), true, 'The chooser remains open after native validation');
            assert.equal(await pickerDate.evaluate(input => input === document.activeElement), true, 'Native validation returns focus to the date');
        };
        if (process.env.FREELANCE_FIRST_DATE_ONLY === '1') {
            stage = 'first-date validation from an empty department';
            await openSchedule(date, '/staff');
            await fillScheduleSearch(page, 'Unmatched synthetic search');
            await setWidth(320);
            await assertFits();
            await verifyInvalidFirstDate(date);
            await chooser.screenshot({ path: path.join(out, `freelance-empty-picker-${engine}-320.png`), animations: 'disabled' });
            console.log(`Freelance first-date validation passed in ${engine} at 320px.`);
            return;
        }
        stage = 'schedule save';
        let cell = await openSchedule();
        await cell.click();
        await page.locator('#scheduleFreelanceStaffDialog [data-full-day-editor]').click();
        await selectScheduleStatus(page, 'working');
        const cards = page.locator('#schSegmentsList .sch-segment-card');
        await cards.first().locator('[data-segment-field="start"]').fill('09:00');
        await cards.first().locator('[data-segment-field="end"]').fill('13:00');
        await cards.first().locator('[data-segment-field="break"]').fill('0');
        const save = page.waitForResponse(response => new URL(response.url()).pathname === '/api/staff/schedule'
            && response.request().method() === 'PUT');
        await page.locator('#schSaveBtn').click();
        const saved = await save;
        assert.equal(saved.status(), 200, 'Schedule API accepted regular shift');
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        stage = 'freelance row creation';
        // Г18: every freelancer without an own row in the department gets a row of their own; there is no shared «Фріланс» row.
        const row = page.locator('#scheduleBody tr.schedule-freelancer-row[data-schedule-department="animators"]');
        const addFreelanceButton = page.locator('#scheduleFreelanceAdd-animators');
        // Schedule redesign A-28 (2026-12-11): a salaried worker's freelance block is listed once, in their own
        // row; the «Фріланс» row keeps only people from other departments and the reserve.
        const freelanceRefsInCell = staffId => page.locator('.sch-cell[data-staff="' + staffId + '"][data-date="' + date + '"] [data-schedule-freelance-ref]');
        const controlRecords = freelanceRefsInCell(control.id);
        const openFreelanceDayPlan = () => page.locator('#scheduleFreelanceCard [data-card-day]').click();
        const openFreelance = async (department, workDate, staffId) => {
            const group = page.locator(`[data-schedule-group-toggle="${department}"]`);
            if (await group.count() && await group.getAttribute('aria-expanded') !== 'true') await group.click();
            await page.locator(`#scheduleFreelanceAdd-${department}`).click();
            await chooser.waitFor();
            await chooser.locator('#scheduleFreelanceDate').fill(workDate);
            if (staffId) {
                await candidateSearch.click();
                await staffPicker.locator(`input[value="${staffId}"]`).check();
            }
        };
        await openFreelance('animators', date, staff.id);
        await chooser.getByLabel('Початок').fill('14:00');
        await chooser.getByLabel('Завершення').fill('17:00');
        await saveFromChooser();
        const savePlan = async () => {
            const isScheduleWrite = request => new URL(request.url()).pathname === '/api/staff/schedule'
                && request.method() === 'PUT';
            const writes = [];
            const trackWrite = request => { if (isScheduleWrite(request)) writes.push(request); };
            page.on('request', trackWrite);
            try {
                const [result] = await Promise.all([
                    page.waitForResponse(response => isScheduleWrite(response.request())),
                    page.locator('#schSaveBtn').click()
                ]);
                assert.equal(result.status(), 200, await result.text());
                await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
                assert.equal(writes.length, 1, 'One save sends one schedule write');
                return result.request().postDataJSON();
            } finally {
                page.off('request', trackWrite);
            }
        };
        const setTime = async (card, start, end) => {
            await openPeriod(card);
            assert.equal(await card.locator('[data-segment-field="work-mode"]').inputValue(), 'freelance');
            await card.locator('[data-segment-field="start"]').fill(start);
            await card.locator('[data-segment-field="end"]').fill(end);
        };
        assert.equal(await page.locator('#scheduleBody .schedule-freelance-from-staff').count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Додати зміну', exact: true }).count(), 1);
        const controlCell = page.locator('.sch-cell[data-staff="' + control.id + '"][data-date="' + date + '"]').first();
        await controlCell.press('Enter');
        const shortDate = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(date));
        assert.match(await chooser.locator('[data-freelance-date-label]').innerText(), new RegExp(controlName + '.*' + shortDate));
        assert.equal(await chooser.getByRole('searchbox').count(), 0);
        assert.equal(await chooser.locator('[name="workMode"]').inputValue(), 'regular');
        await page.keyboard.press('Escape');
        await chooser.waitFor({state:'hidden'});
        await openFreelance('animators', date, control.id);
        await chooser.getByLabel('Початок').fill('12:00');
        await chooser.getByLabel('Завершення').fill('16:00');
        await openPlan.click();
        await chooser.waitFor({state:'hidden'});
        await addFreelanceButton.click();
        await chooser.getByText('Аніматори', { exact: true }).waitFor();
        await chooser.locator('#scheduleFreelanceDate').fill(date);
        await candidateSearch.click();
        await staffPicker.locator(`input[value="${control.id}"]`).check();
        await chooser.getByLabel('Початок').fill('15:59');
        await chooser.getByLabel('Завершення').fill('20:00');
        await openPlan.click();
        assert.match(await chooser.getByRole('alert').innerText(), /зі зміною 12–16 Аніматор/);
        await chooser.getByLabel('Початок').fill('16:00');
        const added = await saveFromChooser();
        const replay = await Promise.all([0, 1].map(() => request(auth, '/api/staff/schedule', { method: 'PUT', body: added })));
        assert.deepEqual(replay.map(response => response.status), [409, 409]);
        assert.deepEqual(await controlRecords.evaluateAll(nodes => nodes.map(node => node.title.split(' · ')[0])), ['12:00–16:00', '16:00–20:00']);
        assert.equal(await row.locator('[data-freelance-segment][data-freelance-staff="' + control.id + '"]').count(), 0, 'own-department freelance is not repeated in the freelance row');
        stage = 'freelance reserve picker and server validation';
        const pickerOnly = process.env.FREELANCE_RESERVE_PICKER_ONLY === '1';
        await openSchedule(date, '/staff');
        const addFreelance = addFreelanceButton;
        const reserveOption = 'reserve:' + reserve.id + ':animator';
        const reserveResponse = await request(auth, '/api/staff?pool=reserve');
        assert.equal(reserveResponse.status, 200);
        const reserveIds = (await reserveResponse.json()).data.map(staff => staff.id);
        assert.ok(reserveIds.includes(reserve.id));
        assert.ok(!reserveIds.includes(dismissed.id));
        assert.ok(!reserveIds.includes(blacklisted.id));
        await addFreelance.click();
        await candidateSearch.click();
        await staffPicker.locator('input[value="' + reserveOption + '"]').waitFor({ state: 'attached' });
        assert.match(await staffPicker.locator('input[value="' + reserveOption + '"]').evaluate(option =>
            option.closest('fieldset').querySelector('legend').textContent), /^Резерв · /);
        assert.equal(await staffPicker.locator('input[value="reserve:' + reserve.id + ':waiter"]').count(), 1);
        assert.equal(await staffPicker.locator('label').filter({ hasText: blacklisted.name }).count(), 0);
        assert.equal(await staffPicker.locator('label').filter({ hasText: dismissed.name }).count(), 0);
        assert.equal(await candidateSearch.evaluate(input => input === document.activeElement), true);
        await candidateSearch.fill(reserve.name.toUpperCase());
        assert.equal(await staffPicker.locator('input:enabled').count(), 2);
        for (const person of namesakes) {
            await candidateSearch.fill(namesake);
            const option = staffPicker.getByRole('radio', { name: namesake + ' · №' + person.id, exact: true });
            await option.check();
            assert.ok((await candidateSearch.inputValue()).includes('№' + person.id));
            assert.equal(await staffPicker.isVisible(), false);
        }
        await candidateSearch.fill(reserve.name.toUpperCase());
        await candidateSearch.focus();
        await candidateSearch.press('ArrowDown');
        assert.equal(await staffPicker.evaluate(group => group.contains(document.activeElement)), true,
            'Keyboard navigation from search enters the matching candidates');
        await staffPicker.locator(`input[value="${reserveOption}"]`).check();
        await candidateSearch.fill(dismissed.name);
        assert.equal(await staffPicker.locator('input:checked').count(), 0);
        assert.equal(await openPlan.isDisabled(), true);
        await chooser.getByText('За цим запитом нікого не знайдено.').waitFor();
        await candidateSearch.fill('');
        assert.equal(await staffPicker.locator(`input[value="${reserveOption}"]`).count(), 1);
        await chooser.screenshot({ path: path.join(out, 'freelance-reserve-picker-desktop.png'), animations: 'disabled' });
        await page.keyboard.press('Escape');
        await chooser.waitFor({ state: 'hidden' });
        assert.equal(await addFreelance.evaluate(button => button === document.activeElement), true);
        await setWidth(320);
        await addFreelance.click();
        await candidateSearch.click();
        await staffPicker.locator('input[value="' + reserveOption + '"]').waitFor({ state: 'attached' });
        const pickerBounds = await chooser.evaluate(dialog => {
            const rect = dialog.getBoundingClientRect();
            return { left: rect.left, right: rect.right, viewport: document.documentElement.clientWidth };
        });
        const leftGutter = pickerBounds.left;
        const rightGutter = pickerBounds.viewport - pickerBounds.right;
        assert.ok(Math.min(leftGutter, rightGutter) >= 8 && Math.abs(leftGutter - rightGutter) < 4,
            `Picker must fit and center in the visible 320px viewport: ${JSON.stringify(pickerBounds)}`);
        const secondary = staffPicker.locator(`input[value="reserve:${reserve.id}:waiter"]`);
        const profession = await secondary.evaluate(option => option.closest('fieldset').querySelector('legend').textContent.split(' · ')[1]);
        await candidateSearch.fill(profession);
        assert.equal(await secondary.count(), 1);
        assert.equal(await staffPicker.locator(`input[value="${reserveOption}"]`).count(), 0);
        await candidateSearch.fill(reserve.name);
        await staffPicker.locator(`input[value="${reserveOption}"]`).check();
        await chooser.screenshot({ path: path.join(out, 'freelance-reserve-picker-320.png'), animations: 'disabled' });
        await chooser.getByLabel('Початок').fill('12:00');
        await chooser.getByLabel('Завершення').fill('14:00');
        assert.equal(await chooser.locator('[name="workMode"]').inputValue(), 'freelance');
        await page.screenshot({ path: path.join(out, 'freelance-reserve-editor-320.png') });
        const reservePlan = await saveFromChooser();
        assert.equal(reservePlan.reserveFreelance, true);
        const dismissedWrite = await request(auth, '/api/staff/schedule', { method: 'PUT',
            body: { ...reservePlan, staffId: dismissed.id } });
        assert.equal(dismissedWrite.status, 400);
        assert.equal((await dismissedWrite.json()).code, 'STAFF_INACTIVE');
        // A person dismissed after planning can still have their existing block cancelled.
        await db.query('UPDATE staff SET is_active = true, termination_date = NULL WHERE id = $1', [dismissed.id]);
        const beforeDismissal = await request(auth, '/api/staff/schedule', { method: 'PUT',
            body: { ...reservePlan, staffId: dismissed.id } });
        assert.equal(beforeDismissal.status, 200, await beforeDismissal.clone().text());
        const priorPlan = (await beforeDismissal.json()).data;
        await db.query('UPDATE staff SET is_active = false, termination_date = $2 WHERE id = $1', [dismissed.id, date]);
        const cancelAfterDismissal = await request(auth, '/api/staff/schedule', { method: 'PUT',
            body: { staffId: dismissed.id, date, reserveFreelance: true, status: 'dayoff', segments: [],
                expectedUpdatedAt: priorPlan.planUpdatedAt } });
        assert.equal(cancelAfterDismissal.status, 200, await cancelAfterDismissal.clone().text());
        assert.equal(await page.locator('[data-schedule-staff-row="' + reserve.id + '"]').count(), 0);
        const reserveRecord = row.getByRole('button', { name: new RegExp(reserve.name) }).and(page.locator('[data-freelance-segment]'));
        await reserveRecord.waitFor();
        await setScheduleWorkMode(page, 'regular');
        await reserveRecord.waitFor({ state: 'hidden' });
        await setScheduleWorkMode(page, 'freelance');
        await reserveRecord.waitFor();
        assert.match(await page.locator('#scheduleStaffFilterInfo').textContent(), /З резерву на фрілансі — 1/);
        await setScheduleWorkMode(page, 'all');
        const plans = (await (await request(auth, '/api/staff/schedule?from=' + date + '&to=' + date
            + '&include_freelance_reserve=true')).json()).data;
        const reserveEntry = plans.find(plan => plan.staff_id === reserve.id);
        assert.equal(reserveEntry.hr_pool_status, 'reserve');
        const updateReserve = { ...reservePlan, expectedUpdatedAt: reserveEntry.planUpdatedAt, segments: reserveEntry.segments };
        const overlap = await request(auth, '/api/staff/schedule', { method: 'PUT', body: {
            ...updateReserve, segments: [...updateReserve.segments,
                { professionKey: 'animator', shiftStart: '13:00', shiftEnd: '15:00', workMode: 'freelance' }]
        } });
        assert.equal((await overlap.json()).code, 'HR_SHIFT_PLAN_SEGMENTS_OVERLAP');
        const regular = await request(auth, '/api/staff/schedule', { method: 'PUT', body: {
            ...updateReserve, segments: updateReserve.segments.map(segment => ({ ...segment, workMode: 'regular' }))
        } });
        assert.equal((await regular.json()).code, 'STAFF_RESERVE_FREELANCE_ONLY');
        const stale = await request(auth, '/api/staff/schedule', { method: 'PUT', body: reservePlan });
        assert.equal(stale.status, 409);
        if (membership) {
            stage = 'scoped manager opens freelance reserve from HR';
            const manager = await login('manager', { identity: 'picker_manager', deniedActions: ['hr.staff.view'] });
            const managerId = (await db.query('SELECT id FROM users WHERE username = $1',
                ['freelance_qa_picker_manager_' + suffix])).rows[0].id;
            await db.query('UPDATE staff SET company_structure_node_id = $1 WHERE id = ANY($2::int[])',
                ['picker-' + suffix, [control.id, reserve.id]]);
            await db.query('INSERT INTO employee_profiles (staff_id, user_id, full_name, is_active) VALUES ($1,$2,$3,true)',
                [control.id, managerId, 'Synthetic picker manager']);
            const response = await request(manager, '/api/staff?pool=reserve');
            assert.equal(response.status, 200);
            const roster = await response.json();
            const card = roster.data.find(person => person.id === reserve.id);
            assert.ok(card);
            assert.equal(Object.hasOwn(card, 'hr_pool_status'), false);
            assert.equal(roster.scheduleAccess.scope, 'team');
            assert.ok(roster.scheduleAccess.editableStaffIds.includes(reserve.id));
            assert.ok(!roster.scheduleAccess.editableStaffIds.includes(trampolineReserve.id));
            const managerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
            try {
                await initializeBrowserSession(managerContext, manager);
                const managerPage = await managerContext.newPage();
                await managerPage.goto(new URL('/staff', base).href);
                await managerPage.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
                await openStandaloneScheduleControls(managerPage);
                const searchRoster = managerPage.locator('#scheduleStaffSearch');
                const searchToggle = managerPage.locator('#scheduleSearchToggle');
                if (await searchToggle.isVisible() && !await searchRoster.isVisible()) await searchToggle.dispatchEvent('click');
                await searchRoster.waitFor();
                await showDayListLayout(managerPage);
                await clickScheduleDept(managerPage, 'animators');
                const dayList = managerPage.locator('#scheduleDayList');
                const dates = dayList.locator('[data-day-strip] [data-day]');
                await dates.first().waitFor({ state: 'attached' });
                const managerDate = await dates.last().evaluate(button => button.dataset.day);
                await dates.last().click();
                const group = dayList.locator('[data-my-schedule-department="animators"]');
                if (await group.count() && !await group.evaluate(node => node.open)) await group.locator('summary').click();
                // Г18: one «+ Додати» opens the two choices on the phone.
                const addMain = dayList.locator('.schedule-day-add-main[aria-expanded="false"]').first();
                if (await addMain.count()) await addMain.click();
                await dayList.locator('[data-add-freelance][data-freelance-department="animators"]').click();
                const dialog = managerPage.getByRole('dialog', { name: 'Додати фріланс' });
                await dialog.getByRole('searchbox').click();
                const picker = dialog.getByRole('group', { name: 'Співробітник' });
                await picker.locator(`input[value="${reserveOption}"]`).waitFor({ state: 'attached' });
                assert.equal(await picker.locator(`input[value^="reserve:${trampolineReserve.id}:"]`).count(), 0);
                await dialog.getByRole('searchbox').fill(reserve.name);
                await picker.locator(`input[value="${reserveOption}"]`).check();
                await dialog.screenshot({ path: path.join(out, 'freelance-manager-picker-mobile.png'), animations: 'disabled' });
                await dialog.getByLabel('Початок').fill('18:00');
                await dialog.getByLabel('Завершення').fill('19:00');
                const savedByManager = managerPage.waitForResponse(res => new URL(res.url()).pathname === '/api/staff/schedule'
                    && res.request().method() === 'PUT');
                await dialog.getByRole('button', {name:'Зберегти зміну'}).click();
                const savedResponse = await savedByManager;
                const savedBody = await savedResponse.text();
                assert.equal(savedResponse.status(), 200, savedBody);
                assert.equal(savedResponse.request().postDataJSON().reserveFreelance, true);
                const managerPlan = JSON.parse(savedBody).data;
                await managerPage.reload();
                await managerPage.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
                // Г7: a reload on a phone returns to the team table with the search folded.
                if (await searchToggle.isVisible() && !await searchRoster.isVisible()) await searchToggle.dispatchEvent('click');
                await showDayListLayout(managerPage);
                await clickScheduleDept(managerPage, 'animators');
                await searchRoster.fill('');
                await dayList.locator('[data-day-strip] [data-day="' + managerDate + '"]').click();
                if (await group.count() && !await group.evaluate(node => node.open)) await group.locator('summary').click();
                const assignedRow = dayList.locator('[data-day-staff="' + reserve.id + '"]');
                await assignedRow.waitFor();
                assert.match(await assignedRow.innerText(), /(Резерв|Фріланс)[\s\S]*18–19/);
                await assignedRow.press('Enter');
                await managerPage.locator('#scheduleFreelanceCard [data-card-edit]').click();
                const reserveEditor = managerPage.locator('#scheduleFreelanceStaffDialog[open]');
                assert.equal(await reserveEditor.locator('[name="workMode"]').inputValue(), 'freelance');
                await reserveEditor.press('Escape');
                assert.equal(await assignedRow.evaluate(node => node === document.activeElement), true);
                await managerPage.screenshot({path:path.join(out, 'day-reserve-after-reload-390.png')});
                const cleanup = await request(manager, '/api/staff/schedule', { method: 'PUT',
                    body: { staffId: reserve.id, date: managerDate, reserveFreelance: true,
                        status: 'dayoff', segments: [], expectedUpdatedAt: managerPlan.planUpdatedAt } });
                assert.equal(cleanup.status, 200, await cleanup.text());
            } finally {
                await managerContext.close();
            }
        }
        if (pickerOnly) {
            console.log('Active reserve selection, search, schedule writes and cancellation passed.');
            return;
        }
        await setWidth(1440);
        await openSchedule(date, '/staff');
        await reserveRecord.click();
        await openFreelanceDayPlan();
        await selectScheduleStatus(page, 'dayoff');
        await savePlan();
        await reserveRecord.waitFor({ state: 'hidden' });

        stage = 'empty freelance filter across all departments';
        const trampolineDate = laterDate(8);
        const rangeStart = laterDate(7);
        const readRange = async (from, to) => {
            if (await page.locator('#weekLabel').getAttribute('aria-expanded') === 'false') await page.locator('#weekLabel').click();
            await page.locator('#scheduleDateFrom').fill(from);
            await page.locator('#scheduleDateTo').fill(to);
            const [response] = await Promise.all([
                page.waitForResponse(response => {
                    const url = new URL(response.url());
                    return response.request().method() === 'GET' && url.pathname === '/api/staff/schedule'
                        && url.searchParams.get('from') === from && url.searchParams.get('to') === to;
                }),
                page.locator('#applyScheduleRangeBtn').click()
            ]);
            assert.equal(response.status(), 200);
            await page.locator('#scheduleDataRegion[data-schedule-state="ready"], #scheduleDataRegion[data-schedule-state="empty"]').waitFor();
            return (await response.json()).data;
        };
        await page.goto(new URL('/staff', base).href, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
        // Toolbar (C1): store «Таблиця» so the later 320px step keeps the department table instead of the day list.
        await showScheduleTable(page);
        const beforeFirstFreelance = await readRange(rangeStart, trampolineDate);
        assert.equal(beforeFirstFreelance.some(entry => entry.segments?.some(segment => segment.workMode === 'freelance')), false);
        await clickScheduleDept(page, 'all');
        const departments = await page.locator('#deptFilter [data-dept]:not([data-dept="all"])')
            .evaluateAll(chips => chips.map(chip => chip.dataset.dept));
        assert.ok(departments.includes('trampoline'));
        // Г18: there is no «Фріланс · N» chip and no shared row; a range without freelance shows no freelancer rows.
        for (const mode of ['all', 'freelance']) {
            await setScheduleWorkMode(page, mode);
            await page.locator('#scheduleDataRegion[data-schedule-state="ready"], #scheduleDataRegion[data-schedule-state="empty"]').waitFor();
            for (const department of departments) {
                assert.equal(await page.locator(`#scheduleBody [data-freelance-toggle="${department}"], #scheduleBody tr.schedule-freelancer-row[data-schedule-department="${department}"]`).count(), 0,
                    `${mode}: ${department} has neither a freelance chip nor an empty freelancer row`);
            }
        }
        await emptyAdd.waitFor();
        await emptyAdd.press('Enter');
        await chooser.getByText('Усі відділи', { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await chooser.waitFor({ state: 'hidden' });
        assert.equal(await emptyAdd.evaluate(button => button === document.activeElement), true);
        stage = 'first freelance assignment from an empty department';
        await clickScheduleDept(page, 'animators');
        const trampolineRow = page.locator('#scheduleBody tr.schedule-freelancer-row[data-schedule-department="trampoline"]');
        await setScheduleWorkMode(page, 'all');
        await fillScheduleSearch(page, trampolineReserve.name);
        assert.equal(await page.locator('#scheduleBody [data-schedule-staff-row]').count(), 0);
        await emptyAdd.waitFor();
        await fillScheduleSearch(page, '');
        await clickScheduleDept(page, 'trampoline');
        await setWidth(320);
        await assertFits();
        await openFreelance('trampoline', trampolineDate, 'reserve:' + trampolineReserve.id + ':trampoline_instructor');
        await chooser.screenshot({ path: path.join(out, 'freelance-empty-picker-320.png'), animations: 'disabled' });
        await chooser.getByLabel('Початок').fill('12:00');
        await chooser.getByLabel('Завершення').fill('14:00');
        const trampolinePlan = await saveFromChooser();
        assert.equal(trampolinePlan.primaryProfessionKey, 'trampoline_instructor');
        assert.equal(trampolinePlan.reserveFreelance, true);
        assert.equal(trampolinePlan.date, trampolineDate);
        assert.equal(await page.locator('#scheduleWorkModeFilter').inputValue(), 'all');
        assert.equal(await page.locator('#scheduleStaffSearch').inputValue(), '');
        await clickScheduleDept(page, 'trampoline');
        const trampolineRecord = trampolineRow.getByRole('button', { name: new RegExp(trampolineReserve.name) }).and(page.locator('[data-freelance-segment]'));
        await trampolineRecord.waitFor();
        assert.match(await trampolineRecord.textContent(), /12–14/);
        await page.locator('#scheduleRangeState').waitFor({ state: 'hidden' });
        await page.screenshot({ path: path.join(out, 'freelance-trampoline-320.png'), animations: 'disabled' });
        stage = 'return from pay conditions to the reserve draft';
        await trampolineRecord.click();
        await openFreelanceDayPlan();
        await openPeriod(cards.first());
        const reserveDraftNote = 'Synthetic reserve draft';
        await page.locator('#schNote').fill(reserveDraftNote);
        { const sourceSummary = cards.first().locator('.sch-pay-source:not([open]) > summary');
        if (await sourceSummary.count()) await sourceSummary.click(); }
        await cards.first().locator('[data-schedule-pay-conditions]').first().click();
        await page.waitForURL(url => url.hash === '#team' && url.searchParams.has('scheduleDraft'));
        await page.getByRole('link', { name: 'Повернутися до чернетки зміни' }).click();
        await page.locator('#schModalOverlay.visible').waitFor();
        assert.match(await page.locator('#schModalTitle').innerText(), new RegExp(trampolineReserve.name));
        assert.equal(await page.locator('#schNote').inputValue(), reserveDraftNote);
        await page.locator('#schCancelBtn').click();
        await page.getByRole('button', { name: 'Відкинути зміни' }).click();
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
        const afterReload = await readRange(trampolineDate, trampolineDate);
        assert.equal(afterReload.some(entry => entry.staff_id === trampolineReserve.id), true);
        await clickScheduleDept(page, 'trampoline');
        await setScheduleWorkMode(page, 'freelance');
        const trampolineGroup = page.locator('[data-schedule-group-toggle="trampoline"]');
        await showScheduleTable(page);
        if (await trampolineGroup.count() && await trampolineGroup.getAttribute('aria-expanded') !== 'true') await trampolineGroup.click();
        await trampolineRecord.waitFor();
        assert.match(await trampolineRecord.textContent(), /12–14/);
        await setWidth(1440);
        await setScheduleWorkMode(page, 'all');

        stage = 'freelance across adjacent dates';
        const writePlan = (staffId, workDate, segments, extra = {}) => request(auth, '/api/staff/schedule', {
            method: 'PUT', body: { staffId, date: workDate, status: 'working', primaryProfessionKey: segments[0]?.professionKey, segments, ...extra }
        });
        const firstDate = laterDate(20);
        const nextDate = laterDate(21);
        const nextRegular = { professionKey: 'animator', workMode: 'regular', shiftStart: '02:00', shiftEnd: '04:00' };
        const regularSaved = await writePlan(control.id, nextDate, [nextRegular]);
        assert.equal(regularSaved.status, 200, await regularSaved.clone().text());
        const regularEntry = (await regularSaved.json()).data;
        const overnight = { professionKey: 'animator', workMode: 'freelance', shiftStart: '22:00', shiftEnd: '03:00',
            startDayOffset: 0, endDayOffset: 1 };
        const conflictWithNext = await writePlan(control.id, firstDate, [overnight]);
        assert.equal(conflictWithNext.status, 409, await conflictWithNext.clone().text());
        const nextConflict = await conflictWithNext.json();
        assert.equal(nextConflict.code, 'HR_SHIFT_PLAN_ADJACENT_DATE_OVERLAP');
        assert.equal(nextConflict.details.conflictDate, nextDate);
        const adjacent = await writePlan(control.id, firstDate, [{ ...overnight, shiftEnd: '02:00' }]);
        assert.equal(adjacent.status, 200, await adjacent.text());
        const conflictWithPrevious = await writePlan(control.id, nextDate, [{
            ...nextRegular, id: regularEntry.segments[0].id, shiftStart: '01:59'
        }], { expectedUpdatedAt: regularEntry.planUpdatedAt });
        assert.equal(conflictWithPrevious.status, 409);
        assert.equal((await conflictWithPrevious.json()).details.conflictDate, firstDate);
        const concurrentPlans = await Promise.all([
            writePlan(reserve.id, firstDate, [overnight], { reserveFreelance: true }),
            writePlan(reserve.id, nextDate, [{ ...nextRegular, workMode: 'freelance' }], { reserveFreelance: true })
        ]);
        assert.deepEqual(concurrentPlans.map(result => result.status).sort(), [200, 409]);
        const rejectedPlan = concurrentPlans.find(result => result.status === 409);
        assert.equal((await rejectedPlan.json()).code, 'HR_SHIFT_PLAN_ADJACENT_DATE_OVERLAP');
        await db.query(
            `INSERT INTO staff_schedule (staff_id, date, status, shift_start, shift_end)
             VALUES ($1, $2, 'working', '22:00', '02:00')`,
            [control.id, laterDate(25)]
        );
        const legacyConflict = await writePlan(control.id, laterDate(26), [{
            ...nextRegular, workMode: 'freelance', shiftStart: '01:00'
        }]);
        assert.equal(legacyConflict.status, 409);
        assert.equal((await legacyConflict.json()).code, 'HR_SHIFT_PLAN_ADJACENT_DATE_OVERLAP');

        stage = 'cross-department placement and agreed cancellation';
        const { rows: [dual] } = await db.query(
            `INSERT INTO staff (name, department, position, role_type, secondary_professions, is_active)
             VALUES ('Synthetic Dual Role', 'animators', 'Synthetic QA', 'animator', '["trampoline_instructor"]', true) RETURNING id`
        );
        const future = laterDate(7);
        const dualPlan = [
            { professionKey: 'animator', workMode: 'regular', shiftStart: '09:00', shiftEnd: '11:00', breakMinutes: 0 },
            { professionKey: 'trampoline_instructor', workMode: 'freelance', shiftStart: '12:00', shiftEnd: '16:00', breakMinutes: 0 }
        ];
        const dualSaved = await writePlan(dual.id, future, dualPlan);
        assert.equal(dualSaved.status, 200, await dualSaved.clone().text());
        const dualEntry = (await dualSaved.json()).data;
        const target = dualEntry.segments[1];
        const agree = async (staffId, date, segmentId) => request(auth, '/api/payroll/freelance/terms', {
            method: 'POST', body: { staffId, date, segmentId, rateUnit: 'hour', rate: '120', reason: 'Synthetic QA' }
        });
        assert.equal((await agree(dual.id, future, target.id)).status, 201);

        stage = 'paid interval errors and schedule accessibility';
        const paidDate = laterDate(8);
        const paidPlan = await writePlan(dual.id, paidDate, [{
            ...dualPlan[0], shiftStart: '15:30', shiftEnd: '20:00'
        }]);
        assert.equal(paidPlan.status, 200, await paidPlan.clone().text());
        await page.route('**/api/hr/staff/*/payroll-conditions?*', route =>
            new URL(route.request().url()).searchParams.get('purpose') !== 'additional' ? route.continue()
                : route.fulfill({ status: 200, json: {
                    success: true, data: { available: true, conditions: { rate: 120, rateUnit: 'hour' } }
                } }));
        for (const [route, width] of [['/staff', 1440], ['/staff', 390]]) {
            await setWidth(width);
            await openSchedule(paidDate, route);
            await page.locator(`.sch-cell[data-staff="${dual.id}"][data-date="${paidDate}"]`).first().press('Enter');
            await continueToFullDayPlan(page);
            const paidCard = cards.first();
            await openPeriod(paidCard);
            await paidCard.locator('[data-segment-field="paid-profession"]').selectOption('trampoline_instructor', { force: true });
            const paidStart = paidCard.locator('[data-segment-field="paid-start"]');
            const paidEnd = paidCard.locator('[data-segment-field="paid-end"]');
            const hint = await paidEnd.getAttribute('aria-describedby');
            const saveButton = page.locator('#schSaveBtn');
            const expectInvalidOnly = async (field, other, message) => {
                assert.equal(await field.getAttribute('aria-invalid'), 'true');
                assert.equal(await other.getAttribute('aria-invalid'), null);
                const ids = (await field.getAttribute('aria-describedby')).split(/\s+/);
                assert.ok(ids.includes(hint));
                assert.equal(await paidCard.locator(`[id="${ids.find(id => id !== hint)}"]`).textContent(), message);
                assert.equal(await saveButton.isDisabled(), true);
            };
            await paidEnd.fill('17:00');
            await paidStart.fill('15:00');
            await expectInvalidOnly(paidStart, paidEnd, 'Зміна починається о 15:30. Вкажіть цей час або пізніше.');
            await paidStart.fill('15:30');
            await paidEnd.fill('20:30');
            await expectInvalidOnly(paidEnd, paidStart, 'Зміна закінчується о 20:00. Вкажіть цей час або раніше.');
            await paidEnd.evaluate(field => field.scrollIntoView({ block: 'center' }));
            await page.screenshot({ path: path.join(out, `paid-interval-end-error-${width}.png`), animations: 'disabled' });
            await paidCard.getByRole('button', { name: 'Вказати 20:00' }).click();
            assert.equal(await paidEnd.inputValue(), '20:00');
            assert.equal(await paidEnd.getAttribute('aria-invalid'), null);
            assert.equal(await paidEnd.getAttribute('aria-describedby'), hint);
            await saveButton.waitFor({ state: 'visible' });
            await page.waitForFunction(() => !document.getElementById('schSaveBtn').disabled);
            if (width === 1440) {
                const planNumbers = page.locator('#schPlanSummary [data-plan-numbers]');
                if (!(await planNumbers.evaluate(node => node.open))) await planNumbers.locator('> summary').click();
                assert.match(await page.locator('#schPlanSummary').innerText(), /4 год 30 хв\s+Фізичний час/);
                await page.locator('#schAddSegmentBtn').click();
                const separate = cards.nth(1);
                await separate.locator('[data-segment-field="profession"]').selectOption('trampoline_instructor');
                await separate.locator('[data-segment-field="start"]').fill('14:00');
                await separate.locator('[data-segment-field="end"]').fill('15:30');
                await separate.locator('[data-segment-field="break"]').fill('0');
                assert.match(await page.locator('#schPlanSummary').innerText(), /6 год\s+Фізичний час/);
            } else {
                await paidCard.locator('[data-segment-field="start"]').fill('22:00');
                await paidCard.locator('[data-segment-field="end"]').fill('03:00');
                await paidCard.locator('[data-segment-field="day"]').selectOption('01');
                await paidStart.fill('23:00');
                await paidEnd.fill('03:30');
                await expectInvalidOnly(paidEnd, paidStart, `Зміна закінчується о 03:00 (${new Date(Date.parse(paidDate + 'T12:00:00Z') + 86400000).toLocaleDateString('uk-UA', { timeZone: 'UTC', day: 'numeric', month: 'long' })}). Вкажіть цей час або раніше.`);
                await paidEnd.fill('01:00');
                await page.waitForFunction(() => !document.getElementById('schSaveBtn').disabled);
            }
            await page.locator('#schCancelBtn').click();
            if (await page.locator('.confirm-overlay[data-confirm-kind="confirm"]').isVisible()) {
                await page.locator('.confirm-overlay[data-confirm-kind="confirm"] .confirm-ok').click();
            }
            await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        }
        await page.unroute('**/api/hr/staff/*/payroll-conditions?*');
        stage = 'cross-department placement and agreed cancellation';
        const reserveSingle = await writePlan(reserve.id, future, [{ ...dualPlan[0], workMode: 'freelance' }], { reserveFreelance: true });
        assert.equal(reserveSingle.status, 200, await reserveSingle.clone().text());
        const reserveFuture = (await reserveSingle.json()).data;
        assert.equal((await agree(reserve.id, future, reserveFuture.segments[0].id)).status, 201);
        const reserveCancelOptions = { status: 'dayoff', primaryProfessionKey: null, reserveFreelance: true,
            expectedUpdatedAt: reserveFuture.planUpdatedAt, cancelFreelanceSegmentIds: [reserveFuture.segments[0].id] };
        const attendanceWriter = await db.connect();
        try {
            await attendanceWriter.query('BEGIN');
            await lockAttendanceWriteTarget(attendanceWriter, { staffId: reserve.id, date: future });
            const busy = await writePlan(reserve.id, future, [], reserveCancelOptions);
            assert.equal(busy.status, 409);
            assert.equal((await busy.json()).code, 'FREELANCE_CANCELLATION_ATTENDANCE_BUSY');
        } finally {
            await attendanceWriter.query('ROLLBACK');
            attendanceWriter.release();
        }
        const cancelledReserve = await writePlan(reserve.id, future, [], reserveCancelOptions);
        assert.equal(cancelledReserve.status, 200, await cancelledReserve.clone().text());
        const reserveReplay = await writePlan(reserve.id, future, [], reserveCancelOptions);
        assert.equal(reserveReplay.status, 409);
        assert.equal((await reserveReplay.json()).code, 'HR_SHIFT_PLAN_STALE');
        const implicit = await writePlan(dual.id, future, [], { status: 'dayoff', primaryProfessionKey: null, expectedUpdatedAt: dualEntry.planUpdatedAt });
        assert.equal(implicit.status, 409);
        assert.equal((await implicit.json()).code, 'FREELANCE_EXPLICIT_CANCELLATION_REQUIRED');
        const dualBlock = page.locator(`[data-freelance-segment="${target.id}"]`);
        // A-28: when the worker's own row is in the shown group, the block is listed in their cell instead.
        const dualBlockAnywhere = page.locator(`[data-freelance-segment="${target.id}"], [data-schedule-freelance-ref="${target.id}"]`);
        // Г16: a second profession gives the worker their own trampoline row, so the block sits in that row.
        const dualTrampolineRef = page.locator(`#scheduleBody [data-schedule-staff-row="${dual.id}"][data-schedule-department="trampoline"] [data-schedule-freelance-ref="${target.id}"]`);
        // The worker's trampoline row renders only while that department group is expanded.
        const showDualTrampolineRef = async () => {
            const toggle = page.locator('#scheduleBody [data-schedule-group-toggle="trampoline"]');
            // The table may be drawn again right after the toggle is read, so look until the block is there.
            const until = Date.now() + 15_000;
            while (!await dualTrampolineRef.isVisible() && Date.now() < until) {
                if (await toggle.count() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
                await dualTrampolineRef.waitFor({ timeout: 1_000 }).catch(() => {});
            }
            await dualTrampolineRef.waitFor();
        };
        // The whole cell is a button, so Playwright accepts a click anywhere in it. While the row still moves, the click
        // lands beside the block and opens the day plan instead of the card. Click once the block itself is under the point.
        const clickDualTrampolineRef = async () => {
            await showDualTrampolineRef();
            await dualTrampolineRef.scrollIntoViewIfNeeded();
            // page.waitForFunction would accept the promise itself as success, so ask again until the answer is true.
            const underPointer = () => page.evaluate(selector => new Promise(resolve => {
                const place = () => {
                    const node = document.querySelector(selector);
                    const box = node?.getBoundingClientRect();
                    const hit = box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                    return hit && node.contains(hit) ? `${box.x}:${box.y}:${box.width}:${box.height}` : null;
                };
                const first = place();
                setTimeout(() => resolve(first !== null && first === place()), 200);
            }), `#scheduleBody [data-schedule-staff-row="${dual.id}"][data-schedule-department="trampoline"] [data-schedule-freelance-ref="${target.id}"]`);
            const until = Date.now() + 15_000;
            let ready = await underPointer();
            while (!ready && Date.now() < until) ready = await underPointer();
            assert.ok(ready, 'the freelance block stays still under the pointer');
            await dualTrampolineRef.click();
        };
        for (const [route, width] of [['/staff', 1440], ['/staff', 320]]) {
            await setWidth(width);
            await openSchedule(future, route);
            assert.equal(await page.locator('#scheduleBody .schedule-freelance-from-staff').count(), 0);
            await clickScheduleDept(page, 'all');
            assert.equal(await dualBlock.count(), 0);
            await showDualTrampolineRef();
            assert.equal(await dualTrampolineRef.count(), 1);
            await clickDualTrampolineRef();
            await openFreelanceDayPlan();
            assert.equal(await page.locator('#schSegmentsList .is-active').getAttribute('data-segment-id'), String(target.id));
            await assertFits();
            if (width === 320) await page.screenshot({ path: path.join(out, route === '/staff' ? 'freelance-staff-editor-320.png' : 'freelance-hr-editor-320.png') });
            await page.waitForFunction(() => document.querySelector('#schModalOverlay')?.contains(document.activeElement));
            await page.keyboard.press('Escape');
            await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
            await page.waitForFunction(([staffId, date]) => Boolean(document.activeElement
                ?.closest(`.sch-cell[data-staff="${staffId}"][data-date="${date}"]`)), [dual.id, future]);
            await clickScheduleDept(page, 'trampoline');
            assert.equal(await dualBlockAnywhere.count(), 1);
        }
        await setScheduleWorkMode(page, 'freelance');
        assert.equal(await dualBlockAnywhere.count(), 1);
        await setScheduleWorkMode(page, 'regular');
        assert.equal(await dualBlock.count(), 0);
        await clickScheduleDept(page, 'animators');
        await setScheduleWorkMode(page, 'all');
        await openFreelance('animators', future, dual.id);
        await chooser.getByLabel('Початок').fill('16:00');
        await chooser.getByLabel('Завершення').fill('19:00');
        await saveFromChooser();
        const staleCancellation = await writePlan(dual.id, future, [dualEntry.segments[0]], {
            expectedUpdatedAt: dualEntry.planUpdatedAt, cancelFreelanceSegmentIds: [target.id]
        });
        assert.equal(staleCancellation.status, 409);
        assert.equal((await staleCancellation.json()).code, 'HR_SHIFT_PLAN_STALE');
        await setScheduleWorkMode(page, 'all');
        await clickScheduleDept(page, 'all');
        // A-28: an animator's own animator freelance block sits in their animators row, not in «Фріланс».
        assert.equal(await page.locator(`#scheduleBody tr.schedule-freelancer-row[data-schedule-department="animators"] [data-freelance-staff="${dual.id}"]`).count(), 0);
        // The worker now has three blocks; the cell shows two and «+1», so read the new block's id from the API.
        const dualAfterAdd = (await (await request(auth, '/api/staff/schedule?from=' + future + '&to=' + future)).json()).data
            .find(plan => plan.staff_id === dual.id);
        const addedDualId = String(dualAfterAdd.segments.find(block => block.workMode === 'freelance'
            && block.professionKey === 'animator').id);
        assert.notEqual(addedDualId, String(target.id));
        assert.equal(await page.locator(`[data-freelance-segment="${addedDualId}"]`).count(), 0);
        const dualCell = page.locator(`.sch-cell[data-staff="${dual.id}"][data-date="${future}"]`).first();
        await dualCell.click({ position: { x: 4, y: 4 } });
        // Г8: a plain shift opens the quick cell dialog first; «Детальніше» leads to the full day plan.
        const dualQuick = page.locator('#scheduleFreelanceStaffDialog[open] [data-full-day-editor]');
        await page.locator('#schModalOverlay.visible').or(dualQuick).first().waitFor();
        if (await dualQuick.isVisible()) await dualQuick.click();
        await page.locator('#schModalOverlay.visible').waitFor();
        assert.equal(await page.locator(`#schSegmentsList [data-segment-id="${addedDualId}"]`).count(), 1);
        await page.waitForFunction(() => document.querySelector('#schModalOverlay')?.contains(document.activeElement));
        await page.keyboard.press('Escape');
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        await clickDualTrampolineRef();
        await openFreelanceDayPlan();
        const scheduleStatus = page.locator('#schStatus');
        await selectScheduleStatus(page, 'dayoff');
        const [implicitResponse] = await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === '/api/staff/schedule'
                && response.request().method() === 'PUT'),
            page.locator('#schSaveBtn').click()
        ]);
        assert.equal(implicitResponse.status(), 409);
        assert.equal((await implicitResponse.json()).code, 'FREELANCE_EXPLICIT_CANCELLATION_REQUIRED');
        await page.locator('#schModalOverlay [data-schedule-save-validation]')
            .getByText('Зміна має погоджену ставку. Натисніть «Скасувати фріланс-зміну» в картці зміни.', { exact: true }).waitFor();
        assert.equal(await scheduleStatus.inputValue(), 'working');
        assert.deepEqual(await page.evaluate(() => [document.activeElement?.name, document.activeElement?.value]),
            ['schStatusChoice', 'working'], 'focus returns to the status switch');
        await page.screenshot({ path: path.join(out, 'freelance-status-rejected-320.png') });
        const cancelButton = await freelanceCancelButton(cards.nth(1));
        await cancelButton.press('Enter');
        const confirmCancel = page.locator('.confirm-overlay[data-confirm-kind="confirm"]');
        const returnButton = confirmCancel.getByRole('button', { name: 'Залишити зміну' });
        await returnButton.waitFor();
        await page.waitForFunction(button => button === document.activeElement, await returnButton.elementHandle());
        await page.keyboard.press('Escape');
        await confirmCancel.waitFor({ state: 'hidden' });
        await page.waitForFunction(button => button === document.activeElement, await cancelButton.elementHandle());
        const memo = await rejectCancellationInEditor(page, target.id,
            path.join(out, 'freelance-cancellation-rejected-draft.png'));
        const noteOnly = await savePlan();
        assert.equal(noteOnly.cancelFreelanceSegmentIds, undefined);
        assert.equal(noteOnly.note, memo);
        await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, status, business_context)
            VALUES ($1, $2, ($2::date + time '09:00') AT TIME ZONE 'Europe/Kyiv', 'present', 'event_genix')`,
        [dual.id, future]);
        await clickDualTrampolineRef();
        await openFreelanceDayPlan();
        await openPeriod(cards.nth(1));
        await cancelButton.press('Enter');
        const [cancellationResponse] = await Promise.all([
            page.waitForResponse(res => new URL(res.url()).pathname === '/api/staff/schedule' && res.request().method() === 'PUT'),
            confirmCancel.getByRole('button', { name: 'Скасувати зміну', exact: true }).click()
        ]);
        assert.equal(cancellationResponse.status(), 200, await cancellationResponse.text());
        const cancellation = cancellationResponse.request().postDataJSON();
        assert.deepEqual(cancellation.cancelFreelanceSegmentIds, [String(target.id)]);
        await dualTrampolineRef.waitFor({ state: 'detached' });
        const listed = (await (await request(auth, '/api/staff/schedule?from=' + future + '&to=' + future)).json()).data
            .find(plan => plan.staff_id === dual.id);
        assert.deepEqual(listed.segments.map(block => block.shiftStart), ['09:00', '16:00']);
        assert.equal(String(listed.segments[0].id), String(dualEntry.segments[0].id));
        assert.equal(String(listed.segments[1].id), addedDualId);
        assert.equal((await db.query('SELECT clock_in FROM hr_time_records WHERE staff_id = $1 AND record_date = $2',
            [dual.id, future])).rows[0].clock_in instanceof Date, true);
        const { rows: [archived] } = await db.query(
            `SELECT segment.id, segment.hr_shift_id, segment.cancelled_staff_id, segment.cancelled_shift_date::text,
                    segment.cancelled_by, segment.cancelled_at, terms.rate::text
             FROM hr_shift_segments segment JOIN hr_freelance_segment_terms terms ON terms.segment_id = segment.id
             WHERE segment.id = $1`, [target.id]
        );
        assert.equal(archived.id, String(target.id));
        assert.equal(archived.hr_shift_id, null);
        assert.equal(archived.cancelled_staff_id, dual.id);
        assert.equal(archived.cancelled_shift_date, future);
        assert.match(archived.cancelled_by, /^freelance_qa_creator_/);
        assert.ok(archived.cancelled_at instanceof Date);
        assert.equal(archived.rate, '120.00');
        const replayCancel = await request(auth, '/api/staff/schedule', { method: 'PUT', body: cancellation });
        assert.equal(replayCancel.status, 409);
        assert.equal((await replayCancel.json()).code, 'HR_SHIFT_PLAN_STALE');
        assert.equal((await request(viewer, '/api/staff/schedule', { method: 'PUT', body: cancellation })).status, 403);
        const noLongerActive = (await (await request(auth, `/api/payroll/freelance/day?date=${future}&staffId=${dual.id}`)).json()).data;
        assert.ok(noLongerActive.every(day => day.segments.every(block => String(block.id) !== String(target.id))));
        const reassigned = await writePlan(dual.id, future, [...listed.segments, dualPlan[1]], { expectedUpdatedAt: listed.planUpdatedAt });
        assert.equal(reassigned.status, 200, await reassigned.clone().text());
        const assignment = (await reassigned.json()).data.segments.find(block => block.professionKey === 'trampoline_instructor');
        assert.notEqual(String(assignment.id), String(target.id));
        console.log('Cancellation and department proof', JSON.stringify({ repeatedCellButtons: 0, editorsAt320: 2,
            overviewDepartment: 'trampoline', scopedDepartment: 'trampoline', archivedRate: archived.rate,
            cancelledId: target.id, reassignedId: assignment.id, preservedBlocks: listed.segments.length, replayStatus: replayCancel.status }));

        stage = 'freelance row edits';
        await openSchedule();
        const mixedRecord = freelanceRefsInCell(staff.id);
        await mixedRecord.first().click();
        await openFreelanceDayPlan();
        await setTime(cards.nth(1), '16:00', '20:00');
        await savePlan();
        const matchingTimes = page.locator('.sch-cell[data-date="' + date + '"] [data-schedule-freelance-ref][title^="16:00–20:00"]');
        assert.equal(await matchingTimes.count(), 2);
        await mixedRecord.and(page.locator('[title^="16:00–20:00"]')).click();
        await openFreelanceDayPlan();
        assert.ok((await page.locator('#schModalTitle').textContent()).includes(staffName));
        await setTime(cards.nth(1), '14:00', '17:00');
        await savePlan();
        const selectedSegmentId = await controlRecords.nth(1).getAttribute('data-schedule-freelance-ref');
        await controlRecords.nth(1).click();
        await openFreelanceDayPlan();
        assert.equal(await cards.nth(1).getAttribute('data-segment-id'), selectedSegmentId);
        await page.locator('#schCancelBtn').click();
        await page.locator('[data-schedule-freelance-ref="' + selectedSegmentId + '"]').click();
        await openFreelanceDayPlan();
        assert.ok((await page.locator('#schModalTitle').textContent()).includes(controlName));
        assert.equal(await cards.nth(1).getAttribute('data-segment-id'), selectedSegmentId);
        await page.locator('#schCancelBtn').click();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByText('Зміну збережено', { exact: true }).first().waitFor({ state: 'hidden' });
        await controlRecords.first().evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await assertFits();
        await page.screenshot({ path: path.join(out, 'freelance-row-two-intervals-mobile.png') });
        await page.setViewportSize({ width: 1440, height: 900 });
        stage = 'schedule reload';
        cell = await openSchedule();
        await controlRecords.nth(0).click();
        await openFreelanceDayPlan();
        assert.match(await page.locator('#schModalTitle').textContent(), /12:00–16:00/);
        await page.locator('#schCancelBtn').click();
        await controlRecords.nth(1).click();
        await openFreelanceDayPlan();
        assert.match(await page.locator('#schModalTitle').textContent(), /16:00–20:00/);
        await page.locator('#schCancelBtn').click();
        const controlPlanAtReload = (await (await request(auth, '/api/staff/schedule?from=' + date + '&to=' + date)).json())
            .data.find(plan => plan.staff_id === control.id);
        const removeUnagreedFixture = await writePlan(control.id, date, [controlPlanAtReload.segments[0]],
            { expectedUpdatedAt: controlPlanAtReload.planUpdatedAt });
        assert.equal(removeUnagreedFixture.status, 200, await removeUnagreedFixture.text());
        await openSchedule();
        await controlRecords.nth(1).waitFor({ state: 'detached' });
        await controlRecords.first().click();
        await openFreelanceDayPlan();
        await setTime(cards.first(), '23:00', '01:00');
        await cards.first().getByLabel('День зміни').selectOption('01');
        await savePlan();
        await controlRecords.and(page.locator('[title*="23:00–01:00"]')).first().click();
        await openFreelanceDayPlan();
        await setTime(cards.first(), '12:00', '16:00');
        await cards.first().getByLabel('День зміни').selectOption('00');
        await savePlan();
        await page.setViewportSize({ width: 390, height: 844 });
        await openStandaloneScheduleControls(page);
        await controlRecords.first().evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
        await page.screenshot({ path: path.join(out, 'freelance-row-mobile.png') });
        await page.setViewportSize({ width: 1440, height: 900 });
        const attendanceClient = await db.connect();
        try {
            await attendanceClient.query('BEGIN');
            const work = { staffId: control.id, recordDate: date, businessContext: 'event_genix', performedBy: 'qa' };
            const { rows: [times] } = await attendanceClient.query(
                "SELECT ($1::date + TIME '12:10') AT TIME ZONE 'Europe/Kyiv' AS arrival, ($1::date + TIME '16:00') AT TIME ZONE 'Europe/Kyiv' AS departure",
                [date]
            );
            await recordAttendanceClockIn(attendanceClient, { ...work, actualTime: times.arrival });
            await recordAttendanceClockOut(attendanceClient, { ...work, actualTime: times.departure });
            await attendanceClient.query('COMMIT');
        } finally {
            attendanceClient.release();
        }
        await cell.locator('.sch-freelance-mark').waitFor();
        await setScheduleWorkMode(page, 'freelance');
        await cell.press('Enter');
        await continueToFullDayPlan(page);
        assert.equal(await cards.nth(1).locator('[data-segment-field="work-mode"]').inputValue(), 'freelance');
        assert.equal(await cards.nth(1).locator('[data-day-pay-slot]').count(), 0);
        assert.match(await cards.first().locator('[data-day-pay-preview]').textContent(), /240 хв/);
        await page.screenshot({ path: path.join(out, 'schedule-desktop.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('#schCancelBtn').click();
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        await cell.press('Enter');
        await continueToFullDayPlan(page);
        assert.equal(await cards.nth(1).locator('[data-segment-field="work-mode"]').inputValue(), 'freelance');
        await cards.nth(1).locator(':scope > summary').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(out, 'schedule-mobile.png') });

        stage = 'attendance fixture';
        const { rows: [fact] } = await db.query(
            `INSERT INTO hr_time_records (staff_id, record_date, clock_in, clock_out, status, business_context, total_worked_minutes)
             VALUES ($1,$2,($2::date + TIME '09:00') AT TIME ZONE 'Europe/Kyiv',
                 ($2::date + TIME '17:00') AT TIME ZONE 'Europe/Kyiv','present','event_genix',420) RETURNING id`,
            [staff.id, date]
        );
        assert.ok(fact.id);
        stage = 'finance terms and confirmation';
        await page.locator('#schCancelBtn').click();
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        const freelanceLink = page.getByRole('link', { name: 'Фріланс-розрахунки' });

        stage = 'mobile schedule controls';
        const actions = page.locator('#scheduleMoreBtn');
        const copy = page.locator('#copyWeekBtn');
        for (const width of [390, 320]) {
            await setWidth(width);
            await page.evaluate(() => window.scrollTo(0, 0));
            await assertFits();
            await actions.focus();
            await actions.press('Enter');
            assert.equal(await actions.getAttribute('aria-expanded'), 'true');
            await copy.waitFor();
            await page.waitForFunction(width => {
                const ids = ['staffFreelanceFinanceLink', 'scheduleMoreBtn', 'copyWeekBtn', 'printBtn'];
                return ids.every(id => {
                    const box = document.getElementById(id)?.getBoundingClientRect();
                    return box && box.left >= -0.01 && box.right <= width + 0.01 && box.height >= 43.99;
                });
            }, width).catch(async error => {
                const state = await page.evaluate(() => ({
                    menuHidden: document.getElementById('scheduleMoreMenu')?.hidden,
                    boxes: ['staffFreelanceFinanceLink', 'scheduleMoreBtn', 'copyWeekBtn', 'printBtn'].map(id => {
                        const node = document.getElementById(id);
                        const { left, right, height } = node?.getBoundingClientRect() || {};
                        return { id, hidden: node?.hidden, left, right, height };
                    })
                }));
                throw new Error(`Schedule actions must fit ${width}px: ${JSON.stringify(state)}`, { cause: error });
            });
            await page.locator('.staff-schedule-command-bar').screenshot({
                path: path.join(out, `schedule-actions-${width}.png`), animations: 'disabled'
            });
            // The «Ще» menu takes focus on its first item; arrows reach copy-week.
            await copy.focus();
            await copy.press('Escape');
            assert.equal(await actions.getAttribute('aria-expanded'), 'false');
            assert.equal(await actions.evaluate(node => document.activeElement === node), true);
        }
        await actions.click();
        await copy.click();
        const copyDialog = page.locator('#scheduleCopyWeekDialog');
        if (await copyDialog.isVisible()) {
            await copyDialog.locator('[data-copy-week-cancel]').click();
            await copyDialog.waitFor({ state: 'hidden' });
        }
        const exported = page.waitForResponse(response => response.url().endsWith('/api/staff/schedule/export-xlsx'));
        if (await actions.getAttribute('aria-expanded') !== 'true') await actions.click();
        await page.locator('#exportExcelBtn').click();
        assert.equal((await exported).status(), 200);
        const printPopup = page.waitForEvent('popup');
        if (await actions.getAttribute('aria-expanded') !== 'true') await actions.click();
        await page.locator('#printBtn').click();
        const printed = await printPopup;
        await printed.locator('table').first().waitFor();
        await printed.close();

        stage = 'finance navigation';
        if (await actions.getAttribute('aria-expanded') !== 'true') await actions.click();
        await freelanceLink.click();
        // A-106 (2026-12-11): the schedule link carries the schedule's day as freelanceDate.
        await page.waitForURL(url => url.pathname === '/finance' && url.searchParams.get('mode') === 'operations'
            && url.searchParams.get('tab') === 'freelance' && /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('freelanceDate') || ''));
        await page.locator('#freelanceFinanceTab').waitFor();
        assert.equal(await page.locator('#freelanceFinanceTab').getAttribute('aria-current'), 'page');
        await page.locator('#sidebarToggle').click();
        await revealFinanceMenu();
        await page.screenshot({ path: path.join(out, 'menu-mobile.png'), animations: 'disabled' });
        await menuFinance.click();
        await page.locator('[data-finance-group="overview"][aria-current="page"]').waitFor();
        await page.getByRole('button', { name: 'Результати й аналітика', exact: true }).click();
        await page.waitForURL('**/finance?mode=insights');
        await page.getByRole('button', { name: 'Зарплати й розрахунки' }).click();
        await page.waitForURL('**/finance?mode=operations&tab=salary');
        await page.locator('#freelanceFinanceTab').click();
        await page.waitForURL('**/finance?mode=operations&tab=freelance');
        await page.goBack();
        await page.locator('#tabSalary').waitFor();
        await page.goForward();
        await page.locator('#freelanceTitle').waitFor();
        await page.reload();
        await page.locator('#freelanceTitle').waitFor();
        await setWidth(1440);
        await revealFinanceMenu();
        await saveScreenshot('menu-desktop');
        await setWidth(900);
        assert.equal(await menuFinance.getAttribute('aria-current'), 'page');
        assert.ok((await menuFinance.boundingBox()).width > 0);
        await setWidth(1440);
        const content = page.locator('#freelancePayrollContent');
        await content.getByRole('heading', { name: 'Виходи за вибрану дату' }).waitFor();
        await content.getByRole('heading', { name: 'Розрахунки за вибрану дату' }).waitFor();
        const controlPanel = content.locator('.freelance-workday').filter({ hasText: controlName });
        await controlPanel.getByText(/План 12:00–16:00/).waitFor();
        await controlPanel.getByText(/Факт\s+12:10–16:00 · 3 год 50 хв\s+· До розрахунку 0 хв/).waitFor();
        let [controlDay] = (await (await request(auth, endpoint + '&staffId=' + control.id)).json()).data;
        const correctionPath = '/api/hr/records/' + controlDay.attendance_id + '/correct';
        await db.query("UPDATE hr_time_records SET auto_closed = TRUE, status = 'auto_closed', clock_out = NULL WHERE id = $1",
            [controlDay.attendance_id]);
        [controlDay] = (await (await request(auth, endpoint + '&staffId=' + control.id)).json()).data;
        assert.equal(controlDay.attendanceState, 'review');
        const correction = { record_version: controlDay.record_version, clock_out_time: '16:00', notes: 'Synthetic HR review' };
        const corrected = await request(auth, correctionPath, { method: 'PUT', body: correction });
        assert.equal(corrected.status, 200);
        [controlDay] = (await (await request(auth, endpoint + '&staffId=' + control.id)).json()).data;
        assert.equal(controlDay.actualMinutes, 230);
        const [controlSegment] = controlDay.segments;
        assert.equal(controlSegment.confirmedMinutes, null);
        const controlSchedule = (await (await request(auth, '/api/staff/schedule?from=' + date + '&to=' + date)).json())
            .data.find(plan => plan.staff_id === control.id);
        const lockedCancellation = () => writePlan(control.id, date, [], { status: 'dayoff', primaryProfessionKey: null,
            expectedUpdatedAt: controlSchedule.planUpdatedAt, cancelFreelanceSegmentIds: [controlSegment.id] });
        const startedCancel = await lockedCancellation();
        assert.equal(startedCancel.status, 409);
        assert.equal((await startedCancel.json()).code, 'FREELANCE_CANCELLATION_AFTER_START');
        assert.equal((await request(auth, '/api/payroll/freelance/terms', {
            method: 'POST', body: { staffId: control.id, date, segmentId: controlSegment.id, rateUnit: 'hour', rate: '120', reason: 'Synthetic control' }
        })).status, 201);
        const confirmation = { staffId: control.id, date, attendanceId: controlDay.attendance_id,
            allocations: [{ segmentId: controlSegment.id, minutes: 230 }] };
        await page.reload();
        await controlPanel.getByRole('button', { name: 'Підтвердити час' }).click();
        const controlDialog = page.getByRole('dialog');
        assert.equal(await controlDialog.locator('input[type=number]').inputValue(), '230');
        const confirmed = page.waitForResponse(response => response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/payroll/freelance/attendance');
        await controlDialog.getByRole('button', { name: 'Підтвердити', exact: true }).click();
        assert.equal((await confirmed).status(), 201);
        const confirmedCancel = await lockedCancellation();
        assert.equal(confirmedCancel.status, 409);
        assert.equal((await confirmedCancel.json()).code, 'FREELANCE_CANCELLATION_CONFIRMED');
        const locked = await request(auth, correctionPath, { method: 'PUT', body: { ...correction, clock_out_time: '16:05' } });
        assert.equal(locked.status, 409);
        assert.equal((await locked.json()).code, 'FREELANCE_ATTENDANCE_LOCKED');
        assert.equal((await request(auth, '/api/payroll/freelance/attendance', { method: 'POST', body: confirmation })).status, 409);
        await page.reload();
        await controlPanel.getByText(/До розрахунку 3 год 50 хв/).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await controlPanel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(out, 'freelance-confirmed-230-mobile.png') });
        await page.setViewportSize({ width: 1440, height: 900 });
        assert.equal(await content.locator('.freelance-settlement').filter({ hasText: controlName }).count(), 1);
        const exportedPayroll = await request(auth, '/api/payroll/export-xlsx?month=' + date.slice(0, 7));
        assert.equal(exportedPayroll.status, 200);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await exportedPayroll.arrayBuffer());
        const freelanceSheet = workbook.getWorksheet('Фріланс');
        const controlRows = freelanceSheet.getRows(2, freelanceSheet.rowCount - 1)
            .filter(sheetRow => sheetRow.getCell(1).value === date && sheetRow.getCell(2).value === controlName);
        assert.equal(controlRows.length, 1);
        assert.equal(controlRows[0].getCell(3).value, Number(controlSegment.id));
        assert.deepEqual(controlRows[0].values.slice(4), ['12:00', '16:00', 240, '12:10', '16:00', 230, 'Підтверджено', 230]);
        const scheduleLink = controlPanel.getByRole('link', { name: 'Відкрити в графіку' });
        const linkedPage = await page.context().newPage();
        await linkedPage.goto(new URL(await scheduleLink.getAttribute('href'), base).href);
        await linkedPage.locator('#schModalOverlay').waitFor();
        assert.match(await linkedPage.locator('#schModalTitle').textContent(), /12:00–16:00/);
        await linkedPage.close();
        const staffPanel = content.locator('.freelance-workday').filter({ hasText: staffName });
        await staffPanel.getByText('За графіком', { exact: false }).waitFor();
        await staffPanel.getByText('Фріланс', { exact: false }).waitFor();
        const terms = staffPanel.getByRole('button', { name: 'Погодити умови' });
        await terms.focus();
        await terms.press('Enter');
        await page.getByRole('dialog').waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(await terms.evaluate(node => document.activeElement === node), true);
        await terms.click();
        let dialog = page.getByRole('dialog');
        await dialog.locator('[name=rateUnit]').selectOption('fixed');
        await dialog.locator('[name=rate]').fill('480');
        await dialog.locator('[name=reason]').fill('Synthetic fixed rate');
        await dialog.getByRole('button', { name: 'Підтвердити', exact: true }).click();
        await staffPanel.getByText('480.00 грн за вихід', { exact: false }).waitFor();
        await staffPanel.getByRole('button', { name: 'Підтвердити час' }).click();
        dialog = page.getByRole('dialog');
        const minuteInputs = dialog.locator('input[type=number]');
        await minuteInputs.nth(0).fill('240');
        await minuteInputs.nth(1).fill('180');
        await dialog.getByRole('button', { name: 'Підтвердити', exact: true }).click();
        stage = 'finance payment';

        const paymentPanel = content.locator('.freelance-settlement').filter({ hasText: staffName });
        const pay = paymentPanel.getByRole('button', { name: 'Зафіксувати виплату' });
        await paymentPanel.getByText('До виплати', { exact: true }).waitFor();
        const payAmount = async (amount, expectedState) => {
            await pay.click();
            const paymentDialog = page.getByRole('dialog');
            assert.equal(await paymentDialog.locator('[name=paymentDate]').inputValue(), date);
            await paymentDialog.getByLabel('Сума, грн').fill(amount);
            await paymentDialog.locator('[name=accountId]').selectOption({ label: `Freelance account ${suffix}` });
            await paymentDialog.locator('[name=categoryId]').selectOption({ label: `Freelance expense ${suffix}` });
            await paymentDialog.locator('[name=reason]').fill('Synthetic registration only');
            const recorded = page.waitForResponse(response => response.url().includes('/api/payroll/freelance/payments')
                && response.request().method() === 'POST');
            await paymentDialog.getByRole('button', { name: 'Підтвердити', exact: true }).click();
            const result = await recorded;
            assert.equal(result.status(), 201, (await result.json()).error);
            await paymentPanel.getByText(expectedState, { exact: true }).waitFor();
        };
        await payAmount('123', 'Частково оплачено');
        assert.match(await paymentPanel.locator('.freelance-amounts').textContent(), /357/);
        await page.getByText('Виплату зафіксовано', { exact: true }).waitFor({ state: 'hidden' });
        await page.evaluate(() => {
            localStorage.setItem('pzp_dark_mode', 'false');
            window.initDarkMode();
            window.scrollTo(0, 0);
        });
        await saveScreenshot('finance-desktop');
        await setWidth(390);
        await assertFits();
        await saveScreenshot('finance-mobile');
        await setWidth(320);
        await assertFits();
        await page.evaluate(() => {
            localStorage.setItem('pzp_dark_mode', 'true');
            window.initDarkMode();
        });
        await saveScreenshot('finance-mobile-320-dark');
        await payAmount('357', 'Оплачено');
        const [paidDay] = (await (await request(auth, endpoint + '&staffId=' + staff.id)).json()).data;
        const paidCorrection = await request(auth, '/api/hr/records/' + paidDay.attendance_id + '/correct', {
            method: 'PUT', body: { record_version: paidDay.record_version, clock_out_time: '17:05', notes: 'Synthetic paid correction attempt' }
        });
        assert.equal(paidCorrection.status, 409);
        assert.equal((await paidCorrection.json()).code, 'FREELANCE_ATTENDANCE_LOCKED');
        assert.equal(await pay.count(), 0);

        stage = 'finance reversal';
        const reversePayment = async state => {
            await paymentPanel.locator('summary').click();
            await paymentPanel.getByRole('button', { name: 'Сторнувати' }).first().click();
            const reversalDialog = page.getByRole('dialog');
            assert.equal(await reversalDialog.getByRole('button', { name: 'Скасувати' }).evaluate(node => document.activeElement === node), true);
            assert.equal(await reversalDialog.locator('[name=paymentDate]').inputValue(), date);
            await reversalDialog.locator('[name=categoryId]').selectOption({ label: `Freelance reversal ${suffix}` });
            await reversalDialog.locator('[name=reason]').fill('Synthetic reversal only');
            const reversed = page.waitForResponse(response => response.url().includes('/api/payroll/freelance/reversals')
                && response.request().method() === 'POST');
            await reversalDialog.getByRole('button', { name: 'Сторнувати', exact: true }).click();
            assert.equal((await reversed).status(), 201);
            await paymentPanel.getByText(state, { exact: true }).waitFor();
        };
        await reversePayment('Частково оплачено');
        await reversePayment('До виплати');

        stage = 'previous balance, empty date and retry';
        const dateInput = page.getByLabel('Робоча дата');
        const tomorrow = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
        await dateInput.fill(tomorrow);
        await page.locator('[aria-labelledby="freelanceOverdueHeading"]').getByText(staffName, { exact: true }).waitFor();
        const yesterday = new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
        const dayRoute = '**/api/payroll/freelance/day?*';
        await page.route(dayRoute, route => route.fulfill({ status: 503, json: { error: 'Тестова помилка завантаження' } }), { times: 1 });
        await dateInput.fill(yesterday);
        const retry = page.getByRole('button', { name: 'Повторити', exact: true });
        await retry.click();
        await page.getByText('За вибрану дату даних немає.', { exact: true }).waitFor();
        assert.equal(await dateInput.inputValue(), yesterday);
        assert.equal(await retry.isVisible(), false);
        await page.evaluate(() => window.scrollTo(0, 0));
        await saveScreenshot('finance-empty-320-dark');

        stage = 'finance request race';
        let releasePreviousDay;
        const releasePreviousDayRequest = new Promise(resolve => { releasePreviousDay = resolve; });
        const previousDayRoute = url => url.pathname === '/api/payroll/freelance/settlement'
            && url.searchParams.get('date') === tomorrow;
        await page.route(previousDayRoute, async route => {
            await releasePreviousDayRequest;
            await route.continue();
        }, { times: 1 });
        const previousDayRequested = page.waitForRequest(request => previousDayRoute(new URL(request.url())));
        await dateInput.fill(tomorrow);
        await previousDayRequested;
        await dateInput.fill(yesterday);
        const empty = page.getByText('За вибрану дату даних немає.', { exact: true });
        await empty.waitFor();
        const previousDayResponse = page.waitForResponse(response => previousDayRoute(new URL(response.url())));
        releasePreviousDay();
        await (await previousDayResponse).finished();
        assert.equal(await empty.isVisible(), true);
        assert.equal(await content.getByText(staffName, { exact: true }).count(), 0);

        stage = 'finance and schedule access';
        const viewerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
        await initializeBrowserSession(viewerContext, viewer);
        const viewerPage = await viewerContext.newPage();
        await viewerPage.goto(new URL('/profile', base).href, { waitUntil: 'domcontentloaded' });
        await viewerPage.locator('#sidebarToggle').click();
        await viewerPage.locator('#sidebarNav.open').waitFor();
        await viewerPage.locator('#sidebarLinks.rendered').waitFor({ state: 'attached' });
        assert.equal(await viewerPage.locator('#sidebarLinks a[href="/finance"]').count(), 0);
        await viewerContext.close();

        if (membership) {
            stage = 'read-only finance and schedule access';
            const reader = await login('creator', { identity: 'read_only', deniedActions: [
                'hr.schedule.manage', 'manage_payroll_rules', 'manage_payroll_accrual',
                'confirm_payroll_payment', 'reverse_payroll_payment'
            ] });
            const readerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
            await initializeBrowserSession(readerContext, reader);
            const readerPage = await readerContext.newPage();
            const readerDiagnostics = [];
            readerPage.on('pageerror', error => readerDiagnostics.push('pageerror: ' + error.message));
            readerPage.on('console', message => {
                if (message.type() === 'error') readerDiagnostics.push('console: ' + message.text().slice(0, 300));
            });
            readerPage.on('response', response => {
                if (response.status() >= 400) readerDiagnostics.push(response.status() + ' ' + new URL(response.url()).pathname);
            });
            readerPage.on('framenavigated', frame => {
                if (frame === readerPage.mainFrame()) readerDiagnostics.push('navigated ' + new URL(frame.url()).pathname);
            });
            await readerPage.goto(new URL('/staff', base).href, { waitUntil: 'domcontentloaded' });
            await readerPage.waitForFunction(() => window.StaffSchedulePage?.isInitialized()).catch(async error => {
                console.error('Read-only reader diagnostics:', JSON.stringify(readerDiagnostics));
                const state = await readerPage.evaluate(() => ({
                    redirects: window.RedirectDiagnostics?.export?.() || null,
                    staffPage: typeof canAccessPage === 'function' ? canAccessPage('/staff') : null,
                    staffDecision: AppState?.authPermissions?.capabilities?.['page:/staff'] || null,
                    membership: AppState?.currentUser?.businessMembershipAccess
                        ? { invalid: AppState.currentUser.businessMembershipAccess.invalid,
                            reason: AppState.currentUser.businessMembershipAccess.reason,
                            enabled: AppState.currentUser.businessMembershipAccess.membershipEnabled } : null
                })).catch(stateError => ({ stateError: stateError.message }));
                console.error('Read-only reader state:', JSON.stringify(state).slice(0, 6000));
                throw error;
            });
            await openStandaloneScheduleControls(readerPage);
            await showDayListLayout(readerPage);
            if (await readerPage.locator('#weekLabel').getAttribute('aria-expanded') === 'false') await readerPage.locator('#weekLabel').click();
            await readerPage.locator('#scheduleDateFrom').fill(date);
            await readerPage.locator('#scheduleDateTo').fill(date);
            await readerPage.locator('#applyScheduleRangeBtn').click();
            await readerPage.locator('#scheduleWrapper[aria-busy="false"]:not([inert])').waitFor();
            await clickScheduleDept(readerPage, 'animators');
            await readerPage.locator(`#scheduleDayList [data-day-strip] [data-day="${date}"]`).click();
            const readerRowInDay = readerPage.locator(`#scheduleDayList [data-day-staff="${staff.id}"]`).first();
            await readerRowInDay.waitFor();
            assert.equal(await readerRowInDay.evaluate(row => row.tagName), 'P');
            await readerRowInDay.click();
            assert.equal(await readerPage.locator('#schModalOverlay').isVisible(), false);
            assert.equal(await readerPage.locator('#schSaveBtn').isVisible(), false);
            await readerPage.locator('#scheduleFiltersBtn').click();
            await readerPage.locator('#scheduleWorkModeFilter').selectOption('freelance');
            await readerPage.locator('#scheduleFiltersPanel [data-schedule-popover-close]').click();
            await fillScheduleSearch(readerPage, 'No matching synthetic employees');
            assert.equal(await readerPage.locator('#scheduleAddFreelanceBtn').isVisible(), false);
            await readerPage.locator('#scheduleMoreBtn').click();
            assert.equal(await readerPage.locator('#copyWeekBtn').isVisible(), false);
            await readerPage.getByRole('link', { name: 'Фріланс-розрахунки' }).click();
            const readerRow = readerPage.locator('.freelance-settlement').filter({ hasText: staffName });
            await readerRow.getByText('До виплати', { exact: true }).waitFor();
            assert.equal(await readerPage.getByRole('button', { name: 'Типова ставка' }).count(), 0);
            assert.equal(await readerRow.getByRole('button', { name: 'Зафіксувати виплату' }).count(), 0);
            await readerRow.locator('summary').click();
            assert.equal(await readerRow.getByRole('button', { name: 'Сторнувати' }).count(), 0);
            await readerContext.close();
        }

        stage = 'old schedule address';
        await page.goto(new URL('/hr#leaves', base).href, { waitUntil: 'domcontentloaded' });
        await page.waitForURL(url => url.pathname === '/staff');
        await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
        await page.locator('#scheduleMoreBtn').click();
        await page.locator('#staffScheduleShell').getByRole('link', { name: 'Фріланс-розрахунки' }).waitFor();
        await assertFits();
        await page.locator('#printBtn').waitFor();
        await page.locator('#scheduleMoreBtn').click();
        await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
        await fillScheduleSearch(page, staffName);
        // The isolated app can show a reconnect toast over the command bar.
        await page.locator('#staffScheduleShell .staff-schedule-command-bar').screenshot({
            path: path.join(out, 'schedule-320.png'), animations: 'disabled',
            style: '#toastContainer { visibility: hidden }'
        });
        stage = 'mobile night schedule';
        const nightDate = kyivDate.format(new Date(browserTime.getTime() + 2 * 86400000));
        await page.setViewportSize({ width: 390, height: 844 });
        const nightFixture = await writePlan(staff.id, nightDate, [
            { professionKey: 'animator', workMode: 'regular', shiftStart: '22:00', shiftEnd: '01:00',
                startDayOffset: 0, endDayOffset: 1 },
            { professionKey: 'animator', workMode: 'freelance', shiftStart: '01:00', shiftEnd: '03:00',
                startDayOffset: 1, endDayOffset: 1 }
        ]);
        assert.equal(nightFixture.status, 200, await nightFixture.text());
        cell = await openSchedule(nightDate);
        await cell.press('Enter');
        await continueToFullDayPlan(page);
        await openPeriod(cards.nth(1));
        await setTime(cards.nth(1), '01:00', '03:15');
        for (const width of [390, 360, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            await cards.nth(1).getByLabel('День зміни').scrollIntoViewIfNeeded();
            await assertFits();
            await page.locator('#schModalOverlay').screenshot({
                path: path.join(out, `schedule-night-${width}.png`), animations: 'disabled',
                style: '#toastContainer { visibility: hidden }'
            });
        }
        await page.setViewportSize({ width: 390, height: 844 });
        const nightSave = page.waitForResponse(response => new URL(response.url()).pathname === '/api/staff/schedule'
            && response.request().method() === 'PUT');
        await page.locator('#schSaveBtn').click();
        const savedNight = await nightSave;
        assert.equal(savedNight.status(), 200);
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });
        cell = await openSchedule(nightDate);
        await cell.press('Enter');
        await continueToFullDayPlan(page);
        assert.equal(await cards.first().getByLabel('День зміни').inputValue(), '01');
        assert.equal(await cards.nth(1).getByLabel('День зміни').inputValue(), '11');
        assert.equal(await cards.nth(1).locator('[data-segment-field="work-mode"]').inputValue(), 'freelance');
        await page.locator('#schCancelBtn').click();
        // A-28: the worker's own overnight freelance block is in their cell, not repeated in the freelance row.
        const nightRecord = cell.locator('[data-schedule-freelance-ref]').first();
        await setWidth(320);
        // The block is a line inside the worker's cell now; bring the whole line into the schedule viewport.
        // Wait for the resize re-render (it restores the previous horizontal scroll), then bring the line in.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.locator('#scheduleWrapper[aria-busy="false"]').waitFor();
        await nightRecord.evaluate(node => {
            node.scrollIntoView({ block: 'center', inline: 'nearest' });
            const wrapper = document.getElementById('scheduleWrapper');
            const box = node.getBoundingClientRect();
            const view = wrapper.getBoundingClientRect();
            if (box.right > view.right - 2) wrapper.scrollLeft += Math.ceil(box.right - view.right + 4);
            else if (box.left < view.left + 2) wrapper.scrollLeft -= Math.ceil(view.left - box.left + 4);
        });
        await assertFits();
        await page.screenshot({ path: path.join(out, 'schedule-freelance-overnight-320.png') });
        const nightBounds = await nightRecord.evaluate(button => {
            const viewport = document.getElementById('scheduleWrapper').getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return { left: box.left, right: box.right, viewportLeft: viewport.left, viewportRight: viewport.right };
        });
        assert.ok(nightBounds.left >= nightBounds.viewportLeft - 1 && nightBounds.right <= nightBounds.viewportRight + 1,
            'The overnight interval and day offset must fit the visible schedule: ' + JSON.stringify(nightBounds));
        await nightRecord.click();
        await openFreelanceDayPlan();
        assert.equal(await cards.nth(1).getByLabel('День зміни').inputValue(), '11');
        await page.locator('#schCancelBtn').click();
        await setWidth(390);

        stage = 'mobile factual breaks';
        const { rows: [breakStaff] } = await db.query(`INSERT INTO staff
            (name, department, position, role_type, rate_unit, hourly_rate, is_active)
            VALUES ('Synthetic break operator', 'animators', 'Synthetic QA', 'animator', 'hour', 120, true)
            RETURNING id`);
        const { rows: [breakRecord] } = await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, status, business_context)
            VALUES ($1, $2, clock_timestamp() - INTERVAL '1 hour', 'present', 'event_genix') RETURNING id`,
            [breakStaff.id, date]);
        await page.goto(new URL('/hr#today', base).href, { waitUntil: 'domcontentloaded' });
        const breakRow = page.locator(`#todayList [data-staff-id="${breakStaff.id}"]`);
        await breakRow.waitFor({ state: 'attached' });
        // Phone: search sits behind the filter toggle and switches the board to the matching tab.
        const fillTodaySearch = async value => {
            // After a reload the toggle is bound only once Today has rendered.
            await page.locator('#todayList .hr-today-card').first().waitFor({ state: 'attached' });
            if (!(await page.locator('#todaySearch').isVisible())) await page.locator('#todayFilterToggle').click();
            await page.locator('#todaySearch').waitFor({ state: 'visible' });
            await page.locator('#todaySearch').fill(value);
        };
        // Break actions live in the row «⋯» menu (№20).
        const rowMenuItem = async (row, label) => {
            const more = row.locator('.hr-today-more');
            if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
            return page.locator('#todayRowMenu').getByRole('menuitem', { name: label, exact: true });
        };
        await fillTodaySearch('Synthetic break operator');
        await breakRow.waitFor();
        const breakRequest = async label => {
            const control = await rowMenuItem(breakRow, label);
            try {
                const [response] = await Promise.all([
                    page.waitForResponse(item => new URL(item.url()).pathname ===
                        `/api/hr/records/${breakRecord.id}/correct` && item.request().method() === 'PUT'),
                    control.click()
                ]);
                assert.equal(response.status(), 200, (await response.json()).error);
            } catch (error) {
                const state = await page.evaluate(staffId => {
                    const record = todayData?.data?.find(item => Number(item.staff_id) === staffId)?.record;
                    return { hasRecord: Boolean(record), hasVersion: Boolean(record?.record_version),
                        managed: canManageHrSchedule(), readOnly: isTodayRecoveryReadOnly(),
                        pending: todayClockPending.has(staffId), breakCount: record?.break_intervals?.length };
                }, breakStaff.id);
                throw new Error(`${label} (${JSON.stringify(state)}): ${error.message}`);
            }
        };
        await breakRequest('Почати перерву');
        await breakRow.getByText(/Перерва триває з \d{2}:\d{2}/).waitFor();
        assert.doesNotMatch(await breakRow.innerText(), /Перерви:/);
        await page.mouse.move(0, 0);
        await page.getByText('Перерву почато', { exact: true }).waitFor({ state: 'hidden' });
        await breakRequest('Завершити перерву');
        await breakRow.getByText(/Перерва триває/).waitFor({ state: 'detached' });
        // A break of under a minute is hidden on the card (№16), but it is stored closed.
        assert.deepEqual(await page.evaluate(staffId => {
            const record = todayData?.data?.find(item => Number(item.staff_id) === staffId)?.record;
            return (record?.break_intervals || []).map(interval => Boolean(interval.endedAt));
        }, breakStaff.id), [true]);
        for (const width of [360, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await assertFits();
            await breakRow.screenshot({ path: path.join(out, `attendance-breaks-${width}.png`), animations: 'disabled',
                style: '#toastContainer { visibility: hidden }' });
        }

        stage = 'manual confirmation of a break after departure';
        const { rows: [reviewStaff] } = await db.query(`INSERT INTO staff
            (name, department, position, role_type, rate_unit, hourly_rate, is_active)
            VALUES ('Synthetic break review', 'animators', 'Synthetic QA', 'animator', 'hour', 120, true)
            RETURNING id`);
        const { rows: [reviewBreak] } = await db.query(`INSERT INTO hr_time_records
            (staff_id, record_date, clock_in, clock_out, status, business_context, break_intervals)
            VALUES ($1, $2, clock_timestamp() - INTERVAL '1 hour', clock_timestamp() - INTERVAL '2 minutes',
                'present', 'event_genix', jsonb_build_array(jsonb_build_object(
                    'startedAt', to_char((clock_timestamp() - INTERVAL '20 minutes') AT TIME ZONE 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'endedAt', NULL)))
            RETURNING id, to_char((clock_timestamp() - INTERVAL '10 minutes') AT TIME ZONE 'Europe/Kyiv',
                'YYYY-MM-DD"T"HH24:MI') AS end_local`, [reviewStaff.id, date]);
        await page.reload({ waitUntil: 'domcontentloaded' });
        const reviewRow = page.locator(`#todayList [data-staff-id="${reviewStaff.id}"]`);
        await reviewRow.waitFor({ state: 'attached' });
        await fillTodaySearch('Synthetic break review');
        await reviewRow.waitFor();
        const reviewDialog = page.getByRole('dialog', { name: 'Підтвердити завершення перерви' });
        await (await rowMenuItem(reviewRow, 'Підтвердити завершення перерви')).press('Enter');
        await reviewDialog.waitFor();
        await page.keyboard.press('Escape');
        await reviewDialog.waitFor({ state: 'hidden' });
        assert.equal(await reviewRow.locator('.hr-today-more').evaluate(button => button === document.activeElement), true,
            'focus returns to the row «⋯»');
        await (await rowMenuItem(reviewRow, 'Підтвердити завершення перерви')).click();
        await reviewDialog.getByLabel('Дата й час за Києвом').fill(reviewBreak.end_local);
        await reviewDialog.getByLabel('Причина').fill('Синтетичне підтвердження часу');
        await page.setViewportSize({ width: 360, height: 844 });
        await assertFits();
        await reviewDialog.screenshot({ path: path.join(out, 'attendance-break-review-360.png'), animations: 'disabled',
            style: '#toastContainer { visibility: hidden }' });
        const [reviewed] = await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname ===
                `/api/hr/records/${reviewBreak.id}/correct` && response.request().method() === 'PUT'),
            reviewDialog.getByRole('button', { name: 'Зберегти час перерви' }).click()
        ]);
        assert.equal(reviewed.status(), 200, (await reviewed.json()).error);
        await reviewRow.getByText(/Перерви: \d{2}:\d{2}–\d{2}:\d{2}/).waitFor();

        stage = 'reserve freelance attendance through HR Today';
        const todayPath = '/api/hr/today';
        const beforeReserve = await (await request(auth, todayPath)).json();
        assert.ok(!beforeReserve.data.some(item => item.staff_id === reserve.id), 'Future plans do not put reserve on today’s roster');
        const noPlan = await request(auth, '/api/hr/clock-in', { method: 'POST', body: { staff_id: reserve.id, date } });
        assert.equal(noPlan.status, 409);
        assert.equal((await noPlan.json()).code, 'ATTENDANCE_RESERVE_FREELANCE_NOT_SCHEDULED');
        const plannedReserve = await writePlan(reserve.id, date, [{
            professionKey: 'animator', shiftStart: '00:00', shiftEnd: '00:01', workMode: 'freelance'
        }], { reserveFreelance: true });
        assert.equal(plannedReserve.status, 200, await plannedReserve.text());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await fillTodaySearch(reserve.name);
        const todayReserve = page.locator(`#todayList [data-staff-id="${reserve.id}"]`);
        await todayReserve.getByText(/резерв · фріланс/i).waitFor();
        await todayReserve.screenshot({ path: path.join(out, 'freelance-reserve-today-360.png'), animations: 'disabled' });
        const markReserve = async (action, time) => {
            // After the plan end an open shift shows «Закрити зміну» instead of «інший час».
            await todayReserve.getByRole('button', { name: action === 'in' ? /Обрати час приходу/ : /Обрати час виходу|Закрити зміну/ }).first().click();
            const dialog = page.locator('#hrTodayClockDialog');
            await dialog.locator('#hrTodayClockTime').fill(time);
            const [result] = await Promise.all([
                page.waitForResponse(response => new URL(response.url()).pathname === '/api/hr/clock-' + action),
                dialog.locator('button[type="submit"]').click()
            ]);
            assert.equal(result.status(), 200, await result.text());
            await dialog.waitFor({ state: 'hidden' });
        };
        await markReserve('in', '00:00');
        await markReserve('out', '00:01');
        const [reserveDay] = (await (await request(auth, endpoint + '&staffId=' + reserve.id)).json()).data;
        assert.equal(reserveDay.attendanceState, 'ready');
        const [reserveBlock] = reserveDay.segments;
        if (!Number(reserveBlock.rate)) {
            const terms = await request(auth, '/api/payroll/freelance/terms', { method: 'POST',
                body: { staffId: reserve.id, date, segmentId: reserveBlock.id, rateUnit: 'hour', rate: '120', reason: 'Synthetic reserve' } });
            assert.equal(terms.status, 201);
        }
        const confirmReserve = await request(auth, '/api/payroll/freelance/attendance', { method: 'POST',
            body: { staffId: reserve.id, date, attendanceId: reserveDay.attendance_id,
                allocations: [{ segmentId: reserveBlock.id, minutes: reserveDay.actualMinutes }] } });
        assert.equal(confirmReserve.status, 201, await confirmReserve.text());

        stage = 'Today navigation to a historical freelance block';
        const reviewDate = laterDate(-3);
        const historicalPlan = await writePlan(trampolineReserve.id, reviewDate, [
            { professionKey: 'trampoline_instructor', workMode: 'freelance', shiftStart: '09:00', shiftEnd: '10:00' },
            { professionKey: 'trampoline_instructor', workMode: 'freelance', shiftStart: '12:00', shiftEnd: '13:00' }
        ], { reserveFreelance: true });
        assert.equal(historicalPlan.status, 200, await historicalPlan.clone().text());
        const historicalEntry = (await historicalPlan.json()).data;
        await db.query(`UPDATE staff SET secondary_professions = '["reception"]' WHERE id = $1`, [staff.id]);
        const regularPlan = await writePlan(staff.id, reviewDate, [{
            professionKey: 'animator', workMode: 'regular', shiftStart: '10:00', shiftEnd: '11:00'
        }]);
        assert.equal(regularPlan.status, 200, await regularPlan.text());
        await db.query(`INSERT INTO hr_time_records (staff_id, record_date, status, business_context)
            VALUES ($1, $2, 'manual_review', 'event_genix')`, [trampolineReserve.id, reviewDate]);
        // The schedule is its own page, so the way back to «Сьогодні» is a page load.
        const openToday = () => page.goto(new URL('/hr', base).href, { waitUntil: 'domcontentloaded' });
        await page.goto(new URL('/staff', base).href, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.StaffSchedulePage?.isInitialized());
        await readRange(reviewDate, reviewDate);
        await showScheduleTable(page);
        await clickScheduleDept(page, 'animators');
        await setScheduleWorkMode(page, 'all');
        const animators = page.locator('[data-schedule-group-toggle="animators"]');
        if (await animators.getAttribute('aria-expanded') !== 'true') await animators.click();
        await page.locator(`.sch-cell[data-staff="${staff.id}"][data-date="${reviewDate}"]`).first().click();
        await continueToFullDayPlan(page);
        await openPeriod(cards.first());
        await cards.first().locator('[data-segment-field="paid-profession"]').selectOption('reception', { force: true });
        const draftNote = 'Synthetic pending draft for a regular employee';
        await page.locator('#schNote').fill(draftNote);
        { const sourceSummary = cards.first().locator('.sch-pay-source:not([open]) > summary');
        if (await sourceSummary.count()) await sourceSummary.click(); }
        await cards.first().locator('[data-schedule-pay-conditions]').click();
        await page.waitForURL(url => url.hash === '#team' && url.searchParams.has('scheduleDraft'));
        const readDraft = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('pzp_schedule_hr_draft_v1')));
        const draft = await readDraft();
        assert.equal(draft.pending, true);
        assert.equal(draft.staffId, staff.id);
        // Today keeps the schedule link in the row «⋯» menu; the day switcher picks the reviewed date.
        const historicalLink = page.getByRole('menuitem', { name: 'Відкрити графік: ' + trampolineReserve.name });
        const searchToday = async name => {
            if (!(await page.locator('#todaySearch').isVisible())) await page.locator('#todayFilterToggle').click();
            await page.locator('#todaySearch').fill(name);
        };
        const openTodayRowMenu = async name => {
            const more = page.locator('#todayList .hr-today-card', { hasText: name }).locator('.hr-today-more');
            await more.first().waitFor();
            if (await more.first().getAttribute('aria-expanded') !== 'true') await more.first().click();
        };
        const prepareToday = async () => {
            await page.waitForFunction(() => Boolean(document.getElementById('todayDayPicker')?.onchange));
            if (await page.locator('#todayDayPicker').inputValue() !== reviewDate) {
                await page.locator('#todayDayPicker').fill(reviewDate);
                await page.locator('#todayDayPicker').dispatchEvent('change');
            }
            await page.waitForFunction(date => document.getElementById('todayDayToday')?.hidden === false
                && document.getElementById('todayDayPicker')?.value === date, reviewDate);
            await searchToday(trampolineReserve.name);
            await openTodayRowMenu(trampolineReserve.name);
            await historicalLink.waitFor();
        };
        await page.goto(new URL('/hr', base).href, { waitUntil: 'domcontentloaded' });
        await prepareToday();
        const href = await historicalLink.getAttribute('href');
        assert.equal(new URL(href, base).searchParams.get('scheduleDate'), reviewDate);
        const scheduleRangePattern = '**/api/staff/schedule?**';
        const failLinkedRange = async route => {
            const params = new URL(route.request().url()).searchParams;
            if (params.get('from') !== reviewDate || params.get('to') !== reviewDate) return route.fallback();
            return route.fulfill({ status: 503, json: { success: false, error: 'Synthetic schedule load failure' } });
        };
        await page.route(scheduleRangePattern, failLinkedRange);
        await historicalLink.press('Enter');
        const retryLinkedRange = page.locator('#scheduleRangeRetryBtn');
        await retryLinkedRange.waitFor();
        await page.unroute(scheduleRangePattern, failLinkedRange);
        await retryLinkedRange.click();
        const firstBlock = trampolineRow.getByRole('button', { name: /09:00.*10:00/ });
        await firstBlock.waitFor();
        assert.equal(await page.locator('#schModalOverlay.visible').count(), 0, 'Retry must not open an unrelated draft');
        await page.waitForFunction(() => document.activeElement?.dataset.freelanceStaff);
        assert.equal(await firstBlock.evaluate(button => button === document.activeElement), true);
        assert.equal((await readDraft()).pending, true);

        await clickScheduleDept(page, 'animators');
        await setScheduleWorkMode(page, 'regular');
        await fillScheduleSearch(page, staffName);
        await openToday();
        await prepareToday();
        await historicalLink.press('Enter');
        await page.waitForFunction(() => document.activeElement?.dataset.freelanceStaff
            && /09(:00)?–10(:00)?/.test(document.activeElement.textContent));
        assert.equal(await firstBlock.evaluate(button => button === document.activeElement), true);
        assert.equal(await firstBlock.getAttribute('data-freelance-date'), reviewDate);
        assert.equal(await page.locator('[data-schedule-group-toggle="trampoline"]').getAttribute('aria-expanded'), 'true');
        assert.equal(await firstBlock.isVisible(), true);
        // A page load drops the «За графіком» filter, so the linked freelance shift is never hidden by it.
        assert.equal(await page.locator('#scheduleWorkModeFilter').inputValue(), 'all');
        await assertFits();
        await page.screenshot({ path: path.join(out, 'freelance-today-focus-360.png'), animations: 'disabled' });
        await page.goto(new URL(href, base).href, { waitUntil: 'domcontentloaded' });
        await firstBlock.waitFor();
        await page.waitForFunction(() => document.activeElement?.dataset.freelanceStaff);
        assert.equal(await firstBlock.evaluate(button => button === document.activeElement), true);
        assert.deepEqual(await readDraft(), draft, 'the direct link leaves the pending draft intact');
        await page.goto(new URL(draft.returnUrl, base).href, { waitUntil: 'domcontentloaded' });
        await page.locator('#schModalOverlay.visible').waitFor();
        assert.match(await page.locator('#schModalTitle').innerText(), new RegExp(staffName));
        assert.equal(await page.locator('#schNote').inputValue(), draftNote);
        await page.locator('#schCancelBtn').click();
        await page.getByRole('button', { name: 'Відкинути зміни' }).click();
        await page.locator('#schModalOverlay').waitFor({ state: 'hidden' });

        stage = 'Today navigation to a removed shift and to a regular employee';
        await openToday();
        await prepareToday();
        const removed = await request(auth, '/api/staff/schedule', { method: 'PUT', body: {
            staffId: trampolineReserve.id, date: reviewDate, status: 'dayoff', reserveFreelance: true,
            expectedUpdatedAt: historicalEntry.planUpdatedAt, segments: []
        } });
        assert.equal(removed.status, 200, await removed.text());
        await historicalLink.click();
        await page.getByText('Фріланс-вихід на цю дату більше недоступний або його видалено.').waitFor();
        await fillScheduleSearch(page, '');
        await setScheduleWorkMode(page, 'all');
        await openToday();
        await page.waitForFunction(() => Boolean(document.getElementById('todayDayToday')?.onclick));
        if (await page.locator('#todayDayToday').isVisible()) await page.locator('#todayDayToday').click();
        await page.waitForFunction(() => document.getElementById('todayDayToday')?.hidden === true);
        await searchToday(staffName);
        await openTodayRowMenu(staffName);
        await page.getByRole('menuitem', { name: 'Відкрити графік: ' + staffName }).click();
        const regularRow = page.locator(`[data-schedule-staff-row="${staff.id}"]`);
        await regularRow.locator('[data-hr-profile]:focus').waitFor();
        assert.equal(await regularRow.getAttribute('class').then(value => value.includes('is-schedule-focus')), true);
        console.log(`Freelance actual-app browser journey passed (${membership ? 'Park membership' : 'compatibility'})`);
    } catch (error) {
        throw new Error(`Freelance browser stage failed: ${stage}: ${error.message}`, { cause: error });
    } finally {
        await browser?.close();
        if (restoreDayLock) await restoreDayLock();
        await db.end();
    }
}

run().catch(error => {
    console.error(error.message, error.cause?.stack || '');
    process.exitCode = 1;
});
