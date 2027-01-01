'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8');
const ui = read('ui.js');
const booking = read('booking.js');
const api = read('api.js');

function between(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, 'Missing source block ' + start);
    return source.slice(from, to);
}

function declaration(source, name) {
    const start = 'async function ' + name + '(';
    return between(source, start, '\n}') + '\n}';
}

// Exercise the same edit snapshot, shift, replay and HTTP response handling as
// the browser, without loading the remaining drawer or accessing a real server.
const script = new vm.Script([
    between(ui, 'function timeToMinutes(', 'function minutesToTime('),
    between(ui, 'function addMinutesToTime(', '\n}') + '\n}',
    between(ui, 'function pushUndo(action, data)', 'function setupSwipe('),
    declaration(booking, 'shiftBookingTime'),
    declaration(api, 'apiUpdateBooking'),
    declaration(api, 'apiUpdateLinkedBookingsAtomic'),
    between(booking, 'function bookingUndoLosesHiddenSum(', '\n}') + '\n}',
    'function rememberEdit(oldBooking, booking, updateResult, editPath = {kind: "single_booking_update"}) {',
    between(booking, 'const undoLosesSum = ', 'restoreTimelineDateAfterBookingSave('),
    '}'
].join('\n'));

function harness() {
    const app = { currentUser: { username: 'QA' }, selectedDate: new Date('2030-05-06T00:00:00'),
        cachedBookings: {}, undoStack: [], redoStack: [] };
    const rows = [
        { id: 'main', date: '2030-05-06', time: '13:00', duration: 60, lineId: 'a' },
        { id: 'child', date: '2030-05-06', time: '13:15', duration: 30, lineId: 'b', linkedTo: 'main' }
    ];
    const requests = [], replies = [], reads = [], history = [], notices = [], revealed = [], errors = [];
    const env = vm.createContext({
        AppState: app, CONFIG: { TIMELINE: { WEEKDAY_START: 10, WEEKEND_START: 10, WEEKEND_END: 20 } },
        document: { getElementById: () => null }, console: { warn: (...v) => errors.push(v), error: (...v) => errors.push(v) },
        closeAllModals() {}, invalidateBookingTimelineDateCache() {}, renderTimeline() {},
        showNotification: (...v) => notices.push(v), revealHiddenBooking: id => revealed.push(id),
        handleError: (...v) => errors.push(v), apiAddHistory: (...v) => history.push(v),
        async getBookingsForDate(day, options) {
            reads.push({ day: day.getDate(), force: options?.force });
            return structuredClone(rows);
        },
        API_BASE: '/api', timelineApiUrl: url => url, timelineApiPayload: payload => payload,
        getTimelineAuthHeaders: () => ({}), handleAuthError: () => false,
        apiFailureFromBody: (body, response) => ({ ...body, success: false, status: response.status }),
        async apiNetworkFetch(url, { method, body }) {
            const data = JSON.parse(body);
            requests.push({ url, method, data });
            const { status = 200, ...reply } = await replies.shift();
            if (reply.success && data.main) {
                rows[0].time = data.main.time;
                for (const child of data.linked) rows.find(row => row.id === child.id).time = child.time;
            }
            return { status, ok: status === 200, json: async () => reply };
        }
    });
    script.runInContext(env);
    return { env, app, rows, requests, replies, reads, history, notices, revealed, errors };
}

const conflict = { status: 409, conflict: true, conflictBookingId: 'busy', error: 'Зайнято' };
const ok = { success: true };

test('a saved banquet edit prevents undo and redo of unrelated older changes', async () => {
    const { env, app, requests, reads } = harness();
    const hidden = {};
    env.document.getElementById = id => ({
        classList: { toggle: (name, value) => { if (name === 'hidden') hidden[id] = value; } }
    });
    env.rememberEdit({ id: 'A' }, { id: 'A' }, { booking: { updatedAtVersion: 2 } });
    app.redoStack.push({ action: 'create', data: [{ id: 'C' }] });
    assert.equal(app.undoStack.length, 1);
    env.rememberEdit({ id: 'B' }, { id: 'B' }, { success: true }, { kind: 'banquet_booking_set' });
    assert.deepEqual(hidden, { undoBtn: true, redoBtn: true });
    assert.equal(app.undoStack.length + app.redoStack.length, 0);
    await env.handleUndo();
    await env.handleRedo();
    assert.equal(requests.length + reads.length, 0);
    env.rememberEdit({ id: 'D' }, { id: 'D' }, { booking: { updatedAtVersion: 3 } });
    assert.equal(app.undoStack.length, 1);
    assert.equal(hidden.undoBtn, false);
});

