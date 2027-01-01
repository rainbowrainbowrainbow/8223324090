'use strict';

// «Прихід на роботу» (attendance_today): the HR journal on the dashboard. Every name is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { evalDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');
const { classifyAttendance } = require('../js/hr-attendance-rule');
const { DEFAULT_WIDGETS } = require('../config/roles');
const { canAccessDashboardWidget } = require('../services/dashboardWidgetAccess');
const people = require('../services/dashboardPeople');
const presence = require('../services/presence');

const DATE = '2026-12-14';
const NOW = { date: DATE, minutes: 14 * 60 + 20 };
const TYPE = 'attendance_today';

// One row the way GET /api/hr/today sends it, personal details included.
function hrRow(id, name, start, end, record = null) {
    const attendance = classifyAttendance({ date: DATE, plannedStart: start, plannedEnd: end, scheduled: Boolean(start), record, now: NOW });
    return {
        staff_id: id, staff_name: name, department: 'animators', display_group_label: 'Аніматори', birth_date: '1999-05-05', photo_url: '/uploads/private.jpg',
        attendance_state: attendance?.state || null, attendance,
        shift: start ? { planned_start: start + ':00', planned_end: end + ':00' } : null,
        record: record && { ...record, compensation_snapshot: { hourly_rate: 777 } }
    };
}
const at = (hours, minutes) => new Date(Date.UTC(2026, 11, 14, hours - 2, minutes)).toISOString();
const ANSWER = {
    success: true, date: DATE, scheduleAvailable: true,
    data: [
        hrRow(1, 'Марта', '10:00', '20:00', { status: 'present', clock_in: at(9, 48) }),
        hrRow(2, 'Остап', '10:00', '14:00', { status: 'present', clock_in: at(10, 17), clock_out: at(14, 5), late_minutes: 17 }),
        hrRow(3, 'Назар', '12:00', '20:00'),
        hrRow(4, 'Данило', '16:00', '21:00'),
        hrRow(5, 'Леся', '10:00', '18:00', { status: 'vacation' }),
        hrRow(6, 'Юрко', null, null)
    ]
};

// The refusal of GET /api/hr/today for an account with business membership (services/parkHrPayrollAccess.js): the same for
// a person of the park without the right and for everybody in another business.
const REFUSED = { success: false, code: 'PARK_HR_PAYROLL_ACCESS_DENIED', error: 'Немає доступу до цієї дії в Park.' };
const scopeOf = (activeContext, mode = 'single') => ({ current: () => activeContext, scope: () => ({ mode, activeContext, selectedContexts: [activeContext] }) });

function createWindow(fetchImpl, scope = scopeOf('event_genix')) {
    const dom = new JSDOM('<!doctype html><body><div id="w"></div></body>', { url: 'https://crm.test/dashboard', runScripts: 'outside-only' });
    const win = dom.window;
    win.AppState = { currentUser: { id: 7, role: 'director' } };
    win.resolveCapability = () => ({ allowed: true, source: 'role' });
    win.CrmBusinessContext = scope;
    win.fetch = fetchImpl;
    evalDashboardWidgetScripts(win);
    return win;
}

/** What the card says after one load, the way the page and the side panel draw it. */
async function show(status, body, scope) {
    const requested = [];
    const win = createWindow(async url => { requested.push(url); return { ok: status < 400, status, json: async () => body }; }, scope);
    const DW = win.DashboardWidgets;
    const box = win.document.getElementById('w');
    const result = await DW.data.loadWidget(TYPE);
    if (result.success) DW.data.renderData(TYPE, result.data, box);
    else box.innerHTML = DW.data.stateMarkup(TYPE, result.denied ? result.state : 'error');
    return { box, text: box.textContent.replace(/\s+/g, ' ').trim(), result: JSON.parse(JSON.stringify(result)), requested };
}

