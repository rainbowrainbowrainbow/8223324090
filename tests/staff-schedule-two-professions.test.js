'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pageSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'staff-page.js'), 'utf8').replace(/\r\n/g, '\n');
const shellSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'staff-schedule-shell.js'), 'utf8').replace(/\r\n/g, '\n');

function extractFunction(source, name) {
    const start = source.search(new RegExp(`(async )?function ${name}\\(`));
    assert.ok(start >= 0, `${name} exists`);
    const end = source.indexOf('\n}\n', start);
    return source.slice(start, end + 2);
}

// waiter → «hall», wardrobe → «service»; the person's canonical department is «hall».
const GROUPS = { waiter: 'hall', wardrobe: 'service' };
const normalizeProfessionKey = value => String(value || '').trim().toLowerCase();
const segment = (professionKey, shiftStart, shiftEnd) => ({ professionKey, shiftStart, shiftEnd, additionalProfessionKeys: [] });

function rowFilter() {
    return new Function('deps', `
        const { normalizeProfessionKey } = deps;
        const schedulePlanIsWorkingStatus = status => ['working', 'remote'].includes(status);
        const scheduleCanonicalDisplayGroupKey = () => 'hall';
        const staffScheduleDepartmentKeys = () => ['hall', 'service'];
        const scheduleProfessionDisplayGroupKey = key => deps.GROUPS[normalizeProfessionKey(key)] || '';
        const scheduleEntrySegmentsForUi = entry => (entry.segments || [])
            .map(raw => deps.segment(normalizeProfessionKey(raw.profession_key), raw.shift_start, raw.shift_end));
        ${extractFunction(pageSource, 'scheduleRowProfessionMatcher')}
        ${extractFunction(pageSource, 'scheduleEntryForDepartmentRow')}
        return scheduleEntryForDepartmentRow;`)({ normalizeProfessionKey, GROUPS, segment });
}

test('Г16: each department row keeps only the blocks of its own professions', () => {
    const forRow = rowFilter();
    const staff = { role_type: 'waiter' };
    const entry = {
        status: 'working', shift_start: '10:00', shift_end: '20:00',
        segments: [
            { profession_key: 'waiter', shift_start: '10:00', shift_end: '15:00' },
            { profession_key: 'wardrobe', shift_start: '15:30', shift_end: '20:00' }
        ]
    };
    const hall = forRow(entry, staff, 'hall');
    assert.deepEqual(hall.segments.map(raw => raw.profession_key), ['waiter']);
    assert.equal(hall.shift_start, '10:00');
    assert.equal(hall.shift_end, '15:00');
    const service = forRow(entry, staff, 'service');
    assert.deepEqual(service.segments.map(raw => raw.profession_key), ['wardrobe']);
    assert.equal(service.shift_start, '15:30');
    assert.equal(entry.segments.length, 2, 'the stored day is not changed');
});

test('Г16: a row with no blocks of its own shows the cell empty; single-department rows are untouched', () => {
    const forRow = rowFilter();
    const staff = { role_type: 'waiter' };
    const wardrobeOnly = { status: 'working', segments: [{ profession_key: 'wardrobe', shift_start: '15:30', shift_end: '20:00' }] };
    assert.equal(forRow(wardrobeOnly, staff, 'hall'), null);
    assert.equal(forRow(wardrobeOnly, staff, 'service'), wardrobeOnly);
    assert.equal(forRow(wardrobeOnly, staff, ''), wardrobeOnly, 'no split without a department');
    const dayOff = { status: 'dayoff', segments: [] };
    assert.equal(forRow(dayOff, staff, 'hall'), dayOff, 'day statuses show in every row');
});

test('Г16: «Усі» groups people by membership and rows pass their department to the filter', () => {
    const render = extractFunction(pageSource, 'renderSchedule');
    assert.match(render, /grouping: 'membership'/);
    const row = extractFunction(pageSource, 'renderEmpRow');
    assert.match(row, /staffScheduleDepartmentKeys\(emp\)\.length > 1 \? departmentKey : ''/);
    assert.match(row, /scheduleEntryForDepartmentRow\(dayEntry, emp, splitDepartmentKey\)/);
    assert.match(row, /overnightCarry \|\| busyElsewhere \? null/);
    const count = extractFunction(pageSource, 'scheduleGroupDayCount');
    assert.match(count, /scheduleEntryForDepartmentRow\(StaffState\.schedule\[`\$\{staff\.id\}_\$\{date\}`\], staff, splitDepartment\)/,
        'group day counts agree with the filtered rows');
});

