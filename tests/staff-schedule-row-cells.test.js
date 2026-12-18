'use strict';

// Option A (2026-12-18): every profession row of the schedule manages only its own shift.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pageSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'staff-page.js'), 'utf8').replace(/\r\n/g, '\n');

function extractFunction(name) {
    const start = pageSource.search(new RegExp(`(async )?function ${name}\\(`));
    assert.ok(start >= 0, `${name} exists`);
    return pageSource.slice(start, pageSource.indexOf('\n}\n', start) + 2);
}

const GROUPS = { waiter: 'cafe', barista: 'cafe', trampoline_instructor: 'trampolines' };
const LABELS = { waiter: 'Офіціант', barista: 'Бариста', trampoline_instructor: 'Батути' };

function build(names, result, departments = ['cafe', 'trampolines']) {
    return new Function('deps', `
        const { GROUPS, LABELS, departments } = deps;
        const normalizeProfessionKey = value => String(value || '').trim().toLowerCase();
        const professionLabel = key => LABELS[key] || key;
        const schedulePlanIsWorkingStatus = status => ['working', 'remote'].includes(status);
        const scheduleCanonicalDisplayGroupKey = () => departments[0];
        const staffScheduleDepartmentKeys = () => departments;
        const scheduleProfessionDisplayGroupKey = key => GROUPS[key] || '';
        const scheduleProfessionKeyForDepartment = (staff, department) => department === 'cafe' ? 'waiter' : 'trampoline_instructor';
        const canManageStaffScheduleRecord = () => true;
        const normalizeSchedulePlanTime = value => /^\\d\\d:\\d\\d/.test(String(value || '')) ? String(value).slice(0, 5) : '';
        const toMinutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
        const scheduleSegmentAbsoluteBounds = segment => {
            if (!segment.shiftStart || !segment.shiftEnd) return null;
            const start = toMinutes(segment.shiftStart) + (segment.startDayOffset || 0) * 1440;
            const end = toMinutes(segment.shiftEnd) + (segment.endDayOffset || 0) * 1440;
            return { start, end: end <= start ? end + 1440 : end };
        };
        const scheduleMinutesToTime = value => String(Math.floor(value % 1440 / 60)).padStart(2, '0') + ':' + String(value % 60).padStart(2, '0');
        const scheduleEntrySegmentsForUi = entry => (entry?.segments || []).map(segment => ({
            workMode: 'regular', additionalRoles: [], ...segment,
            additionalProfessionKeys: (segment.additionalRoles || []).map(role => role.professionKey)
        }));
        ${names.map(extractFunction).join('\n')}
        return ${result};`)({ GROUPS, LABELS, departments });
}

const block = (id, professionKey, shiftStart, shiftEnd, extra = {}) => ({ id, professionKey, shiftStart, shiftEnd, ...extra });
const day = (...segments) => ({ status: 'working', segments });
const cell = department => ({ dataset: { date: '2026-12-19', scheduleDepartment: department,
    scheduleProfession: department === 'cafe' ? 'waiter' : 'trampoline_instructor' } });
const staff = { id: 7, role_type: 'waiter' };
const quickTarget = (...departments) => build(['scheduleRowProfessionMatcher', 'scheduleCellQuickDialogTarget'],
    'scheduleCellQuickDialogTarget', departments.length ? departments : undefined);

test('bug 1: an empty cell of another profession row opens an add form, never the existing shift', () => {
    const target = quickTarget()(staff, day(block(1, 'trampoline_instructor', '11:00', '15:00')), cell('cafe'));
    assert.equal(target.segment, undefined, 'the trampoline shift is not handed over for editing');
    assert.equal(target.professionKey, 'waiter');
    assert.equal(target.department, 'cafe');
});

test('bug 2: the trampoline row never opens the barista shift', () => {
    const target = quickTarget()(staff, day(block(1, 'barista', '10:00', '14:00')), cell('trampolines'));
    assert.equal(target.segment, undefined);
    assert.equal(target.professionKey, 'trampoline_instructor');
});

