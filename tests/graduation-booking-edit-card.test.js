'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rules = require('../services/graduationBookingCard');
const { followBanquet } = require('../services/banquetFormParts');

function editor(allowed = true) {
    return (old, patch) => rules.graduationCardInput(old, patch, { canUseCustomers: () => allowed });
}
function fixture() {
    return { id: 'QA27', date: '2027-05-28', time: '12:07', category: 'graduation', status: 'confirmed',
        room_resource_id: 'r1', room: 'Зала 1', price: 25125, duration: 37, payment_method: 'cash', notes: 'prior',
        extra_data: { kidsCount: 27, kitchen: { menu: 'A', guests: 31, adults: 4 }, eventStartTime: '12:07', eventEndTime: '12:44',
            graduationSegments: [{ roomResourceId: 'r1', room: 'Зала 1', startOffsetMin: 7, durationMin: 30 },
                { roomResourceId: 'r1', bookingId: 'other', startOffsetMin: 0, durationMin: 7 }],
            serviceTiming: [{ startTime: '12:14', endTime: '12:44' }] } };
}
test('graduation card changes only the requested fields and never infers a payment reset', () => {
    const old = fixture();
    for (const patch of [{ notes: 'new' }, { kidsCount: 24 }, { customerId: 25 }, { date: '2027-05-29' }]) {
        const { data } = editor()(old, patch);
        assert.equal(data.paymentMethod, 'cash');
        assert.deepEqual(data.extraData.kitchen, old.extra_data.kitchen);
        assert.deepEqual(data.extraData.graduationSegments, old.extra_data.graduationSegments);
        assert.equal(data.extraData.kidsCount, patch.kidsCount ?? 27);
        for (const key of ['price','category','lineId','duration','status','banquetGuests']) assert.equal(Object.hasOwn(data, key), false);
    }
    assert.deepEqual(old, fixture());
});
test('room and start move preserves relative offsets, other member and duration', () => {
    const { data } = editor()(fixture(), { room: 'Зала 2', roomResourceId: 'r2', time: '12:15' });
    assert.equal(data.extraData.graduationSegments[0].roomResourceId, 'r2');
    assert.equal(data.extraData.graduationSegments[1].roomResourceId, 'r1');
    assert.equal(data.extraData.graduationSegments[0].startOffsetMin, 7);
    assert.equal(data.extraData.eventEndTime, '12:52');
    assert.deepEqual(data.extraData.serviceTiming[0], { startTime: '12:22', endTime: '12:52' });
});
test('card rejects unrelated fields, wrong context, inactive booking and incomplete resource', () => {
    const prepare = editor();
    for (const patch of [{ price: 0 }, { paymentMethod: null }, { status: 'confirmed' }, { lineId: 'room' },
        { room: 'other' }, { kidsCount: -1 }, { customerId: '22abc' }, { extraData: {} }, { time: '23:57' }]) {
        assert.equal(prepare(fixture(), patch).status, 400);
    }
    assert.equal(editor(false)(fixture(), { customerId: 9 }).status, 403);
    assert.equal(prepare({ ...fixture(), category: 'custom' }, { notes: 'new' }).status, 409);
    assert.equal(prepare({ ...fixture(), status: 'cancelled' }, { notes: 'new' }).status, 409);
});
test('the booking card names a graduation once and keeps the code of other programs', () => {
    const code = fs.readFileSync(path.join(__dirname, '../js/booking.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = code.indexOf('function bookingDetailModalTitle(');
    const title = vm.runInNewContext(`${code.slice(start, code.indexOf('\n}\n', start) + 2)}\nbookingDetailModalTitle`,
        { shouldHideBookingWorkspaceScenarioDetail: () => false });
    const name = 'Випускний: Найкращий діджей';
    assert.equal(title({ label: name, programName: name }), name);
    assert.equal(title({ label: null, programName: name }), name);
    assert.equal(title({ label: 'КВ1(60)', programName: 'Квест' }), 'КВ1(60): Квест');
    assert.equal(title({ programCode: 'АН', programName: 'Анімація' }), 'АН: Анімація');
    assert.equal(title({}), 'Бронювання');
});

test('only a graduation without a catalog program is an agreed one', () => {
    assert.equal(rules.isAgreedGraduation({ category: 'graduation', program_id: null }), true);
    assert.equal(rules.isAgreedGraduation({ category: 'graduation', programId: 'grad_disco' }), false);
    assert.equal(rules.isAgreedGraduation({ category: 'animation', program_id: null }), false);
});
test('a graduation follows its banquet only by the day, the common room, a missing client and the status', () => {
    const from = { date: '2027-05-28', room: 'Зала 1', roomResourceId: 'r1', customerId: 7, status: 'preliminary' };
    const row = { ...fixture(), status: 'preliminary', customer_id: 7 };
    const follow = (to, extra = {}, status) => followBanquet({ ...row, ...extra }, { from, to: { ...from, ...to }, status });
    assert.deepEqual(follow({}), { patch: {} });
    assert.deepEqual(follow({ date: '2027-05-29' }), { patch: { date: '2027-05-29' } });
    assert.deepEqual(follow({ date: '2027-05-29' }, { date: '2027-05-30' }), { ambiguous: 'date' });
    assert.deepEqual(follow({ room: 'Зала 2', roomResourceId: 'r2' }), { patch: { room: 'Зала 2', roomResourceId: 'r2' } });
    assert.deepEqual(follow({ room: 'Зала 2', roomResourceId: 'r2' }, { room: 'Квест', room_resource_id: 'q' }), { patch: {} });
    assert.deepEqual(follow({ status: 'confirmed' }), { patch: { status: 'confirmed' } });
    assert.deepEqual(follow({ status: 'confirmed' }, { status: 'confirmed' }), { patch: {} });
    assert.deepEqual(follow({}, {}, 'confirmed'), { patch: { status: 'confirmed' } });
    assert.deepEqual(follow({}, { customer_id: null }), { patch: { customerId: 7 } });
    assert.deepEqual(follow({}, { customer_id: 9 }), { patch: {} });
});
test('the banquet form may repeat saved terms of a graduation but not rewrite them', () => {
    const saved = { price: 25125, kidsCount: 27, banquetGuests: 31, banquetMenu: null, extraData: { kidsCount: 27 } };
    assert.deepEqual(rules.splitBanquetPatch(saved, { id: 'QA27', price: '25125', banquet_guests: 31, banquetMenu: '', extraData: { kidsCount: 27 }, notes: 'x' }),
        { shared: { notes: 'x' }, refused: [] });
    assert.deepEqual(rules.splitBanquetPatch(saved, { programBasePrice: 2500, banquetGuests: null, menuPositions: [], date: '2027-05-29' }),
        { shared: { date: '2027-05-29' }, refused: ['programBasePrice', 'banquetGuests', 'menuPositions'] });
});