test('TL-RARE-01: one click in flight, 409 keeps shift for retry, undo and redo retain linked offsets on the original day', async () => {
    const { env, app, rows, requests, replies, reads, revealed, errors } = harness();
    replies.push(conflict, ok);
    await env.shiftBookingTime('main', 30);
    assert.equal(app.undoStack.length, 0);
    revealed.length = 0;
    await env.shiftBookingTime('main', 30);
    const entry = app.undoStack[0];
    assert.equal(entry.data.expectedTime, '13:30');
    assert.equal(entry.data.date, '2030-05-06');
    assert.equal(entry.data.minutes, -30);
    assert.deepEqual(Array.from(entry.data.linked), ['child']);
    app.selectedDate = new Date('2030-05-07T00:00:00');
    const gate = Promise.withResolvers();
    replies.push(gate.promise);
    const first = env.handleUndo();
    await env.handleUndo();
    assert.equal(requests.length, 3);
    assert.equal(app.bookingHistoryPending, true);
    assert.equal(app.undoStack[0], entry);
    gate.resolve(conflict);
    await first;
    assert.equal(app.bookingHistoryPending, false);
    assert.equal(app.undoStack[0], entry);
    assert.equal(entry.data.expectedTime, '13:30');
    assert.equal(app.redoStack.length, 0);
    assert.deepEqual(revealed, ['busy']);
    replies.push(ok, conflict, ok);
    await env.handleUndo();
    assert.deepEqual(requests[3], requests[2]);
    assert.equal(requests[3].url, '/api/bookings/main/linked-atomic');
    assert.equal(requests[3].data.historyAction, 'undo_shift');
    assert.equal(requests[3].data.historyData.shiftMinutes, -30);
    assert.deepEqual(requests[3].data.linked, [{ id: 'child', time: '13:15' }]);
    assert.equal(entry.data.expectedTime, '13:00');
    assert.equal(app.undoStack.length, 0);
    assert.equal(app.redoStack[0], entry);
    await env.handleRedo();
    assert.equal(app.redoStack[0], entry);
    assert.equal(entry.data.expectedTime, '13:00');
    await env.handleRedo();
    assert.deepEqual(requests[5], requests[4]);
    assert.equal(requests[5].data.historyAction, 'shift');
    assert.equal(requests[5].data.historyData.shiftMinutes, 30);
    assert.deepEqual(rows.map(row => row.time), ['13:30', '13:45']);
    assert.equal(entry.data.expectedTime, '13:30');
    assert.equal(app.undoStack[0], entry);
    assert.equal(app.redoStack.length, 0);
    assert.ok(reads.every(read => read.day === 6 && read.force === true));
    assert.deepEqual(errors, []);
});

test('TL-RARE-01: do not apply a relative shift to a rescheduled booking or a missing child', async () => {
    const { env, app, rows, requests, replies, notices } = harness();
    replies.push(ok);
    await env.shiftBookingTime('main', 30);
    rows[0].time = '15:00';
    await env.handleUndo();
    assert.equal(notices.at(-1)[1], 'error');
    rows[0].time = '13:30';
    rows.pop();
    await env.handleUndo();
    assert.equal(notices.at(-1)[1], 'error');
    assert.equal(requests.length, 1);
    assert.equal(app.undoStack.length, 1);
    assert.equal(app.redoStack.length, 0);
    assert.equal(app.bookingHistoryPending, false);
});

test('TL-RARE-03: edit replay uses the last confirmed version, including retry after 409 and a double click', async () => {
    const { env, app, requests, replies, history, errors } = harness();
    const version = n => ({ updatedAt: '2030-05-06T13:00:0' + n + '.001Z', updatedAtVersion: 'v' + n });
    const old = { id: 'main', notes: 'before', ...version(1) };
    const updated = { id: 'main', notes: 'after', ...version(1) };
    // Undo restores the whole booking, also the parts that no form shows together.
    const whole = { shownParts: { programme: true, kitchen: true, comment: 'all' } };
    env.rememberEdit(old, updated, { booking: version(2) });
    const entry = app.undoStack[0];
    old.notes = updated.notes = 'no longer in drawer';
    const gate = Promise.withResolvers();
    replies.push(gate.promise, { ...ok, booking: version(3) }, conflict, { ...ok, booking: version(4) });
    const first = env.handleUndo();
    await env.handleUndo();
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], { url: '/api/bookings/main', method: 'PUT', data: { id: 'main', notes: 'before', ...version(2), ...whole } });
    gate.resolve(conflict);
    await first;
    assert.equal(app.undoStack[0], entry);
    assert.equal(app.redoStack.length, 0);
    assert.equal(history.length, 0);
    await env.handleUndo();
    assert.deepEqual(requests[1], requests[0]);
    assert.equal(history[0][0], 'undo_edit');
    assert.equal(app.redoStack[0], entry);
    await env.handleRedo();
    assert.equal(app.redoStack[0], entry);
    assert.equal(app.undoStack.length, 0);
    assert.deepEqual(requests[2].data, { id: 'main', notes: 'after', ...version(3) });
    await env.handleRedo();
    assert.deepEqual(requests[3], requests[2]);
    assert.equal(entry.data.version.updatedAtVersion, 'v4');
    assert.equal(app.undoStack[0], entry);
    assert.equal(app.redoStack.length, 0);
    assert.equal(app.bookingHistoryPending, false);
    assert.deepEqual(errors, []);
});

