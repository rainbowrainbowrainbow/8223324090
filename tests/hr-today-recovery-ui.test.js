'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');

const root = path.resolve(__dirname, '..');
const code = file => fs.readFileSync(path.join(root, file), 'utf8');
const markupDom = new JSDOM(code('hr.html'));
const todayMarkup = markupDom.window.document.getElementById('tab-today').outerHTML;
markupDom.window.close();

const rows = [
    { staff_id: 9701, staff_name: 'QA Open', role_type: 'manager', department: 'admin', record: { status: 'present', clock_in: '2026-09-14T06:00:00.000Z', clock_out: null } },
    { staff_id: 9702, staff_name: 'QA Late Closed', role_type: 'barista', department: 'cafe', record: { status: 'late', clock_in: '2026-09-14T06:12:00.000Z', clock_out: '2026-09-14T15:00:00.000Z', late_minutes: 12, total_worked_minutes: 468 } },
    { staff_id: 9703, staff_name: 'QA Absent', role_type: 'animator', department: 'animators', record: null, shift: { planned_start: '09:00', planned_end: '18:00' } },
    { staff_id: 9704, staff_name: 'QA Sick', role_type: 'cook', department: 'cafe', record: { status: 'sick', clock_in: null, clock_out: null } }
];

// Fixed wall clock (15:00 Kyiv on the fixture day): QA Absent's 09:00 start has passed, so state is time-independent.
const FIXTURE_DATE = '2026-09-14';
const FIXTURE_NOW = Date.parse('2026-09-14T12:00:00.000Z');

function freezeClock(win) {
    const NativeDate = win.Date;
    class FixedDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [FIXTURE_NOW])); }
        static now() { return FIXTURE_NOW; }
    }
    win.Date = FixedDate;
}

function payload(recovery = true) {
    const source = { success: true, date: FIXTURE_DATE, data: structuredClone(rows), summary: { total_staff: 4, present: 1, late: 1, absent: 1, sick: 1, on_vacation: 0 } };
    return recovery ? { ...projectParkStaffSchedulePayload('hr', '/today', source), todayAccess: { readOnly: true, businessContext: 'event_genix' } } : source;
}

function response(status, body) {
    return { status, ok: status >= 200 && status < 300, headers: { get() { return null; } },
        async json() { return body; }, clone() { return response(status, body); } };
}

function harness(options = {}) {
    const contextKey = options.context || 'event_genix';
    const dom = new JSDOM(`<body>${todayMarkup}</body>`, {
        url: `https://fixture.local/hr?businessContext=${contextKey}#today`, runScripts: 'outside-only'
    });
    const win = dom.window;
    win.document.addEventListener = ((native) => (type, listener, config) => {
        if (type !== 'DOMContentLoaded') native(type, listener, config);
    })(win.document.addEventListener.bind(win.document));
    win.console = { warn() {}, log() {}, error() {} };
    freezeClock(win);
    const user = { id: 9701, role: 'director', activeBusinessContext: contextKey,
        accessContext: { status: 'ready' },
        businessContextPolicy: { allowed: ['event_genix', 'park_restaurant'], defaultContext: 'event_genix' } };
    win.AppState = { currentUser: user };
    win.CONFIG = { STORAGE: { CURRENT_USER: 'pzp_current_user', SESSION: 'pzp_session' } };
    win.localStorage.setItem('pzp_current_user', JSON.stringify(user));
    win.localStorage.setItem('pzp_token', 'test-access-token');
    win.localStorage.setItem('pzp_access_token', 'test-access-token');
    win.canAccess = action => action === 'hr.today.view' || (!options.todayOnly && ['hr.staff.view', 'hr.staff.manage', 'hr.schedule.view'].includes(action));
    const calls = [];
    win.fetch = async (url, request) => {
        calls.push({ url, ...request });
        return response(options.status || 200, options.payload || payload(options.recovery !== false));
    };
    win._loadStaffLinks = async () => { calls.push({ url: 'staff-link-helper', method: 'GET' }); return []; };
    win.showNotification = () => {};
    win.__openedStaffEdit = [];
    win.eval(code('js/api.js'));
    win.captureApiAuthSessionSnapshot(user);
    win.getCrmBusinessOperatingProfile = () => ({ activeBusinessId: contextKey,
        membershipMode: options.recovery === false ? 'compatibility' : 'membership', accessContext: { status: 'ready' } });
    win.eval(code('js/hr-attendance-state.js'));
    win.eval(`${require('./helpers/hr-page-source').hrPageRuntimeSource()}\ncanManage = true; window.__todayRecoveryTestState = () => ({ canManage, todayData });`);
    win.openStaffEdit = id => { win.__openedStaffEdit.push(id); };
    return { dom, win, calls };
}

