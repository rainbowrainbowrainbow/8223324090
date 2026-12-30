'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const js = ['booking-activity-schedule', 'timeline-interaction-model', 'booking-form-parts', 'booking-drawer-state', 'booking-banquet-selector', 'booking-save-path', 'booking'].map(file =>
    fs.readFileSync(path.join(__dirname, '..', 'js', file + '.js'), 'utf8')).join('\n');
const source = { id: 'room-A', room: 'A', time: '11:00', customerId: 77, customerName: 'Example' };

async function openDrawer(t) {
    const dom = new JSDOM(
        ['roomSelect', 'selectedCustomerId', 'customerSearch', 'customerName', 'customerPhone', 'customerChildName'].map(id => '<input id="' + id + '">').join('') +
        '<div id="bookingSelectedCustomerCard"></div><span id="selectedCustomerDisplay"></span>',
        { runScripts: 'outside-only' }
    );
    const w = dom.window;
    t.after(() => w.close());
    await new Promise(resolve => w.addEventListener('load', resolve, { once: true }));
    w.debounce = fn => fn;
    w.eval(js);
    const field = id => w.document.getElementById(id);
    Object.assign(w, {
        AppState: { selectedDate: '2030-06-23' },
        isParkTimelineBookingMode: () => true, isRoomFirstTimelineView: () => false,
        isEducationTimelineBookingMode: () => false, isMaysternyaBookingContext: () => false,
        pickRoomBanquetSourceBooking: room => room === 'A' ? source : null,
        fetchFreshRoomBanquetSourceBooking: async () => null,
        apiGetCustomer: async id => ({ id, name: 'Example', phone: '555' }),
        renderBookingPackageSummary() {}, renderBookingBanquetGroupSelector() {},
        scheduleBookingBanquetGroupCandidatesRefresh() {}, syncBookingGuestArrivalField() {},
        escapeHtml: String, formatDate: String, buildExtraData: () => ({}),
        buildBookingWorkspaceExtraData: () => ({}), getBookingLineSnapshot: () => null,
        getTimelineBookingPresentation: () => ({ mode: 'park' })
    });
    const room = name => {
        field('roomSelect').value = name;
        return w.handleBookingRoomSelectionContextChange();
    };
    const payload = () => w.buildBookingObject({
        room: field('roomSelect').value, lineId: 'demo', time: '12:00',
        duration: 30, childrenCountSource: {}, banquetPreorderStatus: {}
    });
    return { w, state: w.BookingDrawerState, field, room, payload };
}

test('the drawer sends only the client pinata service fee, separate from the menu total', async t => {
    const { w } = await openDrawer(t);
    const booking = w.buildBookingObject({
        room: 'A', lineId: 'demo', time: '12:00', duration: 60,
        hasEvent: true, programId: 'pinata', pinataMode: 'client',
        clientPinataServicePrice: '1000', positionsSubtotal: 300,
        childrenCountSource: {}, banquetPreorderStatus: {}
    }, { id: 'pinata', name: 'Pinata', price: 1500 });
    assert.equal(booking.clientPinataServicePrice, 1000);
    assert.equal(booking.programBasePrice, 1000);
    assert.equal(booking.price, 1300);
});

test('the old room customer disappears from the card and payload before a new room lookup finishes', async t => {
    const { w, state, field, room, payload } = await openDrawer(t);
    await room('A');
    assert.equal(payload().customerId, 77);
    assert.equal(field('customerPhone').value, '555');
    state.leadHandoffContext = { customerId: 77, leadId: 5, explicit: false };
    const pending = Promise.withResolvers();
    w.fetchFreshRoomBanquetSourceBooking = () => pending.promise;
    const change = room('B');
    assert.equal(payload().customerId, undefined);
    pending.resolve(null);
    await change;
    assert.equal(payload().customerId, undefined);
    for (const id of ['customerSearch', 'customerName', 'customerPhone', 'customerChildName']) {
        assert.equal(field(id).value, '');
        assert.equal(field(id).dataset.selectedValue, undefined);
    }
    assert.equal(field('bookingSelectedCustomerCard').textContent, '');
    assert.doesNotMatch(field('selectedCustomerDisplay').textContent, /Example/);
    assert.equal(state.clientMode, 'search');
    assert.equal(state.selectedCustomerContext, null);
    assert.equal(state.autoFilledCustomerFromRoom, null);
    assert.equal(state.leadHandoffContext, null);
    assert.equal(state.roomSourceContext, null);
    assert.equal(state.roomSelectionBanquetContext, null);
});

