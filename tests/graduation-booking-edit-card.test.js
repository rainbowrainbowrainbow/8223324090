'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function editor(allowed = true) {
    const code = fs.readFileSync(path.join(__dirname, '../routes/bookings.js'), 'utf8');
    const fn = code.slice(code.indexOf('function graduationCardInput('), code.indexOf("router.put('/:id', requireAction('edit_booking')"));
    const scope = vm.createContext({
        cloneJson: structuredClone, getBookingExtraDataObject: row => row.extraData,
        validateTime: value => /^\d\d:\d\d$/.test(value), validateDate: value => /^\d{4}-\d\d-\d\d$/.test(value),
        pageCapabilityDecision: () => ({ allowed })
    });
    return vm.runInContext(fn + '\ngraduationCardInput', scope);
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
