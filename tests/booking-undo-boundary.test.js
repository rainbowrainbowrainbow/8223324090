'use strict';
// Standalone regression for EventGenix. Run with Node 22 and the project's jsdom.
// Only local browser code is evaluated. Every read/write service below is a memory double.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = name => readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const [ui, timeline, booking, app, html] = ['js/ui.js', 'js/timeline.js', 'js/booking.js',
    'js/app.js', 'index.html'].map(read);
function block(source, from, until) {
    const a = source.indexOf(from);
    const b = source.indexOf(until, a + from.length);
    assert.ok(a !== -1 && b > a, 'Missing EventGenix block: ' + from);
    return source.slice(a, b);
}
const fn = (s, n) => block(s, 'function ' + n + '(', '\n}') + '\n}';
const code = new vm.Script([
    fn(ui, 'timeToMinutes'), fn(ui, 'addMinutesToTime'),
    block(ui, 'function pushUndo(action, data)', 'function setupSwipe('),
    fn(ui, 'initKeyboardShortcuts'),
    'let _timelineInteractionSaveInFlight = false;',
    fn(timeline, '_showDragUndoToast'),
    block(timeline, 'async function loadTimelineUndoBooking(', 'const _originalChangeZoom = changeZoom;'),
    // Bind a real button and a real document keyboard listener, as in app.js.
    '(function bind() {',
    block(app, "const undoBtn = document.getElementById('undoBtn');", "const menuToggle = document.getElementById('menuToggleBtn');"),
    block(app, "if (typeof initKeyboardShortcuts === 'function') initKeyboardShortcuts();", 'AppState.nowLineInterval ='),
    '})();',
    fn(booking, 'bookingUndoLosesHiddenSum'),
    // Exercise the success / rejection branches of the actual submit handler.
    'async function submit(oldBooking, booking, editPath) { const formData = {};',
    block(booking, 'const banquetEditContext = BookingDrawerState.banquetEditContext;\n            if (banquetEditContext?.unresolvedActivityProgramIds', 'restoreTimelineDateAfterBookingSave(selectedDateBeforeSave'),
    '}',
    // Capture the original registration, rendering await and toast callback.
    'async function finishDrag(id) {',
    'const model = { buildDragUndoSnapshot: () => ({bookingId:id, oldTime:"13:00", oldLineId:"L", linked:[]}) };',
    'const intent = {mainBooking:{id}}, atomicResult = {}, changeSet = {primaryLabel:id}, lineLabels = {};',
    block(timeline, "pushUndo('drag', {", '\n        return true;'),
    '}'
].join('\n'), { filename: 'eventgenix-undo-ui.js' });
const toolbar = html.match(/<button\s+id="undoBtn"[^>]*>[^<]*<\/button>/)?.[0];
assert.ok(toolbar, 'The timeline must have the original undo button');
const flush = () => new Promise(resolve => setImmediate(resolve));
const day = '2031-01-21';
const row = id => ({ id, date: day, time: '13:15', duration: 60, lineId: 'L', notes: 'old-' + id });
const success = { success: true };

