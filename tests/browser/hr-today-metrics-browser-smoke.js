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
const CONTEXT_MARKUP = extractDivMarkup(HR_HTML, 'contextMenu');
const CORRECTION_MARKUP = extractDivMarkup(HR_HTML, 'correctionModal');
const HR_ATTENDANCE_STATE_CODE = readRepo('js', 'hr-attendance-state.js');
const HR_SCRIPTS = ['js/hr-page.js', ...require('../helpers/hr-page-source').hrTeamScripts()].map(file => readRepo(...file.split('/')));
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

async function installHarness(page, { recovery = false, todayOnly = false, parkWritable = false, persistedRows = null } = {}) {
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
            contextMarkup,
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
    }, { markup: TODAY_MARKUP, contextMarkup: CONTEXT_MARKUP, correctionMarkup: CORRECTION_MARKUP, recovery, todayOnly, parkWritable, persistedRows });
}

async function metricPeople(page, metric) {
    return page.locator(`#todayMetricPeoplePanel [data-today-metric-staff-id]`).evaluateAll(buttons => (
        buttons.map(button => button.dataset.todayMetricStaffId)
    ));
}

async function assertTimeCorrection(page) {
    const modal = page.locator('#correctionModal');
    const correctionButton = staffId => page.locator(`#todayList [data-staff-id="${staffId}"]`)
        .getByRole('button', { name: 'Виправити час' });

    assert.equal(await correctionButton(11).count(), 0, 'read-only access hides the correction button');
    await page.evaluate(async () => {
        window.__originalCanAccess = window.canAccess;
        window.canAccess = action => action === 'hr.schedule.manage' || window.__originalCanAccess(action);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await correctionButton(13).count(), 0, 'an unstarted shift has no correction button');
    await correctionButton(11).press('Enter');
    assert.equal(await modal.isVisible(), true);
    assert.equal(await page.locator('#corrRecordId').inputValue(), '101');
    assert.notEqual(await page.locator('#corrClockIn').inputValue(), '');
    assert.equal(await page.locator('#corrClockOut').inputValue(), '');
    await page.evaluate(() => closeHrEditableModal('correctionModal', true));

    await correctionButton(12).click();
    assert.equal(await modal.isVisible(), true);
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

async function assertMetricLists(page) {
    const scenarios = [
        { metric: 'shift', countId: 'todayOnShiftMetric', ids: ['11'], context: /09:00/ },
        { metric: 'late', countId: 'todayLateMetric', ids: ['12'], context: /\+12/ },
        { metric: 'absent', countId: 'todayAbsentMetric', ids: ['13'], context: /09:00.*18:00/s },
        { metric: 'leave', countId: 'todayLeaveMetric', ids: ['14', '15'], context: /Sick Delta.*Vacation Epsilon/s }
    ];

    for (const scenario of scenarios) {
        const chip = page.locator(`[data-today-metric="${scenario.metric}"]`);
        await chip.click();
        const people = await metricPeople(page, scenario.metric);
        assert.equal(await page.locator('#todayMetricPeoplePanel').isVisible(), true, `${scenario.metric}: panel opens`);
        assert.equal(await chip.getAttribute('aria-expanded'), 'true', `${scenario.metric}: expanded state`);
        assert.equal(Number(await page.locator(`#${scenario.countId}`).textContent()), people.length, `${scenario.metric}: count matches list`);
        assert.deepEqual(people, scenario.ids, `${scenario.metric}: matching people`);
        assert.match(await page.locator('#todayMetricPeoplePanel').textContent(), scenario.context, `${scenario.metric}: useful context`);
        await chip.click();
        assert.equal(await page.locator('#todayMetricPeoplePanel').isHidden(), true, `${scenario.metric}: repeated click closes`);
    }

    assert.equal(await page.locator('[data-today-metric="shift"]').getAttribute('aria-label'), 'На зміні: 1. Показати список людей');
}

async function assertKeyboardAndFocus(page) {
    const absentChip = page.locator('[data-today-metric="absent"]');
    await absentChip.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#todayMetricPeoplePanel').isVisible(), true, 'Enter opens a metric list');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#todayMetricPeoplePanel').isHidden(), true, 'Escape closes a metric list');
    assert.equal(await absentChip.evaluate(element => document.activeElement === element), true, 'Escape restores opener focus');

    const lateChip = page.locator('[data-today-metric="late"]');
    await lateChip.click();
    await page.locator('.hr-today-metric-panel-close').click();
    assert.equal(await page.locator('#todayMetricPeoplePanel').isHidden(), true, 'close button hides a metric list');
    assert.equal(await lateChip.evaluate(element => document.activeElement === element), true, 'close button restores opener focus');

    await page.locator('[data-today-metric="shift"]').click();
    await page.locator('[data-today-metric-staff-id="11"]').click();
    const row = page.locator('#todayList [data-staff-id="11"]');
    assert.equal(await page.locator('#todayMetricPeoplePanel').isHidden(), true, 'person click closes list');
    assert.equal(await row.evaluate(element => document.activeElement === element), true, 'person click focuses the Today row');
    assert.equal(await row.evaluate(element => element.classList.contains('hr-staff-row--metric-focus')), true, 'person row is highlighted');
    assert.equal(await row.getAttribute('data-scroll-behavior'), 'smooth', 'default motion uses smooth row scroll');
    assert.equal(await page.locator('.hr-tab.active').getAttribute('data-tab'), 'today', 'person click keeps Today active');
}

async function assertCurrentFilters(page) {
    await page.locator('#todaySearch').fill('Open Alpha');
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
    assert.equal(await page.locator('#todayLateMetric').textContent(), '0');
    assert.equal(await page.locator('#todayAbsentMetric').textContent(), '0');
    assert.equal(await page.locator('#todayLeaveMetric').textContent(), '0');
    await page.locator('[data-today-metric="shift"]').click();
    assert.deepEqual(await metricPeople(page, 'shift'), ['11'], 'metric list follows the active search filter');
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
    assert.match(await page.locator('#todayList [data-staff-id="11"] .hr-clock-btn').getAttribute('onclick'), /'out'/, 'open row exposes clock-out action');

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
    assert.equal(await page.locator('#todayList [data-staff-id="11"]').count(), 1, 'polling updates the existing view without navigation');
    assert.match(await page.locator('#todayList [data-staff-id="11"] .hr-clock-btn').getAttribute('onclick'), /'in'/, 'closed row no longer exposes clock-out action');
    await page.locator('[data-today-metric="shift"]').click();
    assert.deepEqual(await metricPeople(page, 'shift'), [], 'closed shift is removed from the drill-down');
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
    return page.locator(`#todayList [data-staff-id="${staffId}"] .hr-clock-btn`).evaluate(element => {
        const style = getComputedStyle(element);
        return {
            className: element.className,
            backgroundColor: style.backgroundColor,
            color: style.color,
            cursor: style.cursor,
            opacity: style.opacity,
            disabled: element.disabled
        };
    });
}

async function assertButtonThemeStates(page) {
    await setThemeAndMode(page, 'light', 'open');
    const lightClockIn = await buttonStyle(page, 13);
    const lightOpen = await buttonStyle(page, 11);
    const lightDone = await buttonStyle(page, 12);
    assert.match(lightClockIn.className, /clock-in/);
    assert.match(lightOpen.className, /clock-out/);
    assert.match(lightDone.className, /done/);
    assert.notEqual(lightClockIn.backgroundColor, lightOpen.backgroundColor, 'light clock-in and open states remain distinct');
    assert.notEqual(lightOpen.backgroundColor, lightDone.backgroundColor, 'light open and done states remain distinct');

    await setThemeAndMode(page, 'dark', 'open');
    const darkClockIn = await buttonStyle(page, 13);
    const darkOpen = await buttonStyle(page, 11);
    const darkDone = await buttonStyle(page, 12);
    assert.notEqual(darkClockIn.backgroundColor, darkOpen.backgroundColor, 'dark clock-in and open states are distinct');
    assert.notEqual(darkOpen.backgroundColor, darkDone.backgroundColor, 'dark open and done states are distinct');
    assert.notEqual(darkClockIn.backgroundColor, darkDone.backgroundColor, 'dark clock-in and done states are distinct');

    await setThemeAndMode(page, 'dark', 'late-open');
    const darkLate = await buttonStyle(page, 12);
    assert.match(darkLate.className, /clock-out late/);
    assert.notEqual(darkLate.backgroundColor, darkOpen.backgroundColor, 'dark late state is distinct from regular open state');

    await setThemeAndMode(page, 'dark', 'closed');
    const disabledDone = await buttonStyle(page, 11);
    assert.equal(disabledDone.disabled, true, 'completed state remains disabled');
    assert.equal(disabledDone.cursor, 'default', 'completed state keeps a non-action cursor');
    assert.ok(Number(disabledDone.opacity) < 1, 'disabled dark state has explicit visual treatment');

    await setThemeAndMode(page, 'dark', 'open');
    const openButton = page.locator('#todayList [data-staff-id="11"] .hr-clock-btn');
    const darkOpenBeforeHover = (await buttonStyle(page, 11)).backgroundColor;
    await openButton.hover();
    await page.waitForTimeout(180);
    const darkOpenAfterHover = (await buttonStyle(page, 11)).backgroundColor;
    assert.notEqual(darkOpenAfterHover, darkOpenBeforeHover, 'dark open hover has a visible state');
}

async function assertMobileThemeAndReducedMotion(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(async () => {
        document.documentElement.dataset.theme = 'dark';
        document.body.classList.add('dark-mode');
        window.__hrTodayBrowserSmoke.setMode('open');
        await window.__hrTodayBrowserSmoke.refresh();
    });
    await page.locator('[data-today-metric="shift"]').click();
    const darkPanelBackground = await page.locator('#todayMetricPeoplePanel').evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(darkPanelBackground, 'rgba(0, 0, 0, 0)', 'dark theme keeps an explicit panel surface');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'mobile Today view has no horizontal overflow');
    await page.locator('[data-today-metric-staff-id="11"]').click();
    assert.equal(await page.locator('#todayList [data-staff-id="11"]').getAttribute('data-scroll-behavior'), 'auto', 'reduced motion disables smooth row scroll');
}

async function assertRecoveryReadOnly(page) {
    await installHarness(page, { recovery: true, todayOnly: true });
    await assertMetricLists(page);
    await assertCurrentFilters(page);
    assert.equal(await page.locator('#todayList .hr-staff-row').count(), 7, 'projected Today roster loads');
    assert.equal(await page.locator('#todayList .hr-clock-btn:disabled').count(), 7, 'all attendance states are read-only');
    assert.equal(await page.locator('#todayList [onclick*="handleClock"], #todayList [oncontextmenu]').count(), 0, 'no write or context handlers');
    assert.equal(await page.locator('.hr-today-row-actions a, .hr-today-row-actions button').count(), 0, 'Today-only role has no unavailable links');
    assert.equal(await page.locator('#btnHrPrintDocuments').count(), 0, 'retired HR print action is absent');
    assert.match(await page.locator('#todayList [data-staff-id="11"]').textContent(), /На роботі/);
    assert.match(await page.locator('#todayList [data-staff-id="13"]').textContent(), /Прихід не зафіксовано/);
    assert.doesNotMatch(await page.locator('#todayList').textContent(), /Відмітити прихід|Не з'явився — відмітити/);
    await page.evaluate(async () => {
        await handleClock(11, 'out', 'Open Alpha');
        showContext({ preventDefault() {} }, 11);
        openCorrectionModal(11);
        await saveCorrection();
        await openTodayStaffSchedule(11);
        document.querySelector('.hr-context-item').click();
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#contextMenu').evaluate(element => element.classList.contains('visible')), false);
    const requests = await page.evaluate(() => window.__hrTodayBrowserSmoke.requests());
    assert.ok(requests.length >= 2);
    assert.ok(requests.every(request => request.path === '/today' && request.method === 'GET'), 'recovery only loads its allowed Today read');

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await setThemeAndMode(page, 'dark', 'open');
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'recovery-readonly-desktop.png'), fullPage: true });
    await assertMobileThemeAndReducedMotion(page);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'recovery-readonly-mobile.png'), fullPage: true });

    await page.locator('[data-today-metric="shift"]').click();
    await page.evaluate(async () => {
        window.__hrTodayBrowserSmoke.setDenied(true);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayList .hr-staff-row').count(), 0, 'denied refresh clears stale roster');
    assert.equal(await page.locator('[data-today-metric-staff-id]').count(), 0, 'denied refresh clears stale drill-down');
    assert.equal(await page.locator('#todayMetricPeoplePanel').isHidden(), true);
    assert.equal(await page.locator('#todayList [role="alert"]').isVisible(), true);
    for (const id of ['todayOnShiftMetric', 'todayLateMetric', 'todayAbsentMetric', 'todayLeaveMetric']) {
        assert.equal(await page.locator(`#${id}`).textContent(), '0', 'denied refresh clears metric');
    }
    await page.evaluate(async () => {
        window.__hrTodayBrowserSmoke.setDenied(false);
        await window.__hrTodayBrowserSmoke.refresh();
    });
    assert.equal(await page.locator('#todayList .hr-staff-row').count(), 7, 'successful retry restores current data');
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
            const profile = page.locator('[data-staff-id="11"] .hr-today-row-action--profile');
            await profile.click();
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
    assert.equal(await page.locator('.hr-today-row-actions a, .hr-today-row-actions button').count(), 0, 'live permission refresh removes unavailable links');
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
        window.showNotification = (message, type) => notices.push({ message, type });
        window.hrFetch = async (requestPath, options) => {
            if (requestPath === '/today') {
                if (failRefresh) return { success: false, status: 503 };
                return { success: true, date: hrTodayKyivDate(), scheduleAvailable,
                    data: structuredClone(rows.map(row => scheduleAvailable ? row : { ...row, shift: null })) };
            }
            writes.push(requestPath);
            const body = JSON.parse(options.body);
            writeBodies.push(body);
            await new Promise(resolve => setTimeout(resolve, 100));
            if (failMutation) return { success: false, error: 'Синтетична помилка' };
            const row = rows.find(item => item.staff_id === body.staff_id);
            if (requestPath === '/clock-in') {
                row.record = { id: row.staff_id, status: row.shift ? 'present' : 'manual_review',
                    clock_in: body.time ? '2026-07-16T06:12:00.000Z' : new Date().toISOString(),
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
            setFailRefresh(value) { failRefresh = value; }
        };
        await loadToday();
    });

    const list = page.locator('#todayList');
    const scheduled = list.locator('[data-staff-id="52"]');
    const unscheduled = list.locator('[data-staff-id="51"]');
    const primary = row => row.locator('.hr-clock-btn');
    const refresh = () => page.evaluate(() => loadToday());
    const writes = () => page.evaluate(() => attendanceFixture.writes);
    assert.deepEqual(await list.locator('h3').allTextContents(), ['Сьогодні за графіком', 'Сьогодні поза графіком']);
    assert.deepEqual(await list.locator('.hr-staff-row').evaluateAll(rows => rows.map(row => row.dataset.staffId)), ['52', '51']);
    assert.equal(await list.locator('.hr-today-schedule-group').last().evaluate(node => getComputedStyle(node).borderTopWidth), '1px');

    const chooseArrival = scheduled.getByRole('button', { name: /Обрати час приходу/ });
    const timeDialog = page.getByRole('dialog', { name: 'Почати зміну' });
    await chooseArrival.click();
    await timeDialog.waitFor();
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
    await page.evaluate(() => attendanceFixture.setFailMutation(true));
    await timeDialog.getByRole('button', { name: 'Зберегти' }).click();
    await timeDialog.getByText('Синтетична помилка').waitFor();
    assert.equal(await timeInput.inputValue(), '09:12');
    await page.evaluate(() => attendanceFixture.setFailMutation(false));
    await timeDialog.getByRole('button', { name: 'Зберегти' }).dblclick();
    await timeDialog.waitFor({ state: 'hidden' });
    await scheduled.getByRole('button', { name: 'Завершити зміну' }).waitFor();
    assert.match(await scheduled.textContent(), /Факт 09:12/);
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies[1].time), '09:12');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => attendanceFixture.setFailRefresh(true));
    await primary(unscheduled).dblclick();
    await unscheduled.getByRole('button', { name: 'Завершити зміну' }).waitFor();
    assert.deepEqual(await writes(), ['/clock-in', '/clock-in', '/clock-in']);
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies[2].time), undefined);
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '2');
    await page.evaluate(() => attendanceFixture.setFailRefresh(false));
    await refresh();
    assert.match(await primary(unscheduled).textContent(), /Завершити зміну/);

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'attendance-groups-desktop.png') });
    await page.setViewportSize({ width: 360, height: 800 });
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'attendance-groups-mobile.png') });
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    const cancel = unscheduled.getByRole('button', { name: 'Скасувати прихід' });
    await cancel.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /Скасувати прихід/ });
    await dialog.waitFor();
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'cancel-arrival-mobile.png') });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(await writes(), ['/clock-in', '/clock-in', '/clock-in']);
    assert.equal(await cancel.evaluate(button => document.activeElement === button), true);
    await cancel.click();
    await dialog.getByRole('button', { name: 'Скасувати прихід' }).click();
    await unscheduled.getByRole('button', { name: 'Почати зміну' }).waitFor();
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
    await refresh();
    assert.match(await primary(unscheduled).textContent(), /Почати зміну/);
    assert.equal(await primary(unscheduled).evaluate(button => document.activeElement === button), true);
    await page.evaluate(() => attendanceFixture.setFailMutation(true));
    await primary(unscheduled).click();
    await page.waitForFunction(() => attendanceFixture.notices.some(notice => notice.type === 'error'));
    assert.match(await primary(unscheduled).textContent(), /Почати зміну/);
    await page.evaluate(() => attendanceFixture.setFailMutation(false));
    await primary(unscheduled).click();
    await unscheduled.getByRole('button', { name: 'Завершити зміну' }).waitFor();
    await primary(unscheduled).click();
    await page.getByRole('dialog', { name: /Завершити зміну/ }).getByRole('button', { name: 'Завершити' }).click();
    await unscheduled.getByRole('button', { name: /Зміну завершено/ }).waitFor();
    assert.equal(await primary(unscheduled).isDisabled(), true);
    await scheduled.getByRole('button', { name: /Обрати час виходу/ }).click();
    const exitDialog = page.getByRole('dialog', { name: 'Завершити зміну' });
    await exitDialog.getByLabel(/Фактичний час/).fill('14:15');
    await exitDialog.getByRole('button', { name: 'Зберегти' }).click();
    await exitDialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => {
        const { time, settlement_mode, clock_in } = attendanceFixture.writeBodies.at(-1);
        return [time, settlement_mode, clock_in];
    }), ['14:15', 'scheduled_shift', '2026-07-16T06:12:00.000Z']);
    assert.equal(await scheduled.locator('.hr-today-pick-time').count(), 0);

    await page.setViewportSize({ width: 320, height: 740 });
    const cancelDeparture = scheduled.getByRole('button', { name: 'Скасувати завершення' });
    const undoDialog = page.getByRole('dialog', { name: 'Скасувати завершення зміни?' });
    const keep = undoDialog.getByRole('button', { name: 'Залишити завершеною' });
    const countBeforeUndo = (await writes()).length;
    const undoTarget = await cancelDeparture.boundingBox();
    assert.ok(undoTarget.width >= 44 && undoTarget.height >= 44);
    assert.equal(await list.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await cancelDeparture.click();
    assert.match(await undoDialog.getAttribute('aria-describedby'), /\bhrTodayCancelDepartureStaff\b/);
    assert.equal(await keep.evaluate(button => document.activeElement === button), true);
    const undoPanel = await undoDialog.boundingBox();
    assert.ok(undoPanel.x === 0 && undoPanel.width === 320 && Math.abs(undoPanel.y + undoPanel.height - 740) <= 1);
    assert.equal(await undoDialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    for (const button of await undoDialog.getByRole('button').all()) {
        const bounds = await button.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.height >= 44);
        assert.equal(await button.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    }
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'cancel-departure-mobile.png') });
    await page.keyboard.press('Escape');
    await undoDialog.waitFor({ state: 'hidden' });
    await cancelDeparture.and(page.locator(':focus')).waitFor({ timeout: 3000 });
    await cancelDeparture.click();
    await keep.click();
    await undoDialog.waitFor({ state: 'hidden' });
    assert.equal((await writes()).length, countBeforeUndo);
    await cancelDeparture.click();
    await undoDialog.getByRole('button', { name: 'Відкрити зміну' }).click();
    await scheduled.getByRole('button', { name: 'Завершити зміну' }).waitFor();
    await primary(scheduled).and(page.locator(':focus')).waitFor({ timeout: 3000 });
    assert.deepEqual((await writes()).slice(countBeforeUndo), ['/clock-out']);
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies.at(-1).action), 'cancel');
    assert.match(await scheduled.textContent(), /Факт 09:12/);
    assert.equal(await page.locator('#todayOnShiftMetric').textContent(), '1');
    await list.screenshot({ path: path.join(OUTPUT_DIR, 'reopened-departure-mobile.png') });
    await primary(scheduled).click();
    await page.getByRole('dialog', { name: /Завершити зміну/ }).getByRole('button', { name: 'Завершити' }).click();
    await cancelDeparture.waitFor();
    assert.equal(await page.evaluate(() => attendanceFixture.writeBodies.at(-1).record_version), 'reopened');

    const search = page.locator('#todaySearch');
    for (const [query, groups] of [['Тестова за графіком', ['Сьогодні за графіком']],
        ['Тестова поза графіком', ['Сьогодні поза графіком']], ['відсутній результат', []]]) {
        await search.fill(query);
        assert.deepEqual(await list.locator('h3').allTextContents(), groups);
    }
    await search.fill('');
    await page.evaluate(() => attendanceFixture.setScheduleAvailable(false));
    await refresh();
    assert.equal(await list.locator('h3').count(), 0);
    assert.equal(await list.locator('.hr-staff-row').count(), 2);
    assert.equal(await page.getByText('Не вдалося завантажити графік.', { exact: false }).isVisible(), true);
    assert.equal(await page.locator('#todayAbsentMetric').textContent(), '—');
    const persistedRows = await page.evaluate(() => attendanceFixture.persistedRows());
    await page.reload();
    await installHarness(page, { persistedRows: [] });
    assert.equal(await list.locator('h3').count(), 0);
    assert.equal(await list.getByText('Немає активних працівників').isVisible(), true);
    await page.reload();
    await installHarness(page, { persistedRows });
    assert.match(await primary(scheduled).textContent(), /Зміну завершено/);
    assert.match(await primary(unscheduled).textContent(), /Зміну завершено/);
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
        await assertTimeCorrection(page);
        const completedShift = await page.locator('#todayList [data-staff-id="12"]').innerText();
        assert.match(completedShift, /План 09:00–18:00 · Факт 09:12–18:00 · відпрацьовано 8 год 18 хв/);
        assert.match(completedShift, /Перерва 30 хв/);
        assert.doesNotMatch(completedShift, /Перерва \d{2}:\d{2}/);
        assert.match(completedShift, /Зараховано 8 год 30 хв/);
        assert.equal(await page.locator('#todayList [data-staff-id="12"] .hr-staff-tag--warn').innerText(), 'Запізнення 12 хв');
        const reviewFilter = page.getByRole('checkbox', { name: 'Показати записи для звірки' });
        await reviewFilter.focus();
        await reviewFilter.press('Space');
        assert.equal(await reviewFilter.isChecked(), true);
        assert.match(await page.locator('#todayList [data-staff-id="11"]').innerText(), /Зміна відкрита/);
        assert.match(await page.locator('#todayList [data-staff-id="17"]').innerText(), /Автоматичне завершення/);
        const estimated = await page.locator('#todayList [data-staff-id="16"]').innerText();
        assert.match(estimated, /Потрібно уточнити тривалість/);
        assert.doesNotMatch(estimated, /відпрацьовано/);
        assert.equal(await page.locator('#todayList [data-staff-id="13"]').count(), 0);
        await reviewFilter.press('Space');
        assert.equal(await page.locator('#todayList [data-staff-id="13"]').count(), 1);
        await assertMetricLists(page);
        await assertKeyboardAndFocus(page);
        await assertCurrentFilters(page);
        await assertRealtimeDateSubscriptions(page);
        await assertPollingAndRealtime(page);
        await assertButtonThemeStates(page);
        await assertMobileThemeAndReducedMotion(page);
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
        page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(15000);
        await page.clock.setFixedTime(new Date('2026-07-17T09:00:00.000Z'));
        await installHarness(page);
        await page.addScriptTag({ content: UI_CODE });
        await page.evaluate(() => {
            const canAccess = window.canAccess;
            window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
            window.showNotification = () => {};
        });
        await page.getByLabel('Показати записи для звірки').check();
        await page.getByLabel('Дата звірки').fill('2026-07-15');
        const row = page.locator('#todayList [data-staff-id="17"]');
        await row.getByRole('button', { name: 'Звірити зміну' }).click();
        assert.equal(await row.locator('.hr-clock-btn').count(), 0);
        const review = page.getByRole('dialog', { name: /Звірити зміну/ });
        await review.getByLabel('Початок зміни').and(page.locator(':focus')).waitFor();
        await review.getByLabel('Завершення зміни').fill('18:42');
        const reason = review.getByLabel('Причина зміни');
        await reason.fill('Підтверджено адміністратором');
        assert.equal(await reason.inputValue(), 'Підтверджено адміністратором');
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'historical-review-mobile.png'), fullPage: true });
        await review.getByRole('button', { name: 'Зберегти' }).click();
        assert.deepEqual(await page.evaluate(() => window.__hrTodayBrowserSmoke.requests().find(call => call.method === 'PUT')?.body),
            { notes: 'Підтверджено адміністратором', record_version: 'review-v1', clock_out_time: '18:42' });
        await review.waitFor({ state: 'hidden' });
        await row.waitFor({ state: 'hidden' });
        await page.close();
        page = await browser.newPage({ viewport: { width: 320, height: 740 } });
        page.setDefaultTimeout(15000);
        await page.clock.setFixedTime(new Date('2026-07-15T23:00:00.000Z'));
        await installHarness(page);
        await page.evaluate(() => {
            const canAccess = window.canAccess;
            window.canAccess = action => action === 'hr.schedule.manage' || canAccess(action);
            window.showNotification = () => {};
        });
        await page.getByLabel('Показати записи для звірки').check();
        await page.getByLabel('Дата звірки').fill('2026-07-15');
        const previousRow = page.locator('#todayList [data-staff-id="17"]');
        await previousRow.getByRole('button', { name: /Обрати час виходу/ }).waitFor();
        assert.ok(await previousRow.evaluate(card => {
            const info = card.querySelector('.hr-staff-info').getBoundingClientRect();
            const actions = card.querySelector('.hr-today-clock-actions').getBoundingClientRect();
            const bounds = card.getBoundingClientRect();
            return info.width >= bounds.width * 0.75 && actions.top >= info.bottom && actions.right <= bounds.right;
        }), 'auto-review card keeps full-width details and actions below them at 320px');
        await previousRow.getByRole('button', { name: /Обрати час виходу/ }).click();
        const departure = page.getByRole('dialog', { name: 'Завершити зміну' });
        await departure.locator('input[type="time"]').fill('01:30');
        assert.match(await departure.innerText(), /зміна за 2026-07-15 · відмітка за 2026-07-16/);
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'night-departure-mobile.png'), fullPage: true });
        await departure.locator('button[type="submit"]').click();
        await departure.waitFor({ state: 'hidden' });
        assert.deepEqual(await page.evaluate(() => window.__hrTodayBrowserSmoke.requests().find(call => call.path === '/clock-out')?.body),
            { staff_id: 17, date: '2026-07-16', time: '01:30', settlement_mode: 'scheduled_shift',
                clock_in: '2026-07-15T19:00:00.000Z', record_version: 'review-v1', record_id: 17 });
        console.log('HR Today metrics browser smoke passed');
    } catch (err) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(OUTPUT_DIR, 'failure.png'), fullPage: true }).catch(() => {});
        throw err;
    } finally {
        await browser.close().catch(() => {});
    }
}

run().catch(err => fail(err?.stack || err?.message || String(err)));
