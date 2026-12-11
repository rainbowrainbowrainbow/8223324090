'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl, assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { requirePlaywright } = require('./timeline-room-summary-browser-smoke');

const noChangesMessage = 'Змініть час початку або завершення зміни';
const completedShiftTimes = { start: '09:25', end: '21:55' };

async function createEditors(pool, base) {
    const { rows: [first] } = await pool.query('SELECT id FROM users WHERE username = $1', [process.env.TEST_USER]);
    assert.ok(first, 'the isolated runner provides the first editor');
    const secondUsername = 'qa_attendance_second_editor';
    const secondPassword = randomBytes(24).toString('base64url');
    const { rows: [second] } = await pool.query(`INSERT INTO users(username, password_hash, name, role)
        VALUES ($1, $2, 'QA Attendance Editor', 'admin') RETURNING id`, [secondUsername, await bcrypt.hash(secondPassword, 10)]);
    const { rows: [organization] } = await pool.query(`INSERT INTO organizations(slug, name)
        VALUES ('hr-correction-browser', 'HR Correction QA') RETURNING id`);
    const { rows: [business] } = await pool.query(`INSERT INTO businesses(organization_id, context_key, label, short_label, access_mode)
        VALUES ($1, 'event_genix', 'HR Correction QA', 'HR QA', 'membership') RETURNING id`, [organization.id]);

    for (const [actor, organizationRole, businessRole] of [[first, 'owner', 'creator'], [second, 'member', 'admin']]) {
        await pool.query('INSERT INTO organization_memberships(organization_id, user_id, role) VALUES ($1, $2, $3)',
            [organization.id, actor.id, organizationRole]);
        await pool.query(`INSERT INTO business_memberships(business_id, organization_id, user_id, role, is_default)
            VALUES ($1, $2, $3, $4, true)`, [business.id, organization.id, actor.id, businessRole]);
    }

    async function login(username, password) {
        const response = await fetch(new URL('/api/auth/login', base), {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Business-Context': 'event_genix' },
            body: JSON.stringify({ username, password })
        });
        assert.equal(response.status, 200, 'isolated fixture login');
        const auth = await response.json();
        assert.equal(auth.user.membershipMode, 'membership');
        return auth;
    }

    return [await login(process.env.TEST_USER, process.env.TEST_PASS), await login(secondUsername, secondPassword)];
}

async function createShift(pool, { date, name, start, end, overnight = false }) {
    const { rows: [staff] } = await pool.query(`INSERT INTO staff(name, department, position, role_type, hourly_rate, rate_unit, is_active)
        VALUES ($1, 'animators', 'QA', 'animator', 100, 'hour', true) RETURNING id`, [name]);
    await pool.query(`INSERT INTO staff_role_assignments(staff_id, profession_key, is_primary, status, admission_status, internship_status, created_by, updated_by)
        VALUES ($1, 'animator', true, 'active', 'approved', 'none', 'isolated_qa', 'isolated_qa')`, [staff.id]);
    if (overnight) {
        await pool.query(`INSERT INTO hr_shifts(staff_id, shift_date, planned_start, planned_end, break_minutes, shift_type, profession_key, created_by)
            VALUES ($1, $2, '22:00', '06:00', 0, 'regular', 'animator', 'isolated_qa')`, [staff.id, date]);
    }
    const { rows: [record] } = await pool.query(`INSERT INTO hr_time_records
        (staff_id, record_date, clock_in, clock_out, planned_start, planned_end, status, business_context)
        VALUES ($1, $2::date, ($2::date + $3::time) AT TIME ZONE 'Europe/Kyiv',
            ($2::date + $7::integer + $4::time) AT TIME ZONE 'Europe/Kyiv', $5::time, $6::time, 'present', 'event_genix') RETURNING id`,
    [staff.id, date, start, end, overnight ? '22:00' : null, overnight ? '06:00' : null, Number(overnight)]);
    return { staffId: staff.id, recordId: record.id };
}

async function editorPage(browser, base, auth) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const origin = new URL(base).origin;
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(session => {
        localStorage.setItem('pzp_token', session.accessToken || session.token);
        localStorage.setItem('pzp_access_token', session.accessToken || session.token);
        localStorage.setItem('pzp_current_user', JSON.stringify(session.user));
        if (session.refreshToken) localStorage.setItem('pzp_refresh_token', session.refreshToken);
    }, auth);
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    await page.goto(`${base}/hr?tab=today`, { waitUntil: 'domcontentloaded' });
    return page;
}

function staffRow(page, shift) {
    return page.locator(`#todayList [data-staff-id="${shift.staffId}"]`);
}