function harness(t) {
    const dom = new JSDOM('<!doctype html><body>' + toolbar + '<input id="field"></body>', { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const ctx = dom.getInternalVMContext();
    const doc = dom.window.document;
    const undo = doc.getElementById('undoBtn');
    const state = { undoStack: [], redoStack: [], currentUser: {username: 'test'}, cachedBookings: {},
        selectedDate: new Date(day + 'T00:00:00') };
    const calls = [], errors = [], groups = [], notices = [];
    const noop = () => {};
    dom.window.addEventListener('error', event => { errors.push(event.message); event.preventDefault(); });
    const stub = {
        AppState: state, BookingDrawerState: {banquetEditContext: {}},
        timelineDateKey: () => day, timelineInteractionModel: () => null, escapeHtml: String,
        handleBookingOutsideWorkingHoursSaveError: () => false, unlockSubmitBtn: noop,
        buildBanquetBookingSetPayload: () => ({}), handleBanquetBookingSetConflict: noop,
        invalidateTimelineBanquetPreviewFreshness: noop, timelineBanquetPreviewMutationBookingIds: () => [],
        invalidateTimelineDateCache: noop, handleOptimisticLockConflict: noop,
        renderTimeline: async () => {}, apiAddHistory: async () => {},
        showNotification: (msg, kind) => notices.push([msg, kind]),
        getBookingsForDate: async () => [row('A')],
        apiUpdateBooking: async (id, data) => {
            calls.push([id, data.notes]);
            return { success: true, booking: {id, updatedAtVersion: 'v2'} };
        },
        apiUpdateLinkedBookingsAtomic: async (id, data) => { calls.push([id, data.historyAction]); return success; },
        console: { warn: (...v) => errors.push(String(v)), error: (...v) => errors.push(String(v)) }
    };
    Object.assign(ctx, stub);
    code.runInContext(ctx, {timeout: 1500});
    t.after(() => assert.deepEqual(errors, []));
    async function edit(id) {
        const n = calls.length;
        await ctx.submit(row(id), {...row(id), notes:'new-' + id}, {kind:'single_booking_update'});
        assert.deepEqual(calls.splice(n), [[id,'new-' + id]], 'positive control for saving ' + id);
    }
    async function group(result = success) {
        const n = groups.length;
        ctx.apiUpdateBanquetBookingSet = async id => { groups.push(id); return result; };
        await ctx.submit(row('B'), {...row('B'), notes:'new-B'}, {kind:'banquet_booking_set', groupId:'group-B'});
        assert.deepEqual(groups.slice(n), ['group-B']);
    }
    function key(key, {shiftKey = false, target = doc.body, meta = false} = {}) {
        const e = new dom.window.KeyboardEvent('keydown', {
            key, bubbles:true, cancelable:true, ctrlKey:!meta, metaKey:meta, shiftKey
        });
        target.dispatchEvent(e);
        assert.equal(e.defaultPrevented, target === doc.body, 'keyboard binding must be live');
    }
    return {ctx, doc, undo, state, calls, edit, group, key, notices};
}

for (const via of ['retained button', 'Ctrl+Z', 'Cmd+Z']) {
    test('A then successful banquet B: ' + via + ' cannot replay A', async t => {
        const h = harness(t);
        await h.edit('A');
        const oldButton = h.undo;
        assert.equal(oldButton.classList.contains('hidden'), false);
        await h.group();
        if (via === 'retained button') oldButton.click();
        else h.key('z', {meta:via === 'Cmd+Z'});
        await flush();
        assert.deepEqual(h.calls, [], 'no write after successful B, even with a retained DOM reference');
        assert.equal(h.state.undoStack.length + h.state.redoStack.length, 0);
        assert.ok(oldButton.classList.contains('hidden'));
        await h.edit('C');
        h.key('z');
        await flush();
        assert.deepEqual(h.calls, [['C','old-C']]);
        h.key('y');
        await flush();
        assert.deepEqual(h.calls, [['C','old-C'], ['C','new-C']]);
    });
}
test('a rejected B keeps A undoable through the original toolbar button', async t => {
    const h = harness(t);
    await h.edit('A');
    await h.group({success:false, status:409, code:'BANQUET_BOOKING_SET_VERSION_CONFLICT'});
    assert.equal(h.undo.classList.contains('hidden'), false);
    h.undo.click();
    await flush();
    assert.deepEqual(h.calls, [['A','old-A']]);
});
test('a failed request without a result leaves A intact', async t => {
    const h = harness(t);
    await h.edit('A');
    await h.group(null);
    h.key('z');
    await flush();
    assert.deepEqual(h.calls, [['A','old-A']]);
});
test('successful B invalidates the redo of A, both Ctrl+Y and Ctrl+Shift+Z', async t => {
    const h = harness(t);
    await h.edit('A');
    h.key('z');
    await flush();
    assert.equal(h.state.redoStack.length, 1);
    await h.group();
    h.key('y');
    await flush();
    h.key('Z', {shiftKey:true});
    await flush();
    assert.deepEqual(h.calls, [['A','old-A']]);
    assert.equal(h.state.redoStack.length, 0);
});
test('Ctrl+Z in a form field remains native and never submits a booking', async t => {
    const h = harness(t);
    await h.edit('A');
    h.key('z', {target:h.doc.getElementById('field')});
    await flush();
    assert.deepEqual(h.calls, []);
    assert.equal(h.state.undoStack.length, 1);
});
test('a live drag toast still undoes its own drag exactly once', async t => {
    const h = harness(t);
    await h.ctx.finishDrag('A');
    const button = h.doc.querySelector('.drag-undo-toast button');
    assert.ok(button);
    button.click();
    await flush();
    button.click();
    await flush();
    assert.deepEqual(h.calls, [['A','undo_drag']]);
});
test('retained drag button A cannot undo A after successful B', async t => {
    const h = harness(t);
    await h.ctx.finishDrag('A');
    const button = h.doc.querySelector('.drag-undo-toast button');
    await h.group();
    button.click();
    await flush();
    assert.deepEqual(h.calls, []);
});
test('retained drag button A cannot undo a new C after successful B', async t => {
    const h = harness(t);
    await h.ctx.finishDrag('A');
    const button = h.doc.querySelector('.drag-undo-toast button');
    await h.group();
    await h.edit('C');
    button.click();
    await flush();
    assert.deepEqual(h.calls, [], 'an old toast must not dispatch global undo for C');
    h.key('z');
    await flush();
    assert.deepEqual(h.calls, [['C','old-C']]);
});
test('drag A rendering late cannot attach an undo toast to the next drag C', async t => {
    const h = harness(t);
    const gate = Promise.withResolvers();
    h.ctx.renderTimeline = () => gate.promise;
    const drag = h.ctx.finishDrag('A');
    await h.group();
    h.ctx.renderTimeline = async () => {};
    await h.ctx.finishDrag('C');
    const c = h.doc.querySelector('.drag-undo-toast button');
    assert.ok(c);
    gate.resolve();
    await drag;
    assert.equal(h.doc.querySelector('.drag-undo-toast button'), c, 'stale render must not replace the active toast');
});
for (const action of ['shift', 'drag', 'resize']) {
    test('B succeeds while ' + action + ' undo is reading A: no later write to A', async t => {
        const h = harness(t);
        const gate = Promise.withResolvers();
        let reads = 0;
        h.ctx.getBookingsForDate = () => { reads++; return gate.promise; };
        h.ctx.pushUndo(action, {bookingId:'A', minutes:-15, oldTime:'13:00', oldDuration:30, linked:[], date:day});
        h.key('z');
        assert.equal(reads, 1);
        await h.group();
        await h.edit('C');
        gate.resolve([row('A')]);
        await flush();
        assert.deepEqual(h.calls, [], 'no stale mutation may start after the read');
        assert.equal(h.state.undoStack.at(-1)?.data.old.id, 'C');
    });
}
for (const action of ['drag', 'resize']) {
    test('the response for ' + action + ' A already sent cannot remove C from the new history', async t => {
        const h = harness(t);
        const gate = Promise.withResolvers();
        h.ctx.apiUpdateLinkedBookingsAtomic = id => {h.calls.push([id]); return gate.promise;};
        h.ctx.pushUndo(action, {bookingId:'A', oldTime:'13:00', oldDuration:30, linked:[], date:day});
        h.key('z');
        await flush();
        assert.deepEqual(h.calls, [['A']], 'only the write sent before B is allowed');
        await h.group();
        await h.edit('C');
        gate.resolve(success);
        await flush();
        h.key('z');
        await flush();
        assert.deepEqual(h.calls, [['A'],['C','old-C']]);
    });
}

test('the drag notice is dismissed after B, before the next user action', async t => {
    const h = harness(t);
    await h.ctx.finishDrag('A');
    assert.ok(h.doc.querySelector('.drag-undo-toast'));
    await h.group();
    assert.equal(h.doc.querySelector('.drag-undo-toast'), null);
});
test('a pending read that returns no A cannot discard the new C', async t => {
    const h = harness(t);
    const gate = Promise.withResolvers();
    h.ctx.getBookingsForDate = () => gate.promise;
    h.ctx.pushUndo('drag', {bookingId:'A', oldTime:'13:00', date:day});
    h.undo.click();
    await h.group();
    await h.edit('C');
    gate.resolve([]);
    await flush();
    h.key('z');
    await flush();
    assert.deepEqual(h.calls, [['C','old-C']]);
});
test('a failed B does not invalidate the active drag toast for A', async t => {
    const h = harness(t);
    await h.ctx.finishDrag('A');
    const button = h.doc.querySelector('.drag-undo-toast button');
    await h.group({success:false, status:409, code:'BANQUET_BOOKING_SET_VERSION_CONFLICT'});
    assert.ok(button.isConnected);
    button.click();
    await flush();
    assert.deepEqual(h.calls, [['A','undo_drag']]);
});
test('Ctrl+Z ignores auto-repeat while A is being undone', async t => {
    const h = harness(t);
    const gate = Promise.withResolvers();
    await h.edit('A');
    h.ctx.apiUpdateBooking = async id => {h.calls.push([id]); return gate.promise;};
    h.key('z');
    h.key('z');
    h.undo.click();
    gate.resolve(success);
    await flush();
    assert.deepEqual(h.calls, [['A']]);
    assert.equal(h.state.redoStack.length, 1);
});

test('an edit that took out a hidden sum has no undo, and only for a person who may not see sums', () => {
    const loses = label => vm.runInNewContext(`${fn(booking, 'bookingUndoLosesHiddenSum')}; bookingUndoLosesHiddenSum`, { hiddenSumLabel: () => label });
    const mark = '[сума прихована]';
    const before = { programId: 'pinata', pinataMode: 'client', notes: `Домовились ${mark}`, extraData: {
        bookingWorkspace: { comments: { kitchen: `Торт ${mark}` } }, bookingPackage: { menuWorkflow: { mode: 'actual' }, serviceEvents: [{ id: 'e', title: 'Торт', note: mark }],
            menuPositions: [{ id: 'a', title: 'Торт на замовлення', quantity: 1, note: `Тісто ${mark}` }, { id: 'b', productId: 'salad', title: 'Салат', quantity: 2 }] } } };
    const edited = change => { const copy = structuredClone(before); change(copy, copy.extraData.bookingPackage); return copy; };
    const KEEPS = [edited(() => {}), edited(copy => { copy.notes += ' Подзвонити.'; copy.time = '15:00'; }),
        edited((_, pack) => { pack.menuPositions[1].quantity = 5; pack.menuPositions.push({ id: 'c', title: 'Сік' }); })];
    const LOSES = [edited((_, pack) => pack.menuPositions.shift()), edited((_, pack) => { pack.menuPositions[1].productId = 'soup'; }),
        edited(copy => { copy.pinataMode = 'park'; }), edited(copy => { copy.programId = null; }), edited(copy => { copy.notes = ''; }),
        edited(copy => { copy.extraData.bookingWorkspace.comments.kitchen = 'Торт'; }), edited((_, pack) => { pack.menuPositions[0].note = null; }),
        edited((_, pack) => { pack.serviceEvents = []; }), edited((_, pack) => { pack.menuWorkflow.mode = 'preorder'; }), undefined];
    assert.deepEqual(KEEPS.map(saved => loses('приховано')(before, saved)), KEEPS.map(() => false));
    assert.deepEqual(LOSES.map(saved => loses('приховано')(before, saved)), LOSES.map(() => true));
    assert.deepEqual(LOSES.map(saved => loses('')(before, saved)), LOSES.map(() => false));
    assert.equal(loses('приховано')({ extraData: { roomReservation: { kind: 'rental' } } }, { extraData: {} }), true);
});