function menuLabels(win, staffId) {
    const item = win.__todayRecoveryTestState().todayData.data.find(row => Number(row.staff_id) === staffId);
    return Array.from(win.todayRowMenuItems(item), entry => entry.label);
}

function runMenuEntry(win, staffId, label) {
    const item = win.__todayRecoveryTestState().todayData.data.find(row => Number(row.staff_id) === staffId);
    const entry = win.todayRowMenuItems(item).find(candidate => candidate.label === label);
    assert.ok(entry, `menu entry ${label}`);
    entry.run(null);
}

const PROFILE_LABELS = ['HR-картка', 'Робочий профіль'];
const rowsWithLabel = (win, label) => [9701, 9702, 9703, 9704].filter(id => menuLabels(win, id).includes(label)).length;
const rowsWithProfile = win => [9701, 9702, 9703, 9704].filter(id => menuLabels(win, id).some(label => PROFILE_LABELS.includes(label))).length;

test('background team state preserves the active Today navigation', () => {
    const { dom, win } = harness();
    try {
        win.document.body.insertAdjacentHTML('afterbegin', `
            <nav id="hrNav" class="hr-nav--pulse">
                <button class="hr-tab hr-pulse-card active" data-tab="today" aria-current="page">Today</button>
            </nav>
        `);
        const nav = win.document.getElementById('hrNav');
        win.syncHrNavActive('team', 'workers');
        assert.ok(nav.querySelector('[data-tab="today"].active[aria-current="page"]'));

        nav.classList.add('hr-nav--people');
        nav.innerHTML = '<button class="hr-tab hr-pulse-card" data-tab="team" data-bucket="workers">Workers</button>';
        win.syncHrNavActive('team', 'workers');
        assert.ok(nav.querySelector('[data-bucket="workers"].active[aria-pressed="true"]'));
    } finally { dom.window.close(); }
});

test('Today waits for the in-flight business profile and reads the settled context once', async () => {
    const { dom, win, calls } = harness();
    try {
        let finish;
        const pending = new Promise(resolve => { finish = resolve; });
        win.Sidebar = { pendingBusinessProfile: () => pending };
        const load = win.loadToday();
        assert.equal(calls.length, 0);
        finish();
        await load;
        assert.deepEqual(calls.map(call => call.url), ['/api/hr/today']);
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 4);
    } finally { dom.window.close(); }
});

test('Today rechecks access before reading when the business profile settles', async () => {
    const { dom, win, calls } = harness();
    try {
        let finish;
        const pending = new Promise(resolve => { finish = resolve; });
        win.Sidebar = { pendingBusinessProfile: () => pending };
        const load = win.loadToday();
        win.canAccess = () => false;
        finish();
        await load;
        assert.equal(calls.length, 0);
    } finally { dom.window.close(); }
});

