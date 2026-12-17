'use strict';

// Г29: the person card switch «Показувати в графіку» (staff.show_in_schedule).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const {
    scheduleableStaffWhere,
    scheduleVisibleStaffWhere
} = require('../services/staffOperationalFilters');

// staffUiDate holds a regex with braces, so cut the helper block by its neighbours.
function sourceBetween(source, from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start !== -1 && end > start, `${from} … ${to} must exist in order`);
    return source.slice(start, end);
}

test('migration 474 adds the column additively with every person visible by default', () => {
    const sql = read('db/migrations/474_staff_show_in_schedule.sql');
    assert.match(sql, /^-- MIGRATION_KIND: schema/m);
    assert.match(sql, /^-- SAFETY: /m);
    assert.match(sql, /^-- ROLLBACK: /m);
    assert.match(sql, /ALTER TABLE staff ADD COLUMN IF NOT EXISTS show_in_schedule boolean NOT NULL DEFAULT true;/);
    assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b(?! COLUMN IF EXISTS show_in_schedule once)/);
});

test('the schedule visibility filter is opt-in so payroll and attendance keep counting the person', () => {
    assert.equal(scheduleVisibleStaffWhere('s'), 'COALESCE(s.show_in_schedule, true) = true');
    assert.doesNotMatch(scheduleableStaffWhere('s'), /show_in_schedule/);
    assert.doesNotMatch(scheduleableStaffWhere('s', { dateExpression: '$1' }), /show_in_schedule/);
    const scheduleView = scheduleableStaffWhere('s', { scheduleVisibleOnly: true });
    assert.match(scheduleView, /COALESCE\(s\.show_in_schedule, true\) = true/);
    assert.ok(scheduleView.startsWith(scheduleableStaffWhere('s')), 'the visibility check only narrows the base filter');
});

test('schedule views opt in, operational checks do not', () => {
    const source = read('routes/staff.js');
    assert.match(source, /const SCHEDULE_VIEW = Object\.freeze\(\{ scheduleVisibleOnly: true \}\);/);
    assert.match(source, /scheduleVisibleOnly: options\.scheduleVisibleOnly === true/);
    assert.ok((source.match(/activeScheduleStaffWhere\('s', '[^']+', SCHEDULE_VIEW\)/g) || []).length >= 2,
        'GET /schedule and its hours view use the schedule visibility filter');
    assert.match(source, /COALESCE\(staff\.show_in_schedule, true\) AS show_in_schedule/);
    const checkRoute = source.slice(source.indexOf("router.get('/schedule/check/:date'"));
    assert.doesNotMatch(checkRoute.slice(0, checkRoute.indexOf('router.', 10)), /SCHEDULE_VIEW/,
        'animator availability checks stay operational');
});

test('the schedule UI drops a person whose switch is off from rows, chips and counters', () => {
    const source = read('js/staff-page.js');
    const context = { todayStr: () => '2026-12-17', formatDateStr: value => value.toISOString().slice(0, 10) };
    vm.createContext(context);
    vm.runInContext(sourceBetween(source, 'function staffUiBoolean(', 'function scheduleableStaffForUi('), context);
    const base = { id: 7, name: 'Тест', is_active: true, hr_pool_status: 'core' };
    assert.equal(context.isScheduleableStaffForUi(base), true, 'a missing flag keeps the person visible');
    assert.equal(context.isScheduleableStaffForUi({ ...base, show_in_schedule: true }), true);
    assert.equal(context.isScheduleableStaffForUi({ ...base, show_in_schedule: false }), false);
    assert.equal(context.isScheduleableStaffForUi({ ...base, showInSchedule: 'false' }), false);
});

test('the HR card saves the switch through the full profile lane only', () => {
    const route = read('routes/hr.js');
    const put = route.slice(route.indexOf("router.put('/staff/:id'"), route.indexOf("router.put('/staff/:id'") + 30000);
    assert.match(put, /show_in_schedule: hasBodyField\('show_in_schedule'\)/);
    assert.match(put, /return invalidField\('Невалідне значення «Показувати в графіку»', 'show_in_schedule'\)/);
    assert.match(put, /queueStaffUpdate\('show_in_schedule', showInScheduleValue\)/);
    assert.match(put, /'blacklisted_at', 'show_in_schedule'\r?\n\s*\];/, 'the change is written to the card history');
    const parkLimits = read('services/parkHrStaffCardRead.js').match(/const PARK_STAFF_PROFILE_FIELD_LIMITS = Object\.freeze\(\{[\s\S]*?\}\);/)?.[0];
    assert.ok(parkLimits, 'park lane limits must exist');
    assert.doesNotMatch(parkLimits, /show_in_schedule/, 'the park profile lane does not gain the switch');

    const html = read('hr.html');
    assert.match(html, /<input type="checkbox" id="editShowInSchedule" aria-describedby="editShowInScheduleHint" checked> Показувати в графіку<\/label>/);
    const save = read('js/hr-team/card-save.js');
    assert.match(save, /show_in_schedule: document\.getElementById\('editShowInSchedule'\)\?\.checked !== false/);
    assert.match(save, /show_in_schedule: \['editShowInSchedule'\]/);
    assert.match(save, /showInSchedule\.checked = staff\.show_in_schedule !== false;/);
    const core = read('js/hr-team/card-core.js');
    assert.match(core, /'#editTelegramId', '#editTelegramUsername', '#editShowInSchedule'/);
    assert.match(core, /showInSchedule\.checked = s\.show_in_schedule !== false;/);
});

test('Г29: park projections keep show_in_schedule so the schedule and card see the switch', () => {
    const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');
    const { projectParkHrStaffCardPayload } = require('../services/parkHrStaffCardRead');
    const roster = projectParkStaffSchedulePayload('staff', '/', {
        success: true, data: [{ id: 7, name: 'QA', show_in_schedule: false, hourly_rate: 999 }]
    }, { method: 'GET', includePayroll: false });
    const rosterRow = (roster.data || [])[0];
    assert.equal(rosterRow.show_in_schedule, false);
    assert.equal(Object.hasOwn(rosterRow, 'hourly_rate'), false);
    const list = projectParkHrStaffCardPayload('/staff', { success: true, data: [{ id: 7, show_in_schedule: false }] });
    assert.equal(list.data[0].show_in_schedule, false);
    const detail = projectParkHrStaffCardPayload('/staff/7', { success: true, data: { id: 7, show_in_schedule: false } });
    assert.equal(detail.data.show_in_schedule, false);
});
