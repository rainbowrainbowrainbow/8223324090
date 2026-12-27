#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { projectParkStaffSchedulePayload } = require('../../services/parkStaffScheduleProjection');

const ROOT = path.resolve(__dirname, '..', '..');
const OUTPUT_DIR = path.join(ROOT, 'output', 'playwright', 'hr-today-metrics-browser-smoke');
const HEADLESS = process.env.HR_TODAY_BROWSER_SMOKE_HEADLESS !== 'false';

function fail(message) {
    console.error(`HR Today metrics browser smoke failed: ${message}`);
    process.exit(1);
}

function readRepo(...parts) {
    return fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
}

function requirePlaywright() {
    try {
        return require('playwright');
    } catch (err) {
        const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
        for (const entry of pathEntries) {
            const normalized = entry.replace(/[\\/]+$/, '');
            if (!/node_modules[\\/]?\.bin$/i.test(normalized)) continue;
            const packageDir = path.join(path.dirname(normalized), 'playwright');
            if (fs.existsSync(packageDir)) return require(packageDir);
        }
        throw err;
    }
}

function extractDivMarkup(source, id) {
    const marker = `<div id="${id}"`;
    const start = source.indexOf(marker);
    if (start < 0) throw new Error(`Unable to find #${id} in production markup`);

    const divTag = /<\/?div\b[^>]*>/gi;
    divTag.lastIndex = start;
    let depth = 0;
    let match;
    while ((match = divTag.exec(source))) {
        if (/^<div\b/i.test(match[0])) depth += 1;
        else depth -= 1;
        if (depth === 0) return source.slice(start, divTag.lastIndex);
    }
    throw new Error(`Unable to extract #${id} from production markup`);
}

const HR_HTML = readRepo('hr.html');
const TODAY_MARKUP = extractDivMarkup(HR_HTML, 'tab-today');
const CORRECTION_MARKUP = extractDivMarkup(HR_HTML, 'correctionModal');
const HR_ATTENDANCE_STATE_CODE = readRepo('js', 'hr-attendance-state.js');
const HR_SCRIPTS = [require('../helpers/hr-page-source').nameDictionaries(), ...['js/hr-page.js', ...require('../helpers/hr-page-source').hrTeamScripts()].map(file => readRepo(...file.split('/')))];
const UI_CODE = readRepo('js', 'ui.js');
const CSS_BUNDLE = [
    readRepo('css', 'base.css'),
    readRepo('css', 'pages-core.css'),
    readRepo('css', 'hr-page.css'),
    ...require('../helpers/hr-page-source').hrTeamStyles().map(file => readRepo(...file.split('/'))),
    readRepo('css', 'pages-hr-foundation.css'),
    readRepo('css', 'pages-hr-staff.css'),
    readRepo('css', 'modals.css')
].join('\n');