function isCorrection(request, shift) {
    return request.method() === 'PUT' && new URL(request.url()).pathname === `/api/hr/records/${shift.recordId}/correct`;
}

async function openCorrection(page, shift, { start, end = '', action = 'Виправити час' }) {
    // Corrections live in the Today row «⋯» menu.
    const more = staffRow(page, shift).locator('.hr-today-more');
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
    await page.locator('#correctionModal').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#corrRecordId').inputValue(), String(shift.recordId));
    assert.equal(await page.locator('#corrClockIn').inputValue(), start);
    assert.equal(await page.locator('#corrClockOut').inputValue(), end);
}

async function saveCorrection(page, shift, { start, end, reason, status = 200 }) {
    if (start) await page.locator('#corrClockIn').fill(start);
    if (end) await page.locator('#corrClockOut').fill(end);
    await page.locator('#corrNotes').fill(reason);
    const saved = page.waitForResponse(response => isCorrection(response.request(), shift));
    await page.locator('#corrSave').click();
    const response = await saved;
    const result = await response.json();
    assert.equal(response.status(), status, JSON.stringify({ error: result.error, code: result.code }));
    assert.equal(result.success, status === 200);
    assert.equal(response.request().postDataJSON().clock_in_time, start);
    assert.equal(response.request().postDataJSON().clock_out_time, end);
    if (status === 200) await page.locator('#correctionModal').waitFor({ state: 'hidden' });
    return result;
}

async function reload(page) {
    const handleDialog = dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
    page.on('dialog', handleDialog);
    try {
        await page.reload({ waitUntil: 'domcontentloaded' });
    } finally {
        page.off('dialog', handleDialog);
    }
}

async function assertCard(page, shift, { start, end }) {
    const row = staffRow(page, shift);
    await row.waitFor({ state: 'visible' });
    // The card's big time is the arrival while the shift is open and the departure once it is closed.
    assert.equal(await row.getAttribute('data-today-state'), end ? 'left' : 'on_shift');
    assert.equal((await row.locator('.hr-today-card-time').innerText()).trim(), end || start);
    assert.equal(await row.locator('.hr-clock-btn.clock-out').count(), end ? 0 : 1);
    if (end) assert.ok((await row.locator('.hr-today-card-plan').innerText()).includes(`прихід ${start}`));
}

async function readRecord(pool, shift) {
    const { rows: [record] } = await pool.query(`SELECT clock_in, clock_out, status, updated_at, compensation_snapshot, break_intervals,
        record_date::text, TO_CHAR(clock_out AT TIME ZONE 'Europe/Kyiv','YYYY-MM-DD HH24:MI') AS local_finish
        FROM hr_time_records WHERE id = $1`, [shift.recordId]);
    const { rows: audits } = await pool.query(`SELECT action, details FROM hr_audit_log
        WHERE details->>'record_id' = $1 OR details->>'recordId' = $1 ORDER BY id`, [String(shift.recordId)]);
    return { ...record, audits };
}

function correctionToast(page, message) {
    return page.locator('#toastContainer .toast').filter({ hasText: message }).last();
}

async function assertNetworkRetry(page, pool, shift) {
    await openCorrection(page, shift, completedShiftTimes);
    const before = await readRecord(pool, shift);
    const modal = page.locator('#correctionModal');
    const saveButton = modal.locator('#corrSave');
    const reason = 'QA network retry retains draft';
    const end = '21:40';
    await modal.locator('#corrClockOut').fill(end);
    await modal.locator('#corrNotes').fill(reason);

    const failed = page.waitForEvent('requestfailed', request => isCorrection(request, shift));
    await page.route(`**/api/hr/records/${shift.recordId}/correct`, route => route.abort('failed'), { times: 1 });
    await saveButton.click();
    const failedRequest = await failed;
    assert.match(failedRequest.failure().errorText, /ERR_FAILED/);
    await correctionToast(page, 'Не вдалося зберегти звірку. Спробуйте ще раз.').waitFor({ state: 'visible' });
    assert.ok(await modal.isVisible());
    assert.equal(await modal.locator('#corrClockIn').inputValue(), completedShiftTimes.start);
    assert.equal(await modal.locator('#corrClockOut').inputValue(), end);
    assert.equal(await modal.locator('#corrNotes').inputValue(), reason);
    assert.ok(await saveButton.isEnabled());
    assert.deepEqual(await readRecord(pool, shift), before, 'a network failure leaves the record and audit unchanged');

    const retry = page.waitForResponse(response => isCorrection(response.request(), shift));
    await saveButton.click();
    const retried = await retry;
    assert.equal(retried.status(), 200);
    assert.equal((await retried.json()).success, true);
    assert.deepEqual(retried.request().postDataJSON(), failedRequest.postDataJSON());
    await modal.waitFor({ state: 'hidden' });
    await reload(page);
    await assertCard(page, shift, { start: completedShiftTimes.start, end });
    const afterRetry = await readRecord(pool, shift);
    assert.equal(afterRetry.local_finish, `${before.record_date} ${end}`);
    assert.equal(afterRetry.audits.filter(entry => entry.action === 'correction').length, 1);
}

