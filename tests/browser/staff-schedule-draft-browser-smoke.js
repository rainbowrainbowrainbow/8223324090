#!/usr/bin/env node
'use strict';

// Local fixture only. CRM writes and the employee's Genix Chat tab share the same in-memory schedule.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { listStaffDisplayGroups, listStaffScheduleCategoryContract } = require('../../services/staffDisplayGroups');
const { BUSINESS_PROFILE, UA, USER, createStaticServer, openContext, requirePlaywright } = require('./chat-app-install-browser-smoke');

const timezoneId = 'Europe/Kyiv';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: timezoneId }).format(new Date());
const cellSelector = '#scheduleBody [data-schedule-staff-row="104"][data-schedule-department="cafe"] .sch-cell[data-date="' + today + '"]';
const output = process.env.SCHEDULE_DRAFT_SHOTS;
const cases = [[1440, 900], [320, 760], [360, 800], [390, 844], [414, 896], [568, 240], [568, 320], [844, 390]];

async function clickRowControl(control) {
    if (control.page().viewportSize().height <= 320) {
        // The sticky column headers and the bottom bar leave only a small part of the table visible.
        await control.evaluate(async row => {
            let scroller = document.scrollingElement;
            for (let node = row.parentElement; node && node !== document.body; node = node.parentElement) {
                if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1) {
                    scroller = node;
                    break;
                }
            }
            const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            scroller.scrollTo({ top: 0, behavior: 'instant' });
            await settle();
            // Scroll down in two steps to let the compact toolbar retract before aiming at the row.
            for (const y of [innerHeight - 30, innerHeight * 0.6]) {
                const box = row.getBoundingClientRect();
                scroller.scrollBy({ top: Math.max(0, box.top + box.height / 2 - y), behavior: 'instant' });
                await settle();
            }
        });
    }
    await control.click();
}

async function cell(page, hours) {
    const toggle = page.locator('[data-schedule-group-toggle="cafe"]');
    await toggle.waitFor();
    if (await toggle.getAttribute('aria-expanded') === 'false') await clickRowControl(toggle);
    const target = page.locator(cellSelector);
    const time = target.locator('.sch-time');
    await time.waitFor();
    assert.deepEqual(await time.allTextContents(), [hours]);
    return target;
}