async function installHarness(page, { recovery = false, todayOnly = false, parkWritable = false, persistedRows = null, now = DEFAULT_NOW } = {}) {
    await page.clock.setFixedTime(new Date(now));
    if (recovery || parkWritable) await page.exposeFunction('__projectTodayRecovery', payload => ({
        ...projectParkStaffSchedulePayload('hr', '/today', payload),
        todayAccess: { readOnly: !parkWritable, businessContext: 'event_genix' }
    }));
    await page.setContent(`<!doctype html><html lang="uk"><head><meta charset="utf-8"><style>${CSS_BUNDLE}</style></head><body data-page-group="hr"></body></html>`);
    await page.evaluate(() => {
        window.AppState = { currentUser: { id: 1, role: 'creator', name: 'QA Creator' } };
        const unrelatedRealtimeDate = new Date(Date.now() + (32 * 24 * 60 * 60 * 1000));
        window.__hrTodayUnrelatedRealtimeDate = unrelatedRealtimeDate.toISOString().slice(0, 10);
        const parkWsDates = new Set([window.__hrTodayUnrelatedRealtimeDate]);
        const parkWsEvents = [];
        window.ParkWS = {
            connect() {
                parkWsEvents.push({ type: 'connect' });
            },
            subscribeDate(date) {
                parkWsDates.add(date);
                parkWsEvents.push({ type: 'subscribe', date });
            },
            unsubscribeDate(date) {
                parkWsDates.delete(date);
                parkWsEvents.push({ type: 'unsubscribe', date });
            },
            subscribedDates() {
                return [...parkWsDates].sort();
            },
            events() {
                return structuredClone(parkWsEvents);
            },
            clearEvents() {
                parkWsEvents.length = 0;
            }
        };
        window.__hrTodayWindowIdentity = `hr-today-${Date.now()}-${Math.random()}`;
        window.__nativeSetInterval = window.setInterval.bind(window);
        window.setInterval = (callback, delay, ...args) => window.__nativeSetInterval(
            callback,
            Number(delay) === 30000 ? 80 : delay,
            ...args
        );
        window.HTMLElement.prototype.scrollIntoView = function scrollIntoView(options = {}) {
            this.dataset.scrollBehavior = String(options.behavior || 'auto');
            this.dataset.scrollBlock = String(options.block || '');
        };
        window.__originalAddEventListener = document.addEventListener.bind(document);
        document.addEventListener = (type, listener, options) => {
            if (type === 'DOMContentLoaded') return undefined;
            return window.__originalAddEventListener(type, listener, options);
        };
    });
    await page.addScriptTag({ content: HR_ATTENDANCE_STATE_CODE });
    for (const content of HR_SCRIPTS) await page.addScriptTag({ content });
    await page.evaluate(async ({ markup, contextMarkup, correctionMarkup, recovery, todayOnly, parkWritable, persistedRows }) => {
        document.addEventListener = window.__originalAddEventListener;
        document.body.innerHTML = [
            '<nav id="hrNav"><button type="button" class="hr-tab active" data-tab="today">Сьогодні</button></nav>',
            markup,
            correctionMarkup
        ].join('');

        const openItems = [
            {
                staff_id: 11,
                staff_name: 'Open Alpha',
                position: 'Manager',
                role_type: 'manager',
                department: 'admin',
                record: { id: 101, status: 'present', clock_in: '2026-07-16T06:00:00.000Z', clock_out: null, planned_start: '09:00', planned_end: '18:00' }
            },
            {
                staff_id: 12,
                staff_name: 'Late Closed Beta',
                position: 'Barista',
                role_type: 'barista',
                department: 'cafe',
                record: { id: 102, status: 'late', clock_in: '2026-07-16T06:12:00.000Z', clock_out: '2026-07-16T15:00:00.000Z', late_minutes: 12, planned_start: '09:00', planned_end: '18:00', total_worked_minutes: 510,
                    actualMinutes: 498, allocation_source: 'clock_interval', segment_allocations: [{ overlapMinutes: 528, actualMinutes: 498 }] }
            },
            {
                staff_id: 13,
                staff_name: 'Absent Gamma',
                position: 'Animator',
                role_type: 'animator',
                department: 'animators',
                record: null,
                shift: { planned_start: '09:00', planned_end: '18:00' }
            },
            {
                staff_id: 14,
                staff_name: 'Sick Delta',
                position: 'Cook',
                role_type: 'cook',
                department: 'kitchen',
                record: { status: 'sick', clock_in: null, clock_out: null }
            },
            {
                staff_id: 15,
                staff_name: 'Vacation Epsilon',
                position: 'Waiter',
                role_type: 'waiter',
                department: 'cafe',
                record: { status: 'vacation', clock_in: null, clock_out: null }
            },
            {
                staff_id: 16,
                staff_name: 'Early Leave Zeta',
                position: 'Manager',
                role_type: 'manager',
                department: 'admin',
                record: { status: 'early_leave', clock_in: '2026-07-16T06:00:00.000Z', clock_out: '2026-07-16T13:00:00.000Z', early_leave_minutes: 120, total_worked_minutes: 420, actualMinutes: 420, allocation_source: 'proportional_fallback' }
            },
            {
                staff_id: 17,
                staff_name: 'Auto Closed Eta',
                position: 'Technician',
                role_type: 'technician',
                department: 'technical',
                record: { status: 'auto_closed', clock_in: '2026-07-16T06:00:00.000Z', clock_out: '2026-07-16T15:00:00.000Z', total_worked_minutes: 540 }
            }
        ];
        let mode = 'open';
        let reviewed = false;
        let denied = false;
        const requests = [];
        window.canAccess = action => action === 'hr.today.view' || (!todayOnly && ['hr.staff.view', 'hr.staff.manage', 'hr.schedule.view'].includes(action));
        Object.assign(AppState.currentUser, { activeBusinessContext: 'event_genix', accessContext: { status: 'ready' } });
        window.getCrmBusinessScope = () => ({ mode: 'single', activeContext: 'event_genix' });
        window._loadStaffLinks = async () => {
            requests.push({ path: 'staff-link-helper', method: 'GET' });
            return [];
        };
        const displayGroups = [
            { key: 'admin', label: 'Administration', order: 0 },
            { key: 'animators', label: 'Animators', order: 1 },
            { key: 'kitchen', label: 'Kitchen', order: 2 },
            { key: 'technical', label: 'Technical', order: 3 }
        ];

        function currentItems() {
            const rows = structuredClone(persistedRows || openItems);
            if (mode === 'closed') {
                const openRecord = rows.find(item => item.staff_id === 11).record;
                openRecord.clock_out = '2026-07-16T15:00:00.000Z';
                openRecord.total_worked_minutes = 480;
            } else if (mode === 'late-open') {
                const lateRecord = rows.find(item => item.staff_id === 12).record;
                lateRecord.clock_out = null;
                lateRecord.total_worked_minutes = null;
            }
            return rows;
        }

        window.hrFetch = async (requestPath, options = {}) => {
            const method = String(options.method || 'GET').toUpperCase();
            requests.push({ path: String(requestPath), method });
            if (requestPath === '/records/17/correct') {
                const body = JSON.parse(options.body);
                requests.at(-1).body = body;
                reviewed = body.record_version === 'review-v1' && body.clock_out_time === '18:42' && body.notes === 'Підтверджено адміністратором';
                return { success: reviewed };
            }
            if (requestPath === '/clock-out') {
                const body = JSON.parse(options.body);
                requests.at(-1).body = body;
                reviewed = body.record_id === 17 && body.date === '2026-07-16' && body.time === '01:30';
                return { success: reviewed, data: { id: 17, clock_in: '2026-07-15T19:00:00.000Z',
                    clock_out: '2026-07-15T22:30:00.000Z', status: 'present' } };
            }
            if (requestPath.startsWith('/today?review_date=')) {
                const date = new URLSearchParams(requestPath.split('?')[1]).get('review_date');
                const night = hrTodayKyivDate() === '2026-07-16';
                const record = { id: 17, clock_in: `${date}T${night ? '19' : '07'}:00:00.000Z`,
                    planned_start: night ? '22:00' : '10:00', planned_end: night ? '02:00' : '18:00', record_version: 'review-v1' };
                const rows = [{ ...openItems[0], staff_id: 17, staff_name: 'Synthetic Review',
                    record: reviewed ? { ...record, status: 'present', clock_out: `${date}T15:42:00.000Z` }
                        : { ...record, status: 'manual_review', auto_closed: true, clock_out: null } }];
                return { success: true, date, data: rows, summary: summarizeTodayItems(rows), displayGroups };
            }
            if (requestPath !== '/today') return { success: true, data: [] };
            if (denied) return { success: false, status: 403, code: 'staff_not_migrated' };
            const rows = currentItems();
            const payload = {
                success: true,
                data: rows,
                summary: summarizeTodayItems(rows),
                displayGroups
            };
            return recovery || parkWritable ? window.__projectTodayRecovery(payload) : payload;
        };

        todayFilters = { query: '', department: 'all' };
        todayActiveMetric = null;
        await loadToday();
        initContextMenu();
        initHrRealtime();

        window.__hrTodayBrowserSmoke = {
            identity: window.__hrTodayWindowIdentity,
            setMode(nextMode) {
                mode = ['closed', 'late-open'].includes(nextMode) ? nextMode : 'open';
            },
            setDenied(value) {
                denied = value;
            },
            requests() {
                return structuredClone(requests);
            },
            async refresh() {
                await loadToday();
            },
            startPolling() {
                window.startPolling();
            },
            stopPolling() {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
            },
            dispatchAttendanceUpdate() {
                window.dispatchEvent(new CustomEvent('ws:hr-attendance'));
            },
            subscribedDates() {
                return window.ParkWS.subscribedDates();
            },
            unrelatedRealtimeDate() {
                return window.__hrTodayUnrelatedRealtimeDate;
            },
            realtimeEvents() {
                return window.ParkWS.events();
            },
            clearRealtimeEvents() {
                window.ParkWS.clearEvents();
            },
            syncRealtimeDate(iso) {
                return syncHrRealtimeDateSubscription(new Date(iso));
            },
            requestCount() {
                return requests.filter(request => request.path === '/today').length;
            },
            mutationCount() {
                return requests.filter(request => request.method !== 'GET').length;
            }
        };
    }, { markup: TODAY_MARKUP, correctionMarkup: CORRECTION_MARKUP, recovery, todayOnly, parkWritable, persistedRows });
}

// Fixed Kyiv wall clock (15:00 on 2026-07-20): plan starts at 09:00 have passed, so states are time-independent.
const DEFAULT_NOW = '2026-07-20T12:00:00.000Z';

function card(page, staffId) {
    return page.locator(`#todayList .hr-today-card[data-staff-id="${staffId}"]`);
}

async function visibleCardIds(page) {
    return page.locator('#todayList .hr-today-card:visible').evaluateAll(cards => cards.map(node => node.dataset.staffId));
}

// The phone board shows one column; open the tab (or the collapsed «Без зміни» list) that holds the card.
async function showCard(page, staffId) {
    const target = card(page, staffId);
    await target.waitFor({ state: 'attached' });
    if (await target.isVisible()) return target;
    const columnId = await target.evaluate(node => node.closest('[id^="todayCol-"]')?.id || '');
    if (columnId) await page.locator(`#todayList [role="tab"][aria-controls="${columnId}"]`).click();
    else await page.locator('#todayList .hr-today-unscheduled-toggle').click();
    await card(page, staffId).waitFor({ state: 'visible' });
    return card(page, staffId);
}

async function openRowMenu(page, staffId) {
    const target = await showCard(page, staffId);
    const more = target.locator('.hr-today-more');
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click();
    await page.locator('#todayRowMenu:not([hidden])').waitFor();
}

async function menuLabels(page) {
    return page.locator('#todayRowMenu [role="menuitem"]').evaluateAll(items => items.map(item => item.querySelector('span')?.textContent.trim()));
}

async function closeRowMenu(page) {
    if (await page.locator('#todayRowMenu:not([hidden])').count()) {
        await page.locator('#todayRowMenu [role="menuitem"]').first().focus();
        await page.keyboard.press('Escape');
    }
}

