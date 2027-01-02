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
    const { pickRoomBanquetSourceBooking, fetchFreshRoomBanquetSourceBooking } = w;
    const field = id => w.document.getElementById(id);
    Object.assign(w, {
        AppState: { selectedDate: '2030-06-23' },
        isParkTimelineBookingMode: () => true, isRoomFirstTimelineView: () => false,
        isEducationTimelineBookingMode: () => false, isMaysternyaBookingContext: () => false,
        pickRoomBanquetSourceBooking: room => room === 'A' ? source : null,
        fetchFreshRoomBanquetSourceBooking: async () => null,
        apiGetCustomer: async id => ({ id, name: 'Example', phone: '555' }),
        renderBookingPackageSummary() {},
        syncBookingGuestArrivalField() {},
        escapeHtml: String, formatDate: String, formatPrice: String,
        timeToMinutes: time => time.split(':').reduce((hours, minutes) => Number(hours) * 60 + Number(minutes)), buildExtraData: () => ({}),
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
    return { w, state: w.BookingDrawerState, field, room, payload, real: { pickRoomBanquetSourceBooking, fetchFreshRoomBanquetSourceBooking } };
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

const LATER = { ...ACTIVITY, id: 'later', time: '15:00', customerId: 88, label: 'Later' };

/** The form over the bookings of a day: the room finds its party by the rules of the site, its lists and buttons work. */
async function openDay(t, day, draft, groups = {}) {
    const drawer = await openDrawer(t);
    const { w, field } = drawer;
    w.document.body.insertAdjacentHTML('beforeend', '<input id="bookingTime"><div id="bookingActiveBanquetContext"></div>' +
        '<div id="bookingRoomPartyQuestion"></div><div id="bookingBanquetGroupSection"><select id="bookingBanquetGroupSelect"></select></div>');
    Object.assign(w, drawer.real, {
        selectedRoomDayBookings: (name = field('roomSelect').value) => day.filter(booking => booking.room === name),
        apiGetBanquetByBooking: async id => (groups[id] ? { success: true, group: { id: groups[id], primaryBookingId: id, customerId: 77 } } : { success: false }),
        apiGetBanquetCandidates: async ({ customerId }) => ({ success: true, candidates: Number(customerId) === 77
            ? Object.entries(groups).map(([primaryBookingId, groupId]) => ({ groupId, primaryBookingId, customerId: 77 })) : [] }),
        getBookingFormData: () => ({ time: field('bookingTime').value, duration: 60, room: field('roomSelect').value, lineId: 'demo', ...draft }),
        getBookingsForDate: async () => day
    });
    w.initBookingPackageWorkspace();
    const settled = () => new Promise(resolve => w.setTimeout(resolve, 20));
    return {
        ...drawer,
        async time(value) {
            field('bookingTime').value = value;
            const token = w.nextBookingTimeChangeToken();
            await w.refreshBookingRoomSelectionContextForTimeChange(token);
            await w.validateBookingTimeChangePreflight(token);
        },
        async room(name) {
            await drawer.room(name);
            await settled();
        },
        async client(id) {
            // The search opens with «Змінити», which takes the previous client off.
            if (field('selectedCustomerId').value) w.clearSelectedCustomerLink();
            await w.selectCustomerFromSearch({ id, name: 'Client ' + id });
            await settled();
        },
        async banquet(groupId) {
            field('bookingBanquetGroupSelect').value = groupId;
            field('bookingBanquetGroupSelect').dispatchEvent(new w.Event('change'));
            await settled();
        },
        async alone() {
            w.document.querySelector('[data-booking-standalone-override]').click();
            await settled();
        },
        /** What the question about the party of the room offers. */
        offers: () => [...field('bookingRoomPartyQuestion').querySelectorAll('button, div > span')].map(item => item.textContent).slice(1),
        async answer(bookingId) {
            field('bookingRoomPartyQuestion').querySelector(`[data-room-party="${bookingId}"]`).click();
            await settled();
        },
        path: () => w.resolveBookingCreatePath({ formData: draft })
    };
}

test('a second party of the day in the same room is saved whatever was chosen first: the time, the room or the client', async t => {
    for (const order of ['TRC', 'TCR', 'RTC', 'RCT', 'CTR', 'CRT']) {
        const { w, state, field, time, room, client, alone, path } = await openDay(t, [ACTIVITY], NEW_KITCHEN);
        const steps = { T: () => time('15:00'), R: () => room('A'), C: () => client(88) };
        for (const step of order) await steps[step]();
        if (path().blocked) await alone();
        assert.deepEqual([w.bookingTimeContextIssue(), path().kind, state.bookingTimePreflight.status, field('selectedCustomerId').value],
            ['', 'normal_booking', 'free', '88'], order);
    }
});

test('the answer about the slot follows the party that the booking joins, and the client of the room may come back', async t => {
    const { state, time, room, client, path } = await openDay(t, [ACTIVITY], NEW_KITCHEN);
    await time('11:30');
    await room('A');
    const joins = () => [path().kind, Boolean(path().blocked), state.bookingTimePreflight.status];
    assert.deepEqual(joins(), ['source_activity_to_kitchen', false, 'free']);
    await client(88);
    assert.deepEqual(joins().slice(1), [true, 'conflict'], 'another client joins nothing, so the room is taken');
    await client(77);
    assert.deepEqual(joins(), ['source_activity_to_kitchen', false, 'free']);
});

test('a client who was chosen by hand joins the own party, not the one that stands closer to the time', async t => {
    for (const order of ['RC', 'CR']) {
        const { time, room, client, path } = await openDay(t, [ACTIVITY, LATER], NEW_KITCHEN);
        await time('11:30');
        const steps = { R: () => room('A'), C: () => client(88) };
        for (const step of order) await steps[step]();
        assert.deepEqual([path().kind, path().sourceBookingId], ['source_activity_to_kitchen', 'later'], order);
    }
});

test('the question about the other banquet of a client is answered by the list of banquets or by the room', async t => {
    const evening = { ...KITCHEN, id: 'kitchen-B', time: '16:00' };
    const answers = { second: form => form.banquet('second'), 'no banquet': form => form.banquet(''), room: form => form.room('A') };
    for (const [answer, give] of Object.entries(answers)) {
        const form = await openDay(t, [KITCHEN, evening], NEW_ACTIVITY, { 'kitchen-A': 'first', 'kitchen-B': 'second' });
        await form.time('11:30');
        await form.room('A');
        assert.deepEqual([form.path().kind, form.path().groupId], ['existing_group_activity', 'first']);
        await form.time('16:30');
        assert.match(form.w.bookingTimeContextIssue(), /^Новий час відповідає іншому банкету/);
        await give(form);
        assert.deepEqual([form.w.bookingTimeContextIssue(), form.path().groupId || null], ['', answer === 'no banquet' ? null : 'second'], answer);
    }
});

// Two parties of different clients in one room: a new booking may belong to either of them or be a third one.
const TWO_PARTIES = [ACTIVITY, LATER];
const TWO_ANSWERS = ['11:00 Example · Animation', '15:00 Example · Later', 'Створити окремо'];

test('a room with several parties of the day asks which one the booking joins and never chooses by itself', async t => {
    for (const time of ['11:30', '15:30', '17:30']) {
        for (const order of ['TR', 'RT']) {
            const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
            const steps = { T: () => form.time(time), R: () => form.room('A') };
            for (const step of order) await steps[step]();
            const { issues } = form.w.getSmartBookingValidationState();
            assert.deepEqual([form.field('selectedCustomerId').value, form.path().kind, form.offers(), issues[0]?.key],
                ['', 'normal_booking', TWO_ANSWERS, 'room_party'], `${time} ${order}`);
        }
    }
});

test('the party that the person pointed at is joined, and a new time does not change it', async t => {
    const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
    await form.room('A');
    await form.time('11:30');
    assert.equal(form.state.bookingTimePreflight.status, 'free', 'the room is not called busy before the answer');
    await form.answer('room-A');
    const joins = () => [form.path().kind, form.path().sourceBookingId, form.field('selectedCustomerId').value, form.offers().length, form.state.bookingTimePreflight.status];
    assert.deepEqual(joins(), ['source_activity_to_kitchen', 'room-A', '77', 0, 'free']);
    await form.time('17:30');
    assert.deepEqual(joins(), ['source_activity_to_kitchen', 'room-A', '77', 0, 'free']);
    await form.time('15:30');
    assert.deepEqual(joins().slice(1), ['room-A', '77', 0, 'conflict'], 'the other party keeps the room for itself');
});

test('a client who was chosen by hand answers the question of the room in any order', async t => {
    const cases = [[88, 'source_activity_to_kitchen', 'later'], [99, 'normal_booking', null]];
    for (const [customerId, kind, sourceBookingId] of cases) {
        for (const order of ['TRC', 'TCR', 'RTC', 'RCT', 'CTR', 'CRT']) {
            const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
            const steps = { T: () => form.time('17:30'), R: () => form.room('A'), C: () => form.client(customerId) };
            for (const step of order) await steps[step]();
            const path = form.path();
            assert.deepEqual([path.kind, path.sourceBookingId, Boolean(path.blocked), form.offers(), form.field('selectedCustomerId').value],
                [kind, sourceBookingId, false, [], String(customerId)], `${customerId} ${order}`);
        }
    }
});

test('the room asks again after another client or another room, and a room that is taken stays taken', async t => {
    const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
    await form.time('11:30');
    await form.room('A');
    await form.answer('room-A');
    form.w.clearSelectedCustomerLink();
    assert.deepEqual([form.offers(), form.path().blocked], [TWO_ANSWERS, false], 'one question, not two');
    await form.client(99);
    assert.deepEqual([form.offers(), form.path().kind, form.state.bookingTimePreflight.status], [[], 'normal_booking', 'conflict']);
    form.w.clearSelectedCustomerLink();
    await form.answer('later');
    for (const room of ['B', 'A']) {
        form.field('roomSelect').value = room;
        form.field('roomSelect').dispatchEvent(new form.w.Event('change'));
        await new Promise(resolve => form.w.setTimeout(resolve, 200));
    }
    assert.deepEqual([form.offers(), form.field('selectedCustomerId').value], [TWO_ANSWERS, '']);
});

test('a booking that was made separate stays separate when its client has a party in the room', async t => {
    const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
    await form.room('A');
    await form.alone();
    assert.deepEqual(form.offers(), []);
    await form.client(88);
    await form.time('17:30');
    assert.deepEqual([form.path().kind, form.state.standaloneBookingOverride], ['normal_booking', true]);
});

test('two banquets of one client are two parties, bookings of one client without a banquet are one', async t => {
    const evening = { ...KITCHEN, id: 'kitchen-B', time: '16:00', banquetGroupId: 'second' };
    const banquets = [{ ...KITCHEN, banquetGroupId: 'first' }, evening, { ...ACTIVITY, id: 'show', time: '16:30', banquetGroupId: 'second' }, LATER];
    const form = await openDay(t, banquets, NEW_ACTIVITY, { 'kitchen-A': 'first', 'kitchen-B': 'second' });
    await form.time('16:30');
    await form.client(77);
    await form.room('A');
    assert.deepEqual(form.offers(), ['11:00 Example · Kitchen', '16:00 Example · Kitchen, Animation', 'Створити окремо']);
    assert.equal(form.w.getSmartBookingValidationState().issues[0].key, 'room_party', 'the client is known, the banquet is not');
    await form.answer('kitchen-B');
    assert.deepEqual([form.path().kind, form.path().groupId, form.offers()], ['existing_group_activity', 'second', []]);
    const loose = await openDay(t, [ACTIVITY, { ...KITCHEN, time: '16:00' }], NEW_KITCHEN);
    await loose.time('16:30');
    await loose.room('A');
    assert.deepEqual([loose.offers(), loose.field('selectedCustomerId').value], [[], '77']);
});

test('the row of a room fills in the client of its only party and asks when there are several', async t => {
    for (const [day, customerId, offers] of [[[ACTIVITY], '77', []], [TWO_PARTIES, '', TWO_ANSWERS]]) {
        const { w, field, ...form } = await openDay(t, day, NEW_KITCHEN);
        w.isRoomFirstTimelineView = () => true;
        field('roomSelect').value = 'A';
        await w.prefillRoomFirstCustomerFromRoomLine('A', '11:30');
        w.renderBookingBanquetGroupSelector();
        assert.deepEqual([field('selectedCustomerId').value, form.offers()], [customerId, offers]);
    }
});

test('a party that a colleague has just added is asked about too', async t => {
    const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
    const list = new Map();
    Object.assign(form.w, { selectedRoomDayBookings: (name = 'A') => list.get(name) || [], fetchFreshRoomBanquetSourceBooking: async name => {
        list.set(name, TWO_PARTIES);
        return form.real.fetchFreshRoomBanquetSourceBooking(name);
    } });
    await form.room('A');
    assert.deepEqual([form.offers(), form.field('selectedCustomerId').value], [TWO_ANSWERS, '']);
});

test('a booking without a client is nobody\'s party: a new one is saved next to it, and the question says why it is not offered', async t => {
    const nobody = { ...ACTIVITY, id: 'nobody', customerId: null, customerName: 'Animation' };
    for (const order of ['CR', 'RC']) {
        const alone = await openDay(t, [nobody], NEW_KITCHEN);
        await alone.time('17:30');
        const steps = { R: () => alone.room('A'), C: () => alone.client(99) };
        for (const step of order) await steps[step]();
        assert.deepEqual([alone.path().kind, Boolean(alone.path().blocked), alone.offers()], ['normal_booking', false, []], order);
    }
    const form = await openDay(t, [nobody, LATER], NEW_KITCHEN);
    await form.room('A');
    assert.deepEqual([form.field('selectedCustomerId').value, form.offers()], ['', ['11:00 Animation без клієнта: щоб додати до нього, спершу вкажіть там клієнта.', ...TWO_ANSWERS.slice(1)]]);
});

test('an order to take away is not asked about the orders of other clients', async t => {
    const takeaway = TWO_PARTIES.map(booking => ({ ...booking, room: 'На виніс' }));
    const form = await openDay(t, takeaway, NEW_KITCHEN);
    await form.room('На виніс');
    assert.deepEqual([form.offers(), form.field('selectedCustomerId').value, form.path().kind], [[], '', 'normal_booking']);
});

test('an answer stays the same button while the question is the same', async t => {
    const form = await openDay(t, TWO_PARTIES, NEW_KITCHEN);
    await form.room('A');
    const button = () => form.w.document.querySelector('[data-room-party="later"]');
    const pressed = button();
    form.w.renderBookingBanquetGroupSelector();
    assert.ok(pressed && pressed === button());
});

test('a choice of the room does not hide a time outside the working hours', async t => {
    const { w, room } = await openDay(t, [ACTIVITY], NEW_KITCHEN);
    w.setBookingTimeContextIssue('Поза робочими годинами');
    await room('A');
    assert.equal(w.bookingTimeContextIssue(), 'Поза робочими годинами');
});

test('a button of the banquet notice stays the same button while the notice says the same', async t => {
    const { w, state } = await openDay(t, [], NEW_KITCHEN);
    const button = () => w.document.querySelector('[data-booking-standalone-override]');
    state.activeBanquetIntent = 'add_to_existing';
    w.renderBookingBanquetGroupSelector();
    const pressed = button();
    w.renderBookingBanquetGroupSelector();
    assert.ok(pressed && pressed === button());
    state.activeBanquetIntent = null;
    w.renderBookingBanquetGroupSelector();
    assert.equal(button(), null);
});