test('bug 3: tapping a profession pill alone does not block «Детальніше»', () => {
    const dialog = extractFunction('chooseFreelanceStaff');
    const guard = dialog.slice(dialog.indexOf('const unsavedHours'), dialog.indexOf('openEditModal(', dialog.indexOf('const unsavedHours')));
    assert.ok(guard.includes('hoursEdited'), 'typed hours stay protected');
    assert.doesNotMatch(guard, /form\.elements\.profession\.value !== original\.professionKey/);
});

test('three segments across two rows: every row opens its own, a tapped segment wins', () => {
    const entry = day(block(1, 'waiter', '11:00', '14:00'), block(2, 'trampoline_instructor', '14:00', '17:00'), block(3, 'waiter', '17:00', '20:00'));
    const target = quickTarget();
    assert.equal(target(staff, entry, cell('cafe')).segment.id, 1);
    assert.equal(target(staff, entry, cell('cafe'), 3).segment.id, 3);
    assert.equal(target(staff, entry, cell('trampolines')).segment.id, 2);
    assert.equal(target(staff, entry, cell('cafe'), 99), null, 'an unknown segment goes to the full plan');
});

test('waiter and barista share one row and open with their own profession', () => {
    const entry = day(block(1, 'barista', '10:00', '14:00'));
    const target = quickTarget('cafe')(staff, entry, cell('cafe'));
    assert.equal(target.segment.id, 1);
    assert.equal(target.professionKey, 'barista');
});

test('freelance, combined and replacement work of another row does not stop adding here', () => {
    const target = quickTarget();
    const freelance = block(1, 'trampoline_instructor', '11:00', '15:00', { workMode: 'freelance' });
    const combined = block(2, 'trampoline_instructor', '11:00', '15:00', { additionalRoles: [{ professionKey: 'barista', compensationMode: 'paid_hourly' }] });
    for (const other of [freelance, combined]) {
        assert.equal(target(staff, day(other), cell('cafe')).segment, undefined);
        assert.equal(target(staff, day(other), cell('trampolines')), null, 'its own row keeps the full plan');
    }
    const replacement = { ...day(block(3, 'trampoline_instructor', '11:00', '15:00')), original_staff_id: 9 };
    assert.equal(target(staff, replacement, cell('cafe')).professionKey, 'waiter');
    assert.equal(target(staff, replacement, cell('trampolines')), null);
});

const FIT = ['scheduleBusyIntervals', 'scheduleFitShiftChoices'];
const typical = (startTime, endTime, extra = {}) => ({ startTime, endTime, label: 'x', tag: 'типова', typical: true, hint: '', ...extra });
const hours = choices => choices.map(choice => `${choice.startTime}-${choice.endTime}`);

test('an empty day offers the full shift and both halves for any profession', () => {
    const choices = build([...FIT, 'scheduleShortTimeRange', 'scheduleCompactTimePair', 'scheduleCompactSegmentTime'], 'scheduleFitShiftChoices')([typical('11:00', '20:00')], []);
    assert.deepEqual(hours(choices), ['11:00-20:00', '11:00-15:30', '15:30-20:00']);
    assert.deepEqual(choices.slice(1).map(choice => choice.tag), ['пів зміни', 'пів зміни']);
    assert.equal(choices[1].label, '11:00–15:30');
    assert.ok(!choices.some(choice => /оплат/i.test(choice.tag + choice.hint)), 'a half shift is never called half pay');
});

test('busy hours leave only free suggestions', () => {
    const suggest = build([...FIT, 'scheduleShortTimeRange', 'scheduleCompactTimePair', 'scheduleCompactSegmentTime'], 'scheduleFitShiftChoices');
    const waiter = block(1, 'waiter', '11:00', '14:00');
    const trampolines = block(2, 'trampoline_instructor', '14:00', '17:00');
    const last = suggest([typical('11:00', '20:00')], [waiter, trampolines]);
    assert.deepEqual(hours(last), ['17:00-20:00']);
    assert.equal(last[0].label, '17–20');
    assert.equal(last[0].tag, 'вільний час');
    assert.equal(hours(suggest([typical('11:00', '20:00')], [block(1, 'waiter', '11:00', '15:30')]))[0], '15:30-20:00');
    assert.deepEqual(suggest([typical('11:00', '20:00')], [block(1, 'waiter', '09:00', '21:00')]), [], 'a full day offers nothing');
    assert.deepEqual(hours(suggest([typical('11:00', '20:00'), typical('10:00', '14:00', { typical: false, tag: 'вихідний' })],
        [block(1, 'waiter', '14:00', '20:00')])), ['11:00-14:00', '10:00-14:00']);
});