async function openSchedule(browser, baseUrl, viewport, darkMode, schedule, employee = false) {
    const role = employee ? 'barista' : 'creator';
    const user = { ...USER, name: 'QA', role, pageAllowlist: [] };
    const { pages, actions, decisions, catalog } = buildCapabilitySnapshot(user);
    const permissions = { role, roles: [role], pageAllowlist: [], actionAllowlist: [], actionDenylist: [],
        pages, actions, capabilities: decisions, capabilityCatalog: catalog };
    const businessProfile = { ...BUSINESS_PROFILE, businesses: [{ ...BUSINESS_PROFILE.businesses[0],
        modules: { enabled: { chat: true, staff: true, hr: true } } }] };
    const phone = viewport.width < 1000;
    const opened = await openContext(browser, baseUrl, {
        user, permissions, businessProfile, timezoneId, viewport, hasTouch: phone, isMobile: phone,
        ...(employee && { userAgent: browser.browserType().name() === 'webkit' ? UA.iphoneSafari : UA.android, standalone: true })
    });
    const { context, page } = opened;
    await context.addInitScript(dark => localStorage.setItem('pzp_dark_mode', String(dark)), darkMode);
    page.setDefaultTimeout(45000);
    await context.route(baseUrl + '/api/dashboard/widgets/my_schedule**', route => route.fulfill({
        json: { success: true, data: { today, shifts: [{ date: today, start_time: schedule.entry.shift_start,
            end_time: schedule.entry.shift_end, profession_title: 'Бариста' }] } }
    }));
    await context.routeWebSocket('**/*', ws => ws.close());
    const access = employee ? { scope: 'read', editableStaffIds: [] } : { scope: 'team', editableStaffIds: [104] };
    const common = { success: true, scheduleAccess: access, displayGroups: listStaffDisplayGroups(),
        scheduleCategoryContract: listStaffScheduleCategoryContract() };
    const staff = { id: 104, name: 'QA', display_name: 'QA', role_type: 'barista', department: 'cafe',
        display_group: 'cafe', is_active: true, hr_pool_status: 'core' };
    await context.route(url => url.origin === baseUrl && /^\/api\/(staff|hr)\b/.test(url.pathname), async route => {
        const req = route.request();
        const url = new URL(req.url());
        const send = json => route.fulfill({ json });
        if (url.pathname === '/api/staff') {
            return send({ ...common, data: [staff], ...(employee && { self: { staffId: 104, department: 'cafe' } }) });
        }
        if (url.pathname === '/api/staff/schedule') {
            if (req.method() === 'PUT') {
                assert.ok(!employee);
                const body = req.postDataJSON();
                schedule.writes.push(body);
                schedule.entry = { ...schedule.entry, shift_start: body.shiftStart, shift_end: body.shiftEnd, segments: body.segments };
                return send({ success: true, data: schedule.entry });
            }
            if (!employee) schedule.reads.push(url.search);
            return send({ ...common, data: url.searchParams.get('from') <= today && today <= url.searchParams.get('to') ? [schedule.entry] : [] });
        }
        if (url.pathname === '/api/hr/professions') return send({ success: true, data: [{ key: 'barista', title: 'Бариста', department: 'cafe', is_active: true }] });
        return send({ success: true, data: [], summary: {} });
    });
    await page.goto(baseUrl + (employee ? '/chat?source=chat-app' : '/staff'), { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (employee) {
        await page.locator('#chatAppTabs a[data-tab="schedule"]').click();
        await page.waitForURL(url => url.pathname === '/staff', { waitUntil: 'domcontentloaded' });
    }
    await page.locator('#staffTeamSchedule').waitFor();
    await page.waitForFunction(() => document.querySelector('#weekLabel')?.textContent.trim()
        && document.querySelector('[data-schedule-group-toggle="cafe"]'));
    if (employee) await cell(page, '10–15');
    return opened;
}

async function exercise(browser, baseUrl, width, height, darkMode) {
    const engine = browser.browserType().name();
    const label = [engine, width, height, darkMode ? 'dark' : 'light'].join('-');
    const viewport = { width, height };
    const writes = [];
    const reads = [];
    const failures = [];
    const check = (condition, message) => { if (!condition) failures.push(message); };
    const shot = (page, name) => output && page.screenshot({ path: path.join(output, label + '-' + name + '.png'), animations: 'disabled' });
    const shift = { professionKey: 'barista', shiftStart: '10:00', shiftEnd: '15:00' };
    const schedule = { reads, writes, entry: { id: 904, staff_id: 104, date: today, status: 'working', profession_key: 'barista',
        shift_start: shift.shiftStart, shift_end: shift.shiftEnd, segments: [{ id: 41, ...shift }], plan_updated_at: '2026-07-14T09:00:00.000001Z' } };
    const { page, context, state } = await openSchedule(browser, baseUrl, viewport, darkMode, schedule);
    let employee;
    try {
        const period = page.locator('#weekLabel');
        const panel = page.locator('#schedulePeriodPopover');
        const from = page.locator('#scheduleDateFrom');
        const to = page.locator('#scheduleDateTo');
        const apply = page.locator('#applyScheduleRangeBtn');
        const values = async () => [await from.inputValue(), await to.inputValue()];
        const previous = await period.textContent();
        await period.click();
        const committed = await values();
        const before = reads.length;
        await page.evaluate(() => document.fonts.ready);
        const boxes = await panel.locator('[data-schedule-range-preset]').evaluateAll(buttons => buttons.map(button => {
            const range = document.createRange();
            range.selectNodeContents(button);
            const box = button.getBoundingClientRect();
            const text = range.getBoundingClientRect();
            return { label: button.textContent.trim(), width: Math.round(box.width), height: Math.round(box.height),
                textHeight: Math.round(text.height), fits: text.top >= box.top - 1 && text.bottom <= box.bottom + 1
                    && text.left >= box.left - 1 && text.right <= box.right + 1 && box.left >= 0 && box.right <= innerWidth + 1 };
        }));
        assert.equal(boxes[0].label, 'Найближчі дні');
        check(boxes.length === 4 && boxes.every(box => box.fits), 'preset overflow');
        await shot(page, 'preset');
        await from.fill('2027-02-18');
        await to.fill('2027-02-12');
        await apply.click();
        const draft = await values();
        const rangeError = panel.locator('[role="alert"]');
        const rangeOpen = await panel.isVisible();
        const rangeInline = await rangeError.isVisible() && Boolean(await rangeError.innerText());
        check(rangeOpen && rangeInline && draft.join() === '2027-02-18,2027-02-12', 'reversed dates');
        console.log('RANGE', label, JSON.stringify({ preset: boxes[0], draft, rangeOpen, rangeInline }));
        assert.equal(await period.textContent(), previous);
        assert.equal(reads.length, before);
        if (rangeInline) {
            await rangeError.scrollIntoViewIfNeeded();
            // The floating brush must not cover the last words of the message on narrow screens.
            const readable = await rangeError.evaluate(error => {
                const range = document.createRange();
                range.selectNodeContents(error);
                return Array.from(range.getClientRects()).every(line =>
                    [0.1, 0.5, 0.9].every(part => error.contains(document.elementFromPoint(
                        line.left + part * line.width, line.top + line.height / 2))));
            });
            check(readable, 'range error covered');
        }
        await shot(page, 'range');
        if (!rangeOpen) await period.click();
        await panel.locator('[data-schedule-popover-close]').click();
        await period.click();
        assert.deepEqual(await values(), committed);
        assert.ok(!await rangeError.isVisible());
        await from.fill('2027-02-18');
        await to.fill('2027-02-12');
        await to.press('Enter');
        check(await panel.isVisible() && await rangeError.isVisible(), 'keyboard range');
        if (!await panel.isVisible()) await period.click();
        await from.fill(today);
        await to.fill(today);
        assert.ok(!await rangeError.isVisible());
        const loaded = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.pathname === '/api/staff/schedule' && url.searchParams.get('from') === today && url.searchParams.get('to') === today;
        });
        await apply.click();
        await loaded;
        await panel.waitFor({ state: 'hidden' });
        await page.waitForFunction(date => document.querySelector('#scheduleDateFrom').value === date
            && document.querySelector('#scheduleDateTo').value === date, today);
        assert.equal(reads.length, before + 1);
        console.log('corrected range', label);
        const target = await cell(page, '10–15');
        await clickRowControl(target);
        const dialog = page.locator('#scheduleFreelanceStaffDialog[open]');
        const start = dialog.locator('[name="shiftStart"]');
        const end = dialog.locator('[name="shiftEnd"]');
        const save = dialog.locator('[type="submit"]');
        const timeError = dialog.locator('#scheduleQuickTimeError');
        const invalid = [];
        for (const value of ['24:00', '2400', '12:6', '23:60', '']) {
            await end.fill(value);
            await start.click();
            const disabled = await save.isDisabled();
            const inline = await timeError.isVisible() && Boolean(await timeError.innerText());
            invalid.push({ value, disabled, inline });
            check(disabled && inline && await end.getAttribute('aria-invalid') === 'true', 'invalid time ' + value);
            assert.equal(await end.inputValue(), value);
            if (value === '24:00') {
                if (inline) await timeError.scrollIntoViewIfNeeded();
                await shot(page, 'time');
            }
        }
        console.log(JSON.stringify({ label, preset: boxes[0], draft, rangeOpen, rangeInline, invalid, failures }));
        await end.fill('2400');
        await end.press('Enter');
        assert.equal(writes.length, 0);
        await start.fill('24:00');
        await end.fill('0200');
        await start.click();
        check(await save.isDisabled(), 'invalid start');
        await start.fill('23:30');
        await end.click();
        assert.equal(await end.inputValue(), '02:00');
        assert.ok(await dialog.locator('[data-quick-night-hint]').isVisible());
        assert.ok(await save.isEnabled());
        assert.ok(!await timeError.isVisible());
        for (const value of ['9:05', '905', '0905']) {
            await start.fill(value);
            await end.click();
            assert.equal(await start.inputValue(), '09:05');
        }
        await start.fill('1100');
        await end.fill('16:00');
        await start.click();
        assert.ok(await save.isEnabled());
        assert.ok(!await dialog.locator('[data-quick-night-hint]').isVisible());
        assert.equal(writes.length, 0);
        if (width === 390 || width === 1440) employee = await openSchedule(browser, baseUrl, viewport, darkMode, schedule, true);
        await save.click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(writes.length, 1);
        assert.deepEqual(writes[0].segments.map(item => [item.shiftStart, item.shiftEnd]), [['11:00', '16:00']]);
        await cell(page, '11–16');
        if (employee) {
            await employee.page.reload({ waitUntil: 'domcontentloaded' });
            await cell(employee.page, '11–16');
            assert.deepEqual(employee.state.errors, []);
            await shot(employee.page, 'chat-refreshed');
        }
        assert.deepEqual(state.errors, []);
        assert.deepEqual(failures, []);
        console.log('PASS', label, employee ? 'CRM + Chat' : 'CRM');
    } catch (error) {
        await shot(page, 'failure');
        if (employee) await shot(employee.page, 'chat-failure');
        throw error;
    } finally {
        await context.close();
        await employee?.context.close();
    }
}

async function run() {
    const chat = await createStaticServer();
    const engine = process.argv.includes('--webkit') ? 'webkit' : 'chromium';
    let browser;
    try {
        browser = await requirePlaywright()[engine].launch();
        console.log(engine, browser.version());
        for (const [width, height] of cases) {
            if (process.env.SCHEDULE_DRAFT_SIZES && !process.env.SCHEDULE_DRAFT_SIZES.split(',').includes(width + 'x' + height)) continue;
            for (const dark of width === 1440 || width === 390 ? [true, false] : [true]) {
                try {
                    await exercise(browser, chat.baseUrl, width, height, dark);
                } catch (error) {
                    console.error('FAIL', engine, width, height, dark, error.stack);
                    process.exitCode = 1;
                    if (process.env.SCHEDULE_DRAFT_STOP) return;
                }
            }
        }
    } finally {
        await browser?.close();
        chat.server.close();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
