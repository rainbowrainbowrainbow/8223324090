'use strict';

// Break limits per profession (owner 2026-12-26): set in the profession card, warn only, never touch pay.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const {
    normalizeBreakLimitInput, resolveBreakProfessionKey, resolveStoredBreakRules,
    breakLimitWarnings, recordBreakWarnings
} = require('../services/hrBreakLimits');
const { recordAttendanceBreak } = require('../services/hrAttendanceBreaks');
const { calculateHrClockOutPayroll } = require('../services/hrAttendance');
const { normalizeProfessionCatalogRow } = require('../services/professions');

const root = path.resolve(__dirname, '..');
const code = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const minutesAfter = (start, minutes) => new Date(Date.parse(start) + minutes * 60000).toISOString();
const breakAt = (start, minutes) => ({ startedAt: start, endedAt: minutes === null ? null : minutesAfter(start, minutes) });
const segment = (professionKey, startMinutes, endMinutes) => ({ professionKey, startMinutes, endMinutes, durationMinutes: endMinutes - startMinutes });

test('limits are optional: saved, kept when omitted, cleared by an empty value', () => {
    assert.deepEqual(normalizeBreakLimitInput({}), { limits: { break_max_count: null, break_max_total_minutes: null } });
    assert.deepEqual(normalizeBreakLimitInput({ breakMaxCount: '2', break_max_total_minutes: 60 }),
        { limits: { break_max_count: 2, break_max_total_minutes: 60 } });
    const current = { break_max_count: 2, break_max_total_minutes: 60 };
    assert.deepEqual(normalizeBreakLimitInput({ title: 'Кухар' }, current), { limits: current });
    assert.deepEqual(normalizeBreakLimitInput({ breakMaxCount: null, breakMaxTotalMinutes: ' ' }, current),
        { limits: { break_max_count: null, break_max_total_minutes: null } });
});

test('a limit that is not a whole number in range is refused', () => {
    for (const value of [0, -1, 21, '1.5', 'два', '1e1', true, {}, [2, 3]]) {
        assert.match(normalizeBreakLimitInput({ breakMaxCount: value }).error || '', /Кількість перерв за зміну: .*від 1 до 20/, String(value));
    }
    assert.match(normalizeBreakLimitInput({ breakMaxTotalMinutes: 481 }).error, /від 1 до 480/);
    assert.equal(normalizeBreakLimitInput({ breakMaxCount: 20, breakMaxTotalMinutes: 480 }).error, undefined);
});

test('empty limits never warn', () => {
    const intervals = Array.from({ length: 12 }, (_, i) => breakAt(`2026-12-20T${String(8 + i).padStart(2, '0')}:00:00.000Z`, 50));
    assert.deepEqual(breakLimitWarnings({ intervals, rules: null }), []);
    assert.deepEqual(breakLimitWarnings({ intervals, rules: { professionKey: 'cook', maxCount: null, maxTotalMinutes: null } }), []);
    assert.deepEqual(recordBreakWarnings({}, intervals), [], 'records made before the limits existed');
});

test('reaching a limit is fine, going over it warns about each limit separately', () => {
    const rules = { maxCount: 2, maxTotalMinutes: 60 };
    const two = [breakAt('2026-12-20T09:00:00.000Z', 30), breakAt('2026-12-20T12:00:00.000Z', 30)];
    assert.deepEqual(breakLimitWarnings({ intervals: two, rules }), []);
    assert.deepEqual(breakLimitWarnings({ intervals: [...two, breakAt('2026-12-20T14:00:00.000Z', 15)], rules }), [
        'Перевищено ліміт перерв: 3 з 2 за зміну', 'Перевищено ліміт часу перерв: 75 хв з 60 хв']);
    assert.deepEqual(breakLimitWarnings({ intervals: two, rules: { maxCount: null, maxTotalMinutes: 45 } }),
        ['Перевищено ліміт часу перерв: 60 хв з 45 хв']);
});

test('a running break counts up to now; an unconfirmed one on a closed shift adds no invented minutes', () => {
    const args = { intervals: [breakAt('2026-12-20T09:00:00.000Z', null)], rules: { maxCount: 1, maxTotalMinutes: 30 } };
    assert.deepEqual(breakLimitWarnings({ ...args, now: new Date('2026-12-20T09:30:59.000Z') }), []);
    assert.deepEqual(breakLimitWarnings({ ...args, now: new Date('2026-12-20T09:31:00.000Z') }), ['Перевищено ліміт часу перерв: 31 хв з 30 хв']);
    assert.deepEqual(breakLimitWarnings({ ...args, now: new Date('2026-12-20T20:00:00.000Z'), clockOut: '2026-12-20T18:00:00.000Z' }), []);
    assert.deepEqual(breakLimitWarnings({ ...args, now: new Date('2026-12-20T20:00:00.000Z'), autoClosed: true }), []);
});

