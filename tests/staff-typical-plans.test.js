'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPrimaryStaffShiftPreferencesBulk } = require('../services/professions');

function fakeDb(staffRows, preferenceRows) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            if (/FROM staff s/.test(sql)) return { rows: staffRows };
            if (/FROM staff_shift_preferences/.test(sql)) return { rows: preferenceRows };
            throw new Error('unexpected query');
        }
    };
}

test('Г24: typical plans use the primary profession and active preferences only', async () => {
    const db = fakeDb([
        { id: 1, role_type: 'animator', assigned_primary_profession_key: 'cashier' },
        { id: 2, role_type: 'waiter', assigned_primary_profession_key: null },
        { id: 3, role_type: '', assigned_primary_profession_key: null }
    ], [
        { staff_id: 1, profession_key: 'cashier', day_type: 'weekday', start_time: '10:00:00', end_time: '19:00:00' },
        { staff_id: 1, profession_key: 'animator', day_type: 'weekday', start_time: '09:00', end_time: '18:00' },
        { staff_id: 2, profession_key: 'waiter', day_type: 'weekend', start_time: '15:30', end_time: '20:00' },
        { staff_id: 2, profession_key: 'waiter', day_type: 'weekday', start_time: '12:00', end_time: '12:00' }
    ]);
    const plans = await loadPrimaryStaffShiftPreferencesBulk(db, [1, 2, 3, 2, 'x']);
    assert.deepEqual(db.calls[0].params, [[1, 2, 3]]);
    assert.deepEqual(db.calls[1].params, [[1, 2]]);
    assert.deepEqual(plans, {
        1: { professionKey: 'cashier', weekday: { startTime: '10:00', endTime: '19:00' } },
        2: { professionKey: 'waiter', weekend: { startTime: '15:30', endTime: '20:00' } }
    });
});

test('Г24: no ids means no queries', async () => {
    const db = fakeDb([], []);
    assert.deepEqual(await loadPrimaryStaffShiftPreferencesBulk(db, []), {});
    assert.equal(db.calls.length, 0);
});

const fs = require('node:fs');
const path = require('node:path');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    const end = source.indexOf('\n}\n', start);
    return source.slice(start, end + 2);
}

const pageSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'staff-page.js'), 'utf8').replace(/\r\n/g, '\n');

test('Г24: an unfilled cell shows the typical plan pale from today on, for the plan profession only', () => {
    const factory = new Function('StaffState', 'todayStr', [
        extractFunction(pageSource, 'scheduleShiftPreferenceDayType'),
        extractFunction(pageSource, 'scheduleTypicalPlanForCell'),
        'return scheduleTypicalPlanForCell;'
    ].join('\n'));
    const state = { typicalPlans: { 7: { professionKey: 'waiter', weekday: { startTime: '15:30', endTime: '20:00' } } } };
    const planFor = factory(state, () => '2026-12-17');
    assert.deepEqual(planFor(7, '2026-12-18', 'waiter'), { startTime: '15:30', endTime: '20:00' });
    assert.deepEqual(planFor(7, '2026-12-17', ''), { startTime: '15:30', endTime: '20:00' });
    assert.equal(planFor(7, '2026-12-16', 'waiter'), null, 'past days stay empty');
    assert.equal(planFor(7, '2026-12-19', 'waiter'), null, 'no weekend plan, no pale label');
    assert.equal(planFor(7, '2026-12-18', 'cashier'), null, 'another profession row stays empty');
    assert.equal(planFor(8, '2026-12-18', 'waiter'), null);
});

test('Г24: the grid distinguishes typical and assigned shifts on wide and narrow cells', () => {
    const factory = new Function('escapeHtml', [
        ...['scheduleTimeToMinutes', 'normalizeSchedulePlanTime', 'scheduleCompactSegmentTime', 'scheduleCompactTimePair',
            'scheduleShortTimeRange', 'renderScheduleShiftSource', 'renderScheduleTypicalPlan']
            .map(name => extractFunction(pageSource, name)),
        'return { renderScheduleShiftSource, renderScheduleTypicalPlan };'
    ].join('\n'));
    const { renderScheduleShiftSource, renderScheduleTypicalPlan } = factory(String);
    const plan = { startTime: '15:30', endTime: '20:00' };
    const full = renderScheduleTypicalPlan(plan, false, 'Готовність графіка');
    const compact = renderScheduleTypicalPlan(plan, true, 'Готовність графіка');
    assert.match(full, /sch-time">15:30–20:00<\/span>/);
    assert.match(compact, /sch-month-time">15:30<\/span><span class="sch-month-time">20:00<\/span>/);
    for (const html of [full, compact]) {
        assert.match(html, /sch-shift-source is-typical/);
        assert.match(html, /sch-shift-source-full">Типова<\/span>/);
        assert.match(html, /sch-shift-source-short">Тип\.<\/span>/);
    }
    const assigned = renderScheduleShiftSource();
    assert.match(assigned, /sch-shift-source is-assigned/);
    assert.match(assigned, /sch-shift-source-full">Призначена<\/span>/);
    assert.match(assigned, /sch-shift-source-short">Пр\.<\/span>/);
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'pages-hr-staff.css'), 'utf8');
    assert.match(css, /\.sch-shift-source\s*\{[^}]*border:\s*1px solid currentColor;/);
    assert.match(css, /\.sch-shift-source\.is-typical\s*\{[^}]*border-style:\s*dashed;/);
    assert.match(css, /@container\s*\(max-width:\s*68px\)\s*\{\s*[^{}]*\.sch-shift-source-full\s*\{\s*display:\s*none;\s*\}\s*[^{}]*\.sch-shift-source-short\s*\{\s*display:\s*inline;\s*\}/);
    assert.match(pageSource, /status === 'unset'[\s\S]*?overnightCarry \|\| busyElsewhere \? null : scheduleTypicalPlanForCell\(emp\.id, ds, scheduleProfessionKey\)/);
    assert.match(pageSource, /const assignedShift = entry && \(status === 'working' \|\| status === 'remote'\)/);
    assert.match(pageSource, /assignedShift \? renderScheduleShiftSource\(\) : ''/);
});

test('Г24: loading the grid keeps typical plans separate from saved schedule rows', () => {
    assert.match(pageSource, /StaffState\.typicalPlans = scheduleResult\.typicalPlans \|\| \{\}/);
    const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'staff.js'), 'utf8');
    assert.match(route, /typicalPlans = await loadPrimaryStaffShiftPreferencesBulk\(pool,/);
    assert.match(route, /data: rows,\s+typicalPlans,/);
});