test('Today recovery sends only its business-scoped read and keeps counters, filters and global capabilities intact', async () => {
    const { dom, win, calls } = harness();
    try {
        await win.loadToday();
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, '/api/hr/today');
        assert.equal(calls[0].headers['X-Business-Context'], 'event_genix');
        assert.equal(calls[0].headers.Authorization, 'Bearer test-access-token');
        assert.equal(win.__todayRecoveryTestState().canManage, true, 'per-response mode does not change shared capabilities');
        for (const id of ['todayOnShiftMetric', 'todayLateMetric', 'todayAbsentMetric', 'todayLeaveMetric']) {
            assert.equal(win.document.getElementById(id).textContent, '1', id);
        }
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 4);
        assert.equal(win.document.querySelectorAll('#todayList .hr-clock-btn:not(:disabled)').length, 0);
        assert.equal(win.document.querySelectorAll('#todayList [onclick*="handleClock"], #todayList [oncontextmenu]').length, 0);
        assert.equal(rowsWithLabel(win, 'HR-картка'), 4);
        assert.equal(win.document.querySelectorAll('#todayList .hr-today-more').length, 4);
        runMenuEntry(win, 9701, 'HR-картка');
        assert.deepEqual(win.__openedStaffEdit, [9701]);
        assert.equal(rowsWithLabel(win, 'Графік'), 4);
        assert.deepEqual(menuLabels(win, 9701), ['HR-картка', 'Графік'], 'read-only menu has no attendance actions');
        assert.equal(win.document.getElementById('btnHrPrintDocuments'), null);
        assert.doesNotMatch(win.document.getElementById('todayList').textContent, /Відмітити прихід|Не з'явився — відмітити/);
        const search = win.document.getElementById('todaySearch');
        search.value = 'QA Absent';
        search.dispatchEvent(new win.Event('input'));
        assert.equal(win.document.getElementById('todayAbsentMetric').textContent, '1');
        assert.equal(win.document.getElementById('todayOnShiftMetric').textContent, '0');
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 1);
    } finally { dom.window.close(); }
});

test('writable Park Today exposes manual attendance controls when the server permits them', async () => {
    const writable = payload(true);
    writable.todayAccess.readOnly = false;
    const { dom, win } = harness({ payload: writable });
    try {
        await win.loadToday();
        assert.ok(win.document.querySelectorAll('#todayList [onclick*="handleClock"]').length > 0);
        assert.ok(win.document.querySelectorAll('#todayList [oncontextmenu]').length > 0);
        assert.equal(win.document.getElementById('todayStaffLinksStatus')?.textContent || '', '');
        runMenuEntry(win, 9701, 'HR-картка');
        assert.deepEqual(win.__openedStaffEdit, [9701]);
    } finally { dom.window.close(); }
});

test('writable Park Today-only access exposes attendance without unavailable staff or schedule links', async () => {
    const writable = payload(true);
    writable.todayAccess.readOnly = false;
    const { dom, win, calls } = harness({ payload: writable, todayOnly: true });
    try {
        await win.loadToday();
        assert.deepEqual(calls.map(call => call.url), ['/api/hr/today']);
        assert.equal(rowsWithProfile(win), 0);
        assert.equal(rowsWithLabel(win, 'Графік'), 0);
        assert.equal(win.document.getElementById('todayStaffLinksStatus')?.textContent || '', '');
        await win.openTodayStaffSchedule(9701);
        assert.equal(calls.length, 1);
    } finally { dom.window.close(); }
});

test('recovery profile action stays on the HR card for a linked account and hides on revoked capability or business scope', async () => {
    const { dom, win, calls } = harness();
    try {
        await win.loadToday();
        win._staffLinkCache = [{ id: 9701, user_id: 2026 }];
        win.openStaffProfile = () => { throw new Error('account profile must not open'); };
        win.renderToday(win.__todayRecoveryTestState().todayData);
        assert.ok(menuLabels(win, 9701).includes('HR-картка'));
        assert.ok(!menuLabels(win, 9701).includes('Робочий профіль'));
        runMenuEntry(win, 9701, 'HR-картка');
        assert.deepEqual(win.__openedStaffEdit, [9701]);
        assert.equal(calls.some(call => call.url === 'staff-link-helper'), false);

        win.canAccess = action => action === 'hr.today.view' || action === 'hr.schedule.view';
        win.renderToday(win.__todayRecoveryTestState().todayData);
        assert.equal(rowsWithProfile(win), 0);
        assert.equal(rowsWithLabel(win, 'Графік'), 4);

        win.canAccess = () => true;
        win.AppState.currentUser.activeBusinessContext = 'park_restaurant';
        win.renderToday(win.__todayRecoveryTestState().todayData);
        assert.equal(rowsWithProfile(win), 0);

        win.AppState.currentUser.activeBusinessContext = 'event_genix';
        win.history.replaceState(null, '', '/hr?businessContext=event_genix&businessScope=all#today');
        win.renderToday(win.__todayRecoveryTestState().todayData);
        assert.equal(rowsWithProfile(win), 0);
    } finally { dom.window.close(); }
});