const GAP = ['scheduleGapParts', 'scheduleShortTimeRange', 'scheduleCompactTimePair', 'scheduleCompactSegmentTime'];
test('a gap filled with other work names the work; a real hole stays a pause', () => {
    const parts = build(GAP, 'scheduleGapParts');
    const first = block(1, 'waiter', '11:00', '14:00');
    const last = block(3, 'waiter', '17:00', '20:00');
    assert.deepEqual(parts(first, last, [first, block(2, 'trampoline_instructor', '14:00', '17:00'), last]), ['Батути 14–17']);
    assert.deepEqual(parts(first, last, [first, block(2, 'trampoline_instructor', '14:00', '16:00'), last]), ['Батути 14–16', 'пауза 16–17']);
    assert.deepEqual(parts(first, last, [first, last]), ['пауза 14–17']);
    assert.deepEqual(parts(block(1, 'waiter', '11:00', '14:30'), last), ['пауза 14:30–17:00'], 'no day data falls back to a pause');
});

test('«У графіку» names hours and profession of every segment', () => {
    const summary = build(['scheduleDaySegmentsSummary', 'scheduleSegmentRolesLabel', 'scheduleSegmentShortLabel', 'scheduleCompactTimePair', 'scheduleCompactSegmentTime'], 'scheduleDaySegmentsSummary');
    const normalize = segment => ({ ...segment, additionalProfessionKeys: segment.additional || [] });
    assert.equal(summary([block(1, 'waiter', '11:00', '14:00'), block(2, 'trampoline_instructor', '14:00', '17:00')].map(normalize)), '11–14 Офіціант · 14–17 Батути');
    assert.equal(summary([block(1, 'waiter', '15:30', '20:00', { additional: ['barista'] })].map(normalize)), '15:30–20:00 Офіціант + Бариста');
});

test('an overlap blocker is explained in plain Ukrainian', () => {
    const explain = build(['scheduleCombinationBlockerText'], 'scheduleCombinationBlockerText');
    for (const reason of ['Години перетинаються понад два блоки', 'Не працює для нічних блоків', 'Блок уже має оплачувану додаткову професію',
        'Блок уже містить додаткові ролі', 'перерву 30 хв неможливо помістити']) {
        const text = explain(reason);
        assert.ok(text.length > 20);
        assert.doesNotMatch(text, /блок|сегмент|HR_/i);
    }
    assert.match(explain(''), /Змініть години/);
});