async function assertBreakCorrection(page, pool, shift) {
    const breakLabel = staffRow(page, shift).getByText(/Перерви: 13:00–13:30/);
    await breakLabel.waitFor({ state: 'visible' });
    const original = await readRecord(pool, shift);
    assert.equal(original.break_intervals.length, 1);
    const savedTimes = { start: completedShiftTimes.start, end: '20:45' };
    await openCorrection(page, shift, completedShiftTimes);
    await saveCorrection(page, shift, { end: savedTimes.end, reason: 'QA correction keeps existing break' });
    const corrected = await readRecord(pool, shift);
    assert.deepEqual(corrected.break_intervals, original.break_intervals);
    assert.equal(corrected.local_finish, `${original.record_date} ${savedTimes.end}`);
    await reload(page);
    await assertCard(page, shift, savedTimes);
    await breakLabel.waitFor({ state: 'visible' });

    await openCorrection(page, shift, savedTimes);
    const rejected = await saveCorrection(page, shift, { end: '13:15', reason: 'QA departure splits the saved break', status: 409 });
    assert.equal(rejected.code, 'ATTENDANCE_BREAK_OUTSIDE_SHIFT');
    assert.equal(rejected.error, 'Фактичний час зміни має охоплювати зафіксовані перерви.');
    await correctionToast(page, rejected.error).waitFor({ state: 'visible' });
    assert.deepEqual(await readRecord(pool, shift), corrected, 'a correction outside the break bounds changes neither the record nor the audit');
    await reload(page);
    await assertCard(page, shift, savedTimes);
    await breakLabel.waitFor({ state: 'visible' });
}

async function assertLockedPeriodCorrection(page, pool, shift) {
    const before = await readRecord(pool, shift);
    const month = before.record_date.slice(0, 7);
    await pool.query(`INSERT INTO payroll_period_locks (period_month, is_locked, locked_at, locked_by, note)
        VALUES ($1, true, NOW(), 'isolated_qa', 'Disposable QA locked period')`, [month]);
    await openCorrection(page, shift, completedShiftTimes);
    const rejected = await saveCorrection(page, shift, { end: '21:40', reason: 'QA cannot change a locked period', status: 423 });
    assert.ok(rejected.error.startsWith(`Зарплатний період ${month} закрито.`));
    await correctionToast(page, rejected.error).waitFor({ state: 'visible' });
    assert.deepEqual(await readRecord(pool, shift), before, 'the locked record and audit remain unchanged');
    const { rows: [period] } = await pool.query('SELECT is_locked FROM payroll_period_locks WHERE period_month = $1', [month]);
    assert.equal(period.is_locked, true);
    await reload(page);
    await assertCard(page, shift, completedShiftTimes);
    await openCorrection(page, shift, completedShiftTimes);
}