test('Today-only permissions need no profession, roster or account dependencies and expose no unavailable links', async () => {
    const { dom, win, calls } = harness({ todayOnly: true });
    try {
        await win.loadToday();
        assert.deepEqual(calls.map(call => call.url), ['/api/hr/today']);
        assert.equal(win.document.querySelectorAll('#todayList .hr-today-more').length, 0);
        await win.openTodayStaffSchedule(9701);
        assert.equal(calls.length, 1);
    } finally { dom.window.close(); }
});

test('recovery prevents direct clock, correction, and context-status entry points from submitting requests', async () => {
    const { dom, win, calls } = harness();
    try {
        await win.loadToday();
        win.initContextMenu();
        await win.handleClock(9701, 'out', 'QA Open');
        await win.handleClock(9703, 'in', 'QA Absent');
        win.openTodayRowMenuAt({ preventDefault() {}, clientX: 10, clientY: 10 }, 9701);
        assert.equal(win.document.getElementById('todayRowMenu').hidden, true, 'right-click menu stays closed in recovery');
        win.openTodayAbsenceDialog(9703);
        win.openTodayClockTime(9703, 'in');
        win.openCorrectionModal(9701);
        await win.saveCorrection();
        win.openTodayRowMenu(9701, win.document.querySelector('[data-staff-id="9701"] .hr-today-more'));
        const menuItems = [...win.document.querySelectorAll('#todayRowMenu [role="menuitem"]')].map(item => item.textContent.trim());
        assert.deepEqual(menuItems, ['HR-картка', 'Графік']);
        assert.equal(calls.length, 1);
    } finally { dom.window.close(); }
});

test('compatibility responses preserve original clock actions and the optional account helper', async () => {
    const { dom, win, calls } = harness({ recovery: false });
    try {
        await win.loadToday();
        assert.deepEqual(calls.map(call => call.url), ['/api/hr/today', 'staff-link-helper']);
        assert.ok(win.document.querySelector('#todayList [onclick*="handleClock"]'));
        assert.ok(win.document.querySelector('#todayList [oncontextmenu]'));
        assert.equal(win.__todayRecoveryTestState().canManage, true);
    } finally { dom.window.close(); }
});

test('a denied non-Park Today read preserves the selected context and does not retry Park or load account data', async () => {
    const { dom, win, calls } = harness({ context: 'park_restaurant', status: 403,
        payload: { success: false, error: 'HR unavailable in this business', code: 'staff_not_migrated' } });
    try {
        await win.loadToday();
        assert.equal(calls.length, 1);
        assert.equal(calls[0].headers['X-Business-Context'], 'park_restaurant');
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 0);
    } finally { dom.window.close(); }
});

test('a denied refresh clears the previous Today roster, drill-down and counters without retrying another business', async () => {
    const { dom, win, calls } = harness();
    try {
        await win.loadToday();
        win.document.querySelector('[data-today-metric="shift"]').click();
        assert.equal(win.document.querySelector('[data-today-metric="shift"]').getAttribute('aria-pressed'), 'true');
        win.fetch = async (url, request) => {
            calls.push({ url, ...request });
            return response(403, { success: false, code: 'staff_not_migrated' });
        };
        await win.loadToday();
        assert.equal(calls.length, 2);
        assert.ok(calls.every(call => call.headers['X-Business-Context'] === 'event_genix'));
        assert.equal(win.__todayRecoveryTestState().todayData, null);
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 0);
        assert.equal(win.document.querySelector('[data-today-metric="shift"]').getAttribute('aria-pressed'), 'false');
        assert.match(win.document.querySelector('#todayList [role="alert"]').textContent, /Не вдалося завантажити/);
        for (const id of ['todayOnShiftMetric', 'todayLateMetric', 'todayAbsentMetric', 'todayLeaveMetric']) {
            assert.equal(win.document.getElementById(id).textContent, '0', id);
        }
        win.document.querySelector('[data-today-metric="shift"]').click();
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 0);
    } finally { dom.window.close(); }
});