test('the brush and the eraser never touch work of another row', async () => {
    const run = async (marker, department, segments) => {
        const entry = segments.length ? { ...day(...segments), note: 'день' } : null;
        const calls = [];
        const messages = [];
        // The page functions live inside the closure so they read these stubs.
        const pageFunctions = ['scheduleRowProfessionMatcher', 'scheduleMarkerOtherSegments', 'scheduleMarkerTargetEntry',
            'scheduleMarkerSegmentPayload', 'scheduleMarkerBulkEntry', 'scheduleMarkerProtection', 'applyScheduleMarkerToCell']
            .map(extractFunction).join('\n');
        const apply = build([], `((marker, entry, calls, messages) => {
            const ScheduleMarkerState = { marker, undo: [], changed: 0 };
            const StaffState = { schedule: { '7_2026-12-19': entry } };
            const SCHEDULE_MARKER_EMPTY_VERSION = 'empty';
            const scheduleMarkerProfessionChoices = new Map();
            const document = { querySelector: () => null };
            const person = { id: 7, role_type: 'waiter' };
            const scheduleStaffById = () => person;
            const staffProfessionKeys = () => ['waiter', 'trampoline_instructor'];
            const isScheduleableStaffForUi = () => true;
            const scheduleDayLockedForClient = () => false;
            const scheduleMarkerAttendanceFact = () => null;
            const isReplacementEntry = () => false;
            const scheduleMarkerConfig = value => value === 'erase' ? { erase: true, label: 'Гумка' } : { status: 'working', label: 'Власні' };
            const scheduleMarkerCustomTimes = () => ({ start: '17:00', end: '20:00' });
            const normalizeScheduleSegmentForUi = segment => segment;
            const chooseScheduleMarkerProfession = async (staff, professions, preferred) => preferred;
            const scheduleMarkerClearGuard = () => ({});
            const scheduleMarkerVersion = () => 'v';
            const scheduleMarkerRestoreEntry = () => null;
            const scheduleMarkerSameAsCurrent = () => false;
            const schedulePlanMetrics = segments => ({ envelopeStart: segments[0].shiftStart, envelopeEnd: segments.at(-1).shiftEnd });
            const scheduleMarkerCellLabel = () => 'QA';
            const scheduleRangeDataReady = () => true;
            const scheduleMarkerAvailable = () => true;
            const scheduleCommittedRangeKey = () => 'range';
            const scheduleBrushOpen = () => false;
            const scheduleSegmentTimeLabel = segment => segment.shiftStart + '–' + segment.shiftEnd;
            const setScheduleMarkerMessage = text => messages.push(text);
            const renderSchedule = () => {};
            const renderScheduleMarkerBar = () => {};
            const refreshScheduleMarkerCell = async () => null;
            const bulkSaveSchedule = async entries => { calls.push(entries); return { success: false, error: 'stop' }; };
            const scheduleableStaffErrorMessage = result => result.error;
            ${pageFunctions}
            return applyScheduleMarkerToCell;
        })`)(marker, entry, calls, messages);
        const target = { dataset: { staff: '7', ...cell(department).dataset },
            classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {} };
        await apply(target);
        return { saved: calls[0]?.[0] || null, message: messages.at(-1) || '' };
    };
    const waiter = block(1, 'waiter', '11:00', '14:00');
    const trampoline = block(2, 'trampoline_instructor', '10:00', '15:00', { note: 'QA', breakMinutes: 30 });
    const freelance = block(3, 'trampoline_instructor', '14:00', '17:00', { workMode: 'freelance' });
    const combined = block(4, 'trampoline_instructor', '10:00', '15:00', { additionalRoles: [{ professionKey: 'barista', compensationMode: 'paid_hourly' }] });

    // Work in another row only: the eraser writes nothing, painting keeps it without «Перезаписувати».
    const empty = await run('erase', 'cafe', [trampoline]);
    assert.equal(empty.saved, null);
    assert.match(empty.message, /у цьому рядку порожньо/);
    const painted = await run('custom', 'cafe', [trampoline]);
    assert.deepEqual(painted.saved.segments.map(item => [item.professionKey, item.shiftStart, item.shiftEnd, item.breakMinutes, item.note]), [
        ['trampoline_instructor', '10:00', '15:00', 30, 'QA'],
        ['waiter', '17:00', '20:00', 0, null]
    ]);
    // Own work still needs the explicit «Перезаписувати», and the eraser still clears it.
    const own = await run('custom', 'cafe', [waiter]);
    assert.equal(own.saved, null);
    assert.match(own.message, /Перезаписувати/);
    assert.equal((await run('erase', 'cafe', [waiter])).saved.clear, true);
    // Freelance, a paid combination and several blocks are never changed by the brush, in any row.
    for (const [segments, reason] of [[[freelance], /фріланс/], [[combined], /суміщення/],
        [[waiter, freelance], /фріланс/], [[waiter, combined], /суміщення/], [[waiter, trampoline], /кілька блоків/]]) {
        for (const marker of ['erase', 'custom']) {
            for (const department of ['cafe', 'trampolines']) {
                const result = await run(marker, department, segments);
                assert.equal(result.saved, null);
                assert.match(result.message, reason);
            }
        }
    }
});
