'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyEffectiveBookingPrice, checkStoredChildCount } = require('../services/productPricing');
const { prepareHosts, editHost } = require('../services/bookingExtraHost');
const { hostParticipation } = require('../js/booking-activity-schedule');
const { sanitizeOffer, syncOffer } = require('../services/bookingPromotion');
const { setPartyMembership, translatedRows } = require('../services/bookingParty');
const { changes, visible } = require('../services/bookingNotifications');

const context = 'event_genix';
const slot = (time, duration = 60) => ({ date: '2030-01-02', time, duration, programId: 'test',
    price: 1500, lineId: 'animator1', status: 'confirmed', extraData: { bookingPackage: {} } });
const host = index => ({ programId: 'anim_extra', activityIndex: index, lineId: 'animator3', price: 1 });
const rate = { query: async () => ({ rows: [{ value: 700 }] }) };

test('per-child pricing uses the catalog and requires a whole count within both bounds', async () => {
    const db = { query: async () => ({ rows: [{ id: 'test', is_per_child: true, price: 540, category: 'masterclass' }] }) };
    for (const count of [undefined, null, '', 0, -1, 1.5, 51, 999, '2x', '1e1', true]) {
        await assert.rejects(applyEffectiveBookingPrice(db, { ...slot('12:00'), kidsCount: count }), { statusCode: 422 });
    }
    for (const count of [1, '8', 50]) {
        const booking = { ...slot('12:00'), price: 2, kidsCount: count };
        const snapshot = await applyEffectiveBookingPrice(db, booking);
        assert.equal(booking.price, 540 * Number(count));
        assert.equal(snapshot.productCategory, 'masterclass');
        assert.equal(booking.extraData.bookingPackage.finalTotal, booking.price);
    }
});

test('rescheduling a historical park pinata restores its base before repricing a host and promotion', async () => {
    const existingBooking = {
        id: 'P1', status: 'confirmed', program_id: 'pinata', category: 'pinata', pinata_mode: 'park',
        pinata_number: '530', date: '2099-04-01', price: 1600, original_price: 1700, discount_amount: 100,
        extra_data: { extraHost: { amount: 700, hourlyRate: 700 }, promotion: { originalPrice: 1700, discountAmount: 100 } }
    };
    const next = { programId: 'pinata', category: 'pinata', pinataMode: 'park', pinataNumber: '530', date: '2099-04-02' };
    const snapshot = await applyEffectiveBookingPrice({ query: async () => assert.fail('unexpected new price lookup') },
        next, { existingBooking, businessContext: context });
    assert.equal(snapshot.source, 'stored_booking');
    assert.equal(snapshot.price, 1000);
    assert.equal(next.price, 1000);
});

test('an older draft cannot skip child validation by using the confirmation shortcut', async () => {
    const db = { query: async () => ({ rows: [{ is_per_child: true }] }) };
    for (const kids_count of [null, 0, 999]) {
        await assert.rejects(checkStoredChildCount(db, { program_id: 'test', kids_count }), { statusCode: 422 });
    }
    await checkStoredChildCount(db, { program_id: 'test', kids_count: 8 });
});

test('host participation includes only the union of chosen intervals, with one rounding for the total', () => {
    const plan = hostParticipation([slot('13:30'), slot('12:00', 120), slot('12:15', 15), slot('16:00', 30)], 700);
    assert.equal(plan.minutes, 180);
    assert.equal(plan.amount, 2100);
    assert.deepEqual(plan.parts.map(p => p.duration), [120, 0, 30, 30]);
    assert.equal(plan.parts.find(p => p.index === 0).time, '14:00');
    const odd = hostParticipation([slot('12:00', 10), slot('12:30', 10), slot('13:00', 10)], 700);
    assert.equal(odd.parts.reduce((total, item) => total + item.price, 0), 350);
});

test('only selected programs carry host income, server ignores submitted prices and checks the rate', async () => {
    const owners = [slot('12:00'), slot('14:00')];
    const plan = await prepareHosts(rate, owners, [host(1)], context);
    assert.equal(owners[0].price, 1500);
    assert.equal(owners[1].price, 2200);
    assert.equal(plan.get(owners[1]).price, 700);
    assert.equal(owners[1].extraData.bookingPackage.finalTotal, 2200);
    await assert.rejects(prepareHosts(rate, [slot('12:00')], [{ ...host(0), hourlyRate: 1 }], context), { statusCode: 409 });
    await assert.rejects(prepareHosts(rate, [slot('12:00')], [{ ...host(0), lineId: 'animator1' }], context), { statusCode: 409 });
    await assert.rejects(prepareHosts(rate, [slot('12:00')], [host(0), host(0)], context), { statusCode: 422 });
});