async function assertTimeCorrection(page) {
    const modal = page.locator('#correctionModal');
    await openRowMenu(page, 11);
    assert.equal((await menuLabels(page)).includes('Виправити час'), false, 'read-only access hides the correction entry');
    await closeRowMenu(page);
    await page.evaluate(async () => {
        window.__originalCanAccess = window.canAccess;
        window.canAccess = action => action === 'hr.schedule.manage' || window.__originalCanAccess(action);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    await openRowMenu(page, 13);
    assert.equal((await menuLabels(page)).includes('Виправити час'), false, 'an unstarted shift has no correction entry');
    await closeRowMenu(page);
    await openRowMenu(page, 11);
    await page.getByRole('menuitem', { name: 'Виправити час' }).press('Enter');
    await modal.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#corrRecordId').inputValue(), '101');
    assert.notEqual(await page.locator('#corrClockIn').inputValue(), '');
    assert.equal(await page.locator('#corrClockOut').inputValue(), '');
    assert.match(await page.locator('#corrTitle').textContent(), /^Виправити час · /);
    assert.doesNotMatch(await page.locator('#corrTitle').textContent(), /\d{4}-\d{2}-\d{2}/, 'no ISO date in the title (№85)');
    await page.evaluate(() => closeHrEditableModal('correctionModal', true));

    await openRowMenu(page, 12);
    await page.getByRole('menuitem', { name: 'Виправити час' }).click();
    await modal.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#corrRecordId').inputValue(), '102');
    assert.notEqual(await page.locator('#corrClockOut').inputValue(), '');
    await page.evaluate(async () => {
        await closeHrEditableModal('correctionModal', true);
        window.canAccess = window.__originalCanAccess;
        delete window.__originalCanAccess;
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.evaluate(() => window.__hrTodayBrowserSmoke.mutationCount()), 0, 'opening the form is read-only');
}

const METRIC_SCENARIOS = [
    { metric: 'shift', countId: 'todayOnShiftMetric', ids: ['11'] },
    { metric: 'late', countId: 'todayLateMetric', ids: ['12'] },
    { metric: 'absent', countId: 'todayAbsentMetric', ids: ['13'] },
    { metric: 'left', countId: 'todayLeftMetric', ids: ['12', '16', '17'] },
    { metric: 'leave', countId: 'todayLeaveMetric', ids: ['14', '15'] }
];

async function assertMetricFilters(page) {
    for (const scenario of METRIC_SCENARIOS) {
        const chip = page.locator(`[data-today-metric="${scenario.metric}"]`);
        await chip.click();
        assert.equal(await chip.getAttribute('aria-pressed'), 'true', `${scenario.metric}: pressed`);
        const ids = (await page.locator('#todayList .hr-today-card').evaluateAll(cards => cards.map(node => node.dataset.staffId))).sort();
        assert.equal(Number(await page.locator(`#${scenario.countId}`).textContent()), ids.length, `${scenario.metric}: count matches board`);
        assert.deepEqual(ids, scenario.ids, `${scenario.metric}: matching people`);
        await chip.click();
        assert.equal(await chip.getAttribute('aria-pressed'), 'false', `${scenario.metric}: repeated click clears the filter`);
    }
    assert.equal(await page.locator('[data-today-metric="shift"]').getAttribute('aria-label'), 'На зміні: 1. Показати лише їх');
    assert.match(await page.locator('#todayOnShiftMeta').textContent(), /^з \d+ за графіком$|^графіка немає$/, 'on-shift card says «з M за графіком» (№80)');
}

async function assertKeyboardAndFocus(page) {
    const absentChip = page.locator('[data-today-metric="absent"]');
    await absentChip.focus();
    await page.keyboard.press('Enter');
    assert.equal(await absentChip.getAttribute('aria-pressed'), 'true', 'Enter applies a metric filter');
    await page.keyboard.press('Escape');
    assert.equal(await absentChip.getAttribute('aria-pressed'), 'false', 'Escape clears a metric filter');
    assert.equal(await absentChip.evaluate(element => document.activeElement === element), true, 'focus stays on the metric');

    const more = card(page, 11).locator('.hr-today-more');
    await more.focus();
    await page.keyboard.press('Enter');
    const menu = page.locator('#todayRowMenu');
    await menu.waitFor({ state: 'visible' });
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    assert.equal(await menu.locator('[role="menuitem"]').first().evaluate(item => document.activeElement === item), true, 'menu focuses its first entry');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await more.evaluate(element => document.activeElement === element), true, 'Escape returns focus to «⋯»');
    const target = await more.boundingBox();
    assert.ok(target.width >= 44 && target.height >= 44, '«⋯» is at least 44 by 44 (№20)');
}

async function assertCurrentFilters(page) {
    if (!(await page.locator('#todaySearch').isVisible())) await page.locator('#todayFilterToggle').click();
    await page.locator('#todaySearch').fill('Open Alpha');
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
    assert.equal(await page.locator('#todayLateMetric').textContent(), '0');
    assert.equal(await page.locator('#todayAbsentMetric').textContent(), '0');
    assert.equal(await page.locator('#todayLeaveMetric').textContent(), '0');
    await page.locator('[data-today-metric="shift"]').click();
    assert.deepEqual(await visibleCardIds(page), ['11'], 'metric filter follows the active search filter');
    await page.locator('[data-today-metric="shift"]').click();
    await page.locator('#todaySearch').fill('');
    assert.equal(await page.locator('#todayLateMetric').textContent(), '1');
}

async function assertRealtimeDateSubscriptions(page) {
    const initial = await page.evaluate(() => ({
        today: hrTodayKyivDate(new Date()),
        dates: window.__hrTodayBrowserSmoke.subscribedDates(),
        unrelatedDate: window.__hrTodayBrowserSmoke.unrelatedRealtimeDate(),
        events: window.__hrTodayBrowserSmoke.realtimeEvents()
    }));
    assert.deepEqual(initial.dates, [initial.today, initial.unrelatedDate].sort(), 'HR adds only its Kyiv date to existing subscriptions');
    const subscribeIndex = initial.events.findIndex(event => event.type === 'subscribe' && event.date === initial.today);
    const connectIndex = initial.events.findIndex(event => event.type === 'connect');
    assert.ok(subscribeIndex >= 0 && connectIndex > subscribeIndex, 'HR subscribes before opening the WebSocket');

    const rollover = await page.evaluate(() => {
        window.__hrTodayBrowserSmoke.clearRealtimeEvents();
        const before = window.__hrTodayBrowserSmoke.syncRealtimeDate('2026-07-16T20:59:59.000Z');
        const after = window.__hrTodayBrowserSmoke.syncRealtimeDate('2026-07-16T21:00:01.000Z');
        return {
            before,
            after,
            dates: window.__hrTodayBrowserSmoke.subscribedDates(),
            events: window.__hrTodayBrowserSmoke.realtimeEvents()
        };
    });
    assert.equal(rollover.before, '2026-07-16', 'Kyiv date remains on the old day before midnight');
    assert.equal(rollover.after, '2026-07-17', 'Kyiv date advances after midnight');
    assert.deepEqual(rollover.dates, ['2026-07-17', initial.unrelatedDate].sort(), 'date rollover replaces only the HR-owned subscription');
    assert.ok(rollover.events.some(event => event.type === 'subscribe' && event.date === '2026-07-16'));
    assert.ok(rollover.events.some(event => event.type === 'subscribe' && event.date === '2026-07-17'));
    assert.ok(rollover.events.some(event => event.type === 'unsubscribe' && event.date === '2026-07-16'));
    assert.equal(rollover.events.some(event => event.type === 'unsubscribe' && event.date === initial.unrelatedDate), false, 'unrelated date subscription is preserved');

    await page.evaluate(() => syncHrRealtimeDateSubscription(new Date()));
}

async function assertPollingAndRealtime(page) {
    const identity = await page.evaluate(() => window.__hrTodayBrowserSmoke.identity);
    const requestsBeforePolling = await page.evaluate(() => window.__hrTodayBrowserSmoke.requestCount());
    assert.match(await card(page, 11).locator('.hr-clock-btn').getAttribute('onclick'), /'out'/, 'open row exposes clock-out action');

    await page.evaluate(() => {
        window.__hrTodayBrowserSmoke.setMode('closed');
        window.__hrTodayBrowserSmoke.startPolling();
    });
    await page.waitForFunction(() => (
        document.getElementById('todayOnShiftMetric')?.textContent === '0'
        && window.__hrTodayBrowserSmoke.requestCount() > 1
    ));
    await page.evaluate(() => window.__hrTodayBrowserSmoke.stopPolling());
    assert.ok(await page.evaluate(() => window.__hrTodayBrowserSmoke.requestCount()) > requestsBeforePolling, 'polling refreshes Today data');
    assert.equal(await card(page, 11).count(), 1, 'polling updates the existing view without navigation');
    assert.equal(await card(page, 11).getAttribute('data-today-state'), 'left');
    assert.equal(await card(page, 11).locator('.hr-clock-btn').count(), 0, 'closed row no longer exposes a clock action');
    await page.locator('[data-today-metric="shift"]').click();
    assert.deepEqual(await visibleCardIds(page), [], 'closed shift leaves the on-shift filter');
    await page.locator('[data-today-metric="shift"]').click();
    assert.equal(await page.evaluate(expected => window.__hrTodayWindowIdentity === expected, identity), true, 'polling does not reload the page');

    const requestsBeforeRealtimeOpen = await page.evaluate(() => window.__hrTodayBrowserSmoke.requestCount());
    await page.evaluate(() => {
        window.__hrTodayBrowserSmoke.setMode('open');
        window.__hrTodayBrowserSmoke.dispatchAttendanceUpdate();
    });
    await page.waitForFunction(before => (
        document.getElementById('todayOnShiftMetric')?.textContent === '1'
        && window.__hrTodayBrowserSmoke.requestCount() > before
    ), requestsBeforeRealtimeOpen);

    const requestsBeforeRealtimeClose = await page.evaluate(() => window.__hrTodayBrowserSmoke.requestCount());
    await page.evaluate(() => {
        window.__hrTodayBrowserSmoke.setMode('closed');
        window.__hrTodayBrowserSmoke.dispatchAttendanceUpdate();
    });
    await page.waitForFunction(before => (
        document.getElementById('todayOnShiftMetric')?.textContent === '0'
        && window.__hrTodayBrowserSmoke.requestCount() > before
    ), requestsBeforeRealtimeClose);
    assert.equal(await page.evaluate(() => window.__hrTodayBrowserSmoke.mutationCount()), 0, 'browser smoke remains read-only');
}

async function setThemeAndMode(page, theme, mode) {
    await page.evaluate(async ({ nextTheme, nextMode }) => {
        document.documentElement.dataset.theme = nextTheme;
        document.body.classList.toggle('dark-mode', nextTheme === 'dark');
        window.__hrTodayBrowserSmoke.setMode(nextMode);
        await window.__hrTodayBrowserSmoke.refresh();
    }, { nextTheme: theme, nextMode: mode });
}

async function buttonStyle(page, staffId) {
    return card(page, staffId).locator('.hr-clock-btn').evaluate(element => {
        const style = getComputedStyle(element);
        return { className: element.className, backgroundColor: style.backgroundColor, color: style.color };
    });
}

async function assertButtonThemeStates(page) {
    await setThemeAndMode(page, 'light', 'open');
    const lightClockIn = await buttonStyle(page, 13);
    const lightOpen = await buttonStyle(page, 11);
    assert.match(lightClockIn.className, /clock-in/);
    assert.match(lightOpen.className, /clock-out/);
    assert.notEqual(lightClockIn.backgroundColor, lightOpen.backgroundColor, 'light clock-in and open states remain distinct');
    assert.equal(await card(page, 12).locator('.hr-clock-btn').count(), 0, 'a finished shift has no clock button');

    await setThemeAndMode(page, 'dark', 'open');
    const darkClockIn = await buttonStyle(page, 13);
    const darkOpen = await buttonStyle(page, 11);
    assert.notEqual(darkClockIn.backgroundColor, darkOpen.backgroundColor, 'dark clock-in and open states are distinct');

    await setThemeAndMode(page, 'dark', 'late-open');
    const darkLate = await buttonStyle(page, 12);
    assert.match(darkLate.className, /clock-out late/);
    assert.notEqual(darkLate.backgroundColor, darkOpen.backgroundColor, 'dark late state is distinct from regular open state');

    await setThemeAndMode(page, 'dark', 'open');
    const openButton = card(page, 11).locator('.hr-clock-btn');
    const darkOpenBeforeHover = (await buttonStyle(page, 11)).backgroundColor;
    await openButton.hover();
    await page.waitForTimeout(180);
    const darkOpenAfterHover = (await buttonStyle(page, 11)).backgroundColor;
    assert.notEqual(darkOpenAfterHover, darkOpenBeforeHover, 'dark open hover has a visible state');
    await page.mouse.move(0, 0);
}

async function assertMobileBoard(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(async () => {
        document.documentElement.dataset.theme = 'dark';
        document.body.classList.add('dark-mode');
        todayBoardTab = '';
        window.__hrTodayBrowserSmoke.setMode('open');
        await window.__hrTodayBrowserSmoke.refresh();
    });
    const tabs = page.locator('#todayList [role="tab"]');
    assert.equal(await tabs.count(), 3, 'phone board has three tabs (№78)');
    for (const tab of await tabs.all()) assert.match(await tab.textContent(), /\d/, 'every tab shows its count');
    assert.equal(await page.locator('#todayList [role="tab"][aria-selected="true"]').getAttribute('aria-controls'), 'todayCol-waiting',
        'phone opens on the tab that needs action (someone is absent)');
    assert.equal(await page.locator('#todayCol-shift').isVisible(), false, 'only the active column is shown on the phone');
    await page.locator('[data-today-metric="shift"]').click();
    assert.equal(await page.locator('#todayList [role="tab"][aria-selected="true"]').getAttribute('aria-controls'), 'todayCol-shift',
        'a metric card opens its tab');
    assert.equal(await card(page, 11).isVisible(), true);
    await page.locator('[data-today-metric="shift"]').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'mobile Today view has no horizontal overflow');
}

async function assertRecoveryReadOnly(page) {
    await installHarness(page, { recovery: true, todayOnly: true });
    await assertMetricFilters(page);
    await assertCurrentFilters(page);
    assert.equal(await page.locator('#todayList .hr-today-card').count(), 7, 'projected Today roster loads');
    assert.equal(await page.locator('#todayList .hr-clock-btn').count(), 0, 'read-only cards have no attendance buttons');
    assert.equal(await page.locator('#todayList [onclick*="handleClock"], #todayList [oncontextmenu]').count(), 0, 'no write or context handlers');
    assert.equal(await page.locator('#todayList .hr-today-more, #todayList .hr-today-absence-btn').count(), 0, 'Today-only role has no unavailable actions');
    assert.equal(await page.locator('#btnHrPrintDocuments').count(), 0, 'retired HR print action is absent');
    assert.match(await card(page, 11).textContent(), /вчасно/);
    assert.match(await card(page, 13).textContent(), /немає вже/);
    await page.evaluate(async () => {
        await handleClock(11, 'out');
        openTodayRowMenuAt({ preventDefault() {}, clientX: 10, clientY: 10 }, 11);
        openTodayAbsenceDialog(13);
        openTodayClockTime(13, 'in');
        openCorrectionModal(11);
        await saveCorrection();
        await openTodayStaffSchedule(11);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayRowMenu:not([hidden])').count(), 0);
    assert.equal(await page.locator('dialog[open]').count(), 0, 'no write dialog opens in recovery');
    const requests = await page.evaluate(() => window.__hrTodayBrowserSmoke.requests());
    assert.ok(requests.length >= 2);
    assert.ok(requests.every(request => request.path === '/today' && request.method === 'GET'), 'recovery only loads its allowed Today read');

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await setThemeAndMode(page, 'dark', 'open');
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'recovery-readonly-desktop.png'), fullPage: true });
    await assertMobileBoard(page);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'recovery-readonly-mobile.png'), fullPage: true });

    await page.locator('[data-today-metric="shift"]').click();
    await page.evaluate(async () => {
        window.__hrTodayBrowserSmoke.setDenied(true);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayList .hr-today-card').count(), 0, 'denied refresh clears stale roster');
    assert.equal(await page.locator('[data-today-metric="shift"]').getAttribute('aria-pressed'), 'false', 'denied refresh clears the metric filter');
    assert.equal(await page.locator('#todayList [role="alert"]').isVisible(), true);
    for (const id of ['todayOnShiftMetric', 'todayLateMetric', 'todayAbsentMetric', 'todayLeaveMetric']) {
        assert.equal(await page.locator(`#${id}`).textContent(), '0', 'denied refresh clears metric');
    }
    await page.evaluate(async () => {
        window.__hrTodayBrowserSmoke.setDenied(false);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayList .hr-today-card').count(), 7, 'successful retry restores current data');
    assert.equal(await page.evaluate(() => window.__hrTodayBrowserSmoke.mutationCount()), 0);
}

async function assertWritableParkToday(page) {
    await installHarness(page, { parkWritable: true });
    await page.evaluate(() => {
        window.__openedHrCards = [];
        window.openStaffEdit = id => window.__openedHrCards.push(id);
    });
    for (const theme of ['light', 'dark']) {
        for (const width of [390, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await setThemeAndMode(page, theme, 'open');
            assert.equal(await page.locator('#todayStaffLinksStatus').isVisible(), false, 'no obsolete migration warning');
            await openRowMenu(page, 11);
            await page.getByRole('menuitem', { name: 'HR-картка' }).click();
            assert.equal(await page.evaluate(() => window.__openedHrCards.at(-1)), 11, 'tap opens the supported HR card');
            assert.ok(await page.locator('#todayList [onclick*="handleClock"]').count() > 0, 'manual attendance remains writable');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            fs.mkdirSync(OUTPUT_DIR, { recursive: true });
            await page.screenshot({ path: path.join(OUTPUT_DIR, `park-writable-${theme}-${width}.png`), fullPage: true });
        }
    }
    assert.equal(await page.evaluate(() => window.__hrTodayBrowserSmoke.requests().some(request => request.path === 'staff-link-helper')), false, 'no unsupported account-link request');
    await page.evaluate(async () => {
        window.canAccess = action => action === 'hr.today.view';
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayList .hr-today-more').count(), 0, 'live permission refresh removes unavailable links');
    assert.equal(await page.locator('#todayStaffLinksStatus').isVisible(), false);
    assert.equal(await page.evaluate(() => window.__hrTodayBrowserSmoke.mutationCount()), 0);
}

async function assertAttendanceTransitions(page) {
    await installHarness(page);
    await page.addScriptTag({ content: UI_CODE });
    await page.evaluate(async () => {
        const rows = [
            { staff_id: 51, staff_name: 'Тестова поза графіком', record: null, shift: null },
            { staff_id: 52, staff_name: 'Тестова за графіком', record: null, shift: { planned_start: '09:00', planned_end: '18:00' } }
        ];
        let scheduleAvailable = true;
        let failMutation = false;
        let failRefresh = false;
        const writes = [];
        const writeBodies = [];
        const notices = [];
        const allowed = window.canAccess;
        window.canAccess = action => action === 'hr.schedule.manage' || allowed(action);
        window.showNotification = (message, type, options = {}) => {
            notices.push({ message, type, actions: (options.actions || []).map(action => action.label) });
            window.__lastNoticeActions = options.actions || [];
            return null;
        };
        window.hrFetch = async (requestPath, options) => {
            if (requestPath === '/today') {
                if (failRefresh) return { success: false, status: 503 };
                return { success: true, date: hrTodayKyivDate(), scheduleAvailable,
                    data: structuredClone(rows.map(row => scheduleAvailable ? row : { ...row, shift: null })) };
            }
            if (requestPath.startsWith('/today?')) return { success: true, data: [] };
            writes.push(requestPath);
            const body = JSON.parse(options.body);
            writeBodies.push(body);
            await new Promise(resolve => setTimeout(resolve, 100));
            if (failMutation) return { success: false, error: 'Синтетична помилка' };
            const row = rows.find(item => item.staff_id === body.staff_id);
            if (requestPath === '/clock-in') {
                row.record = { id: row.staff_id, status: row.shift ? 'present' : 'manual_review',
                    clock_in: body.time ? '2026-07-20T06:12:00.000Z' : new Date().toISOString(),
                    clock_out: null, record_version: 'arrived', can_cancel_arrival: true };
            } else if (requestPath === '/clock-in/cancel') {
                if (body.record_id !== row.record.id || body.clock_in !== row.record.clock_in) throw new Error('Wrong arrival');
                row.record = null;
            } else if (requestPath === '/clock-out' && body.action === 'cancel') {
                if (body.record_id !== row.record.id || body.record_version !== row.record.record_version) {
                    throw new Error('Wrong departure');
                }
                row.record = { ...row.record, clock_out: null, total_worked_minutes: 0,
                    record_version: 'reopened', can_cancel_departure: false };
            } else if (requestPath === '/clock-out') {
                row.record = { ...row.record, clock_out: new Date().toISOString(), total_worked_minutes: 60,
                    record_version: 'closed', can_cancel_arrival: false, can_cancel_departure: true };
            } else throw new Error(`Unexpected API: ${requestPath}`);
            return { success: true, data: structuredClone(row.record) };
        };
        window.attendanceFixture = {
            writes, writeBodies, notices,
            persistedRows: () => structuredClone(rows),
            setScheduleAvailable(value) { scheduleAvailable = value; },
            setFailMutation(value) { failMutation = value; },
            setFailRefresh(value) { failRefresh = value; },
            runLastToastAction() { return window.__lastNoticeActions?.[0]?.onClick(); }
        };
        await loadToday();
    });

    const list = page.locator('#todayList');
    const scheduled = card(page, 52);
    const unscheduled = card(page, 51);
    const primary = row => row.locator('.hr-clock-btn');
    const refresh = () => page.evaluate(() => loadToday());
    const writes = () => page.evaluate(() => attendanceFixture.writes);
    const stateOf = (staffId, state) => page.waitForFunction(({ id, expected }) => (
        document.querySelector(`#todayList [data-staff-id="${id}"]`)?.dataset.todayState === expected
    ), { id: staffId, expected: state });
    assert.equal(await scheduled.getAttribute('data-today-state'), 'absent', 'start + 5 min passed → «Не вийшли» (№81)');
    assert.equal(await page.locator('#todayCol-waiting [data-staff-id="52"]').count(), 1, 'absent people stay in «Чекаємо»');
    assert.match(await list.locator('.hr-today-unscheduled-toggle').textContent(), /Без зміни сьогодні — 1/);
    assert.equal(await unscheduled.isVisible(), false, 'people without a shift stay collapsed (№78)');
    assert.equal(await scheduled.getByRole('button', { name: /Не прийде/ }).isVisible(), true, 'visible «Не прийде…» (№17)');

    const chooseArrival = scheduled.getByRole('button', { name: /Обрати час приходу/ });
    assert.equal((await chooseArrival.textContent()).trim(), 'інший час', 'labelled time button (№15)');
    const timeDialog = page.getByRole('dialog', { name: 'Почати зміну' });
    await chooseArrival.click();
    await timeDialog.waitFor();
    assert.match(await timeDialog.textContent(), /Тестова за графіком · план 09:00–18:00/, 'dialog names the person and plan (№19)');
    const desktopPanel = await timeDialog.boundingBox();
    assert.ok(Math.abs(desktopPanel.x + desktopPanel.width / 2 - 720) <= 1);
    assert.ok(Math.abs(desktopPanel.y + desktopPanel.height / 2 - 450) <= 1);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'choose-time-desktop.png') });
    await page.keyboard.press('Escape');
    await timeDialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await writes(), []);
    assert.equal(await chooseArrival.evaluate(button => document.activeElement === button), true);
    await page.setViewportSize({ width: 320, height: 740 });
    await showCard(page, 52);
    const target = await chooseArrival.boundingBox();
    assert.ok(target.width >= 44 && target.height >= 44, 'clock hit area is at least 44 by 44');
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'clock-actions-mobile.png') });
    await chooseArrival.click();
    await timeDialog.waitFor();
    const panel = await timeDialog.boundingBox();
    assert.ok(panel.x === 0 && panel.width === 320 && Math.abs(panel.y + panel.height - 740) <= 1);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'choose-time-mobile.png') });
    const timeInput = timeDialog.getByLabel(/Фактичний час/);
    assert.match(await timeInput.inputValue(), /^\d{2}:\d{2}$/);
    await timeInput.fill('09:12');
    assert.match(await page.locator('#hrTodayClockOutcome').textContent(), /Запізнення 12 хв/, 'dialog shows the consequence (№19)');
    await page.evaluate(() => attendanceFixture.setFailMutation(true));
    await timeDialog.getByRole('button', { name: 'Зберегти' }).click();
    await timeDialog.getByText('Синтетична помилка').waitFor();
    assert.equal(await timeInput.inputValue(), '09:12');
    await page.evaluate(() => attendanceFixture.setFailMutation(false));
    await timeDialog.getByRole('button', { name: 'Зберегти' }).dblclick();
    await timeDialog.waitFor({ state: 'hidden' });
    await stateOf(52, 'on_shift');
    assert.equal((await scheduled.locator('.hr-today-card-time').textContent()).trim(), '09:12', 'big actual arrival time (№79)');
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies[1].time), '09:12');
    const arrivalToast = await page.evaluate(() => attendanceFixture.notices.at(-1));
    assert.match(arrivalToast.message, /Тестова за графіком: зміну почато/);
    assert.deepEqual(arrivalToast.actions, ['Скасувати'], 'success toast carries «Скасувати» (№21)');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => attendanceFixture.setFailRefresh(true));
    await showCard(page, 51);
    await primary(unscheduled).dblclick();
    await stateOf(51, 'on_shift');
    assert.deepEqual(await writes(), ['/clock-in', '/clock-in', '/clock-in'], 'a double click sends one write');
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies[2].time), undefined);
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '2');
    await page.evaluate(() => attendanceFixture.setFailRefresh(false));
    await refresh();
    assert.match(await primary(unscheduled).textContent(), /Вихід/);
    assert.equal(await page.locator('dialog[open]').count(), 0, 'no confirmation dialog for a plain clock-in (№21)');

    await list.screenshot({ path: path.join(OUTPUT_DIR, 'attendance-board-desktop.png') });
    await page.setViewportSize({ width: 360, height: 800 });
    await showCard(page, 51);
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'attendance-board-mobile.png') });
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true);

    // Undo the arrival straight from the toast.
    await page.evaluate(() => attendanceFixture.runLastToastAction());
    await page.waitForFunction(() => attendanceFixture.writes.at(-1) === '/clock-in/cancel');
    await stateOf(51, 'unscheduled');
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');

    await page.evaluate(() => attendanceFixture.setFailMutation(true));
    await (await showCard(page, 51)).locator('.hr-clock-btn').click();
    await page.waitForFunction(() => attendanceFixture.notices.some(notice => notice.type === 'error'));
    assert.match(await primary(unscheduled).textContent(), /Прихід/);
    await page.evaluate(() => attendanceFixture.setFailMutation(false));
    await primary(unscheduled).click();
    await stateOf(51, 'on_shift');
    await (await showCard(page, 51)).locator('.hr-clock-btn').click();
    await stateOf(51, 'left');
    assert.equal(await page.locator('dialog[open]').count(), 0, 'no confirmation dialog for a plain clock-out (№21)');
    assert.equal(await primary(unscheduled).count(), 0, 'a finished shift has no clock button');

    await (await showCard(page, 52)).getByRole('button', { name: /Обрати час виходу/ }).click();
    const exitDialog = page.getByRole('dialog', { name: 'Завершити зміну' });
    assert.doesNotMatch(await exitDialog.textContent(), /У зарплату|планову зміну/, 'no pay-rule text for the shift admin (№22)');
    await exitDialog.getByLabel(/Фактичний час/).fill('14:15');
    await exitDialog.getByRole('button', { name: 'Зберегти' }).click();
    await exitDialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => {
        const { time, settlement_mode, clock_in } = attendanceFixture.writeBodies.at(-1);
        return [time, settlement_mode, clock_in];
    }), ['14:15', 'actual_time', '2026-07-20T06:12:00.000Z']);
    assert.equal(await scheduled.locator('.hr-today-pick-time').count(), 0);

    await page.setViewportSize({ width: 320, height: 740 });
    const countBeforeUndo = (await writes()).length;
    await openRowMenu(page, 52);
    const cancelDeparture = page.getByRole('menuitem', { name: 'Скасувати вихід' });
    const undoTarget = await cancelDeparture.boundingBox();
    assert.ok(undoTarget.width >= 44 && undoTarget.height >= 44);
    assert.ok(undoTarget.x >= 0 && undoTarget.x + undoTarget.width <= 320, 'row menu fits the phone');
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'row-menu-mobile.png') });
    await page.keyboard.press('Escape');
    assert.equal((await writes()).length, countBeforeUndo, 'closing the menu writes nothing');
    await openRowMenu(page, 52);
    await cancelDeparture.click();
    await stateOf(52, 'on_shift');
    assert.deepEqual((await writes()).slice(countBeforeUndo), ['/clock-out']);
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies.at(-1).action), 'cancel');
    assert.equal((await scheduled.locator('.hr-today-card-time').textContent()).trim(), '09:12');
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'reopened-departure-mobile.png') });
    await (await showCard(page, 52)).locator('.hr-clock-btn').click();
    await stateOf(52, 'left');
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies.at(-1).record_version), 'reopened');

    await page.setViewportSize({ width: 1440, height: 900 });
    const search = page.locator('#todaySearch');
    if (!(await search.isVisible())) await page.locator('#todayFilterToggle').click();
    for (const [query, ids] of [['Тестова за графіком', ['52']], ['Тестова поза графіком', ['51']], ['відсутній результат', []]]) {
        await search.fill(query);
        assert.deepEqual(await visibleCardIds(page), ids, `search «${query}»`);
    }
    await search.fill('');
    await page.evaluate(() => attendanceFixture.setScheduleAvailable(false));
    await refresh();
    assert.equal(await list.locator('.hr-today-card').count(), 2);
    assert.equal(await page.getByText('Не вдалося завантажити графік.', { exact: false }).isVisible(), true);
    assert.equal(await page.locator('[data-today-metric="absent"]').isDisabled(), true, 'absence needs the schedule');
    const persistedRows = await page.evaluate(() => attendanceFixture.persistedRows());
    await page.reload();
    await installHarness(page, { persistedRows: [] });
    assert.equal(await list.getByText('Немає активних співробітників').isVisible(), true);
    await page.reload();
    await installHarness(page, { persistedRows });
    assert.equal(await card(page, 52).getAttribute('data-today-state'), 'left');
    assert.equal(await card(page, 51).getAttribute('data-today-state'), 'left');
}

