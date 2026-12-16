'use strict';

// №17 S-2 / №18 S-3 (owner 2026-12-16): «Не прийде…» without a reason, on past days and with undo;
// deleting a break from «Виправити час».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { resolveBreakMutation } = require('../services/hrAttendanceBreaks');

const root = path.resolve(__dirname, '..');
const code = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const hrRoutes = code('routes/hr.js');

function routeBlock(method, route) {
    const start = hrRoutes.indexOf(`router.${method}('${route}'`);
    assert.ok(start >= 0, `${method.toUpperCase()} ${route} exists`);
    const next = hrRoutes.indexOf('\nrouter.', start + 10);
    return hrRoutes.slice(start, next < 0 ? undefined : next);
}

const record = {
    clock_in: '2026-09-14T06:00:00.000Z',
    clock_out: '2026-09-14T15:00:00.000Z',
    record_version: 'v1',
    break_intervals: [
        { startedAt: '2026-09-14T09:00:00.000Z', endedAt: '2026-09-14T09:20:00.000Z' },
        { startedAt: '2026-09-14T12:00:00.000Z', endedAt: '2026-09-14T12:30:00.000Z' }
    ]
};
const now = new Date('2026-09-14T16:00:00.000Z');

test('break delete removes exactly the break with that start, also on a closed shift', () => {
    const intervals = resolveBreakMutation({ record, action: 'delete', version: 'v1', now,
        startedAt: '2026-09-14T12:00:00Z', reason: 'Помилково натиснули' });
    assert.deepEqual(intervals, [record.break_intervals[0]]);
    assert.equal(record.break_intervals.length, 2, 'input is not mutated');
});

test('break delete needs a reason, the current version and an existing break', () => {
    const base = { record, action: 'delete', version: 'v1', now, startedAt: record.break_intervals[0].startedAt };
    assert.throws(() => resolveBreakMutation({ ...base, reason: '  ' }), { code: 'ATTENDANCE_BREAK_REASON_REQUIRED' });
    assert.throws(() => resolveBreakMutation({ ...base, reason: 'x'.repeat(501) }), { code: 'ATTENDANCE_BREAK_REASON_REQUIRED' });
    assert.throws(() => resolveBreakMutation({ ...base, version: 'old', reason: 'ok' }), { code: 'ATTENDANCE_BREAK_STALE' });
    assert.throws(() => resolveBreakMutation({ ...base, startedAt: '2026-09-14T10:00:00Z', reason: 'ok' }), { code: 'ATTENDANCE_BREAK_NOT_FOUND' });
    assert.throws(() => resolveBreakMutation({ ...base, startedAt: 'nonsense', reason: 'ok' }), { code: 'ATTENDANCE_BREAK_NOT_FOUND' });
    assert.throws(() => resolveBreakMutation({ ...base, action: 'erase', reason: 'ok' }), { code: 'ATTENDANCE_BREAK_INVALID_ACTION' });
});

