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

// --- Automatic absorb of manual animator rows by newly scheduled staff ---

const { planManualAnimatorAbsorb, absorbManualAnimatorLines } = require('../services/manualAnimatorAbsorb');

const absorbDate = '2026-12-12';
// 2026-12-11 12:00 in Kyiv: the day before the 12.12 timeline.
const absorbNow = { now: new Date('2026-12-11T10:00:00Z') };
const manualOne = { id: 'manual_animator_1794651201790_2026-12-12', name: 'Ручний аніматор 1', source: 'manual', assignmentAllowed: true };
const manualTwo = { id: 'manual_animator_1794651277805_2026-12-12', name: 'Ручний аніматор 2', source: 'manual', assignmentAllowed: true };
const staffLine = (id, name, start, end) => ({
    id: String(id), name, staffId: id, source: 'hr_shift_segments', assignmentAllowed: true, isUnavailable: false,
    shiftStart: start, shiftEnd: end, availabilityWindows: [{ start, end, segmentId: id }]
});
const zhenya = staffLine(748, 'Пасенко Женя', '10:00', '20:00');
const valeria = staffLine(932, 'Валерія Дар', '14:00', '18:00');
const liza = staffLine(933, 'Ліза Дар', '14:00', '18:00');
const absorbBookings = () => [
    { id: 'BK-1909', line_id: '748', time: '12:30', duration: 90 },
    { id: 'BK-1899', line_id: '748', time: '16:00', duration: 90 },
    { id: 'BK-1910', line_id: manualOne.id, time: '16:00', duration: 60, second_animator: 'Ручний аніматор 2' },
    { id: 'BK-1912', line_id: manualOne.id, time: '17:00', duration: 15 },
    { id: 'BK-1923', line_id: manualOne.id, time: '17:45', duration: 60 },
    { id: 'BK-1911', line_id: manualTwo.id, time: '16:00', duration: 60, linked_to: 'BK-1910', second_animator: 'Ручний аніматор 2' }
];

test('absorb plan: 12.12 manual bookings go to Valeria and Liza within their shifts', () => {
    const plan = planManualAnimatorAbsorb({ lines: [zhenya, valeria, liza, manualOne, manualTwo], bookings: absorbBookings() });
    assert.deepEqual(plan.moves.map(move => [move.bookingId, move.toLineId]), [
        ['BK-1910', '932'],
        ['BK-1912', '932'],
        ['BK-1911', '933']
    ]);
    assert.deepEqual(plan.kept, [{ bookingId: 'BK-1923', lineId: manualOne.id, reason: 'no_free_shift' }]);
});

test('absorb plan: animators with their own bookings are never given placeholder work', () => {
    const plan = planManualAnimatorAbsorb({ lines: [zhenya, manualOne], bookings: absorbBookings() });
    assert.deepEqual(plan.moves, []);
    assert.equal(plan.kept.length, 3);
});

test('absorb plan: a half shift only takes the bookings inside it and keeps a row together', () => {
    const halfShift = staffLine(940, 'Півзміни', '16:00', '17:00');
    const lateShift = staffLine(941, 'Вечірня', '17:00', '20:00');
    const plan = planManualAnimatorAbsorb({
        lines: [halfShift, lateShift, manualOne],
        bookings: absorbBookings().filter(row => row.line_id === manualOne.id)
    });
    assert.deepEqual(plan.moves.map(move => [move.bookingId, move.toLineId]), [
        ['BK-1910', '940'],
        ['BK-1912', '941'],
        ['BK-1923', '941']
    ]);
    assert.deepEqual(plan.kept, []);
});

test('absorb plan: banquet, education and room bookings stay on the manual row', () => {
    const bookings = [
        { id: 'BK-A', line_id: manualOne.id, time: '14:00', duration: 30 },
        { id: 'BK-B', line_id: manualOne.id, time: '15:00', duration: 30, extra_data: { educationLesson: { id: 1 } } },
        { id: 'BK-C', line_id: manualOne.id, time: '16:00', duration: 30, extra_data: { timelineIdentity: { resourceType: 'room' } } },
        { id: 'BK-D', line_id: manualOne.id, time: '17:00', duration: 30, extra_data: { timelineIdentity: { resourceType: 'animator' } } }
    ];
    const plan = planManualAnimatorAbsorb({ lines: [valeria, manualOne], bookings, lockedIds: ['BK-A'] });
    assert.deepEqual(plan.moves.map(move => move.bookingId), ['BK-D']);
    assert.deepEqual(plan.kept.map(item => [item.bookingId, item.reason]), [
        ['BK-A', 'unsupported'], ['BK-B', 'unsupported'], ['BK-C', 'unsupported']
    ]);
});