test('Г16: the shift role is chosen with pills, the hidden select stays the form field', () => {
    assert.match(shellSource, /<fieldset class="form-group sch-status-group schedule-role-choice" data-shift-role hidden>/);
    assert.match(shellSource, /data-shift-role-pills/);
    assert.match(shellSource, /<select id="scheduleShiftRole" name="profession" hidden/);
    const choose = extractFunction(pageSource, 'chooseFreelanceStaff');
    assert.doesNotMatch(choose, /inDepartment/, 'roles are no longer limited to the row department');
    assert.match(choose, /renderScheduleRolePills\(form\.querySelector\('\[data-shift-role-pills\]'\), profession\)/);
    assert.match(choose, /syncScheduleRolePills\(form\)/);

    const events = [];
    const select = {
        value: 'waiter',
        options: [{ value: 'waiter', textContent: 'Офіціант' }, { value: 'wardrobe', textContent: 'Гардеробник' }],
        dispatchEvent: event => events.push(event.type)
    };
    const make = () => ({ children: [], append(...nodes) { this.children.push(...nodes); } });
    const container = { replaceChildren(...nodes) { this.children = nodes; } };
    const render = new Function('document', 'Event', `${extractFunction(pageSource, 'renderScheduleRolePills')} return renderScheduleRolePills;`)(
        { createElement: make }, class { constructor(type) { this.type = type; } });
    render(container, select);
    const inputs = container.children.map(label => label.children[0]);
    assert.deepEqual(inputs.map(input => input.checked), [true, false]);
    inputs[1].checked = true;
    inputs[1].onchange();
    assert.equal(select.value, 'wardrobe');
    assert.deepEqual(events, ['change']);
});

function markerHarness({ entry, staff, cell, pick }) {
    const asked = [];
    const factory = new Function('deps', `
        const { normalizeProfessionKey, StaffState } = deps;
        const SCHEDULE_MARKERS = { day: { status: 'working' } };
        const schedulePlanIsWorkingStatus = status => ['working', 'remote'].includes(status);
        const scheduleStaffById = () => deps.staff;
        const staffProfessionKeys = staff => [staff.role_type, ...(staff.secondary || [])];
        const scheduleProfessionKeyForDepartment = staff => staff.role_type;
        const scheduleEntrySegmentsForUi = entry => entry?.segments || [];
        const fetchScheduleShiftPreferences = async () => ({ success: true, data: [] });
        const scheduleShiftPreferenceForProfessionDate = (_, professionKey) =>
            professionKey === 'wardrobe' ? { startTime: '15:30', endTime: '20:00' } : { startTime: '10:00', endTime: '15:00' };
        const normalizeScheduleSegmentForUi = segment => ({ ...segment });
        const scheduleMarkerBulkEntry = (staffId, date, status, segments) => ({ staffId, date, status, segments });
        const scheduleMarkerCustomTimes = () => null;
        const chooseScheduleMarkerProfession = async (staff, professions, preferred) => {
            deps.asked.push({ professions, preferred });
            return deps.pick;
        };
        const scheduleMarkerProfessionChoices = new Map();
        const scheduleMarkerConfig = marker => SCHEDULE_MARKERS[marker] || null;
        ${extractFunction(pageSource, 'scheduleMarkerOtherSegments')}
        ${extractFunction(pageSource, 'scheduleMarkerTargetEntry')}
        return scheduleMarkerTargetEntry;`);
    const target = factory({ normalizeProfessionKey, StaffState: { shiftPreferences: { 7: [] } }, staff, asked, pick });
    return { run: () => target('day', 7, '2026-12-18', cell, entry), asked };
}

test('Г16: the marker asks a two-profession person once per row and keeps the other profession\'s block', async () => {
    const staff = { role_type: 'waiter', secondary: ['wardrobe'] };
    const entry = { status: 'working', segments: [segment('waiter', '10:00', '15:00')] };
    const cell = { dataset: { scheduleProfession: 'wardrobe', scheduleDepartment: 'service' } };
    const { run, asked } = markerHarness({ entry, staff, cell, pick: 'wardrobe' });
    const first = await run();
    assert.deepEqual(asked, [{ professions: ['wardrobe', 'waiter'], preferred: 'wardrobe' }]);
    assert.deepEqual(first.entry.segments.map(item => [item.professionKey, item.shiftStart]),
        [['waiter', '10:00'], ['wardrobe', '15:30']]);
    await run();
    assert.equal(asked.length, 1, 'the choice is remembered for this row while the marker is on');
});

test('Г16: a cancelled profession choice leaves the cell alone; one profession needs no question', async () => {
    const cell = { dataset: { scheduleProfession: 'waiter', scheduleDepartment: 'hall' } };
    const cancelled = markerHarness({ entry: null, staff: { role_type: 'waiter', secondary: ['wardrobe'] }, cell, pick: null });
    assert.match((await cancelled.run()).error, /професію не вибрано/);
    const single = markerHarness({ entry: null, staff: { role_type: 'waiter' }, cell, pick: null });
    const result = await single.run();
    assert.equal(single.asked.length, 0);
    assert.deepEqual(result.entry.segments.map(item => item.professionKey), ['waiter']);
});