async function run() {
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const base = process.env.TEST_URL;
    assertSafeIsolatedTestUrl(base);
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    const pool = new Pool({ connectionString: target.url.toString(), ssl: target.isLocal ? false : { rejectUnauthorized: false } });
    let browser;
    try {
        const [firstEditor, secondEditor] = await createEditors(pool, base);
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
        const nextDate = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const active = await createShift(pool, { date, name: 'QA Active Correction', start: '09:10', end: null });
        const day = await createShift(pool, { date, name: 'QA Completed Correction', start: '09:25', end: '21:55' });
        const night = await createShift(pool, { date, name: 'QA Night Correction', start: '22:10', end: '05:55', overnight: true });
        const network = await createShift(pool, { date, name: 'QA Network Error', ...completedShiftTimes });
        const withBreak = await createShift(pool, { date, name: 'QA Break Correction', ...completedShiftTimes });
        const locked = await createShift(pool, { date, name: 'QA Locked Correction', ...completedShiftTimes });
        await pool.query(`UPDATE hr_time_records SET break_intervals = jsonb_build_array(jsonb_build_object(
            'startedAt', ($2::date + '13:00'::time) AT TIME ZONE 'Europe/Kyiv',
            'endedAt', ($2::date + '13:30'::time) AT TIME ZONE 'Europe/Kyiv'))
            WHERE id = $1`, [withBreak.recordId, date]);
        const { chromium } = requirePlaywright();
        browser = await chromium.launch({ headless: true, ...(fs.existsSync(chromium.executablePath()) ? {} : { channel: 'msedge' }) });
        const first = await editorPage(browser, base, firstEditor);
        const second = await editorPage(browser, base, secondEditor);

        await openCorrection(first, active, { start: '09:10' });
        const beforeNoOp = await readRecord(pool, active);
        const noOpRequests = [];
        const countNoOp = request => { if (isCorrection(request, active)) noOpRequests.push(request); };
        first.on('request', countNoOp);
        await first.locator('#corrNotes').fill('QA: attempt to save unchanged times');
        await first.locator('#corrSave').click();
        const notice = first.locator('#toastContainer').getByText(/Змініть час початку або завершення зміни|Зміну звірено/).last();
        await notice.waitFor({ state: 'visible' });
        assert.equal(await notice.innerText(), noChangesMessage);
        first.off('request', countNoOp);
        assert.equal(noOpRequests.length, 0, 'a change of reason alone sends no correction request');
        assert.deepEqual(await readRecord(pool, active), beforeNoOp, 'no timestamp or audit change');

        await saveCorrection(first, active, { start: '09:25', reason: 'QA: correct active arrival' });
        await reload(first);
        await assertCard(first, active, { start: '09:25' });
        assert.equal((await readRecord(pool, active)).clock_out, null);

        await first.locator('#todayReviewChip').click();
        await first.waitForFunction(() => document.getElementById('todayReviewChip')?.getAttribute('aria-pressed') === 'true');
        // A plain open shift today is not a review item any more (sched-today); the completed shift without a
        // planned end is, so it carries the explicit unchanged review.
        assert.equal(await staffRow(first, active).count(), 0, 'an ordinary open shift is not listed for review');
        await openCorrection(first, day, { start: '09:25', end: '21:55', action: 'Звірити зміну' });
        await saveCorrection(first, day, { reason: 'QA: explicitly review an unchanged shift' });
        await first.locator('#todayReviewChip').click();
        await first.waitForFunction(() => document.getElementById('todayReviewChip')?.getAttribute('aria-pressed') === 'false');

        await openCorrection(first, day, { start: '09:25', end: '21:55' });
        await openCorrection(second, day, { start: '09:25', end: '21:55' });
        const beforeInvalid = await readRecord(pool, day);
        const invalid = await saveCorrection(first, day, { start: '21:50', end: '09:30', reason: 'QA: reversed daytime interval', status: 400 });
        assert.equal(invalid.error, 'Час виходу має бути пізніше часу приходу');
        await first.getByText(invalid.error, { exact: true }).waitFor({ state: 'visible' });
        assert.deepEqual(await readRecord(pool, day), beforeInvalid, 'an invalid interval leaves the record and audit unchanged');
        await saveCorrection(first, day, { start: '09:30', end: '21:50', reason: 'QA: first editor updates both times' });
        const firstSave = await readRecord(pool, day);
        const stale = await saveCorrection(second, day, { end: '21:40', reason: 'QA: stale second editor', status: 409 });
        assert.equal(stale.code, 'ATTENDANCE_REVIEW_STALE');
        await second.getByText(stale.error, { exact: true }).waitFor({ state: 'visible' });
        assert.deepEqual(await readRecord(pool, day), firstSave, 'the second editor cannot overwrite or add audit entries');
        await reload(second);
        await assertCard(second, day, { start: '09:30', end: '21:50' });

        const originalNight = await readRecord(pool, night);
        await openCorrection(first, night, { start: '22:10', end: '05:55' });
        await saveCorrection(first, night, { end: '06:05', reason: 'QA: correct departure on the next Kyiv date' });
        const correctedNight = await readRecord(pool, night);
        assert.equal(correctedNight.record_date, date);
        assert.equal(correctedNight.local_finish, `${nextDate} 06:05`);
        assert.deepEqual(correctedNight.clock_in, originalNight.clock_in);
        await reload(first);
        await assertCard(first, night, { start: '22:10', end: '06:05' });
        await openCorrection(first, night, { start: '22:10', end: '06:05' });

        await reload(first);
        await assertNetworkRetry(first, pool, network);
        await assertBreakCorrection(first, pool, withBreak);
        await assertLockedPeriodCorrection(first, pool, locked);

        console.log('HR time correction: unchanged save blocked, explicit review preserved, active and completed times persisted, stale editor rejected, overnight dates, network retry, break bounds, and locked period verified');
    } finally {
        if (browser) await browser.close();
        await pool.end();
    }
}

run().catch(error => { console.error(error.stack); process.exitCode = 1; });