// №91 S-1 A: «Закрити всі за планом» — owner block RED-SCHEDULE-ABSENCE.
async function assertBulkClose(page) {
    await installHarness(page);
    await page.evaluate(async () => {
        const canAccess = window.canAccess;
        window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
        window.showNotification = () => {};
        const original = window.hrFetch;
        const previous = [
            { staff_id: 71, staff_name: 'Synthetic Bulk One', shift: { planned_start: '09:00', planned_end: '18:00' },
                record: { id: 701, clock_in: '2026-07-19T06:02:00.000Z', clock_out: null, record_version: 'v701' } },
            { staff_id: 72, staff_name: 'Synthetic Bulk Two', shift: { planned_start: '10:00', planned_end: '19:00' },
                record: { id: 702, clock_in: '2026-07-19T07:00:00.000Z', clock_out: null, auto_closed: true, record_version: 'v702' } }
        ];
        const bulkWrites = [];
        let failRecord = 702;
        window.bulkFixture = { writes: bulkWrites, setFailRecord(value) { failRecord = value; } };
        window.hrFetch = async (requestPath, options = {}) => {
            if (requestPath.startsWith('/today?')) return { success: true, date: '2026-07-19', data: structuredClone(previous) };
            const match = requestPath.match(/^\/records\/(\d+)\/correct$/);
            if (match) {
                bulkWrites.push({ id: Number(match[1]), body: JSON.parse(options.body) });
                return Number(match[1]) === failRecord ? { success: false, error: 'Синтетичний конфлікт' } : { success: true, data: {} };
            }
            return original(requestPath, options);
        };
        todayUnclosedPrevious.loadedAt = 0;
        await loadToday();
    });
    const banner = page.locator('#todayUnclosedBanner');
    await banner.getByText('Учора не закрито 2 зміни').waitFor();
    await banner.getByRole('button', { name: 'Закрити всі за планом' }).click();
    const dialog = page.locator('#hrTodayBulkCloseDialog');
    await dialog.waitFor({ state: 'visible' });
    assert.match(await dialog.locator('h2').textContent(), /^Закрити 2 зміни за /);
    assert.doesNotMatch(await dialog.locator('h2').textContent(), /\d{4}-\d{2}-\d{2}/);
    assert.equal(await dialog.getByLabel('Вихід: Synthetic Bulk One').inputValue(), '18:00', 'exit defaults to the plan end');
    assert.equal(await dialog.getByLabel('Вихід: Synthetic Bulk Two').inputValue(), '19:00');
    await dialog.locator('[data-bulk-cancel]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => bulkFixture.writes), [], 'nothing is saved without the admin confirm');

    await banner.getByRole('button', { name: 'Закрити всі за планом' }).click();
    await dialog.getByLabel('Вихід: Synthetic Bulk One').fill('17:40');
    assert.equal((await dialog.locator('button[type="submit"]').textContent()).trim(), 'Закрити 2 зміни');
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'bulk-close-desktop.png') });
    await dialog.locator('button[type="submit"]').click();
    await dialog.getByText(/Не вдалося закрити 1 зміну: Синтетичний конфлікт/).waitFor();
    const firstRun = await page.evaluate(() => bulkFixture.writes);
    assert.deepEqual(firstRun.map(write => write.id), [701, 702]);
    assert.deepEqual(firstRun[0].body, { clock_out_time: '17:40', notes: 'Закрито за планом: масове закриття незакритих змін',
        record_version: 'v701', settlement_mode: 'actual_time' });
    assert.equal(await dialog.locator('[data-record-id]').count(), 1, 'saved rows leave the list, failed rows stay');
    assert.equal(await dialog.getByLabel('Вихід: Synthetic Bulk Two').getAttribute('aria-invalid'), 'true');
    await page.evaluate(() => bulkFixture.setFailRecord(0));
    await dialog.locator('button[type="submit"]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual((await page.evaluate(() => bulkFixture.writes)).map(write => write.id), [701, 702, 702], 'a retry saves only the failed row');
}