test('host links must match their program before overlap and price are recalculated', async () => {
    for (const fields of [{ date: '2031-01-02' }, { time: '15:00' }, { duration: 30 }, { status: 'cancelled' }]) {
        const owner = slot('12:00');
        await assert.rejects(prepareHosts(rate, [owner], [{ ...host(0), ...fields }], context),
            { code: 'EXTRA_HOST_INVALID' });
        assert.equal(owner.price, 1500);
    }
    const owners = [slot('12:00'), slot('12:30')];
    const plan = await prepareHosts(rate, owners, [host(0), host(1)], context);
    assert.equal(plan.get(owners[1]).duration, 30);
    assert.equal(plan.get(owners[1]).time, '13:00');
    assert.equal(owners[0].price + owners[1].price, 3000 + 1050);
});

test('banquet pricing takes a new activity from the catalog and keeps the submitted price of a pinata', async () => {
    const db = { query: async () => ({ rows: [{ id: 'test', is_per_child: false, price: 1900 }] }) };
    const booking = slot('12:00');
    await applyEffectiveBookingPrice(db, booking, { keepPinataPrice: true });
    assert.equal(booking.price, 1900);
    const pinata = { ...slot('12:00'), pinataMode: 'park', pinataNumber: '12' };
    assert.equal(await applyEffectiveBookingPrice(db, pinata, { keepPinataPrice: true }), null);
    assert.equal(pinata.price, 1500);
});

test('editing or moving an old, unpriced host never buys an option without an explicit selection', async () => {
    const old = { id: 'legacy', date: '2030-01-02', time: '12:00', duration: 60, status: 'confirmed',
        line_id: 'animator1', price: 1500, extra_data: {} };
    const previous = { id: 'host', line_id: 'animator3', price: 0, time: '12:00', duration: 60 };
    const saved = [];
    let rates = 0;
    const db = { query: async (sql, values) => {
        if (sql.includes('SELECT id, line_id, price')) return { rows: [previous] };
        if (sql.includes('FROM price_rules')) { rates++; return { rows: [{ value: 900 }] }; }
        if (sql.includes('UPDATE bookings SET date=')) {
            saved.push([values[0], values[4], values[5], values[7]]);
            return { rows: [previous] };
        }
        if (/pg_advisory_xact_lock|FROM bookings|FROM afisha/.test(sql)) return { rows: [] };
        assert.fail('Unexpected SQL ' + sql);
    } };
    const ensure = async (_, params) => ({ lineId: params.lineId, name: 'Host' });
    const notes = { ...slot('12:00'), notes: 'Updated note' };
    await editHost(db, notes, old, context, ensure);
    assert.equal(notes.price, 1500);
    assert.equal(notes.extraData.extraHost, undefined);
    assert.deepEqual(saved, []);
    const moved = slot('14:00');
    await editHost(db, moved, old, context, ensure);
    assert.equal(rates, 0);
    assert.equal(moved.price, 1500);
    assert.equal(moved.extraData.extraHost, undefined);
    assert.deepEqual(saved, [['host', '14:00', 60, 0]]);
    const selected = { ...slot('12:00'), extraHost: { lineId: 'animator3' } };
    await editHost(db, selected, old, context, ensure);
    assert.equal(rates, 1);
    assert.equal(selected.price, 2400);
    assert.equal(selected.extraData.extraHost.amount, 900);
    assert.deepEqual(saved[1], ['host', '12:00', 60, 900]);
    const edited = slot('12:00');
    await editHost(db, edited, { ...old, price: selected.price, extra_data: selected.extraData }, context, ensure);
    assert.equal(edited.price, 2400);
    assert.equal(edited.extraData.bookingPackage.extraHostSubtotal, 900);
    assert.equal(rates, 1);
});

test('replacing a second animator keeps the paid host and rejects an occupied slot before updating it', async () => {
    const old = { id: 'original', duration: 60, extra_data: { extraHost: { hourlyRate: 700, minutes: 60, amount: 700 } } };
    const db = { query: async (sql, values) => {
        if (sql.includes("program_id='anim_extra'")) return { rows: [{ id: 'host', line_id: 'animator3' }] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('FROM bookings')) {
            assert.ok(values.includes('animator3'));
            return { rows: [{ id: 'busy', time: '14:15', duration: 30, status: 'confirmed' }] };
        }
        assert.fail('Unexpected SQL ' + sql);
    } };
    const booking = { ...slot('14:00'), secondAnimatorLineId: 'animator4' };
    await assert.rejects(editHost(db, booking, old, context, async (_, params) => ({ lineId: params.lineId, name: 'Host' })),
        { statusCode: 409, code: 'EXTRA_HOST_INVALID' });
    assert.equal(booking.price, 2200);
});