test('two professions: the one worked longer that day, summed over its blocks', () => {
    assert.equal(resolveBreakProfessionKey({ primaryProfessionKey: 'cook',
        segments: [segment('cook', 540, 720), segment('animator', 720, 1080)] }), 'animator');
    assert.equal(resolveBreakProfessionKey({ primaryProfessionKey: 'animator',
        segments: [segment('cook', 540, 700), segment('animator', 700, 960), segment('cook', 960, 1100)] }), 'cook');
});

test('a tie goes to the main profession, otherwise to the first shift block', () => {
    const segments = [segment('animator', 780, 1020), segment('cook', 540, 780)];
    assert.equal(resolveBreakProfessionKey({ segments, primaryProfessionKey: 'animator' }), 'animator');
    assert.equal(resolveBreakProfessionKey({ segments, primaryProfessionKey: 'waiter' }), 'cook');
    assert.equal(resolveBreakProfessionKey({ segments: [], primaryProfessionKey: 'waiter' }), 'waiter', 'no plan for the day');
    assert.equal(resolveBreakProfessionKey({}), null);
});

test('a shift across midnight counts its night blocks and breaks as one shift', () => {
    // 22:00–01:00 cook, 01:00–06:00 guard on the next calendar day.
    assert.equal(resolveBreakProfessionKey({ primaryProfessionKey: 'cook',
        segments: [segment('guard', 1500, 1800), segment('cook', 1320, 1500)] }), 'guard');
    const intervals = [breakAt('2026-12-20T21:45:00.000Z', 30), breakAt('2026-12-21T02:00:00.000Z', 20)];
    assert.deepEqual(breakLimitWarnings({ intervals, rules: { maxCount: 1, maxTotalMinutes: 40 } }), [
        'Перевищено ліміт перерв: 2 з 1 за зміну', 'Перевищено ліміт часу перерв: 50 хв з 40 хв']);
});

// ---------- the break service ----------
function fakeDb(record, { profession = null, fail = null } = {}) {
    const log = [];
    let version = 1;
    return { log, record, profession, async query(sql, params) {
        log.push(sql);
        if (fail && fail.test(sql)) throw new Error('lookup failed');
        if (/^SELECT[\s\S]*FROM hr_time_records[\s\S]*FOR UPDATE/.test(sql.trim())) {
            return { rows: [{ ...record, record_version: `v${version}`, mutation_time: this.now }] };
        }
        if (/SELECT role_type FROM staff/.test(sql)) return { rows: [{ role_type: 'cook' }] };
        if (/FROM hr_professions WHERE key/.test(sql)) return { rows: this.profession ? [this.profession] : [] };
        if (/^UPDATE hr_time_records/.test(sql.trim())) {
            version += 1;
            Object.assign(record, { break_intervals: JSON.parse(params[1]), break_rules: params[4] && JSON.parse(params[4]) });
            return { rows: [{ ...record, record_version: `v${version}` }] };
        }
        return { rows: [] };
    } };
}
const openRecord = () => ({ id: 7, staff_id: 5, clock_in: '2026-12-20T07:00:00.000Z', clock_out: null, break_intervals: [], break_rules: null });
let step = 0;
const act = (db, action, at) => {
    db.now = new Date(at);
    return recordAttendanceBreak(db, { recordId: 7, staffId: 5, recordDate: '2026-12-20', businessContext: 'event_genix', action,
        version: `v${++step}`, performedBy: 'qa' });
};

test('over-limit breaks still start and finish, and the first break fixes the rules', async () => {
    step = 0;
    const db = fakeDb(openRecord(), { profession: { break_max_count: 1, break_max_total_minutes: null } });
    await act(db, 'start', '2026-12-20T09:00:00.000Z');
    db.profession = { break_max_count: 9, break_max_total_minutes: null };
    await act(db, 'finish', '2026-12-20T09:10:00.000Z');
    const second = await act(db, 'start', '2026-12-20T11:00:00.000Z');
    assert.deepEqual(second.break_rules, { professionKey: 'cook', maxCount: 1, maxTotalMinutes: null });
    assert.deepEqual(recordBreakWarnings(second, second.break_intervals), ['Перевищено ліміт перерв: 2 з 1 за зміну']);
    const finished = await act(db, 'finish', '2026-12-20T11:10:00.000Z');
    assert.equal(finished.break_intervals.length, 2, 'earlier breaks are never reset');
    assert.ok(finished.break_intervals[1].endedAt);
});

test('a limit filled in after the first break does not reach that shift', async () => {
    step = 0;
    const db = fakeDb(openRecord(), { profession: { break_max_count: null, break_max_total_minutes: null } });
    await act(db, 'start', '2026-12-20T09:00:00.000Z');
    db.profession = { break_max_count: 1, break_max_total_minutes: 1 };
    await act(db, 'finish', '2026-12-20T10:00:00.000Z');
    const second = await act(db, 'start', '2026-12-20T11:00:00.000Z');
    assert.deepEqual(recordBreakWarnings(second, second.break_intervals), []);
});