// The sched-server contract: rows come with /today and are saved in one close-by-plan request.
async function assertBulkCloseEndpoint(page) {
    await installHarness(page);
    await page.evaluate(async () => {
        const canAccess = window.canAccess;
        window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
        window.showNotification = () => {};
        const original = window.hrFetch;
        const requests = [];
        window.bulkEndpointFixture = { requests };
        window.hrFetch = async (requestPath, options = {}) => {
            requests.push(requestPath);
            if (requestPath === '/today') {
                const data = await original(requestPath, options);
                return { ...data, unclosed: { count: 3, rows: [
                    { record_id: 801, staff_id: 81, staff_name: 'Synthetic Night', date: '2026-07-19', planned_start: '20:00',
                        planned_end: '02:00', clock_in: '2026-07-19T17:00:00.000Z', auto_closed: false, record_version: 'v801',
                        proposed_clock_out: { date: '2026-07-20', time: '02:00' } },
                    { record_id: 802, staff_id: 82, staff_name: 'Synthetic Day', date: '2026-07-19', planned_start: '09:00',
                        planned_end: '18:00', clock_in: '2026-07-19T06:00:00.000Z', auto_closed: true, record_version: 'v802',
                        proposed_clock_out: { date: '2026-07-19', time: '18:00' } },
                    { record_id: 803, staff_id: 83, staff_name: 'Synthetic Older', date: '2026-07-17', planned_start: '09:00',
                        planned_end: '18:00', clock_in: '2026-07-17T06:00:00.000Z', auto_closed: false, record_version: 'v803',
                        proposed_clock_out: { date: '2026-07-17', time: '18:00' } }
                ] } };
            }
            if (requestPath === '/attendance/close-by-plan') {
                window.bulkEndpointFixture.body = JSON.parse(options.body);
                return { success: true, closed: 2, failed: 0, results: [{ record_id: 801, ok: true }, { record_id: 802, ok: true }] };
            }
            return original(requestPath, options);
        };
        todayUnclosedPrevious = { key: '', date: '', loadedAt: 0, items: [] };
        await loadToday();
    });
    const banner = page.locator('#todayUnclosedBanner');
    await banner.getByText('Учора не закрито 2 зміни').waitFor();
    assert.equal((await page.evaluate(() => bulkEndpointFixture.requests)).some(request => request.startsWith('/today?')), false,
        'the contract rows replace the extra yesterday request');
    await banner.getByRole('button', { name: 'Закрити всі за планом' }).click();
    const dialog = page.locator('#hrTodayBulkCloseDialog');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await dialog.getByLabel('Вихід: Synthetic Night').inputValue(), '02:00', 'prefilled from proposed_clock_out');
    await dialog.getByLabel('Вихід: Synthetic Day').fill('17:30');
    await dialog.locator('button[type="submit"]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => bulkEndpointFixture.body), { items: [
        { record_id: 801, staff_id: 81, clock_in: '2026-07-19T17:00:00.000Z', record_version: 'v801', clock_out_date: '2026-07-20', clock_out_time: '02:00' },
        { record_id: 802, staff_id: 82, clock_in: '2026-07-19T06:00:00.000Z', record_version: 'v802', clock_out_date: '2026-07-19', clock_out_time: '17:30' }
    ] }, 'one close-by-plan request with the edited times and the night shift on the next day');
}