test('the card counts marks of arrival, not people online and not the plan', async () => {
    const { text, result, requested, box } = await show(200, ANSWER);
    assert.deepEqual(requested, ['/api/hr/today']);
    assert.deepEqual(result.data.counts, { arrived: 2, absent: 1, due: 3, expected: 1, excused: 1 });
    assert.match(text, /Позначили прихід: 2 із 3/);
    assert.match(text, /Без позначки: 1/);
    assert.match(text, /Зміна попереду: 1/, 'a shift that has not begun is not a missing mark');
    assert.deepEqual(result.data.people.map(person => person.name), ['Назар', 'Марта', 'Остап', 'Данило', 'Леся'], 'who is missing comes first');
    const rows = [...box.querySelectorAll('.dw-row')].map(row => row.textContent.replace(/\s+/g, ' ').trim());
    assert.match(rows[0], /Назар.*без позначки, зміна з 12:00/);
    assert.match(rows[1], /Марта.*прихід 09:48/);
    assert.match(rows[2], /Остап.*10:17–14:05, запізнення 17 хв/);
    assert.equal(box.querySelector('a[href="/hr#today"]').textContent.includes('HR'), true);
});

test('personal details of the HR page do not stay on the dashboard', async () => {
    const { result, box } = await show(200, ANSWER);
    const kept = JSON.stringify(result.data) + box.innerHTML;
    assert.doesNotMatch(kept, /1999|private\.jpg|777|compensation|birth|photo/);
    assert.deepEqual(Object.keys(result.data.people[0]).sort(), ['arrived', 'end', 'group', 'lateMinutes', 'left', 'name', 'staffId', 'start', 'state']);
});

test('no shifts, no right, another business and a failure are four different answers', async () => {
    const answers = {
        empty: await show(200, { success: true, date: DATE, scheduleAvailable: true, data: [] }),
        denied: await show(403, REFUSED),
        business: await show(403, REFUSED, scopeOf('maysternya_doli')),
        businessLegacy: await show(403, { success: false, code: 'staff_not_migrated' }),
        allBusinesses: await show(403, REFUSED, scopeOf('event_genix', 'all')),
        failure: await show(503, { success: false }),
        noPlan: await show(200, { ...ANSWER, scheduleAvailable: false })
    };
    assert.match(answers.empty.text, /змін немає/);
    assert.match(answers.denied.text, /Недоступно для ролі/);
    for (const name of ['business', 'businessLegacy', 'allBusinesses']) assert.match(answers[name].text, /Недоступно в цьому бізнесі/, name);
    assert.match(answers.failure.text, /Не вдалося оновити.*Спробувати ще/);
    assert.match(answers.noPlan.text, /Показники не можна підтвердити/);
    for (const [name, { text }] of Object.entries(answers)) {
        if (name !== 'empty') assert.doesNotMatch(text, /\d+ із \d+/, name + ' shows no number');
        if (!['failure', 'noPlan'].includes(name)) assert.doesNotMatch(text, /Спробувати ще/, name);
    }
});

test('the card is open to those who may read «Сьогодні» in HR', () => {
    const open = Object.keys(DEFAULT_WIDGETS).filter(role => role !== '_default' && canAccessDashboardWidget({ role }, TYPE));
    assert.deepEqual(open.sort(), ['accountant', 'admin', 'creator', 'director', 'hr', 'manager', 'security', 'senior_manager', 'vice_director']);
    assert.equal(canAccessDashboardWidget({ role: 'director', action_denylist: ['hr.today.view'] }, TYPE), false);
});

test('«Команда онлайн» counts everybody online, also beyond the limit of the list', async () => {
    presence.resetPresenceForTest();
    for (let id = 1; id <= 42; id += 1) presence.recordInteraction(id);
    const db = { query: async (sql, params) => (/^\s*SELECT u\.id\s+FROM/.test(sql)
        ? { rows: params[0].map(id => ({ id })) }
        : { rows: params[0].slice(0, params[1]).map(id => ({ id, username: 'u' + id, name: 'U' + id, role: 'admin', user_last_seen_at: null, online_total: 42 })) }) };
    const actor = { id: 1, role: 'creator', businessMembershipAccess: { configured: false, membershipEnabled: false } };
    const payload = await people.loadTeamOnline({ db, actor, businessScope: { activeContext: 'event_genix' }, limit: 30 });
    assert.deepEqual([payload.users.length, payload.meta.onlineCount], [30, 42]);
    presence.resetPresenceForTest();
});