test('absorb plan: no scheduled staff or no manual rows means nothing moves', () => {
    assert.deepEqual(planManualAnimatorAbsorb({ lines: [manualOne], bookings: absorbBookings() }).moves, []);
    assert.deepEqual(planManualAnimatorAbsorb({ lines: [valeria], bookings: absorbBookings() }).moves, []);
});

function absorbFakeClient(state, options = {}) {
    const queries = [];
    return {
        queries,
        release() {},
        async query(sql, values = []) {
            queries.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
            if (options.failOn && sql.includes(options.failOn)) throw new Error(`fake failure: ${options.failOn}`);
            if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ROLLBACK TO)/.test(sql.trim())) return { rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes('FROM settings WHERE key')) return { rows: state.mode ? [{ value: state.mode }] : [] };
            if (sql.includes('FROM lines_by_date l') && sql.trim().startsWith('SELECT l.line_id')) {
                return { rows: state.manualIds.filter(id => state.bookings.some(row => row.line_id === id)).map(line_id => ({ line_id })) };
            }
            if (sql.includes('FROM bookings b WHERE b.date = $1')) return { rows: state.bookings.map(row => ({ ...row, date: absorbDate })) };
            if (sql.includes('banquet_group_bookings')) return { rows: [] };
            if (sql.includes('FROM bookings b WHERE b.id = $1')) {
                const row = state.bookings.find(item => item.id === values[0]);
                return { rows: row ? [{ ...row, date: absorbDate }] : [] };
            }
            if (sql.startsWith('UPDATE bookings SET line_id')) {
                const row = state.bookings.find(item => item.id === values[0]);
                Object.assign(row, { line_id: values[1], extra_data: values[2], second_animator: values[3] });
                return { rows: [{ ...row }] };
            }
            if (sql.startsWith('UPDATE bookings SET second_animator')) {
                const row = state.bookings.find(item => item.id === values[0]);
                Object.assign(row, { second_animator: values[1], extra_data: values[2] });
                return { rows: [{ ...row }] };
            }
            if (sql.includes('FROM history') && sql.includes('fingerprint')) {
                const last = state.history.filter(row => row.action === values[1] && row.date === values[2]).at(-1);
                return { rows: last ? [{ fingerprint: last.fingerprint }] : [] };
            }
            if (sql.includes('INSERT INTO history')) {
                state.history.push({ action: values[1], ...JSON.parse(values[3]) });
                return { rows: [] };
            }
            if (sql.trim().startsWith('DELETE FROM lines_by_date')) {
                const removed = values[1].filter(id => !state.bookings.some(row => row.line_id === id));
                state.manualIds = state.manualIds.filter(id => !removed.includes(id));
                return { rows: removed.map(line_id => ({ line_id })) };
            }
            throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
        }
    };
}

function withPatchedBooking(patch, run) {
    const booking = require('../services/booking');
    const saved = {};
    for (const key of Object.keys(patch)) { saved[key] = booking[key]; booking[key] = patch[key]; }
    return Promise.resolve().then(run).finally(() => Object.assign(booking, saved));
}

