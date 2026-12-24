'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { BASE_URL, request } = require('../helpers');

async function addParkFixtureMembership(db, userId, role) {
    let { rows: [business] } = await db.query(
        "SELECT id, organization_id FROM businesses WHERE context_key='event_genix' AND access_mode='membership'"
    );
    if (!business) {
        const { rows: [organization] } = await db.query(
            "INSERT INTO organizations (slug,name) VALUES ('salary-cabinet-test','Synthetic cabinet Park') RETURNING id"
        );
        ({ rows: [business] } = await db.query(
            "INSERT INTO businesses (organization_id,context_key,label,short_label,access_mode) VALUES ($1,'event_genix','Synthetic Park','Park','membership') RETURNING id, organization_id",
            [organization.id]
        ));
    }
    await db.query('INSERT INTO organization_memberships (organization_id,user_id,role) VALUES ($1,$2,$3)',
        [business.organization_id, userId, role === 'creator' ? 'owner' : 'member']);
    await db.query('INSERT INTO business_memberships (business_id,organization_id,user_id,role,is_default) VALUES ($1,$2,$3,$4,true)',
        [business.id, business.organization_id, userId, role]);
}

test('profile endpoints return only the linked employee’s payroll and results', {
    skip: process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER !== 'true'
}, async t => {
    const { url } = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    const db = new Pool({ connectionString: url.toString() });
    t.after(() => db.end());
    const password = randomBytes(18).toString('hex');
    const hash = await bcrypt.hash(password, 10);
    const suffix = randomBytes(5).toString('hex');
    const month = '2024-02';
    async function createEmployee(key, gross, linked = true) {
        const username = `profile_${key}_${suffix}`;
        const name = 'Test Employee ' + suffix;
        const user = (await db.query(
            `INSERT INTO users (username, password_hash, name, role, is_active)
             VALUES ($1, $2, $3, 'animator', true) RETURNING id`,
            [username, hash, name]
        )).rows[0];
        const staff = (await db.query(
            `INSERT INTO staff (name, department, position, role_type, is_active)
             VALUES ($1, 'Test', 'Test', 'animator', true) RETURNING id`, [name]
        )).rows[0];
        if (linked) {
            await db.query(
                `INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
                 VALUES ($1, $2, $3, 'animator', true)`, [user.id, staff.id, name]
            );
        }
        await db.query(
            `INSERT INTO payroll_reports (period_month, staff_id, gross_amount, deductions_amount, net_amount, status, breakdown_json)
             VALUES ($1, $2, $3, 100, $3::numeric - 100, 'approved', $4::jsonb)`,
            [month, staff.id, gross, JSON.stringify({ professionRateSummary: [
                { profession_key: 'animator', rate: 120, amount: gross, rate_unit: 'hour', actual_minutes: 600 }
            ] })]
        );
        const session = await request('POST', '/api/auth/login', { username, password });
        assert.equal(session.status, 200, JSON.stringify(session.data));
        return { userId: user.id, staffId: staff.id, token: session.data.token };
    }

    const own = await createEmployee('own', 2000);
    const foreign = await createEmployee('foreign', 9000);
    const unlinked = await createEmployee('unlinked', 8000, false);
    await db.query(
        `INSERT INTO hr_time_records (staff_id, record_date, planned_start, clock_in, late_minutes, status, business_context)
         VALUES ($1, '2024-02-03', '10:00', '2024-02-03T08:12:00Z', 12, 'late', 'event_genix')`,
        [own.staffId]
    );
    await db.query(
        `INSERT INTO hr_audit_log (staff_id, action, details, created_at)
         VALUES ($1, 'rating_add', '{"score":4,"comment":"Fixture review"}', '2024-02-03T12:00:00Z')`,
        [own.staffId]
    );
    const salaryPath = `/api/auth/profile/me/salary?month=${month}`;
    const forged = await fetch(BASE_URL + salaryPath + `&staffId=${foreign.staffId}&userId=${foreign.userId}`, {
        headers: { Authorization: 'Bearer ' + own.token }
    });
    assert.equal(forged.status, 200);
    assert.match(forged.headers.get('cache-control'), /no-store/);
    const salary = await forged.json();
    assert.equal(salary.gross, 2000);
    assert.equal(salary.detail.rates[0].rate, 120);
    assert.equal(salary.payTermsSource, 'recorded');
    assert.deepEqual(salary.payTerms.map(item => item.rate), [120]);
    assert.equal(salary.late[0].minutes, 12);
    assert.equal(salary.paid, null);
    assert.equal((await request('GET', salaryPath, null, foreign.token)).data.gross, 9000);
    assert.equal((await request('GET', salaryPath, null, unlinked.token)).data.state, 'unavailable');
    assert.ok([401, 403].includes((await request('GET', salaryPath)).status));
    const otherBusiness = await request('GET', salaryPath + '&business_context=dar', null, own.token);
    assert.ok(otherBusiness.status === 403 || otherBusiness.data?.state === 'unavailable');
    const currentMonth = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date()).slice(0, 7);
    const currentSalary = await request('GET', `/api/auth/profile/me/salary?month=${currentMonth}`, null, own.token);
    assert.equal(currentSalary.status, 200, JSON.stringify(currentSalary.data));
    assert.equal(currentSalary.data.state, 'empty');
    assert.equal(currentSalary.data.gross, null);

    const agreement = async (business, worker, original, day, state, simultaneousRoles = null) => (await db.query(
        `INSERT INTO staff_substitutions (business_context, staff_id, original_staff_id, work_date,
                 source_type, source_id, slot_key, state, version, input_json, quote_json,
                 source_snapshot, created_by)
         VALUES ($1,$2,$3,$4,$7,$5,$8,$6,1,
                 '{"professionKey":"animator","reason":"Private fixture reason"}',
                 '{"estimateMinor":99999}',$9::jsonb,'synthetic')
         RETURNING id::text`,
        [business, worker, original, day, randomBytes(8).toString('hex'), state,
            simultaneousRoles ? 'hr_shift' : 'standalone', simultaneousRoles ? 'partial' : 'main',
            JSON.stringify(simultaneousRoles ? { simultaneousRoles } : {})]
    )).rows[0].id;
    const cover = await agreement('event_genix', own.staffId, foreign.staffId, '2024-02-29', 'active',
        [{ professionKey:'host', amountMinor:12345 }, { professionKey:'manager' }]);
    const handedOff = await agreement('event_genix', foreign.staffId, own.staffId, '2024-02-03', 'cancelled');
    const unrelated = await agreement('event_genix', foreign.staffId, unlinked.staffId, '2024-02-11', 'active');
    await agreement('event_genix', own.staffId, foreign.staffId, '2024-03-01', 'active');
    await agreement('dar', own.staffId, foreign.staffId, '2024-02-15', 'active');

    const resultsPath = `/api/auth/profile/me/results?month=${month}`;
    const results = await request('GET', resultsPath + `&staffId=${foreign.staffId}`, null, own.token);
    assert.equal(results.status, 200, JSON.stringify(results.data));
    assert.equal(results.data.current.attendance.late, 1);
    assert.equal(results.data.current.ratings, undefined);
    assert.equal(results.data.dailyTasks.days.length, 7);
    assert.deepEqual(results.data.dailyTasks.monthDays.map(day => day.date),
        Array.from({ length: 29 }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`));
    assert.equal(results.data.previous.month, '2024-01');
    assert.deepEqual(results.data.substitutions, [
        { id:cover, date:'2024-02-29', state:'active', role:'replacement', partial:true, professionKey:'animator', simultaneousProfessionKeys:['host','manager'] },
        { id:handedOff, date:'2024-02-03', state:'cancelled', role:'original', partial:false, professionKey:'animator', simultaneousProfessionKeys:[] }
    ]);
    const foreignResults = await request('GET', resultsPath, null, foreign.token);
    assert.equal(foreignResults.status, 200, JSON.stringify(foreignResults.data));
    assert.deepEqual(foreignResults.data.substitutions.map(item => item.id), [cover, unrelated, handedOff]);
    assert.deepEqual(foreignResults.data.substitutions[0].simultaneousProfessionKeys, ['host','manager']);
    assert.doesNotMatch(JSON.stringify(results.data.substitutions), /Private fixture reason|99999|12345/);
    const otherProfile = await request('GET', `/api/auth/profile/${own.userId}`, null, foreign.token);
    assert.doesNotMatch(JSON.stringify(otherProfile.data), /gross|deductions|Fixture review/);
});

test('salary terms survive a blocked partial month and the same browser shows the approved preview', {
    skip: process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER !== 'true'
}, async t => {
    const { url } = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    const db = new Pool({ connectionString: url.toString() });
    t.after(() => db.end());
    const { createPayrollProfile, saveStaffPayrollProfileAssignments } = require('../../services/hrPayrollProfiles');
    const month = '2024-11';
    const from = month + '-18';
    const actor = 'synthetic-cabinet-review';
    const { rows: [operator] } = await db.query('SELECT id FROM users WHERE username=$1', [process.env.TEST_USER]);
    await addParkFixtureMembership(db, operator.id, 'creator');
    const userSession = await request('POST', '/api/auth/login', { username: process.env.TEST_USER, password: process.env.TEST_PASS });
    assert.equal(userSession.status, 200);
    const auth = userSession.data;
    assert.equal(auth.user.membershipMode, 'membership');
    const token = auth.accessToken || auth.token;
    const { rows: [staff] } = await db.query(
        `INSERT INTO staff (name, department, position, role_type, is_active, hire_date)
         VALUES ('Synthetic cabinet director', 'Test', 'Test', 'art_director', true, '2024-01-01') RETURNING id`
    );
    await db.query(
        `INSERT INTO employee_profiles (user_id, staff_id, full_name, role, is_active)
         VALUES ($1,$2,'Synthetic cabinet director','art_director',true)`, [auth.user.id, staff.id]
    );
    const profile = await createPayrollProfile({
        title: 'Synthetic fixed salary for cabinet', professionKey: 'art_director', rateUnit: 'month',
        defaultRate: 19000, effectiveFrom: from,
        payRules: { schemaVersion: 1, monthly: { mode: 'fixed', partialMonth: 'review' } }
    }, actor, { db });
    await saveStaffPayrollProfileAssignments(staff.id, {
        mode: 'patch',
        reason: 'Synthetic cabinet fixture',
        assignments: [{ professionKey: 'art_director', profileId: profile.id, effectiveFrom: from }]
    }, actor, { db });

    const salaryPath = '/api/auth/profile/me/salary?month=' + month + '&businessContext=park';
    const before = await request('GET', salaryPath, null, token);
    assert.equal(before.status, 200);
    assert.equal(before.data.state, 'blocked');
    assert.equal(before.data.gross, null);
    assert.equal(before.data.paid, null);
    assert.deepEqual(before.data.payTerms, [{ profession: 'art_director', kind: 'base', unit: 'month',
        rate: 19000, from, to: month + '-30', future: false, oneDay: false }]);
    assert.deepEqual(before.data.issues, [{ type: 'partial_month', from, to: month + '-30', profession: 'art_director' }]);

    const { requirePlaywright } = require('../browser/timeline-room-summary-browser-smoke');
    const { chromium } = requirePlaywright();
    const fs = require('node:fs');
    const path = require('node:path');
    const candidates = [chromium.executablePath(), process.env.PROFILE_BROWSER_PATH,
        process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : null];
    const executablePath = candidates.find(candidate => candidate && fs.existsSync(candidate));
    assert.ok(executablePath, 'Install Chromium or select PROFILE_BROWSER_PATH');
    const browser = await chromium.launch({ headless: true, executablePath });
    t.after(() => browser.close());
    const browserContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await browserContext.addInitScript(({ auth }) => {
        const access = auth.accessToken || auth.token;
        localStorage.setItem('pzp_token', access);
        localStorage.setItem('pzp_access_token', access);
        localStorage.setItem('pzp_current_user', JSON.stringify(auth.user));
        localStorage.setItem('pzp_crm_business_context', 'park');
        localStorage.setItem('pzp_crm_business_context_user', String(auth.user.id || auth.user.username));
        if (auth.refreshToken) localStorage.setItem('pzp_refresh_token', auth.refreshToken);
    }, { auth });
    const page = await browserContext.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(BASE_URL).origin
        ? route.continue() : route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const profileUrl = BASE_URL + '/profile?tab=salary&month=' + month + '&businessContext=park';
    const evidence = process.env.HR_EMPLOYEE_SALARY_BROWSER_OUTPUT || 'output/playwright/employee-salary';
    fs.mkdirSync(evidence, { recursive: true });
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Умови оплати', exact: true }).waitFor();
    await page.getByText(/HR має погодити розрахунок за неповний місяць: 18–30 листопада/).waitFor();
    assert.match(await page.locator('#profileEmployeeMonthBody').innerText(), /19\s?000,00/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.locator('#profileEmployeeMonthBody').screenshot({ path: path.join(evidence, 'blocked-mobile.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#profileEmployeeMonthBody').screenshot({ path: path.join(evidence, 'blocked-desktop.png') });
    // The employee cabinet is display-only: approval stays in HR, opened here by its own deep link.
    assert.equal(await page.getByRole('link', { name: 'Відкрити погодження в HR' }).count(), 0);
    const target = new URL('/hr?' + new URLSearchParams({ businessContext: 'park', businessScope: 'single', employee: staff.id,
        profileTab: 'payroll', profession: 'art_director', payDate: from, payReview: month }) + '#team', BASE_URL);
    const navigationRequests = [];
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/') || url.pathname === '/hr' || url.pathname.includes('/hr-compensation-ui.js')) {
            navigationRequests.push([url.pathname, response.status()]);
        }
    });
    const reviewResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/payroll-rules')
        && new URL(response.url()).searchParams.get('view') === 'monthly_reviews');
    await page.goto(target.href, { waitUntil: 'domcontentloaded' });
    const opened = await reviewResponse.catch(async error => {
        const status = await page.evaluate(() => ({
            editor: document.querySelector('#staffEditModal')?.dataset.cardState,
            currentId: document.querySelector('#editStaffId')?.value,
            hrReviewAvailable: typeof window.HrCompensationUi?.reviewFromLink,
            routeHasReview: new URLSearchParams(location.search).has('payReview'),
            notices: [...document.querySelectorAll('[role=alert],.toast,.notification')].map(node => node.textContent.trim()).filter(Boolean)
        }));
        throw new Error(error.message + ' | ' + JSON.stringify({ page: page.url(), navigationRequests, errors, status }));
    });
    assert.equal(opened.status(), 200);
    assert.equal(new URL(opened.url()).searchParams.get('month'), month);
    const dialog = page.locator('.form-modal-dialog').filter({ hasText: 'Погодження розрахунку' });
    await dialog.locator('.confirm-message').waitFor();
    assert.match(await dialog.locator('#fm_reviewDetails').innerText(), new RegExp(from));
    await dialog.getByLabel('Причина / підстава').fill('Synthetic reviewed November');
    const approved = page.waitForResponse(response => response.url().includes('/payroll-rules/component-input')
        && response.request().method() === 'PUT');
    await dialog.getByRole('button', { name: 'Погодити розрахунок' }).click();
    assert.equal((await approved).status(), 200);
    const after = await request('GET', salaryPath, null, token);
    assert.equal(after.data.state, 'ready');
    assert.equal(after.data.status, 'preview');
    assert.deepEqual(after.data.payTerms, before.data.payTerms);
    assert.deepEqual(after.data.issues, []);
    assert.equal(after.data.gross, 8233); // The existing preview rounds total accrual to whole hryvnias.
    assert.equal(after.data.paid, null);
    await page.goto(profileUrl, { waitUntil: 'domcontentloaded' });
    await page.getByText('Попередній розрахунок', { exact: false }).first().waitFor();
    await page.locator('#profileEmployeeMonthBody').screenshot({ path: path.join(evidence, 'approved-desktop.png') });
    assert.deepEqual(errors, []);

    const full = await request('GET', salaryPath.replace(month, '2024-12'), null, token);
    assert.equal(full.data.state, 'ready');
    assert.equal(full.data.gross, 19000);
    const empty = await request('GET', salaryPath.replace(month, '2024-10'), null, token);
    assert.equal(empty.data.gross, null);
    assert.deepEqual(empty.data.payTerms, []);
});

test('salary displays only personal terms in the selected period, including weekday rates and one-date additions', {
    skip: process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER !== 'true'
}, async t => {
    const { url } = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    const db = new Pool({ connectionString: url.toString() });
    t.after(() => db.end());
    const { createPayrollProfile, createPayrollProfileVersion, saveStaffPayrollProfileAssignments } = require('../../services/hrPayrollProfiles');
    const { savePayrollDayException } = require('../../services/hrPayrollConditions');
    const password = randomBytes(18).toString('hex');
    const username = 'salary-terms-' + randomBytes(6).toString('hex');
    const { rows: [user] } = await db.query(
        `INSERT INTO users (username,password_hash,name,role,is_active) VALUES ($1,$2,'Salary terms fixture','animator',true) RETURNING id`,
        [username, await bcrypt.hash(password, 10)]
    );
    const { rows: [staff] } = await db.query(
        `INSERT INTO staff (name,department,position,role_type,is_active,secondary_professions) VALUES ('Salary terms fixture','Test','Test','animator',true,'["host"]'::jsonb) RETURNING id`
    );
    await db.query(
        `INSERT INTO employee_profiles (user_id,staff_id,full_name,role,is_active) VALUES ($1,$2,'Salary terms fixture','animator',true)`,
        [user.id, staff.id]
    );
    await db.query(
        `INSERT INTO staff_role_assignments (staff_id,profession_key,is_primary,status,admission_status,internship_status,created_by,updated_by)
         VALUES ($1,'host',false,'active','approved','none','synthetic','synthetic')`, [staff.id]
    );
    const now = new Date();
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
    const month = first.toISOString().slice(0, 7);
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const actor = 'synthetic-cabinet-terms';
    const base = await createPayrollProfile({
        title: 'Synthetic variable day rate', professionKey: 'animator', defaultRate: 110, rateUnit: 'hour', effectiveFrom: month + '-03'
    }, actor, { db });
    await createPayrollProfileVersion(base.id, {
        defaultRate: 500, rateUnit: 'day', effectiveFrom: month + '-15', changeReason: 'Synthetic change',
        dayRates: [{ isoWeekday: 6, rate: 600 }, { isoWeekday: 7, rate: 600 }]
    }, actor, { db });
    const additional = await createPayrollProfile({
        title: 'Synthetic additional profession', professionKey: 'host', defaultRate: 175, rateUnit: 'hour', effectiveFrom: month + '-05'
    }, actor, { db });
    await saveStaffPayrollProfileAssignments(staff.id, { mode: 'patch', reason: 'Synthetic roles', assignments: [
        { profileId: base.id, professionKey: 'animator', effectiveFrom: month + '-03' },
        { profileId: additional.id, professionKey: 'host', effectiveFrom: month + '-05' }
    ] }, actor, { db });
    await savePayrollDayException(db, {
        staffId: staff.id, professionKey: 'host', workDate: month + '-22', purpose: 'additional',
        rate: 250, rateUnit: 'hour', reason: 'Synthetic one-date rate', expectedVersion: 0,
        idempotencyKey: 'cabinet-one-day-rate'
    }, { username: actor });
    await addParkFixtureMembership(db, user.id, 'animator');
    const session = await request('POST', '/api/auth/login', { username, password });
    assert.equal(session.status, 200);
    const token = session.data.accessToken || session.data.token;
    const path = '/api/auth/profile/me/salary?month=' + month + '&businessContext=park';
    const { data, status } = await request('GET', path, null, token);
    assert.equal(status, 200);
    assert.equal(data.state, 'empty');
    assert.equal(data.gross, null);
    assert.equal(data.paid, null);
    assert.deepEqual(data.payTerms, [
        { profession:'animator', kind:'base', unit:'hour', rate:110, from:month+'-03', to:month+'-14', future:true, oneDay:false },
        { profession:'host', kind:'additional', unit:'hour', rate:175, from:month+'-05', to:last, future:true, oneDay:false },
        { profession:'animator', kind:'base', unit:'day', rate:null, from:month+'-15', to:last, future:true, oneDay:false,
            weekdayRates: Array.from({ length:7 }, (_,i) => ({ day:i+1, rate:i<5 ? 500 : 600 })) },
        { profession:'host', kind:'additional', unit:'hour', rate:250, from:month+'-22', to:month+'-22', future:true, oneDay:true }
    ]);
    const nextMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
    const next = await request('GET', path.replace(month, nextMonth), null, token);
    assert.equal(next.status, 200);
    assert.equal(next.data.payTerms.some(item => item.oneDay), false);
});