function kyivToday() {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date()).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
}

test('Today escapes a stored staff position instead of injecting it into the row markup', async () => {
    const hostile = structuredClone(rows);
    hostile[0].role_type = null; // the old free text shows only when the card has no profession
    hostile[0].position = '<img src="x" onerror="window.__todayXss = 1">';
    hostile[0].staff_name = 'QA <b>Bold</b>';
    const { dom, win } = harness({ recovery: false, payload: { success: true, date: FIXTURE_DATE, data: hostile } });
    try {
        await win.loadToday();
        const row = win.document.querySelector('[data-staff-id="9701"]');
        assert.equal(row.querySelector('img'), null, 'position must not become an element');
        assert.equal(row.querySelector('.hr-staff-name-text b'), null, 'name must not become an element');
        assert.match(row.querySelector('.hr-today-card-plan').textContent, /<img src="x" onerror=/);
        assert.equal(win.__todayXss, undefined);
        win.document.querySelector('[data-today-metric="shift"]').click();
        assert.equal(win.document.querySelector('#todayList img'), null);
    } finally { dom.window.close(); }
});

test('Today counts a scheduled person as expected until planned start plus grace, then absent', async () => {
    // Frozen clock: 15:00 Kyiv on FIXTURE_DATE. One rule (№81): absent only after planned start + 5 minutes.
    const extra = [
        { staff_id: 9705, staff_name: 'QA Evening', role_type: 'animator', department: 'animators', record: null,
            shift: { planned_start: '23:59', planned_end: '23:59' } },
        { staff_id: 9706, staff_name: 'QA In Grace', role_type: 'animator', department: 'animators', record: null,
            shift: { planned_start: '14:56', planned_end: '18:00' } },
        { staff_id: 9707, staff_name: 'QA Past Grace', role_type: 'animator', department: 'animators', record: null,
            shift: { planned_start: '14:54', planned_end: '18:00' } }
    ];
    const { dom, win } = harness({ recovery: false, payload: { success: true, date: FIXTURE_DATE,
        data: [...structuredClone(rows), ...extra],
        summary: { total_staff: 7, present: 1, late: 1, absent: 4, sick: 1, on_vacation: 0 } } });
    try {
        await win.loadToday();
        const state = id => win.document.querySelector(`[data-staff-id="${id}"]`).dataset.todayState;
        assert.equal(state(9705), 'expected');
        assert.equal(state(9706), 'expected', '14:56 is still inside the grace at 15:00');
        assert.equal(state(9707), 'absent', '14:54 is past the grace at 15:00');
        assert.equal(state(9703), 'absent');
        assert.equal(win.document.getElementById('todayAbsentMetric').textContent, '2', 'live rule overrides the stale server absent count');
        const waiting = win.document.getElementById('todayCol-waiting');
        assert.ok(waiting.querySelector('[data-staff-id="9705"]'), 'expected people wait in «Чекаємо»');
        assert.match(win.document.querySelector('[data-staff-id="9705"]').textContent, /23:59/);
    } finally { dom.window.close(); }
});