async function run() {
    const playwright = requirePlaywright();
    const browser = await playwright.chromium.launch({
        headless: HEADLESS,
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    });
    let page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    try {
        await installHarness(page);
        assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
        assert.equal(await page.locator('#todayLateMetric').textContent(), '1');
        assert.equal(await page.locator('#todayAbsentMetric').textContent(), '1');
        assert.equal(await page.locator('#todayLeaveMetric').textContent(), '2');
        assert.equal(await page.locator('#todayLeftMetric').textContent(), '3');
        await assertTimeCorrection(page);
        const completedShift = await card(page, 12).innerText();
        assert.match(completedShift, /8 год 18 хв/);
        assert.match(completedShift, /Запізнення \+12 хв/);
        assert.match(completedShift, /Перерва за чинним розрахунком: 30 хв/);
        assert.match(completedShift, /Зараховано до оплати: 8 год 30 хв/);
        const reviewChip = page.locator('#todayReviewChip');
        await reviewChip.focus();
        await reviewChip.press('Enter');
        assert.equal(await reviewChip.getAttribute('aria-pressed'), 'true');
        assert.match(await card(page, 17).innerText(), /Автоматичне завершення/);
        assert.match(await card(page, 16).innerText(), /Потрібно уточнити тривалість/);
        assert.equal(await card(page, 13).count(), 0);
        await reviewChip.press('Enter');
        assert.equal(await card(page, 13).count(), 1);
        await assertMetricFilters(page);
        await assertKeyboardAndFocus(page);
        await assertCurrentFilters(page);
        await assertRealtimeDateSubscriptions(page);
        await assertPollingAndRealtime(page);
        await assertButtonThemeStates(page);
        await assertMobileBoard(page);
        await page.close();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(15000);
        await assertRecoveryReadOnly(page);
        await page.close();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(15000);
        await assertWritableParkToday(page);
        await page.close();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(15000);
        await assertAttendanceTransitions(page);
        await page.close();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(15000);
        await assertBulkClose(page);
        await page.close();
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(15000);
        await assertBulkCloseEndpoint(page);
        await page.close();

        // Day switcher (№87): review the day before yesterday.
        page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(15000);
        await installHarness(page, { now: '2026-07-17T09:00:00.000Z' });
        await page.addScriptTag({ content: UI_CODE });
        await page.evaluate(() => {
            const canAccess = window.canAccess;
            window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
            window.showNotification = () => {};
        });
        await page.locator('#todayDayPicker').fill('2026-07-15');
        await page.locator('#todayDayPicker').dispatchEvent('change');
        await page.waitForFunction(() => document.getElementById('todayDayToday')?.hidden === false);
        const row = await showCard(page, 17);
        assert.equal(await row.locator('.hr-clock-btn').count(), 0, 'two days back cannot be closed from Today');
        await openRowMenu(page, 17);
        await page.getByRole('menuitem', { name: 'Звірити зміну' }).click();
        const review = page.getByRole('dialog', { name: /Звірити зміну/ });
        await review.waitFor();
        assert.doesNotMatch(await page.locator('#corrTitle').textContent(), /\d{4}-\d{2}-\d{2}/, 'no ISO date in the title (№85)');
        await review.getByLabel('Прихід').and(page.locator(':focus')).waitFor();
        await review.getByLabel('Вихід').fill('18:42');
        const reason = review.getByLabel('Причина зміни');
        await reason.fill('Підтверджено адміністратором');
        assert.equal(await reason.inputValue(), 'Підтверджено адміністратором');
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'historical-review-mobile.png'), fullPage: true });
        await review.getByRole('button', { name: 'Зберегти' }).click();
        assert.deepEqual(await page.evaluate(() => window.__hrTodayBrowserSmoke.requests().find(call => call.method === 'PUT')?.body),
            { notes: 'Підтверджено адміністратором', record_version: 'review-v1', clock_out_time: '18:42' });
        await review.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.querySelector('#todayList [data-staff-id="17"]')?.dataset.todayState === 'left');
        await page.close();

        // Yesterday's open night shift is closed after midnight with the next Kyiv date.
        page = await browser.newPage({ viewport: { width: 320, height: 740 } });
        page.setDefaultTimeout(15000);
        await installHarness(page, { now: '2026-07-15T23:00:00.000Z' });
        await page.evaluate(() => {
            const canAccess = window.canAccess;
            window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
            window.showNotification = () => {};
        });
        await page.locator('#todayDayPrev').click();
        await page.waitForFunction(() => document.getElementById('todayDayPicker')?.value === '2026-07-15');
        const previousRow = await showCard(page, 17);
        const close = previousRow.getByRole('button', { name: /Закрити зміну/ });
        await close.waitFor();
        assert.ok(await previousRow.evaluate(node => {
            const main = node.querySelector('.hr-today-card-main').getBoundingClientRect();
            const actions = node.querySelector('.hr-today-clock-actions').getBoundingClientRect();
            const bounds = node.getBoundingClientRect();
            return main.width >= bounds.width * 0.75 && actions.top >= main.bottom && actions.right <= bounds.right;
        }), 'unclosed card keeps full-width details and actions below them at 320px');
        await close.click();
        const departure = page.getByRole('dialog', { name: 'Завершити зміну' });
        assert.equal(await departure.locator('input[type="time"]').inputValue(), '02:00', 'an unclosed shift defaults to the plan end');
        await departure.locator('input[type="time"]').fill('01:30');
        assert.match(await departure.innerText(), /зміна за ср, 15 липня/);
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'night-departure-mobile.png'), fullPage: true });
        await departure.locator('button[type="submit"]').click();
        await departure.waitFor({ state: 'hidden' });
        assert.deepEqual(await page.evaluate(() => window.__hrTodayBrowserSmoke.requests().find(call => call.path === '/clock-out')?.body),
            { staff_id: 17, date: '2026-07-16', time: '01:30', settlement_mode: 'actual_time',
                clock_in: '2026-07-15T19:00:00.000Z', record_version: 'review-v1', record_id: 17 });
        console.log('HR Today board browser smoke passed');
    } catch (err) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'failure.png'), fullPage: true }).catch(() => {});
        throw err;
    } finally {
        await browser.close().catch(() => {});
    }
}

run().catch(err => fail(err?.stack || err?.message || String(err)));
