#!/usr/bin/env node
'use strict';

// Read-only /staff UI with synthetic schedule responses. No real accounts, messages or database.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { listStaffDisplayGroups, listStaffScheduleCategoryContract } = require('../../services/staffDisplayGroups');
const { BUSINESS_PROFILE, USER, createStaticServer, openContext } = require('./chat-app-install-browser-smoke');

const { projectParkStaffSchedulePayload } = require('../../services/parkStaffScheduleProjection');
const { loadPrimaryStaffShiftPreferencesBulk } = require('../../services/professions');
const { loadScheduleOvernightEnds } = require('../../services/staffScheduleOvernight');
const timezoneId = 'Europe/Kyiv';
const today = '2027-01-01';
const output = process.env.TYPICAL_SHOTS;
const held = process.env.TYPICAL_HELD === '1';
const { chromium } = require('playwright');

async function exercise(browser, width, height, darkMode) {
    const { server, baseUrl } = await createStaticServer();
    const reads = [], writes = [];
    const label = width + '-' + (darkMode ? 'dark' : 'light');
    const phone = width < 1000;
    const user = { ...USER, name: 'QA', role: 'creator', pageAllowlist: [] };
    const { pages, actions, decisions, catalog } = buildCapabilitySnapshot(user);
    const permissions = { role: user.role, roles: [user.role], pageAllowlist: [], actionAllowlist: [], actionDenylist: [],
        pages, actions, capabilities: decisions, capabilityCatalog: catalog };
    const businessProfile = { ...BUSINESS_PROFILE, businesses: [{ ...BUSINESS_PROFILE.businesses[0],
        modules: { enabled: { chat: true, staff: true, hr: true } } }] };
    const { page, context, state } = await openContext(browser, baseUrl, {
        user, permissions, businessProfile, timezoneId, viewport: { width, height }, hasTouch: phone, isMobile: phone
    });
    const shot = name => output && page.screenshot({ path: path.join(output, label + '-' + name + '.png'), animations: 'disabled' });
    const row = id => page.locator('#scheduleBody [data-schedule-staff-row="' + id + '"][data-schedule-department="cafe"]');
    const cell = (id, date = today) => row(id).locator('.sch-cell[data-date="' + date + '"]');
    const aria = id => cell(id).getAttribute('aria-label');
    const selectRange = async (from, to) => {
        await page.locator('#weekLabel').click();
        await page.locator('#scheduleDateFrom').fill(from);
        await page.locator('#scheduleDateTo').fill(to);
        await page.locator('#applyScheduleRangeBtn').click();
        await cell(104, to).waitFor();
        await cell(104).scrollIntoViewIfNeeded();
    };
    try {
        await page.clock.setFixedTime(new Date(today + 'T10:00:00Z'));
        await context.addInitScript(dark => localStorage.setItem('pzp_dark_mode', String(dark)), darkMode);
        await context.routeWebSocket('**/*', ws => ws.close());
        page.setDefaultTimeout(7000);
        const common = { success: true, scheduleAccess: { scope: 'team', editableStaffIds: [104, 105] },
            displayGroups: listStaffDisplayGroups(), scheduleCategoryContract: listStaffScheduleCategoryContract() };
        const previous = '2026-12-31';
        const staff = [104,105,106,107].map((id, i) => ({
            id, name: 'QA ' + ['Ніч', 'Дві ролі', 'Типова', 'До опівночі'][i],
            role_type: 'barista', department: 'cafe', display_group: 'cafe', is_active: true,
            hr_pool_status: 'core', secondary_professions: id === 105 ? ['waiter'] : []
        }));
        const cards = staff.map(row => ({ ...row, assigned_primary_profession_key: row.id === 105 ? 'waiter' : null }));
        const preferences = cards.flatMap(row => ['weekday', 'weekend'].map(day_type => ({
            staff_id: row.id, profession_key: row.assigned_primary_profession_key || row.role_type,
            day_type, start_time: '11:00', end_time: '17:30', is_active: true
        })));
        const db = { async query(sql, args) {
            assert.match(sql, /^SELECT /);
            if (sql.includes('AS assigned_primary_profession_key')) return { rows: cards };
            if (sql.includes('FROM staff_shift_preferences')) return { rows: preferences };
            if (sql.includes('AS carry_end')) return { rows: args[0] === today
                ? [{ staff_id: 104, carry_end: '06:00', private: 'NEVER_EXPOSE' }] : [] };
            throw new Error('Unhandled SELECT fixture');
        } };
        const project = (path, body) => ({
            ...projectParkStaffSchedulePayload('staff', path, { ...common, ...body }, { method: 'GET' }),
            scheduleAccess: common.scheduleAccess
        });
        const shifts = [104, 107].map(id => ({
            staff_id: id, id, status: 'working', profession_key: 'barista',
            date: previous, shift_start: '22:00', shift_end: id === 104 ? '06:00' : '00:00'
        }));
        await context.route(url => url.origin === baseUrl && /^\/api\/(staff|hr)\b/.test(url.pathname), async route => {
            const url = new URL(route.request().url());
            const send = json => route.fulfill({ json });
            if (route.request().method() !== 'GET') {
                writes.push(url.pathname);
                return route.fulfill({ status: 405, json: { success: false } });
            }
            if (url.pathname === '/api/staff') return send(project('/', { data: staff }));
            if (url.pathname === '/api/staff/schedule') {
                const from = url.searchParams.get('from'), to = url.searchParams.get('to');
                const carryRequested = url.searchParams.get('include_overnight') === 'true';
                reads.push([from, to, carryRequested]);
                const typicalPlans = await loadPrimaryStaffShiftPreferencesBulk(db, staff.map(row => row.id));
                const overnightEnds = carryRequested ? await loadScheduleOvernightEnds(db, from) : {};
                const projected = project('/schedule', { typicalPlans, overnightEnds,
                    data: shifts.filter(s => from <= s.date && s.date <= to) });
                assert.ok(!JSON.stringify(projected).includes('NEVER_EXPOSE'));
                return send(projected);
            }
            if (url.pathname.endsWith('/shift-preferences')) {
                const id = Number(url.pathname.split('/')[3]);
                return send(project('/' + id + '/shift-preferences', { data: preferences.filter(p => p.staff_id === id) }));
            }
            if (url.pathname === '/api/hr/professions') return send({ success: true, data: [
                { key: 'barista', title: 'Бариста', department: 'cafe', is_active: true },
                { key: 'waiter', title: 'Офіціант', department: 'cafe', is_active: true }
            ] });
            return send({ success: true, data: [], summary: {} });
        });
        await page.goto(baseUrl + '/staff', { waitUntil: 'domcontentloaded' });
        const toggle = page.locator('[data-schedule-group-toggle="cafe"]');
        await toggle.waitFor();
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
        await cell(104).waitFor();
        assert.equal(await page.locator('body').evaluate(node => node.classList.contains('dark-mode')), darkMode);
        assert.match(await aria(104), /з нічної до 06:00/);
        await selectRange(today, '2027-01-15');
        assert.equal(await cell(104, previous).count(), 0);
        assert.equal(await row(104).locator('.sch-cell').count(), 15);
        assert.match(await aria(104), held ? /11:00–17:30/ : /з нічної до 06:00/);
        assert.equal((await aria(104)).includes('Враховано для готовності'), held);
        assert.match(await aria(105), held ? /Не заповнено/ : /Враховано для готовності.*11:00–17:30/);
        assert.equal(await cell(105).getAttribute('data-schedule-profession'), held ? 'barista' : 'waiter');
        assert.equal(await row(105).count(), 1);
        for (const id of [106,107]) assert.match(await aria(id), /Враховано для готовності.*11:00–17:30/);
        assert.match(await cell(104, '2027-01-02').getAttribute('aria-label'), /11:00–17:30/);
        await shot('range');
        await cell(104).click();
        await page.locator('#scheduleFreelanceStaffDialog').waitFor();
        assert.equal((await page.locator('#scheduleFreelanceStaffDialog').textContent()).includes('вже врахована'), held);
        await page.keyboard.press('Escape');
        await page.locator('#scheduleFreelanceStaffDialog').waitFor({ state: 'hidden' });
        await cell(105).scrollIntoViewIfNeeded();
        await cell(105).click();
        const dialog = page.locator('#scheduleFreelanceStaffDialog');
        await dialog.waitFor();
        assert.equal((await dialog.textContent()).includes('11:00–17:30 вже врахована'), !held);
        await shot('roles');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await selectRange('2027-01-01', '2027-01-16');
        assert.match(await aria(104), held ? /11:00–17:30/ : /з нічної до 06:00/);
        assert.deepEqual(reads.at(-1), [today, '2027-01-16', true]);
        assert.deepEqual(writes, []);
        assert.deepEqual(state.errors, []);
        console.log(label, held ? 'REPRODUCED' : 'PASS', JSON.stringify({ reads, writes,
            night: held ? 'typical' : 'until 06:00', secondRole: held ? 'blank' : 'waiter 11:00-17:30', midnight: 'typical' }));
    } catch (error) {
        await shot('failure');
        throw error;
    } finally {
        await context.close();
        server.close();
    }
}

async function main() {
    const browser = await chromium.launch({ ...(process.env.CHROMIUM && { executablePath: process.env.CHROMIUM }) });
    try {
        for (const [width, height] of [[1440, 900], [768, 1024], [390, 844], [320, 760]]) {
            for (const dark of [false, true]) await exercise(browser, width, height, dark);
        }
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