test('a failed limit lookup does not stop the break', async () => {
    step = 0;
    const db = fakeDb(openRecord(), { fail: /FROM hr_professions WHERE key/ });
    const started = await act(db, 'start', '2026-12-20T09:00:00.000Z');
    assert.equal(started.break_intervals.length, 1);
    assert.equal(started.break_rules, null);
    assert.ok(db.log.some(sql => /ROLLBACK TO SAVEPOINT break_limit_rules/.test(sql)), 'the transaction stays usable');
    assert.equal(await resolveStoredBreakRules(db, { record: { break_rules: null, break_intervals: [{}] }, action: 'start' }), null);
});

// ---------- pay is untouched ----------
test('worked time, lateness and pay facts are the same with and without exceeded limits', () => {
    const base = {
        clock_in: '2026-07-17T06:10:00.000Z', planned_start: '09:00', planned_end: '18:00', planned_break_minutes: 0,
        late_minutes: 10, status: 'late',
        break_intervals: [breakAt('2026-07-17T08:00:00.000Z', 40), breakAt('2026-07-17T10:00:00.000Z', 40), breakAt('2026-07-17T12:00:00.000Z', 40)]
    };
    const rules = { professionKey: 'cook', maxCount: 1, maxTotalMinutes: 10 };
    assert.equal(recordBreakWarnings({ break_rules: rules }, base.break_intervals).length, 2, 'the limits really are exceeded');
    for (const settlementMode of ['scheduled_shift', 'actual_time']) {
        const facts = { clockOut: '2026-07-17T14:20:00.000Z', recordDate: '2026-07-17', settlementMode };
        assert.deepEqual(calculateHrClockOutPayroll({ ...base, break_rules: rules }, facts),
            calculateHrClockOutPayroll({ ...base, break_rules: null }, facts), settlementMode);
    }
});

test('no service or route outside the break display knows about the limits', () => {
    const allowed = new Set(['services/hrBreakLimits.js', 'services/hrAttendanceBreaks.js', 'services/professions.js',
        'services/profileEmployeeMonths.js', 'services/parkStaffScheduleProjection.js', 'routes/hr.js',
        // Shows the break norm next to the job instruction and stores it with the signature; pay never reads it.
        'services/jobInstructions.js']);
    const found = ['services', 'routes'].flatMap(dir => fs.readdirSync(path.join(root, dir), { recursive: true })
        .filter(file => file.endsWith('.js')).map(file => `${dir}/${file.replace(/\\/g, '/')}`))
        .filter(file => /break_rules|break_max_|break_warnings|breakMax|hrBreakLimits/.test(code(file)));
    assert.deepEqual(found.filter(file => !allowed.has(file)), []);
    const salary = code('services/profileEmployeeMonths.js');
    assert.doesNotMatch(salary.slice(salary.indexOf('async function loadEmployeeSalary'), salary.indexOf('async function loadEmployeeResults')), /breakWarn|break_rules/i);
});

