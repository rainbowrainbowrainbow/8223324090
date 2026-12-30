'use strict';

// A party keeps its menu, guests, tables, programmes and money whichever card a manager saves it from.
// The booking form shows one part of a party at a time: «Свята» the programmes, «Кімнати» the kitchen, and not even that
// in a company without the kitchen section. The form of 0.86.70 sent the hidden part empty, and a tab with it may still
// be open. The current form says what it showed. Both send their real requests here, copied from the browser.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, SERVICE_LINE, COMMENTS, KITCHEN, EMPTY_KITCHEN, OWN_PROGRAMME } = require('../helpers/banquet-party-fixture');
const { findLostParts, loadParties } = require('../../scripts/audit-banquet-lost-parts');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

const PROGRAMME_FIELDS = ['lineId', 'lineName', 'resourceId', 'resourceType', 'programId', 'programCode', 'label', 'programName', 'category',
    'duration', 'price', 'hosts', 'secondAnimator', 'secondAnimatorLineId', 'secondAnimatorLineName', 'pinataMode', 'pinataNumber',
    'pinataFillerNumber', 'pinataFiller', 'clientPinataServicePrice', 'clientPinataServiceNote', 'costume', 'kidsCount'];
const SHARED_FIELDS = ['id', 'date', 'time', 'room', 'roomResourceId', 'roomResourceType', 'status', 'customerId', 'updatedAt'];
const EMPTIED_FIELDS = ['notes', 'groupName', 'paymentMethod'];
const PROGRAMME_CARD = { card: 'programme', kitchenSection: true };
const KITCHEN_CARD = { card: 'kitchen', kitchenSection: true };

const PARTIES = {
    'a programme, its kitchen apart': { first: 'programme' },
    'two programmes, the kitchen apart': { first: 'programme', second: true },
    'a kitchen order, then a programme': { first: 'kitchen' },
    'a kitchen order, then two programmes': { first: 'kitchen', second: true },
    'a programme and a kitchen in one booking': { first: 'both' },
    'both in one booking and a second programme': { first: 'both', second: true }
};
// What the manager opened and whether the company has the kitchen section. The card of a programme always opens in
// «Свята», where the kitchen is never shown. The card of a kitchen and the panel of a banquet open in «Кімнати», where
// the programmes are never shown, also when they are in the same booking.
const CARDS = [
    { card: 'programme', kitchenSection: true },
    { card: 'programme', kitchenSection: false },
    { card: 'kitchen', kitchenSection: true },
    { card: 'kitchen', kitchenSection: false }
];