test('party identifiers come from the server and a move preserves every offset and break', () => {
    const owners = [slot('12:00'), slot('13:15')];
    owners[0].extraData.partyId = 'untrusted';
    setPartyMembership(owners, true);
    assert.equal(owners[0].extraData.partyId, owners[1].extraData.partyId);
    assert.notEqual(owners[0].extraData.partyId, 'untrusted');
    const group = translatedRows(owners, owners[0], '2030-02-01', '14:00');
    assert.deepEqual(group.map(item => item.time), ['14:00', '15:15']);
    assert.throws(() => translatedRows(owners, owners[0], '2030-02-01', '22:00'), { code: 'PARTY_ACTION_CONFLICT' });
    assert.throws(() => translatedRows([{ ...owners[1], date: '2030-02-01' }], owners[0], '2030-02-01', '14:00'),
        { code: 'PARTY_ACTION_CONFLICT' });
});

test('a forged offer cannot authorize an adjustment for a program without a fresh server quote', async () => {
    const extra = { promotion: { code: 'forged' }, partyId: 'untrusted', extraHost: { amount: -1 } };
    sanitizeOffer(extra);
    assert.deepEqual(extra, {});
    await assert.rejects(syncOffer(null, { id: 'one', price: 2 }, {}, { promoCode: 'FAKE', extraData: {} }, null, context),
        { code: 'promo_unsupported' });
});

test('shared notifications exclude private notes, drafts and linked occupancy', () => {
    const row = { ...slot('12:00'), id: 'one', business_context: context };
    assert.equal(visible(row), true);
    for (const override of [{ status: 'preliminary' }, { linked_to: row.id }, { skip_notification: true }]) {
        assert.equal(visible({ ...row, ...override }), false);
    }
    assert.equal(changes(row, { ...row, notes: 'private', price: 20 }), '');
    assert.match(changes(row, { ...row, time: '13:30' }), /12:00 → 13:30/);
});

test('host requests match each full program before shared intervals are billed', async () => {
    for (const invalid of [{ time: '13:00' }, { date: '2030-01-03' }, { duration: 30 }, { status: 'preliminary' }]) {
        const owner = slot('12:00');
        await assert.rejects(prepareHosts(rate, [owner], [{ ...host(0), ...invalid }], context),
            { statusCode: 422, code: 'EXTRA_HOST_INVALID' });
        assert.equal(owner.price, 1500);
    }
    const owners = [slot('12:00'), slot('12:30')];
    const links = owners.map((owner, i) => ({ ...host(i), time: owner.time, date: owner.date, duration: owner.duration }));
    await prepareHosts(rate, owners, links, context);
    assert.deepEqual(links.map(row => [row.time, row.duration, row.price]), [['12:00', 60, 700], ['13:00', 30, 350]]);
    assert.deepEqual(owners.map(row => row.price), [2200, 1850]);
});

test('a stored park pinata package keeps the program base separate from the paid host on reprice', async () => {
    const existingBooking = {
        id: 'P2', program_id: 'pinata', category: 'pinata', pinata_mode: 'park', pinata_number: '530',
        date: '2099-04-01', price: 1700, extra_data: {
            bookingPackage: { programBasePrice: 1000, finalTotal: 1700, extraHostSubtotal: 700 },
            pinataCatalogQuote: { number: '530', programId: 'pinata', total: 1000 },
            extraHost: { lineId: 'animator3', minutes: 60, amount: 700, hourlyRate: 700 }
        }
    };
    const owner = { ...slot('12:00'), programId: 'pinata', category: 'pinata', pinataMode: 'park', pinataNumber: '530' };
    await applyEffectiveBookingPrice({ query: async () => assert.fail('catalog should stay untouched') },
        owner, { existingBooking, businessContext: context });
    await prepareHosts(rate, [owner], [host(0)], context);
    assert.equal(owner.price, 1700);
    assert.equal(owner.extraData.bookingPackage.programBasePrice, 1000);
    assert.equal(owner.extraData.bookingPackage.extraHostSubtotal, 700);
    assert.equal(owner.extraData.bookingPackage.finalTotal, 1700);
    assert.equal(owner.extraData.pinataCatalogQuote.total, 1000);
});
