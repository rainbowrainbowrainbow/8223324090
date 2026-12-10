'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { appendManualAnimatorLine, nextManualAnimatorName } = require('../services/manualAnimatorLine');

function fakePool(initialRows = [], options = {}) {
    const rows = initialRows.map(row => ({ ...row }));
    let pendingLock = Promise.resolve();
    let failCommitAfterApply = Boolean(options.failCommitAfterApply);
    return {
        rows,
        async connect() {
            let unlock = null;
            return {
                async query(sql, values = []) {
                    if (sql === 'BEGIN') return { rows: [] };
                    if (sql.includes('pg_advisory_xact_lock')) {
                        const prior = pendingLock;
                        pendingLock = new Promise(resolve => { unlock = resolve; });
                        await prior;
                        return { rows: [] };
                    }
                    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
                        unlock?.();
                        if (sql === 'COMMIT' && failCommitAfterApply) {
                            failCommitAfterApply = false;
                            throw new Error('COMMIT response lost');
                        }
                        return { rows: [] };
                    }
                    if (sql.startsWith('SELECT line_id, name, color FROM lines_by_date')) {
                        return { rows: rows.filter(row => row.business_context === values[0]
                            && row.date === values[1] && row.line_id === values[2]) };
                    }
                    if (sql.includes('INSERT INTO lines_by_date')) {
                        rows.push({ business_context: values[0], date: values[1], line_id: values[2],
                            name: values[3], color: values[4], from_sheet: false });
                        return { rows: [] };
                    }
                    throw new Error(`Unexpected query: ${sql}`);
                },
                release() {}
            };
        }
    };
}

const date = '2026-10-02';
const key1 = '11111111-1111-4111-8111-111111111111';
const key2 = '22222222-2222-4222-8222-222222222222';
const key3 = '33333333-3333-4333-8333-333333333333';
function currentDateLines(pool) {
    return async () => pool.rows.filter(row => row.business_context === 'event_genix' && row.date === date)
        .map(row => ({ id: row.line_id, name: row.name }));
}

test('manual animator names fill a free slot without changing existing lines', () => {
    assert.equal(nextManualAnimatorName([{ name: 'Аніматор 1' }, { name: 'Аніматор 3' }]).name, 'Аніматор 2');
});

test('concurrent additions append distinct lines, replay is idempotent, and reload sees persistent rows', async () => {
    const pool = fakePool([
        { business_context: 'event_genix', date, line_id: 'existing', name: 'Аніматор 1', color: '#123456', from_sheet: false },
        { business_context: 'dar', date, line_id: 'dar-existing', name: 'Аніматор 2', color: '#abcdef', from_sheet: false }
    ]);
    const options = { getLines: currentDateLines(pool) };
    const [first, second] = await Promise.all([
        appendManualAnimatorLine(pool, date, key1, options),
        appendManualAnimatorLine(pool, date, key2, options)
    ]);
    assert.equal(first.created, true);
    assert.equal(second.created, true);
    assert.deepEqual([first.line.name, second.line.name].sort(), ['Аніматор 2', 'Аніматор 3']);
    const repeat = await appendManualAnimatorLine(pool, date, key1, options);
    assert.equal(repeat.created, false);
    assert.deepEqual(repeat.line, first.line);
    const later = await appendManualAnimatorLine(pool, date, key3, options);
    assert.equal(later.line.name, 'Аніматор 4');
    assert.equal(pool.rows.length, 5);
    assert.deepEqual(pool.rows.find(row => row.line_id === 'existing'), {
        business_context: 'event_genix', date, line_id: 'existing',
        name: 'Аніматор 1', color: '#123456', from_sheet: false
    });
    assert.equal(pool.rows.find(row => row.line_id === 'dar-existing').name, 'Аніматор 2');
    assert.deepEqual((await currentDateLines(pool)()).map(line => line.name).sort(),
        ['Аніматор 1', 'Аніматор 2', 'Аніматор 3', 'Аніматор 4']);
});

test('same request ID in concurrent requests creates only one row', async () => {
    const pool = fakePool();
    const options = { getLines: currentDateLines(pool) };
    const outcomes = await Promise.all([
        appendManualAnimatorLine(pool, date, key1, options),
        appendManualAnimatorLine(pool, date, key1, options)
    ]);
    assert.deepEqual(outcomes.map(outcome => outcome.created).sort(), [false, true]);
    assert.equal(pool.rows.length, 1);
});

test('retry after an ambiguous COMMIT response returns the already committed line', async () => {
    const pool = fakePool([], { failCommitAfterApply: true });
    const options = { getLines: currentDateLines(pool) };
    await assert.rejects(appendManualAnimatorLine(pool, date, key1, options), /COMMIT response lost/);
    assert.equal(pool.rows.length, 1);
    const replay = await appendManualAnimatorLine(pool, date, key1, options);
    assert.equal(replay.created, false);
    assert.equal(replay.line.id, pool.rows[0].line_id);
    assert.equal(pool.rows.length, 1);
});

test('invalid request ID fails before obtaining a database client', async () => {
    const pool = { connect() { throw new Error('must not connect'); } };
    await assert.rejects(appendManualAnimatorLine(pool, date, 'bad-id'), error => error.statusCode === 400);
});