test('a failed background refresh keeps the list, says how old it is and retries on demand', async () => {
    const { dom, win, calls } = harness({ recovery: false });
    try {
        await win.loadToday();
        assert.match(win.document.getElementById('todayUpdatedAt').textContent, /^Оновлено о \d{2}:\d{2}$/);
        win.fetch = async (url, request) => {
            calls.push({ url, ...request });
            return response(503, { success: false, error: 'temporary' });
        };
        await win.loadToday({ background: true });
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 4, 'rows stay visible');
        const banner = win.document.getElementById('todayRefreshStatus');
        assert.equal(banner.hidden, false);
        assert.match(banner.textContent, /Не вдалося оновити список\. Показано дані на \d{2}:\d{2}\./);
        win.fetch = async (url, request) => {
            calls.push({ url, ...request });
            return response(200, payload(false));
        };
        banner.querySelector('[data-today-retry]').click();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(banner.hidden, true);
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 4);
    } finally { dom.window.close(); }
});

test('a failed first load shows a retry button instead of a dead end', async () => {
    const { dom, win, calls } = harness({ recovery: false, status: 503, payload: { success: false, error: 'temporary' } });
    try {
        await win.loadToday();
        const retry = win.document.querySelector('#todayList [data-today-state-action]');
        assert.equal(retry.textContent, 'Повторити');
        win.fetch = async (url, request) => {
            calls.push({ url, ...request });
            return response(200, payload(false));
        };
        retry.click();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(win.document.querySelectorAll('#todayList .hr-staff-row').length, 4);
    } finally { dom.window.close(); }
});

test('«Не прийде…» saves a status only after the dialog is confirmed; the «⋯» menu works from the keyboard', async () => {
    const { dom, win, calls } = harness({ recovery: false });
    try {
        win.canAccess = () => true;
        await win.loadToday();
        const more = () => win.document.querySelector('[data-staff-id="9701"] .hr-today-more');
        assert.ok(more(), 'visible row menu button for managers');
        assert.equal(more().getAttribute('aria-haspopup'), 'menu');
        // Inline handlers do not run in this harness: call what the «⋯» onclick calls.
        win.openTodayRowMenu(9701, more());
        const menu = win.document.getElementById('todayRowMenu');
        assert.equal(menu.hidden, false);
        assert.equal(more().getAttribute('aria-expanded'), 'true');
        const items = [...menu.querySelectorAll('[role="menuitem"]')];
        assert.equal(win.document.activeElement, items[0], 'focus moves into the menu');
        menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        assert.equal(win.document.activeElement, items[1]);
        menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.equal(menu.hidden, true);
        assert.equal(win.document.activeElement, more(), 'Escape returns focus to the button');

        const dialog = win.document.getElementById('hrTodayAbsenceDialog');
        if (typeof dialog.showModal !== 'function') {
            dialog.showModal = function () { this.open = true; };
            dialog.close = function () { this.open = false; this.onclose?.(); };
        }
        const absence = () => win.document.querySelector('[data-staff-id="9703"] .hr-today-absence-btn');
        assert.match(absence().textContent, /Не прийде/);
        win.openTodayAbsenceDialog(9703, absence());
        assert.equal(dialog.open, true);
        dialog.querySelector('[data-absence-cancel]').click();
        assert.equal(calls.some(call => String(call.url).includes('mark-absent')), false, 'cancel sends nothing');

        win.openTodayAbsenceDialog(9703, absence());
        dialog.querySelector('input[value="sick"]').checked = true;
        dialog.querySelector('form').dispatchEvent(new win.Event('submit', { cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 20));
        const post = calls.find(call => String(call.url).includes('/api/hr/mark-absent'));
        assert.ok(post);
        assert.deepEqual(JSON.parse(post.body), { staff_id: 9703, status: 'sick' });
    } finally { dom.window.close(); }
});

test('Today texts: «Усі» segment with labelled scheduled counts and no emoji', async () => {
    const { dom, win } = harness({ recovery: false });
    try {
        await win.loadToday();
        const segments = [...win.document.querySelectorAll('#todayDepartmentSegments [data-department]')];
        assert.equal(segments[0].querySelector('span').textContent, 'Усі');
        // №84: the counter is labelled — people scheduled in the department on this day.
        assert.match(segments[0].getAttribute('aria-label'), /^Усі: \d+ за графіком на цей день$/);
        assert.doesNotMatch(win.document.getElementById('todayList').textContent, /🏥|🌴|📴/);
    } finally { dom.window.close(); }
});