test('room-first prefill is also auto-selected and clearing the room clears the customer', async t => {
    const { w, field, room, payload } = await openDrawer(t);
    w.isRoomFirstTimelineView = () => true;
    field('roomSelect').value = 'A';
    w.findRoomFirstCustomerSourceBooking = async () => source;
    await w.prefillRoomFirstCustomerFromRoomLine('A', '12:00');
    assert.equal(payload().customerId, 77);
    await room('');
    assert.equal(payload().customerId, undefined);
});

test('a late customer response for the previous room cannot restore or block the next selection', async t => {
    const { w, state, room, payload } = await openDrawer(t);
    const pending = Promise.withResolvers();
    w.apiGetCustomer = async id => id === 77 ? pending.promise : { id, name: 'New' };
    const first = room('A');
    assert.equal(payload().customerId, 77);
    w.pickRoomBanquetSourceBooking = () => ({ ...source, id: 'room-C', room: 'C', customerId: 88 });
    await room('C');
    pending.resolve({ id: 77, name: 'Old' });
    await first;
    assert.equal(payload().customerId, 88);
    assert.equal(state.autoFilledCustomerFromRoom.sourceBookingId, 'room-C');
});

test('a late room lookup cannot override a manual numeric customer selection', async t => {
    const { w, state, room, payload, field } = await openDrawer(t);
    const pending = Promise.withResolvers();
    w.apiGetCustomer = async id => Number(id) === 77 ? pending.promise : { id, name: 'Manual' };
    const auto = room('A');
    assert.equal(payload().customerId, 77);
    await w.selectCustomerFromSearch({ id: 88, name: 'Manual' });
    pending.resolve({ id: 77, name: 'Old' });
    await auto;
    assert.equal(payload().customerId, 88);
    assert.equal(field('customerName').value, 'Manual');
    assert.equal(state.autoFilledCustomerFromRoom, null);
});

test('a rental or preliminary hold ignores a previous event customer in another room', async t => {
    for (const mode of ['rental', 'reserve']) {
        const { w, state, room, field } = await openDrawer(t);
        const pending = Promise.withResolvers();
        w.apiGetCustomer = () => pending.promise;
        const auto = room('A');
        assert.equal(field('selectedCustomerId').value, '77');
        state.roomMode = mode;
        w.pickRoomBanquetSourceBooking = () => assert.fail('standalone rooms must not look up another event');
        await room('B');
        pending.resolve({ id: 77, name: 'Old' });
        await auto;
        assert.equal(field('selectedCustomerId').value, '');
        assert.equal(state.autoFilledCustomerFromRoom, null);
    }
});

test('a manual choice of the same customer survives a room change', async t => {
    const { w, room, payload } = await openDrawer(t);
    await room('A');
    await w.selectCustomerFromSearch({ id: 77, name: 'Example' });
    await room('B');
    assert.equal(payload().customerId, 77);
});

test('a manually confirmed banquet and its customer survive a room change', async t => {
    const { w, state, room, payload } = await openDrawer(t);
    await room('A');
    state.selectedBanquetGroupId = '22';
    state.manualBanquetGroupSelection = true;
    state.autoFilledBanquetFromRoom = { groupId: '22' };
    w.pickRoomBanquetSourceBooking = () => ({ ...source, id: 'room-B', room: 'B', banquetGroupId: '23' });
    await room('B');
    assert.equal(state.selectedBanquetGroupId, '22');
    assert.equal(state.manualBanquetGroupSelection, true);
    assert.equal(state.autoFilledCustomerFromRoom, null);
    assert.equal(payload().customerId, 77);
});

test('a room booking with no customer does not inherit the old card or undo standalone mode', async t => {
    const { w, state, room, payload } = await openDrawer(t);
    await room('A');
    state.standaloneBookingOverride = true;
    w.pickRoomBanquetSourceBooking = () => ({ id: 'room-B', room: 'B', time: '13:00' });
    await room('B');
    assert.equal(payload().customerId, undefined);
    assert.equal(state.standaloneBookingOverride, true);
});

test('explicit lead and banquet handoffs keep their customer', async t => {
    for (const kind of ['lead', 'banquet']) {
        const { w, state, room, payload } = await openDrawer(t);
        await room('A');
        if (kind === 'lead') {
            w.AppState.leadConversionContext = { leadId: 12, leadRequestId: 'example' };
        } else {
            state.activeBanquetIntent = 'add_to_existing';
            state.explicitBanquetContext = { groupId: 22 };
            state.selectedBanquetGroupId = '22';
        }
        await room('B');
        assert.equal(payload().customerId, 77);
        if (kind === 'lead') assert.equal(payload().leadId, 12);
        else assert.equal(state.selectedBanquetGroupId, '22');
    }
});