test('correction route passes break_started_at to the break service', () => {
    const block = routeBlock('put', '/records/:id/correct');
    assert.match(block, /break_started_at,\n\s+notes\n\s+\} = req\.body;/);
    assert.match(block, /recordAttendanceBreak\(client, \{[\s\S]*startedAt: break_started_at,/);
});

test('mark-absent accepts no_show and a past date inside the open payroll month', () => {
    assert.match(hrRoutes, /const HR_MARK_ABSENT_STATUSES = Object\.freeze\(\['sick', 'vacation', 'day_off', 'no_show'\]\);/);
    const block = routeBlock('post', '/mark-absent');
    assert.match(block, /HR_MARK_ABSENT_STATUSES\.includes\(status\)/);
    assert.match(block, /resolveHrMarkAbsentDate\(req\.body\?\.date, today\)/);
    assert.match(block, /lockHrAbsenceMonth\(client, recordDate\)/);
    assert.match(block, /record_id: result\.record\?\.id \?\? null, record_date: recordDate, created/);
    assert.match(block, /undo_available: created/);
    const lock = hrRoutes.slice(hrRoutes.indexOf('async function lockHrAbsenceMonth'), hrRoutes.indexOf("router.post('/mark-absent'"));
    assert.match(lock, /assertPayrollPeriodOpen\(month, client\)/);
});

test('past-date window: today and the last 31 days only', () => {
    const fn = hrRoutes.slice(hrRoutes.indexOf('function resolveHrMarkAbsentDate'), hrRoutes.indexOf('async function lockHrAbsenceMonth'));
    const sandbox = { HR_MARK_ABSENT_PAST_DAYS: 31 };
    vm.runInNewContext(`${fn}\nthis.resolve = resolveHrMarkAbsentDate;`, sandbox);
    const resolve = sandbox.resolve;
    assert.equal(resolve(undefined, '2026-12-16').date, '2026-12-16');
    assert.equal(resolve('2026-11-15', '2026-12-16').date, '2026-11-15');
    assert.ok(resolve('2026-11-14', '2026-12-16').error, 'older than 31 days');
    assert.ok(resolve('2026-12-17', '2026-12-16').error, 'future');
    assert.ok(resolve('2026-02-30', '2026-12-16').error, 'invalid day');
    assert.ok(resolve('16.12.2026', '2026-12-16').error, 'wrong format');
});

test('undo deletes only an unchanged record that mark-absent created', () => {
    const block = routeBlock('post', '/records/:id/cancel-absence');
    for (const pattern of [
        /requireHrManage/,
        /lockHrAbsenceMonth\(client, recordDate\)/,
        /assertAttendanceStaffScope\(client, req, staffId, context\)/,
        /FOR UPDATE/,
        /action = 'mark_absent'[\s\S]*details->>'created' = 'true'/,
        /record\.status === marked\.rows\[0\]\.status/,
        /!record\.clock_in && !record\.clock_out/,
        /!snapshot\.leavePolicySnapshot/,
        /DELETE FROM hr_time_records WHERE id = \$1/,
        /auditLog\('mark_absent_cancelled'/
    ]) assert.match(block, pattern);
    assert.ok(block.indexOf("auditLog('mark_absent_cancelled'") < block.indexOf("query('COMMIT')"));
});

test('/today publishes the capabilities the dialogs read', () => {
    assert.match(routeBlock('get', '/today'),
        /capabilities: \{ markAbsentUnexcused: true, markAbsentCancel: true, markAbsentPastDays: HR_MARK_ABSENT_PAST_DAYS,\s+breakDelete: true \}/);
});

// ---------- browser side (jsdom) ----------
const markupDom = new JSDOM(code('hr.html'));
const markup = ['tab-today', 'correctionModal'].map(id => markupDom.window.document.getElementById(id).outerHTML).join('');
markupDom.window.close();
const FIXTURE_NOW = Date.parse('2026-09-14T12:00:00.000Z');
const rows = [
    { staff_id: 9703, staff_name: 'QA Absent', role_type: 'animator', department: 'animators', record: null,
        shift: { planned_start: '09:00', planned_end: '18:00' } },
    { staff_id: 9705, staff_name: 'QA Breaks', role_type: 'cook', department: 'cafe', can_clock: true,
        record: { id: 77, record_version: 'v1', status: 'present', clock_in: record.clock_in, clock_out: record.clock_out,
            total_worked_minutes: 540, break_intervals: structuredClone(record.break_intervals) },
        shift: { planned_start: '09:00', planned_end: '18:00' } }
];

function response(body) {
    return { status: 200, ok: true, headers: { get() { return null; } }, async json() { return body; }, clone() { return response(body); } };
}

function harness(route) {
    const dom = new JSDOM(`<body>${markup}</body>`, { url: 'https://fixture.local/hr?businessContext=event_genix#today', runScripts: 'outside-only' });
    const win = dom.window;
    win.document.addEventListener = (native => (type, listener, config) => {
        if (type !== 'DOMContentLoaded') native(type, listener, config);
    })(win.document.addEventListener.bind(win.document));
    win.console = { warn() {}, log() {}, error() {} };
    const NativeDate = win.Date;
    win.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [FIXTURE_NOW])); }
        static now() { return FIXTURE_NOW; }
    };
    const user = { id: 9701, role: 'director', activeBusinessContext: 'event_genix', accessContext: { status: 'ready' },
        businessContextPolicy: { allowed: ['event_genix'], defaultContext: 'event_genix' } };
    win.AppState = { currentUser: user };
    win.CONFIG = { STORAGE: { CURRENT_USER: 'pzp_current_user', SESSION: 'pzp_session' } };
    win.localStorage.setItem('pzp_current_user', JSON.stringify(user));
    win.localStorage.setItem('pzp_token', 'test-access-token');
    win.canAccess = () => true;
    const calls = [];
    const notices = [];
    win.fetch = async (url, request = {}) => {
        calls.push({ url: String(url), method: request.method || 'GET', body: request.body });
        return response(route(String(url), request) || { success: true, date: '2026-09-14', data: structuredClone(rows),
            summary: {}, capabilities: { markAbsentUnexcused: true, markAbsentCancel: true, markAbsentPastDays: 31, breakDelete: true } });
    };
    win.showNotification = (message, type, options) => { notices.push({ message, type, options }); return null; };
    win.eval(code('js/api.js'));
    win.captureApiAuthSessionSnapshot(user);
    win.getCrmBusinessOperatingProfile = () => ({ activeBusinessId: 'event_genix', membershipMode: 'compatibility', accessContext: { status: 'ready' } });
    win.eval(code('js/hr-attendance-state.js'));
    win.eval(`${require('./helpers/hr-page-source').hrPageRuntimeSource()}\ncanManage = true;`);
    const dialog = win.document.getElementById('hrTodayAbsenceDialog');
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; this.onclose?.(); };
    return { dom, win, calls, notices };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('«Не прийде…»: «Без поважної причини» is offered and the toast undo calls cancel-absence', async () => {
    const { dom, win, calls, notices } = harness(url => (url.includes('/mark-absent')
        ? { success: true, data: { id: 555, status: 'no_show', undo_available: true } } : null));
    try {
        await win.loadToday();
        win.openTodayAbsenceDialog(9703);
        const dialog = win.document.getElementById('hrTodayAbsenceDialog');
        const unexcused = dialog.querySelector('[data-absence-unexcused]');
        assert.equal(unexcused.hidden, false, 'option visible once the server lists it');
        dialog.querySelector('input[value="no_show"]').checked = true;
        dialog.querySelector('form').dispatchEvent(new win.Event('submit', { cancelable: true }));
        await tick();
        const post = calls.find(call => call.url.includes('/api/hr/mark-absent'));
        assert.deepEqual(JSON.parse(post.body), { staff_id: 9703, status: 'no_show' });
        const toast = notices.find(notice => /без поважної причини/.test(notice.message));
        assert.ok(toast?.options?.actions?.[0], 'toast offers «Скасувати»');
        toast.options.actions[0].onClick();
        await tick();
        const undo = calls.find(call => call.url.includes('/api/hr/records/555/cancel-absence'));
        assert.ok(undo, 'undo endpoint called');
        assert.equal(undo.method, 'POST');
        assert.deepEqual(JSON.parse(undo.body), { staff_id: 9703 });
    } finally { dom.window.close(); }
});