// ---------- saving and showing ----------
test('the profession routes save limits behind the existing card guard', () => {
    const routes = code('routes/hr.js');
    for (const [head, count] of [["router.post('/professions', requireHrManage", 1], ["router.put('/professions/:id', requireHrManage", 1]]) {
        const start = routes.indexOf(head);
        assert.ok(start > 0, head);
        const block = routes.slice(start, routes.indexOf('\nrouter.', start + 10));
        assert.equal(block.match(/normalizeBreakLimitInput\(/g)?.length, count);
        assert.match(block, /if \(breakLimits\.error\) return res\.status\(400\)/);
        assert.match(block, /break_max_count[\s\S]*break_max_total_minutes/);
    }
    const row = normalizeProfessionCatalogRow({ key: 'cook', title: 'Кухар', break_max_count: 2, break_max_total_minutes: null });
    assert.equal(row.breakMaxCount, 2);
    assert.equal(row.breakMaxTotalMinutes, null);
});

test('the migration only adds nullable columns and seeds nothing', () => {
    const sql = code('db/migrations/499_profession_break_limits.sql');
    for (const header of ['MIGRATION_KIND', 'SAFETY', 'ROLLBACK']) assert.match(sql, new RegExp(`^-- ${header}:`, 'm'));
    const body = sql.replace(/--.*$/gm, '');
    assert.equal(body.match(/ADD COLUMN IF NOT EXISTS/g).length, 3);
    assert.doesNotMatch(body, /NOT NULL|DEFAULT|UPDATE|INSERT|DELETE|DROP/i);
});

function hrPage(route) {
    const source = new JSDOM(code('hr.html')).window.document;
    const markup = ['tab-today', 'professionWorkspace'].map(id => source.getElementById(id)?.outerHTML || '').join('');
    const dom = new JSDOM(`<body>${markup}</body>`, { url: 'https://fixture.local/hr?businessContext=event_genix#today', runScripts: 'outside-only' });
    const win = dom.window;
    win.document.addEventListener = (native => (type, listener, config) => {
        if (type !== 'DOMContentLoaded') native(type, listener, config);
    })(win.document.addEventListener.bind(win.document));
    win.console = { warn() {}, log() {}, error() {} };
    const user = { id: 1, role: 'director', activeBusinessContext: 'event_genix', accessContext: { status: 'ready' },
        businessContextPolicy: { allowed: ['event_genix'], defaultContext: 'event_genix' } };
    win.AppState = { currentUser: user };
    win.CONFIG = { STORAGE: { CURRENT_USER: 'pzp_current_user', SESSION: 'pzp_session' } };
    win.localStorage.setItem('pzp_current_user', JSON.stringify(user));
    win.localStorage.setItem('pzp_token', 'test-access-token');
    win.canAccess = () => true;
    const calls = [];
    const notices = [];
    const reply = body => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => body, clone: () => reply(body) });
    win.fetch = async (url, request = {}) => { calls.push({ url: String(url), ...request }); return reply(route(String(url), request)); };
    win.showNotification = (message, type) => { notices.push({ message, type }); };
    win.eval(code('js/api.js'));
    win.captureApiAuthSessionSnapshot(user);
    win.getCrmBusinessOperatingProfile = () => ({ activeBusinessId: 'event_genix', membershipMode: 'compatibility', accessContext: { status: 'ready' } });
    win.eval(code('js/hr-attendance-state.js'));
    win.eval(`${require('./helpers/hr-page-source').hrPageRuntimeSource()}\ncanManage = true;`);
    return { dom, win, calls, notices };
}

test('«Сьогодні» warns in words after an over-limit break and keeps the warning on the row', async () => {
    const text = 'Перевищено ліміт перерв: 2 з 1 за зміну';
    const now = Date.now();
    const intervals = [breakAt(new Date(now - 7200000).toISOString(), 10), breakAt(new Date(now - 60000).toISOString(), null)];
    let started = false;
    const { dom, win, notices } = hrPage((url, request) => {
        if (request.method === 'PUT') { started = true; return { success: true, data: { id: 77, record_version: 'v2', break_intervals: intervals, break_warnings: [text] } }; }
        return { success: true, date: new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }), summary: {}, capabilities: {}, data: [
            { staff_id: 5, staff_name: 'QA Break', role_type: 'cook', department: 'cafe', can_clock: true,
                shift: { planned_start: '00:00', planned_end: '23:59' },
                record: { id: 77, record_version: started ? 'v2' : 'v1', status: 'present', can_manage_break: true,
                    clock_in: new Date(now - 10800000).toISOString(), clock_out: null,
                    break_intervals: started ? intervals : intervals.slice(0, 1), break_warnings: started ? [text] : [] } }] };
    });
    try {
        await win.loadToday();
        assert.doesNotMatch(win.document.body.textContent, /Перевищено ліміт/);
        await win.handleTodayBreak(5, 'start');
        const toast = notices.find(notice => /Перерву почато/.test(notice.message));
        assert.deepEqual(toast, { message: `Перерву почато. ${text}`, type: 'warning' });
        assert.ok(win.document.getElementById('tab-today').textContent.includes(`⚠ ${text}`));
    } finally { dom.window.close(); }
});

test('the employee sees own breaks with the warning in monthly results', async () => {
    const source = code('js/profile-employee-views.js');
    const { createEmployeeRenderers } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    const { renderResults } = createEmployeeRenderers({
        escapeHtml: String, profileEmployeeDateText: String, profileEmployeeMoney: String,
        profileEmployeeNumber: String, profileProfessionByKey: () => null, profileRoleLabel: String
    });
    const period = { attendance: {}, tasks: {}, coursesCompleted: [], checklistCompleted: 0 };
    const view = breaks => renderResults({ state: 'ready', month: '2026-12', current: period, previous: period, currentAssignments: [], breaks });
    const html = view([{ date: '2026-12-20', warnings: ['Перевищено ліміт перерв: 2 з 1 за зміну'],
        intervals: [breakAt('2026-12-20T21:45:00.000Z', 30), breakAt('2026-12-21T02:00:00.000Z', null)] }]);
    assert.match(html, /Мої перерви/);
    assert.match(html, /23:45–00:15, з 04:00, без завершення · ⚠ Перевищено ліміт перерв: 2 з 1 за зміну/);
    assert.match(view([]), /За цей місяць перерв немає\./);
    assert.doesNotMatch(view(undefined), /Мої перерви/);
});