const ACTIVITY = { ...source, duration: 60, lineId: 'host', category: 'animation', label: 'Animation' };
const KITCHEN = { ...source, id: 'kitchen-A', duration: 120, lineId: 'banquet-service', category: 'custom', programCode: 'KITCHEN', label: 'Kitchen' };
const NEW_KITCHEN = { hasEvent: false, kitchenEnabled: true, scenario: 'kitchen_only' };
const NEW_ACTIVITY = { hasEvent: true, kitchenEnabled: false, activityPrograms: [{ id: 'anim60', category: 'animation' }] };

/** What the form says about a new booking of 11:30-12:30 in room A among the given bookings of that day. */
async function checkSlot(w, draft, day) {
    Object.assign(w, {
        getBookingFormData: () => ({ time: '11:30', duration: 60, room: 'A', lineId: 'demo', ...draft }),
        getBookingsForDate: async () => day
    });
    const { issues } = await w.validateBookingTimeChangePreflight(0);
    return issues.map(issue => issue.message).join();
}

test('a new kitchen may stand in the room with the activity that it joins, and with nobody else', async t => {
    const { w, room } = await openDrawer(t);
    w.pickRoomBanquetSourceBooking = () => ACTIVITY;
    await room('A');
    assert.equal(await checkSlot(w, NEW_KITCHEN, [ACTIVITY]), '');
    const stranger = { ...ACTIVITY, id: 'stranger', time: '12:00', label: 'Stranger' };
    assert.equal(await checkSlot(w, NEW_KITCHEN, [ACTIVITY, stranger]), 'Кімната зайнята: Stranger о 12:00.');
    w.AppState.editingBookingId = 'saved-kitchen';
    assert.equal(await checkSlot(w, NEW_KITCHEN, [ACTIVITY]), 'Кімната зайнята: Animation о 11:00.', 'an edit joins nothing');
    w.AppState.editingBookingId = null;
    await w.selectCustomerFromSearch({ id: 88, name: 'Another' });
    assert.equal(await checkSlot(w, NEW_KITCHEN, [ACTIVITY]), 'Кімната зайнята: Animation о 11:00.', 'another client joins nothing');
});

test('a programme added from the card of a kitchen may stand in its room, also after a change of the time', async t => {
    const { w, state, field } = await openDrawer(t);
    field('roomSelect').value = 'A';
    field('selectedCustomerId').value = '77';
    const roomSourceContext = w.setBookingRoomSourceContext(KITCHEN, { sourceRole: 'kitchen', generationId: 1 });
    state.roomBookingAnimationBridge = { sourceBookingId: KITCHEN.id, sourceBooking: KITCHEN, sourceCustomerId: 77, roomSourceContext };
    assert.equal(await checkSlot(w, NEW_ACTIVITY, [KITCHEN]), '');
    w.pickRoomBanquetSourceBooking = () => KITCHEN;
    await w.refreshBookingRoomSelectionContextForTimeChange(w.nextBookingTimeChangeToken());
    assert.equal(await checkSlot(w, NEW_ACTIVITY, [KITCHEN]), '', 'the chosen kitchen stays chosen');
    assert.equal(w.resolveBookingCreatePath({ formData: NEW_ACTIVITY }).kind, 'source_kitchen_to_activity');
});

test('a kitchen with a banquet of its own takes a programme at the same time, a programme does not', async t => {
    const { w, state, room } = await openDrawer(t);
    w.apiGetBanquetByBooking = async () => ({ success: true, group: { id: 'party', primaryBookingId: state.roomSourceContext.sourceBookingId, customerId: 77 } });
    for (const [main, conflict] of [[KITCHEN, ''], [{ ...ACTIVITY, programId: 'quest' }, 'Кімната зайнята: Animation о 11:00.']]) {
        w.pickRoomBanquetSourceBooking = () => main;
        await room('A');
        const path = w.resolveBookingCreatePath({ formData: NEW_ACTIVITY });
        assert.deepEqual([path.kind, path.sourceBookingId], ['existing_group_activity', main.id]);
        assert.equal(await checkSlot(w, NEW_ACTIVITY, [main]), conflict);
    }
});

test('a refusal that came before the party of the room was known is checked again', async t => {
    const { w, state, room } = await openDrawer(t);
    const party = Promise.withResolvers();
    Object.assign(w, { pickRoomBanquetSourceBooking: () => ACTIVITY, apiGetBanquetByBooking: () => party.promise });
    const change = room('A');
    assert.equal(await checkSlot(w, NEW_KITCHEN, [ACTIVITY]), 'Кімната зайнята: Animation о 11:00.');
    party.resolve({ success: false });
    await change;
    await new Promise(resolve => w.setTimeout(resolve, 20));
    assert.equal(state.bookingTimePreflight.status, 'free');
});