test('a save of a party keeps what its form did not show', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    t.after(() => db.end());
    const parties = await createBanquetParties(app, app.actors[0]);
    const { api, ok, customer, animation, workshop, freshDay, packageOf, workspace, priceOf, programme, banquetOf, detail, party, state, silent } = parties;

    const pick = (booking, keys) => Object.fromEntries(keys.map(key => [key, booking[key] ?? null]));
    const save = (group, body) => api('PUT', `/api/banquets/${group.id}/booking-set`,
        { primaryBookingId: group.primaryBookingId, activities: [], expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT, ...body });

    /** The whole banquet as the form of 0.86.70 sent it: a hidden kitchen empty, a hidden programme as a request of half an hour. */
    async function oldTab({ ids }, { card, kitchenSection }, typed, edit = () => {}) {
        const { group } = await banquetOf(ids.programme);
        const rooms = card === 'kitchen';
        const shown = rooms && kitchenSection;
        const primary = await detail(group.primaryBookingId);
        const kitchen = ids.kitchen ? await detail(ids.kitchen) : null;
        const others = [ids.programme, ids.second, ids.hosted].filter(id => id && id !== primary.id);
        const whole = booking => ({ ...pick(booking, [...SHARED_FIELDS, ...PROGRAMME_FIELDS, ...EMPTIED_FIELDS]) });
        const comments = { kitchen: null, activity: null, internal: null, [shown ? 'kitchen' : rooms ? 'internal' : 'activity']: typed };
        const activities = rooms ? [] : await Promise.all(others.map(async id => {
            const { id: bookingId, updatedAt: _updated, ...booking } = whole(await detail(id));
            const named = booking.programId === 'custom' ? { programName: 'Інше (вкажіть)', label: 'Інше' } : {};
            return { bookingId, ...booking, ...named, ...EMPTY_KITCHEN, extraData: { bookingPackage: packageOf(EMPTY_KITCHEN, booking.price),
                bookingWorkspace: workspace('event', { kitchen: null, activity: null, internal: null }) } };
        }));
        const visibleKitchen = shown ? KITCHEN : EMPTY_KITCHEN;
        if (kitchen && kitchen.id !== primary.id) {
            const hiddenProgramme = { ...SERVICE_LINE, programId: null, programCode: kitchenSection ? 'KITCHEN' : 'LEAD', label: kitchenSection ? 'Кухня' : 'Заявка',
                programName: customer.name, category: 'custom', duration: 30, price: 0, hosts: 0, kidsCount: 20, costume: null,
                secondAnimator: null, secondAnimatorLineId: null, secondAnimatorLineName: null,
                ...(kitchenSection ? { menuWorkflow: { mode: 'preorder' } } : {}) };
            const body = {
                primaryPatch: { ...whole(primary), ...(rooms ? hiddenProgramme : {}), extraData: primary.extraData },
                packageOwnerBookingId: kitchen.id,
                packageOwnerPatch: { ...pick(kitchen, ['date', 'room', 'roomResourceId', 'customerId']), kidsCount: rooms ? 20 : 15, programBasePrice: 0,
                    ...visibleKitchen, extraData: { bookingPackage: packageOf(visibleKitchen) } },
                activities
            };
            edit(body, body.packageOwnerPatch);
            return save(group, body);
        }
        const base = rooms ? 0 : priceOf(animation);
        const scenario = shown ? 'kitchen_only' : rooms ? 'lead_only' : 'event';
        const { lineId: _line, ...servicePlace } = SERVICE_LINE;
        const body = { activities, primaryPatch: { ...whole(primary), ...(rooms ? { ...servicePlace, kidsCount: 20 } : {}), programBasePrice: base, ...visibleKitchen,
            extraData: { bookingPackage: packageOf(visibleKitchen, base), bookingWorkspace: workspace(scenario, comments) } } };
        edit(body, body.primaryPatch);
        return save(group, body);
    }

    /** The current form: only what was on the screen, and the names of those parts. `edit` changes the request like a person. */
    async function currentForm({ ids }, { card, kitchenSection }, typed, edit = () => {}) {
        const { group } = await banquetOf(ids.programme);
        const rooms = card === 'kitchen';
        const shown = rooms && kitchenSection;
        const primary = await detail(group.primaryBookingId);
        const comment = shown ? 'kitchen' : rooms ? 'internal' : 'activity';
        const kitchenId = ids.kitchen || ids.programme;
        const commented = await detail(rooms ? kitchenId : ids.programme);
        const bookingWorkspace = { ...commented.extraData.bookingWorkspace, comments: { ...commented.extraData.bookingWorkspace.comments, [comment]: typed } };
        const programmeInPrimary = !rooms && primary.id === ids.programme;
        const body = { primaryPatch: pick(primary, SHARED_FIELDS.filter(key => key !== 'time')), activities: [], removedActivityIds: [],
            shownParts: { programme: !rooms, kitchen: shown, comment } };
        body.primaryPatch.extraData = {};
        if (programmeInPrimary) Object.assign(body.primaryPatch, { time: primary.time, ...pick(primary, ['lineId', 'lineName', 'resourceId', 'resourceType', 'programId']) });
        if (!rooms) {
            for (const id of [ids.programme, ids.second, ids.hosted]) {
                if (!id || id === primary.id) continue;
                const { programId, time } = await detail(id);
                body.activities.push({ bookingId: id, programId, time, extraData: id === commented.id ? { bookingWorkspace } : {} });
            }
        }
        let kitchenPatch = null;
        if (shown) {
            const own = primary.id === kitchenId;
            kitchenPatch = own ? body.primaryPatch : { ...pick(commented, ['date', 'room', 'roomResourceId', 'customerId']), extraData: {} };
            Object.assign(kitchenPatch, { time: commented.time, ...(ids.kitchen ? { kidsCount: 20 } : {}), programBasePrice: 0, ...KITCHEN });
            kitchenPatch.extraData = { bookingPackage: packageOf(KITCHEN), bookingWorkspace };
            if (!own) Object.assign(body, { packageOwnerBookingId: ids.kitchen, packageOwnerPatch: kitchenPatch });
        } else if (rooms) {
            // Without the kitchen section the form shows the main booking of the banquet and its internal comment.
            const main = primary.extraData.bookingWorkspace;
            body.primaryPatch.time = primary.time;
            body.primaryPatch.extraData.bookingWorkspace = { ...main, comments: { ...main.comments, internal: typed } };
        } else if (programmeInPrimary) {
            body.primaryPatch.extraData.bookingWorkspace = bookingWorkspace;
        }
        edit(body, kitchenPatch);
        return save(group, body);
    }

    for (const [name, structure] of Object.entries(PARTIES)) {
        for (const view of CARDS) {
            // A single booking is not a banquet with a panel.
            if (view.card === 'kitchen' && structure.first === 'both' && !structure.second) continue;
            const where = `${view.card} card, kitchen section ${view.kitchenSection ? 'on' : 'off'}`;
            await t.test(`${name}; ${where}: an open tab with the old form loses nothing`, async () => {
                const event = await party(structure);
                const before = await state(event.ids);
                ok(await oldTab(event, view, 'Нова примітка'));
                assert.deepEqual(silent(await state(event.ids)), silent(before));
            });
            await t.test(`${name}; ${where}: the current form changes only the comment`, async () => {
                const event = await party(structure);
                const before = await state(event.ids);
                ok(await currentForm(event, view, 'Нова примітка'));
                const leader = (await banquetOf(event.ids.programme)).group.primaryBookingId === event.ids.kitchen ? 'kitchen' : 'programme';
                const [key, type] = view.card === 'programme' ? ['programme', 'activity']
                    : view.kitchenSection ? [event.ids.kitchen ? 'kitchen' : 'programme', 'kitchen'] : [leader, 'internal'];
                before[key].comments[type] = 'Нова примітка';
                assert.deepEqual(await state(event.ids), before);
            });
        }
    }

    // ---------- What a person really changes still changes, and only that ----------
    const forms = { 'the current form': currentForm, 'an open old tab': oldTab };
    for (const first of ['programme', 'kitchen']) {
        for (const [name, form] of Object.entries(forms)) {
            await t.test(`${first} first: ${name} removes the second programme`, async () => {
                const event = await party({ first, second: true });
                const before = await state(event.ids);
                ok(await form(event, PROGRAMME_CARD, COMMENTS.activity, body => {
                    body.activities = body.activities.filter(item => item.bookingId !== event.ids.second);
                    if (body.removedActivityIds) body.removedActivityIds = [event.ids.second];
                }));
                const after = await state(event.ids);
                assert.equal(after.second.status, 'cancelled');
                for (const party of [before, after]) for (const key of ['second', 'money']) delete party[key];
                assert.deepEqual(silent(after), silent(before));
            });
            await t.test(`${first} first: ${name} removes the whole menu and changes the guests`, async () => {
                const event = await party({ first });
                const before = await state(event.ids);
                const entry = (before.kitchen.price - 1380) / 20;
                ok(await form(event, KITCHEN_CARD, COMMENTS.kitchen, (_body, kitchen) => {
                    const emptied = { ...KITCHEN, menuPositions: [], banquetMenu: null, banquetGuests: 25, banquetAdults: 7, banquetTables: 3 };
                    Object.assign(kitchen, emptied, { kidsCount: 25 });
                    kitchen.extraData.bookingPackage = packageOf(emptied);
                }));
                Object.assign(before.kitchen, { menu: [], banquet_menu: null, banquet_guests: 25, banquet_adults: 7, banquet_tables: 3, kids_count: 25, price: entry * 25 });
                before.money.find(item => item.booking_id === event.ids.kitchen).amount = entry * 25;
                assert.deepEqual(silent(await state(event.ids)), silent(before));
            });
        }
    }

    await t.test('a programme in one booking with the kitchen: children, costume and time change, the menu and the guests stay', async () => {
        const event = await party({ first: 'both', second: true });
        const before = await state(event.ids);
        ok(await currentForm(event, PROGRAMME_CARD, COMMENTS.activity, body => {
            Object.assign(body.primaryPatch, { kidsCount: 18, costume: 'Супергерой', time: '12:30' });
            Object.assign(body.activities[0], { kidsCount: 18, price: 18 * Number(workshop.price) });
        }));
        Object.assign(before.programme, { kids_count: 18, costume: 'Супергерой', time: '12:30' });
        const price = 18 * Number(workshop.price);
        Object.assign(before.second, { kids_count: 18, price });
        before.money.find(item => item.booking_id === event.ids.second).amount = price;
        assert.deepEqual(await state(event.ids), before);
    });

    for (const [name, structure] of Object.entries(PARTIES)) {
        for (const view of structure.first === 'both' && !structure.second ? [PROGRAMME_CARD] : [PROGRAMME_CARD, KITCHEN_CARD]) {
            await t.test(`${name}; ${view.card} card: another day and room move the whole party, a room of its own stays`, async () => {
                const place = await freshDay();
                const next = await freshDay();
                for (const host of place.hosts) {
                    await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, $4, '#008060', false)",
                        [CONTEXT, next.date, host.id, host.name]);
                }
                const event = await party(structure, { place, secondFields: { room: place.otherRoom.name, roomResourceId: place.otherRoom.id } });
                const before = await state(event.ids);
                ok(await currentForm(event, view, view.card === 'kitchen' ? COMMENTS.kitchen : COMMENTS.activity, (body, kitchen) => {
                    for (const patch of new Set([body.primaryPatch, kitchen].filter(Boolean))) {
                        Object.assign(patch, { date: next.date, room: next.room.name, roomResourceId: next.room.id });
                    }
                }));
                const after = await state(event.ids);
                for (const key of Object.keys(event.ids)) {
                    const moved = { date: next.date, ...(key === 'second' ? {} : { room: next.room.name, room_resource_id: next.room.id }) };
                    // The kitchen form counts the entry again by the new day; the programme form leaves the agreed sum.
                    if (key === (event.ids.kitchen ? 'kitchen' : 'programme') && view.card === 'kitchen') moved.price = after[key].price;
                    assert.deepEqual(after[key], { ...before[key], ...moved }, key);
                }
            });
        }
    }

    for (const [name, form] of Object.entries(forms)) {
        await t.test(`${name}: tickets of the hidden kitchen stay, and a move that would recount them is refused`, async () => {
            const ticketQuantities = [{ code: 'birthday_child', quantity: 1 }];
            for (const first of ['programme', 'kitchen']) {
                const place = await freshDay();
                const { quote } = ok(await api('POST', '/api/bookings/ticket-quote',
                    { date: place.date, roomResourceId: place.room.id, banquetGuests: 20, banquetAdults: 6, ticketQuantities }));
                const event = await party({ first }, { place, kitchenFields: { ticketQuantities, ticketQuote: quote } });
                const before = await state(event.ids);
                assert.ok(before.kitchen.tickets.length, 'the kitchen has tickets');
                ok(await form(event, PROGRAMME_CARD, COMMENTS.activity));
                assert.deepEqual(silent(await state(event.ids)), silent(before));
                const moved = await form(event, PROGRAMME_CARD, COMMENTS.activity, body => Object.assign(body.primaryPatch, { date: '2099-12-01' }));
                assert.equal(moved.status, 409, `${moved.data?.code}`);
                assert.equal(moved.data.code, 'TICKET_FULL_EDIT_REQUIRED');
                assert.deepEqual(silent(await state(event.ids)), silent(before));
            }
        });
    }

    await t.test('a discount is counted from the whole booking, also when its kitchen is not on the screen', async () => {
        const code = `QA${suffix.slice(0, 6).toUpperCase()}`;
        await db.query("INSERT INTO discount_codes (code, name, type, value, category, is_active, min_order) VALUES ($1, 'QA', 'percent', 10, 'animation', true, 0)", [code]);
        const event = await party({ first: 'both' }, { programmeFields: { promoCode: code } });
        const before = await state(event.ids);
        assert.ok(before.programme.discount_amount > 0 && before.programme.original_price > before.programme.price);
        for (const form of Object.values(forms)) {
            ok(await form(event, PROGRAMME_CARD, COMMENTS.activity));
            assert.deepEqual(silent(await state(event.ids)), silent(before));
        }
    });

    await t.test('a second host stays when the kitchen is saved and moves with the programme', async () => {
        const place = await freshDay();
        const second = place.hosts[2];
        const event = await party({ first: 'programme' }, { place,
            programmeFields: { hosts: 2, secondAnimator: second.name, secondAnimatorLineId: second.id, secondAnimatorLineName: second.name } });
        const { rows: [linked] } = await db.query('SELECT id FROM bookings WHERE linked_to = $1', [event.ids.programme]);
        event.ids.linked = linked.id;
        const before = await state(event.ids);
        assert.equal(before.linked.line_id, second.id);
        for (const form of Object.values(forms)) {
            for (const kitchenSection of [true, false]) {
                ok(await form(event, { card: 'kitchen', kitchenSection }, COMMENTS.kitchen));
                assert.deepEqual(silent(await state(event.ids)), silent(before));
            }
        }
        ok(await currentForm(event, PROGRAMME_CARD, COMMENTS.activity, body => Object.assign(body.primaryPatch, { time: '12:30' })));
        for (const key of ['programme', 'linked']) before[key].time = '12:30';
        assert.deepEqual(silent(await state(event.ids)), silent(before));
    });

    await t.test('a kitchen stands in the room together with a programme of two hosts, but not with a stranger', async () => {
        const kitchenFields = { time: '12:15' };
        const place = await freshDay();
        const [, , second] = place.hosts;
        const { ids } = await party({ first: 'programme' }, { place, kitchenFields,
            programmeFields: { hosts: 2, secondAnimator: second.name, secondAnimatorLineId: second.id, secondAnimatorLineName: second.name } });
        const { members } = await banquetOf(ids.programme);
        assert.deepEqual(members.map(member => member.bookingId).sort(), Object.values(ids).sort());

        const busy = await freshDay();
        const { rows: [stranger] } = await db.query("INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Інший Клієнт', '+380000000003') RETURNING id", [CONTEXT]);
        ok(await api('POST', '/api/bookings', programme(busy, animation, busy.hosts[1], '13:00', { customerId: stranger.id })));
        await assert.rejects(party({ first: 'programme' }, { place: busy, kitchenFields }), /409 MEMBER_BOOKING_ROOM_CONFLICT/);
    });

    const CLIENT_PINATA = { programId: 'pinata', programCode: 'Пін', programName: 'Піньята', label: 'Пін(15)', category: 'pinata', duration: 15, price: 350,
        pinataMode: 'client', clientPinataServicePrice: 350, clientPinataServiceNote: 'Піньята клієнта, висить біля сцени' };
    /** A party with such programmes and a third one, which has a paid extra host of its own. */
    async function unusualParty(first) {
        const place = await freshDay();
        const event = await party({ first, second: true }, { place, programmeFields: OWN_PROGRAMME, secondFields: CLIENT_PINATA });
        const { group } = await banquetOf(event.ids.programme);
        const booking = programme(place, animation, place.hosts[0], '16:30');
        const paidHost = { programId: 'anim_extra', lineId: place.hosts[2].id, lineName: place.hosts[2].name, date: place.date, time: '16:30',
            duration: booking.duration, status: 'confirmed' };
        const added = ok(await api('POST', `/api/banquets/${group.id}/activity-booking`,
            { sourceBookingId: group.primaryBookingId, booking, linkedBookings: [paidHost] }));
        event.ids.hosted = (added.booking || added.activityBooking).id;
        event.ids.host = (await db.query('SELECT id FROM bookings WHERE linked_to = $1', [event.ids.hosted])).rows[0].id;
        return event;
    }
    for (const first of ['programme', 'kitchen']) {
        await t.test(`${first} first: a programme of the client's own, a pinata and a paid extra host stay as they were`, async () => {
            for (const [name, form] of Object.entries(forms)) {
                for (const view of CARDS) {
                    const event = await unusualParty(first);
                    const before = await state(event.ids);
                    assert.equal(before.host.program_id, 'anim_extra');
                    assert.ok(before.hosted.price > priceOf(animation));
                    ok(await form(event, view, COMMENTS.activity));
                    assert.deepEqual(silent(await state(event.ids)), silent(before), `${name}, ${view.card} card, kitchen section ${view.kitchenSection}`);
                }
            }
        });
        await t.test(`${first} first: a paid extra host moves with the party to another day and keeps the agreed sum`, async () => {
            const event = await unusualParty(first);
            const next = await freshDay();
            for (const host of event.hosts) {
                await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, $4, '#008060', false)",
                    [CONTEXT, next.date, host.id, host.name]);
            }
            const before = await state(event.ids);
            ok(await currentForm(event, KITCHEN_CARD, COMMENTS.kitchen, (body, kitchen) => {
                for (const patch of new Set([body.primaryPatch, kitchen])) Object.assign(patch, { date: next.date });
            }));
            const after = await state(event.ids);
            for (const key of ['programme', 'second', 'hosted', 'host']) assert.deepEqual(after[key], { ...before[key], date: next.date }, key);
        });
    }

    await t.test('a tab that is behind the saved party is refused and changes nothing', async () => {
        for (const [name, form] of Object.entries(forms)) {
            for (const view of [PROGRAMME_CARD, KITCHEN_CARD]) {
                const event = await party({ first: 'programme', second: true });
                const { group: { updatedAt } } = await banquetOf(event.ids.programme);
                ok(await currentForm(event, PROGRAMME_CARD, 'Збережено в іншій вкладці'));
                const before = await state(event.ids);
                const late = await form(event, view, 'Пізніша примітка', body => { body.expectedGroupUpdatedAt = updatedAt; });
                assert.equal(late.status, 409, `${name}, ${view.card} card: ${late.data?.code}`);
                assert.deepEqual(await state(event.ids), before);
            }
        }
    });

    await t.test('a changed status of one card is the status of the whole party', async () => {
        for (const structure of [{ first: 'programme', second: true }, { first: 'kitchen', second: true }]) {
            for (const view of [PROGRAMME_CARD, KITCHEN_CARD]) {
                const event = await party(structure);
                const before = await state(event.ids);
                ok(await currentForm(event, view, view.card === 'kitchen' ? COMMENTS.kitchen : COMMENTS.activity,
                    body => { body.primaryPatch.status = 'preliminary'; }));
                const after = await state(event.ids);
                for (const key of Object.keys(event.ids)) assert.deepEqual(after[key], { ...before[key], status: 'preliminary' }, key);
            }
        }
    });

    await t.test('one booking with both parts and no banquet keeps its kitchen in both forms', async () => {
        for (const name of Object.keys(forms)) {
            const place = await freshDay();
            const base = priceOf(animation);
            const { booking: { id } } = ok(await api('POST', '/api/bookings', programme(place, animation, place.hosts[0], '12:00', {
                price: base + 1380, programBasePrice: base, ...KITCHEN,
                extraData: { bookingPackage: packageOf(KITCHEN, base), bookingWorkspace: workspace('event_kitchen', COMMENTS) } })));
            const before = await state({ id });
            const booking = await detail(id);
            const fields = pick(booking, [...SHARED_FIELDS, ...PROGRAMME_FIELDS]);
            const typed = { ...COMMENTS, activity: 'Нова примітка' };
            const old = { ...EMPTY_KITCHEN, notes: null, groupName: null, paymentMethod: null, deposit: null, banquetDeposit: null,
                extraData: { bookingPackage: packageOf(EMPTY_KITCHEN, base), bookingWorkspace: workspace('event', { ...typed, kitchen: null }) } };
            const current = { shownParts: { programme: true, kitchen: false, comment: 'activity' },
                extraData: { bookingWorkspace: { ...booking.extraData.bookingWorkspace, comments: typed } } };
            ok(await api('PUT', `/api/bookings/${id}`, { ...fields, price: base, programBasePrice: base, updatedAtVersion: booking.updatedAtVersion,
                businessContext: CONTEXT, ...(name === 'the current form' ? current : old) }));
            before.id.comments.activity = 'Нова примітка';
            assert.deepEqual(await state({ id }), before, name);
        }
    });

    await t.test('the search for lost parts finds nothing after all these saves and finds a kitchen that the site had emptied', async () => {
        const search = async () => findLostParts(await loadParties(db, { businessContext: CONTEXT, from: '2026-01-01' })).found;
        assert.deepEqual(await search(), []);
        const { ids } = await party({ first: 'programme' });
        const { group } = await banquetOf(ids.programme);
        const previous = await detail(ids.kitchen);
        const updated = { ...previous, ...EMPTY_KITCHEN, extraData: { ...previous.extraData, bookingPackage: packageOf(EMPTY_KITCHEN, 0) } };
        await db.query('UPDATE bookings SET banquet_guests = NULL, banquet_adults = NULL, banquet_tables = NULL, extra_data = $2 WHERE id = $1', [ids.kitchen, updated.extraData]);
        const { rows: [{ id: journalId }] } = await db.query('INSERT INTO history (business_context, action, data) VALUES ($1, $2, $3) RETURNING id',
            [CONTEXT, 'banquet_booking_set_package_owner_updated', { group_id: group.id, booking_id: ids.kitchen, previous, updated }]);
        assert.deepEqual((await search()).map(({ lost, bookingId, journalId: found, guests, positions }) => ({ lost, bookingId, found, guests, positions })),
            [{ lost: 'kitchen', bookingId: ids.kitchen, found: journalId, guests: KITCHEN.banquetGuests, positions: packageOf(KITCHEN, 0).menuPositions.length }]);
    });
});