test('absorb run: moves 12.12 bookings, repoints the linked second animator and removes the emptied row', async () => {
    const state = { mode: 'on', manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
    const client = absorbFakeClient(state);
    const conflicts = [];
    const result = await withPatchedBooking({
        getAnimatorTimelineLines: async () => [zhenya, valeria, liza,
            ...[manualOne, manualTwo].filter(line => state.manualIds.includes(line.id))],
        lockBookingConflictResources: async () => [],
        checkServerConflicts: async (db, date, lineId, time, duration, id) => {
            conflicts.push([lineId, id]);
            return { overlap: false };
        }
    }, () => absorbManualAnimatorLines(absorbDate, client, absorbNow));

    assert.deepEqual(result.absorbedBookingIds, ['BK-1910', 'BK-1912', 'BK-1911']);
    assert.deepEqual(result.removedManualLineIds, [manualTwo.id]);
    assert.deepEqual(conflicts, [['932', 'BK-1910'], ['932', 'BK-1912'], ['933', 'BK-1911']]);
    const byId = Object.fromEntries(state.bookings.map(row => [row.id, row]));
    assert.equal(byId['BK-1910'].line_id, '932');
    assert.equal(byId['BK-1911'].line_id, '933');
    assert.equal(byId['BK-1911'].second_animator, 'Ліза Дар');
    assert.equal(byId['BK-1910'].second_animator, 'Ліза Дар');
    assert.equal(byId['BK-1923'].line_id, manualOne.id);
    assert.equal(byId['BK-1899'].line_id, '748');
    assert.deepEqual(state.manualIds, [manualOne.id]);
    assert.deepEqual(state.history.map(row => row.action), [
        'booking_manual_animator_absorbed',
        'booking_manual_animator_absorbed',
        'booking_manual_animator_absorbed',
        'manual_animator_line_absorbed_removed'
    ]);
    const childMove = state.history.find(row => row.bookingId === 'BK-1911');
    assert.equal(childMove.rollback.previousSecondAnimator, 'Ручний аніматор 2');
    assert.equal(childMove.rollback.rootBookingId, 'BK-1910');
    assert.equal(childMove.rollback.rootPreviousSecondAnimator, 'Ручний аніматор 2');
    assert.equal(state.history.at(-1).lineId, manualTwo.id);
    assert.ok(client.queries[0].startsWith('SAVEPOINT'));
    assert.ok(client.queries.at(-1).startsWith('RELEASE'));
});

test('absorb run: a server conflict keeps that booking on its manual row', async () => {
    const state = { mode: 'on', manualIds: [manualTwo.id], bookings: absorbBookings().filter(row => row.line_id === manualTwo.id || row.line_id === '748'), history: [] };
    const result = await withPatchedBooking({
        getAnimatorTimelineLines: async () => [zhenya, liza, manualTwo],
        lockBookingConflictResources: async () => [],
        checkServerConflicts: async () => ({ overlap: true, unavailable: true })
    }, () => absorbManualAnimatorLines(absorbDate, absorbFakeClient(state), absorbNow));
    assert.deepEqual(result.absorbedBookingIds, []);
    assert.deepEqual(result.absorbKept, [{ bookingId: 'BK-1911', lineId: manualTwo.id, reason: 'outside_shift' }]);
    assert.equal(state.bookings.find(row => row.id === 'BK-1911').line_id, manualTwo.id);
    assert.deepEqual(state.manualIds, [manualTwo.id]);
});

test('absorb run never throws into the roster save and rolls back to its savepoint', async () => {
    const state = { mode: 'on', manualIds: [manualOne.id], bookings: absorbBookings(), history: [] };
    const client = absorbFakeClient(state, { failOn: 'FROM lines_by_date l' });
    const result = await absorbManualAnimatorLines(absorbDate, client, absorbNow);
    assert.deepEqual(result.absorbedBookingIds, []);
    assert.ok(client.queries.some(query => query.startsWith('ROLLBACK TO SAVEPOINT')));
    assert.equal(state.bookings.find(row => row.id === 'BK-1910').line_id, manualOne.id);
});

const absorbRoster = state => async () => [zhenya, valeria, liza,
    ...[manualOne, manualTwo].filter(line => state.manualIds.includes(line.id))];

test('absorb switch: dry_run records the plan in history and moves nothing', async () => {
    const state = { mode: 'dry_run', manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
    const result = await withPatchedBooking({
        getAnimatorTimelineLines: absorbRoster(state),
        lockBookingConflictResources: async () => { throw new Error('dry_run must not lock'); },
        checkServerConflicts: async () => { throw new Error('dry_run must not check'); }
    }, () => absorbManualAnimatorLines(absorbDate, absorbFakeClient(state), absorbNow));
    assert.equal(result.absorbMode, 'dry_run');
    assert.deepEqual(result.absorbedBookingIds, []);
    assert.deepEqual(result.absorbPlanned.map(move => move.bookingId), ['BK-1910', 'BK-1912', 'BK-1911']);
    assert.deepEqual(state.bookings, absorbBookings());
    assert.deepEqual(state.manualIds, [manualOne.id, manualTwo.id]);
    assert.deepEqual(state.history.map(row => row.action), ['booking_manual_animator_absorb_planned']);
});

test('absorb switch: off disables the step without touching rows or history', async () => {
    const state = { mode: 'off', manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
    const result = await withPatchedBooking({
        getAnimatorTimelineLines: async () => { throw new Error('off must not read the roster'); }
    }, () => absorbManualAnimatorLines(absorbDate, absorbFakeClient(state), absorbNow));
    assert.equal(result.absorbMode, 'off');
    assert.deepEqual(result.absorbedBookingIds, []);
    assert.deepEqual(state.bookings, absorbBookings());
    assert.deepEqual(state.history, []);
});

for (const stored of [null, '', 'garbage']) {
    test(`absorb switch: without an explicit 'on' (${JSON.stringify(stored)}) it stays in dry_run`, async () => {
        const state = { mode: stored, manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
        const result = await withPatchedBooking({
            getAnimatorTimelineLines: absorbRoster(state),
            lockBookingConflictResources: async () => { throw new Error('default must not lock'); },
            checkServerConflicts: async () => { throw new Error('default must not check'); }
        }, () => absorbManualAnimatorLines(absorbDate, absorbFakeClient(state), absorbNow));
        assert.equal(result.absorbMode, 'dry_run');
        assert.deepEqual(result.absorbedBookingIds, []);
        assert.deepEqual(state.bookings, absorbBookings());
        assert.deepEqual(state.history.map(row => row.action), ['booking_manual_animator_absorb_planned']);
    });
}

test('absorb window: past dates never change and today skips bookings that already started', () => {
    const { absorbTimeWindow } = require('../services/manualAnimatorAbsorb').__test;
    const now = new Date('2026-12-12T14:30:00Z'); // 16:30 in Kyiv
    assert.deepEqual(absorbTimeWindow('2026-12-11', now), { allowed: false, minStartMinutes: null });
    assert.deepEqual(absorbTimeWindow('2026-12-12', now), { allowed: true, minStartMinutes: 16 * 60 + 30 });
    assert.deepEqual(absorbTimeWindow('2026-12-13', now), { allowed: true, minStartMinutes: null });
    assert.deepEqual(absorbTimeWindow('bad', now), { allowed: false, minStartMinutes: null });
});

test('absorb run: a past date is left untouched even with mode on', async () => {
    const state = { mode: 'on', manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
    const client = absorbFakeClient(state);
    const result = await absorbManualAnimatorLines(absorbDate, client, { now: new Date('2026-12-13T08:00:00Z') });
    assert.deepEqual(result.absorbedBookingIds, []);
    assert.deepEqual(state.bookings, absorbBookings());
    assert.deepEqual(client.queries.filter(query => !/^(SAVEPOINT|RELEASE)/.test(query)), []);
});

test('absorb plan: on today only bookings that have not started move', () => {
    const plan = planManualAnimatorAbsorb({
        lines: [valeria, liza, manualOne, manualTwo], bookings: absorbBookings(), minStartMinutes: 16 * 60 + 30
    });
    assert.deepEqual(plan.moves.map(move => [move.bookingId, move.toLineId]), [['BK-1912', '932']]);
    assert.deepEqual(plan.kept.map(item => [item.bookingId, item.reason]), [
        ['BK-1910', 'started'], ['BK-1923', 'no_free_shift'], ['BK-1911', 'started']
    ]);
});

test('absorb plan: only planned statuses move', () => {
    const bookings = [
        { id: 'BK-P', line_id: manualOne.id, time: '14:00', duration: 30, status: 'preliminary' },
        { id: 'BK-C', line_id: manualOne.id, time: '15:00', duration: 30, status: 'confirmed' },
        { id: 'BK-E', line_id: manualOne.id, time: '15:30', duration: 30, status: '' },
        { id: 'BK-X', line_id: manualOne.id, time: '16:00', duration: 30, status: 'completed' }
    ];
    const plan = planManualAnimatorAbsorb({ lines: [valeria, manualOne], bookings });
    assert.deepEqual(plan.moves.map(move => move.bookingId), ['BK-P', 'BK-C', 'BK-E']);
    assert.deepEqual(plan.kept.map(item => [item.bookingId, item.reason]), [['BK-X', 'status']]);
});

test('absorb switch: dry_run writes the same plan for a date only once', async () => {
    const state = { mode: 'dry_run', manualIds: [manualOne.id, manualTwo.id], bookings: absorbBookings(), history: [] };
    const run = () => withPatchedBooking({ getAnimatorTimelineLines: absorbRoster(state) },
        () => absorbManualAnimatorLines(absorbDate, absorbFakeClient(state), absorbNow));
    await run();
    await run();
    assert.equal(state.history.length, 1);
    state.bookings = state.bookings.filter(row => row.id !== 'BK-1912');
    await run();
    assert.equal(state.history.length, 2);
    assert.notEqual(state.history[0].fingerprint, state.history[1].fingerprint);
});