test('«Не прийде…»: no undo when the server says the record was not created by this mark', async () => {
    const { dom, win, notices } = harness(url => (url.includes('/mark-absent')
        ? { success: true, data: { id: 556, status: 'sick', undo_available: false } } : null));
    try {
        await win.loadToday();
        win.openTodayAbsenceDialog(9703);
        const dialog = win.document.getElementById('hrTodayAbsenceDialog');
        dialog.querySelector('input[value="sick"]').checked = true;
        dialog.querySelector('form').dispatchEvent(new win.Event('submit', { cancelable: true }));
        await tick();
        const toast = notices.find(notice => /хвороба/.test(notice.message));
        assert.ok(toast);
        assert.equal(toast.options?.actions, undefined);
    } finally { dom.window.close(); }
});

test('past day: a planned person without a record gets «Не прийшов…»; the save sends the date', () => {
    const source = code('js/hr-page.js');
    assert.match(source, /function todayCanMarkPastAbsence\(item, ctx\) \{\n\s+return ctx\.historical && ctx\.canManageAttendance && item\.can_clock !== false && Boolean\(item\.shift\)\n\s+&& !item\.record && todayMarkAbsentPastDaysAllowed\(ctx\.date\);/);
    assert.match(source, /\.\.\.\(pastDay \? \{ date \} : \{\}\)/);
    assert.match(source, /aria-label="Не прийшов: \$\{name\}" onclick="openTodayAbsenceDialog\(\$\{staffId\}\)">Не прийшов…<\/button>/);
});

test('«Виправити час»: a break is removed with the reason from the form and the list updates', async () => {
    const { dom, win, calls, notices } = harness(url => (url.includes('/records/77/correct')
        ? { success: true, data: { id: 77, record_version: 'v2', break_intervals: [record.break_intervals[0]],
            visible_break_intervals: [record.break_intervals[0]], hidden_zero_breaks: 0 } } : null));
    try {
        await win.loadToday();
        win.openCorrectionModal(9705);
        const list = win.document.getElementById('corrBreaks');
        const removes = () => [...list.querySelectorAll('.hr-corr-break-remove')];
        assert.equal(list.hidden, false);
        assert.equal(removes().length, 2);
        assert.match(removes()[1].getAttribute('aria-label'), /^Прибрати перерву /);

        removes()[1].click();
        await tick();
        assert.equal(calls.some(call => call.url.includes('/correct')), false, 'no reason — nothing sent');
        assert.ok(notices.some(notice => /Вкажіть причину/.test(notice.message)));

        win.document.getElementById('corrNotes').value = 'Помилкова перерва';
        removes()[1].click();
        await tick();
        const put = calls.find(call => call.url.includes('/api/hr/records/77/correct'));
        assert.equal(put.method, 'PUT');
        assert.deepEqual(JSON.parse(put.body), { break_action: 'delete', break_started_at: record.break_intervals[1].startedAt,
            record_version: 'v1', notes: 'Помилкова перерва' });
        assert.equal(removes().length, 1, 'list shows the remaining break');
        assert.ok(notices.some(notice => /прибрано/.test(notice.message)));
    } finally { dom.window.close(); }
});