test('direct manual-line route is retired in favor of ParkRozvag approval', async () => {
    const router = require('../routes/lines');
    const handler = router.stack.find(layer => layer.route?.path === '/:date/manual').route.stack[0].handle;
    async function statusFor(user, { context = 'event_genix', view = 'animators', requestDate = date } = {}) {
        const req = { user, params: { date: requestDate }, body: {},
            query: { businessContext: context, timelineView: view }, headers: {} };
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(payload) { this.body = payload; return this; }
        };
        await handler(req, res);
        return res.statusCode;
    }
    assert.equal(await statusFor({ role: 'manager' }, { requestDate: 'invalid' }), 400);
    assert.equal(await statusFor({ role: 'manager' }), 410);
    assert.equal(await statusFor({ role: 'animator' }), 410);
});

function loadManualLineBindingPlanner() {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'settings.js'), 'utf8');
    const start = source.indexOf('function isManualTimelineLine(line)');
    const end = source.indexOf('function syncManualLineBindControls(');
    assert.ok(start > 0 && end > start, 'manual line binding planner block must exist in js/settings.js');
    const context = vm.createContext({});
    vm.runInContext(`${source.slice(start, end)}
this.api = { isManualTimelineLine, isStaffShiftTimelineLine, planManualLineBinding };`, context);
    const plain = value => JSON.parse(JSON.stringify(value));
    return {
        isManualTimelineLine: line => context.api.isManualTimelineLine(line),
        isStaffShiftTimelineLine: line => context.api.isStaffShiftTimelineLine(line),
        planManualLineBinding: (...args) => plain(context.api.planManualLineBinding(...args))
    };
}

const bindManualLine = { id: 'manual_animator_1794651201790_2026-12-12', name: 'Ручний аніматор 1', source: 'manual', assignmentAllowed: true };
const bindStaffLine = {
    id: '932', name: 'Валерія Дар', staffId: 932, source: 'hr_shift_segments', assignmentAllowed: true, isUnavailable: false,
    shiftStart: '14:00', shiftEnd: '18:00', availabilityWindows: [{ start: '14:00', end: '18:00', segmentId: 1604 }]
};

test('manual line binding offers only manual rows and working staff rows', () => {
    const { isManualTimelineLine, isStaffShiftTimelineLine } = loadManualLineBindingPlanner();
    assert.equal(isManualTimelineLine(bindManualLine), true);
    assert.equal(isManualTimelineLine(bindStaffLine), false);
    assert.equal(isManualTimelineLine({ ...bindManualLine, source: 'staff_schedule_orphan', assignmentAllowed: false }), false);
    assert.equal(isStaffShiftTimelineLine(bindStaffLine), true);
    assert.equal(isStaffShiftTimelineLine(bindManualLine), false);
    assert.equal(isStaffShiftTimelineLine({ ...bindStaffLine, assignmentAllowed: false, isUnavailable: true, orphaned: true }), false);
});

test('manual line binding moves bookings inside the shift and keeps the rest on the manual row', () => {
    const { planManualLineBinding } = loadManualLineBindingPlanner();
    const bookings = [
        { id: 'BK-1', lineId: bindManualLine.id, time: '17:00', duration: 15, label: 'Пін+свій', status: 'confirmed' },
        { id: 'BK-2', lineId: bindManualLine.id, time: '16:00', duration: 60, label: 'КВ7(60)', status: 'confirmed' },
        { id: 'BK-3', lineId: bindManualLine.id, time: '17:45', duration: 60, label: 'АН(60)', status: 'confirmed' },
        { id: 'BK-4', lineId: bindManualLine.id, time: '15:00', duration: 30, label: 'Скасоване', status: 'cancelled' },
        { id: 'BK-5', lineId: '748', time: '16:00', duration: 90, label: 'Мафія(90)', status: 'confirmed' }
    ];
    const plan = planManualLineBinding(bindManualLine.id, bindStaffLine, bookings);
    assert.deepEqual(plan.source.map(booking => booking.id), ['BK-2', 'BK-1', 'BK-3']);
    assert.deepEqual(plan.movable.map(booking => booking.id), ['BK-2', 'BK-1']);
    assert.deepEqual(plan.blocked.map(item => [item.booking.id, item.reason]), [['BK-3', 'outside_shift']]);
    assert.match(plan.blocked[0].message, /14:00–18:00/);
});

test('manual line binding refuses to overlap a booking already on the staff row', () => {
    const { planManualLineBinding } = loadManualLineBindingPlanner();
    const bookings = [
        { id: 'BK-1', lineId: bindManualLine.id, time: '16:00', duration: 60, label: 'КВ7(60)' },
        { id: 'BK-2', lineId: bindManualLine.id, time: '17:00', duration: 15, label: 'Пін' },
        { id: 'BK-9', lineId: bindStaffLine.id, time: '16:30', duration: 30, label: 'Чужа' }
    ];
    const plan = planManualLineBinding(bindManualLine.id, bindStaffLine, bookings);
    assert.deepEqual(plan.movable.map(booking => booking.id), ['BK-2']);
    assert.deepEqual(plan.blocked.map(item => [item.booking.id, item.reason]), [['BK-1', 'overlap']]);
});
