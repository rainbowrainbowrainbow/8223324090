#!/usr/bin/env node
'use strict';

// Local /staff UI, production day-plan normalizer, loopback HTTP fixture. No real accounts, messages or database.
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildCapabilitySnapshot } = require('../../services/accountAccessPolicy');
const { listStaffDisplayGroups, listStaffScheduleCategoryContract } = require('../../services/staffDisplayGroups');
const { BUSINESS_PROFILE, USER, createStaticServer, openContext } = require('./chat-app-install-browser-smoke');

const timezoneId = 'Europe/Kyiv';
const today = '2027-01-01';
const cellSelector = '#scheduleBody [data-schedule-staff-row="104"][data-schedule-department="cafe"] .sch-cell[data-date="' + today + '"]';
const output = process.env.SCHEDULE_INPUT_SHOTS;
const before = process.env.SCHEDULE_INPUT_BASELINE === '1';
const { chromium } = require('playwright');
const { normalizeHrShiftDayPlan } = require('../../services/hrShiftSegments');

function attachFixture(server, store) {
    const [serveStatic] = server.listeners('request');
    server.off('request', serveStatic);
    server.on('request', async (req, res) => {
        const url = new URL(req.url, 'http://fixture');
        if (!['/api/staff/schedule', '/api/staff/schedule/bulk'].includes(url.pathname)) return serveStatic(req, res);
        const send = (data, status = 200) => {
            res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        if (req.method === 'GET') {
            const typical = { startTime: '12:00', endTime: '20:00' };
            store.reads++;
            return send({ ...store.common, typicalPlans: store.blank ? {} : {104: { professionKey: 'barista', weekday: typical, weekend: typical }},
                data: Object.values(store.rows).filter(row => url.searchParams.get('from') <= row.date && row.date <= url.searchParams.get('to')) });
        }
        try {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const body = JSON.parse(raw);
            const entries = body.entries || [body];
            store.writes.push({ method: req.method, entries });
            if (store.reject) return send({ success: false, error: 'QA conflict' }, 409);
            assert.equal(entries.length, 1);
            const [item] = entries;
            assert.equal(item.staffId, 104);
            const plan = normalizeHrShiftDayPlan(item);
            const row = { id: 900 + store.writes.length, staff_id: item.staffId, date: item.date,
                shift_start: plan.plannedStart, shift_end: plan.plannedEnd, status: plan.status, segments: plan.segments,
                profession_key: plan.primaryProfessionKey, plan_updated_at: new Date().toISOString() };
            store.rows[item.date] = row;
            send({ success: true, data: body.entries ? [] : row });
        } catch (e) { send({ success: false, error: e.message }, 400); }
    });
}

async function exercise(browser, width, height, darkMode) {
    const { server, baseUrl } = await createStaticServer();
    const store = { rows: {}, reads: 0, writes: [] };
    attachFixture(server, store);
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
    const cell = page.locator(cellSelector);
    const row = page.locator('#scheduleBody [data-schedule-staff-row="104"][data-schedule-department="cafe"]');
    const target = date => row.locator('.sch-cell[data-date="' + date + '"]');
    const show = async () => {
        const toggle = page.locator('[data-schedule-group-toggle="cafe"]');
        await toggle.waitFor();
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
        await cell.waitFor();
        await cell.scrollIntoViewIfNeeded();
    };
    try {
        await page.clock.setFixedTime(new Date(today + 'T10:00:00Z'));
        await context.addInitScript(dark => localStorage.setItem('pzp_dark_mode', String(dark)), darkMode);
        await context.routeWebSocket('**/*', ws => ws.close());
        page.setDefaultTimeout(7000);
        const common = { success: true, scheduleAccess: { scope: 'team', editableStaffIds: [104] },
            displayGroups: listStaffDisplayGroups(), scheduleCategoryContract: listStaffScheduleCategoryContract() };
        store.common = common;
        const staff = { id: 104, name: 'QA', display_name: 'QA', role_type: 'barista', department: 'cafe',
            display_group: 'cafe', is_active: true, hr_pool_status: 'core' };
        await context.route(url => url.origin === baseUrl && /^\/api\/(staff|hr)\b/.test(url.pathname), route => {
            const url = new URL(route.request().url());
            const send = json => route.fulfill({ json });
            if (url.pathname === '/api/staff') return send({ ...common, data: [staff] });
            if (['/api/staff/schedule','/api/staff/schedule/bulk'].includes(url.pathname)) return route.continue();
            if (url.pathname.includes('shift-preferences')) return send({ success: true, data: store.blank ? [] : ['weekday', 'weekend'].map(dayType =>
                ({ profession_key: 'barista', day_type: dayType, start_time: '12:00', end_time: '20:00', is_active: true })) });
            if (url.pathname === '/api/hr/professions') return send({ success: true, data: [{ key: 'barista', title: 'Бариста', department: 'cafe', is_active: true }] });
            return send({ success: true, data: [], summary: {} });
        });
        await page.goto(baseUrl + '/staff', { waitUntil: 'domcontentloaded' });
        await show();
        assert.equal(await page.locator('body').evaluate(node => node.classList.contains('dark-mode')), darkMode);
        const initial = await cell.getAttribute('aria-label');
        assert.match(initial, /12:00–20:00/);
        assert.equal(store.writes.length, 0);
        const nextDays = (await row.locator('.sch-cell').evaluateAll(nodes => nodes.map(node => node.dataset.date))).filter(date => date > today);
        const [tomorrow, later] = nextDays;
        assert.ok(later);
        await cell.click();
        const dayoff = page.locator('.schedule-quick-template.is-dayoff');
        await dayoff.waitFor();
        const picker = page.locator('.schedule-quick-off-type');
        const hit = await dayoff.evaluate(btn => {
            const r = btn.getBoundingClientRect();
            const at = x => document.elementFromPoint(x, r.top + r.height / 2);
            return { centerIsPicker: at(r.left + r.width/2) === btn.nextElementSibling,
                pickerWidth: btn.nextElementSibling.getBoundingClientRect().width, buttonWidth: r.width,
                arrowIsPicker: at(r.right - 15) === btn.nextElementSibling };
        });
        assert.equal(hit.centerIsPicker, before);
        assert.equal(hit.arrowIsPicker, true);
        await shot('cell');
        if (before) {
            await assert.rejects(dayoff.click({ timeout: 750 }), /intercepts pointer events/);
            assert.equal(store.writes.length, 0);
            await page.keyboard.press('Escape');
        } else {
            await picker.selectOption('vacation');
            await picker.selectOption('dayoff');
            assert.equal(store.writes.length, 0);
            store.reject = true;
            await dayoff.click();
            await page.locator('#scheduleFreelanceStaffDialog').getByText('QA conflict', { exact: false }).first().waitFor();
            assert.equal(Object.keys(store.rows).length, 0);
            store.reject = false;
            await dayoff.click();
            await dayoff.waitFor({ state: 'hidden' });
            assert.match(await cell.getAttribute('aria-label'), /Вихідний/);
            assert.deepEqual(store.writes.map(w => w.method), ['PUT','PUT']);
            assert.deepEqual(Object.keys(store.rows), [today]);
            assert.equal(store.rows[today].shift_start, null);
            assert.equal(store.rows[today].shift_end, null);
        }
        const reads = store.reads;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await show();
        assert.ok(store.reads > reads);
        if (!before) assert.match(await cell.getAttribute('aria-label'), /Вихідний/);
        if (!before) await shot('dayoff');
        if (phone) await page.locator('#scheduleBrushBtn').click();
        const custom = page.locator(phone ? '[data-brush-marker="custom"]' : '#scheduleMarkerBar label:has(input[value="custom"])');
        if (before && phone) {
            assert.equal(await custom.count(), 0);
            await shot('marker');
        } else {
            await custom.click();
            const start = page.locator('[data-marker-start]');
            const end = page.locator('[data-marker-end]');
            assert.equal(await start.getAttribute('inputmode'), 'numeric');
            assert.equal(await end.getAttribute('inputmode'), 'numeric');
            await start.click();
            await start.pressSequentially('16');
            await start.press(before ? 'Tab' : 'Enter');
            await end.click();
            await page.keyboard.insertText('20');
            await end.press('Tab');
            assert.equal(await start.inputValue(), before ? '16' : '16:00');
            assert.equal(await end.inputValue(), before ? '20' : '20:00');
            await shot('marker');
            if (!before) {
                for (const [value, expected] of [['9:15','09:15'], ['1637','16:37'], [' 17:28 ','17:28']]) {
                    await start.fill('');
                    await page.keyboard.insertText(value);
                    await start.press('Tab');
                    assert.equal(await start.inputValue(), expected);
                }
                await start.fill('16:45');
                await start.selectText();
                await start.press('Control+c');
                await start.fill('');
                await start.press('Control+v');
                await start.press('Tab');
                assert.equal(await start.inputValue(), '16:45');
                await start.fill('25');
                await target(tomorrow).click();
                await page.waitForTimeout(150);
                assert.equal(store.writes.length, 2);
                await start.fill('16');
                await start.press('Enter');
                assert.equal(await end.evaluate(node => document.activeElement === node), true);
                await end.press('Enter');
                await target(tomorrow).click();
                await target(tomorrow).locator('.sch-typical-plan').waitFor({ state: 'detached' });
                assert.equal(store.writes.length, 3);
                assert.equal(store.writes[2].method, 'POST');
                assert.deepEqual([store.rows[tomorrow].shift_start,store.rows[tomorrow].shift_end], ['16:00','20:00']);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await show();
                assert.match(await target(tomorrow).textContent(), /16–20/);
                assert.match(await cell.getAttribute('aria-label'), /Вихідний/);
                assert.match(await target(later).textContent(), /типова/);
                assert.deepEqual(Object.keys(store.rows), [today,tomorrow]);
                await target(tomorrow).scrollIntoViewIfNeeded();
                await shot('reloaded');
                if (phone) await page.locator('#scheduleBrushBtn').click();
                await page.locator(phone ? '[data-brush-marker="off"]' : '#scheduleMarkerBar label:has(input[value="dayoff"])').click();
                await target(later).click();
                await target(later).locator('.sch-typical-plan').waitFor({ state: 'detached' });
                assert.match(await target(later).getAttribute('aria-label'), /Вихідний/);
                assert.equal(store.rows[later].status, store.rows[today].status);
                assert.equal(store.writes.length, 4);
                assert.deepEqual(Object.keys(store.rows), [today,tomorrow,later]);

                // A truly blank day keeps its original add flow and is independently writable.
                const blank = nextDays[2];
                assert.ok(blank);
                store.blank = true;
                await page.reload({ waitUntil: 'domcontentloaded' });
                await show();
                assert.match(await target(blank).getAttribute('aria-label'), /Не заповнено/);
                await target(blank).click();
                await dayoff.waitFor();
                assert.match(await page.locator('#scheduleFreelanceStaffTitle').textContent(), /Додати зміну/);
                await dayoff.click();
                await dayoff.waitFor({ state: 'hidden' });
                assert.equal(store.writes.length, 5);
                assert.deepEqual(Object.keys(store.rows), [today,tomorrow,later,blank]);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await show();
                assert.match(await target(blank).getAttribute('aria-label'), /Вихідний/);
                assert.match(await target(tomorrow).textContent(), /16–20/);
                assert.match(await target(later).getAttribute('aria-label'), /Вихідний/);
            }
        }
        assert.deepEqual(state.errors, []);
        console.log(label, before ? 'REPRODUCED' : 'PASS', JSON.stringify({ hit, reads: store.reads, writes: store.writes.length }));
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
        for (const [width, height] of [[1440, 900], [390, 844], [320, 760]]) {
            for (const dark of [false, true]) await exercise(browser, width, height, dark);
        }
    } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