test('an undo empties what the edit added, because the server keeps every part that a request leaves out', async () => {
    const { env, requests, replies } = harness();
    const agreed = { id: 'main', price: 24410, extraData: { quoteId: 7, timelineIdentity: { lineId: 'a' } } };
    const counted = { bookingPackage: { programBasePrice: 10530 } };
    const saved = extra => ({ booking: { updatedAtVersion: 'v2', extraData: { quoteId: 7, timelineIdentity: { lineId: 'b' }, ...extra } } });
    const undone = async (old, updated, extra) => {
        env.rememberEdit(old, updated, saved(extra));
        replies.push(ok);
        await env.handleUndo();
        return requests.at(-1).data;
    };

    const first = await undone(agreed, { id: 'main', price: 11055, extraData: counted, extraHost: { lineId: 'c', name: 'C' } },
        { ...counted, priceSnapshot: { price: 390 }, extraHost: { lineId: 'c', name: 'C', amount: 525 } });
    assert.deepEqual(first.extraData, { quoteId: 7, timelineIdentity: { lineId: 'a' }, bookingPackage: null, priceSnapshot: null, extraHost: null });
    assert.deepEqual([first.price, first.extraHost], [24410, null], 'the agreed sum without the added host');

    const own = { bookingPackage: { programBasePrice: 24225 }, extraHost: { lineId: 'b', name: 'B', amount: 700, minutes: 60 } };
    const second = await undone({ ...agreed, extraData: own }, { id: 'main', extraHost: null, extraData: counted }, counted);
    assert.deepEqual(second.extraData.bookingPackage, own.bookingPackage, 'a package of its own comes back');
    assert.deepEqual(second.extraHost, { lineId: 'b', name: 'B' }, 'a removed host comes back');

    const third = await undone(agreed, { id: 'main', notes: 'new' }, {});
    assert.equal('extraHost' in third, false, 'an edit without a word about the host leaves the host alone');
});

test('TL-RARE-03: a partial batch retries only the unconfirmed record and leaves newer history intact', async () => {
    const { env, app } = harness();
    const calls = [];
    const gate = Promise.withResolvers();
    const results = [ok, conflict, gate.promise];
    env.apiDeleteBooking = async id => { calls.push(id); return results.shift(); };
    env.pushUndo('create', [{ id: 'a' }, { id: 'b' }]);
    await env.handleUndo();
    assert.equal(app.undoStack.length, 1);
    assert.equal(app.undoStack[0].nextRecord, 1);
    assert.equal(app.redoStack.length, 0);
    const retry = env.handleUndo();
    env.pushUndo('create', [{ id: 'new' }]);
    gate.resolve(ok);
    await retry;
    assert.deepEqual(calls, ['a', 'b', 'b']);
    assert.equal(app.undoStack.length, 1);
    assert.equal(app.undoStack[0].data[0].id, 'new');
    assert.equal(app.redoStack.length, 0);
    assert.equal(app.bookingHistoryPending, false);
});

test('recreating a pair maps the new identifiers for its child and the next removal', async () => {
    const { env, app } = harness();
    const seen = [], removed = [];
    env.apiCreateBooking = async row => {
        seen.push({ ...row });
        return { success: true, booking: { id: 'new-' + row.id } };
    };
    env.apiDeleteBooking = async id => { removed.push(id); return ok; };
    env.pushUndo('delete', [{ id: 'a' }, { id: 'b', linkedTo: 'a' }]);
    await env.handleUndo();
    assert.equal(seen[1].linkedTo, 'new-a');
    await env.handleRedo();
    assert.deepEqual(removed, ['new-a', 'new-b']);
    assert.equal(app.undoStack.length, 1);
});

test('a shift without a server confirmation cannot create a history entry', async () => {
    const { env, app, notices } = harness();
    env.apiUpdateLinkedBookingsAtomic = async () => undefined;
    await env.shiftBookingTime('main', 30);
    assert.equal(app.undoStack.length, 0);
    assert.equal(notices.at(-1)[1], 'error');
});
