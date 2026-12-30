'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findLostParts } = require('../scripts/audit-banquet-lost-parts');

const MENU = [{ title: 'Піца', quantity: 3 }, { title: 'Компот', quantity: 4 }];
const booking = (scenario, { comments = {}, menu = [], ...fields } = {}) => ({
    price: 1500, duration: 60, ...fields, extraData: { bookingPackage: { menuPositions: menu }, bookingWorkspace: { scenario, comments } }
});
const PROGRAMME = booking('event', { programId: 'anim60' });
const REQUEST = booking('lead_only', { duration: 30, price: 0 });
const KITCHEN = booking('kitchen_only', { menu: MENU, banquetGuests: 20, banquetAdults: 6, banquetTables: 2, price: 7380 });
const EMPTY = booking('kitchen_only', { price: 4500 });

/** A row of the table with what is in the booking now. */
const row = (id, now, fields = {}) => ({
    id, date: '2027-01-09', time: '14:00', status: 'confirmed', category: now.programId ? 'animation' : 'custom', group_id: 'BQ-1',
    program_id: now.programId || null, duration: now.duration, price: now.price, extra_data: now.extraData,
    banquet_guests: now.banquetGuests ?? null, banquet_adults: now.banquetAdults ?? null, banquet_tables: now.banquetTables ?? null, ...fields
});
/** One save of the banquet, as the server writes it to the journal. */
function save(id, { main = null, owner = null, cancelled = [], kept }) {
    const at = `05.01.2027 12:00:0${id}`;
    const change = (action, bookingId, versions) => (versions
        ? [{ id: id * 10, at, action, data: { group_id: 'BQ-1', booking_id: bookingId, previous: versions[0], updated: versions[1] } }] : []);
    return [
        ...change('banquet_booking_set_primary_updated', 'MAIN', main), ...change('banquet_booking_set_package_owner_updated', 'KITCHEN', owner),
        { id: id * 10 + 1, at, action: 'banquet_booking_set_updated', data: { group_id: 'BQ-1', primary_booking_id: 'MAIN', cancelled_activity_booking_ids: cancelled,
            ...(kept ? { kept_booking_ids: kept } : {}) } }
    ];
}
const lost = input => findLostParts(input).found.map(item => `${item.bookingId} ${item.lost}`);

test('an emptied kitchen is found with what it had and where to read it', () => {
    const bookings = [row('MAIN', PROGRAMME), row('KITCHEN', EMPTY)];
    const { found: [item, ...rest] } = findLostParts({ bookings, journal: save(1, { main: [PROGRAMME, PROGRAMME], owner: [KITCHEN, EMPTY] }) });
    assert.deepEqual(rest, []);
    assert.deepEqual(item, { lost: 'kitchen', bookingId: 'KITCHEN', groupId: 'BQ-1', date: '2027-01-09', time: '14:00', journalId: 10, savedAt: '05.01.2027 12:00:01',
        positions: 2, events: 0, tickets: 0, guests: 20, adults: 6, tables: 2, menu: ['Піца × 3', 'Компот × 4'], sumBefore: 7380, sumNow: 4500 });
});

test('a kitchen that was filled in again, or never had a menu, is not reported', () => {
    const journal = save(1, { owner: [KITCHEN, EMPTY] });
    assert.deepEqual(lost({ bookings: [row('MAIN', PROGRAMME), row('KITCHEN', KITCHEN)], journal: [...journal, ...save(2, { owner: [EMPTY, KITCHEN] })] }), []);
    assert.deepEqual(lost({ bookings: [row('KITCHEN', EMPTY)], journal: save(1, { owner: [EMPTY, EMPTY] }) }), []);
});

test('a programme that became a request of half an hour is found', () => {
    const journal = save(1, { main: [PROGRAMME, REQUEST] });
    assert.deepEqual(lost({ bookings: [row('MAIN', REQUEST), row('KITCHEN', KITCHEN)], journal }), ['MAIN programme']);
});

test('a cancelled programme is found only if nobody could see it in the form', () => {
    const second = { ...PROGRAMME, programId: 'slime' };
    const cancelled = (programme, main, now, kept, group = []) => lost({
        bookings: [row('MAIN', now), ...group, row('SECOND', programme, { status: 'cancelled', group_id: null })],
        journal: save(1, { main, cancelled: ['SECOND'], kept }) });
    assert.deepEqual(cancelled(second, [KITCHEN, KITCHEN], KITCHEN), ['SECOND cancelled_programme'], '«Кімнати»');
    assert.deepEqual(cancelled(second, [PROGRAMME, REQUEST], REQUEST), ['MAIN programme', 'SECOND cancelled_programme'], '«Кімнати», the first programme is the main booking');
    assert.deepEqual(cancelled({ ...second, programId: null }, [PROGRAMME, PROGRAMME], PROGRAMME), ['SECOND cancelled_programme'], 'a programme without a number of the catalogue');
    assert.deepEqual(cancelled(PROGRAMME, [PROGRAMME, PROGRAMME], PROGRAMME), ['SECOND cancelled_programme'], 'the same programme twice');
    assert.deepEqual(cancelled(second, [PROGRAMME, PROGRAMME], PROGRAMME), [], 'removed in «Свята»');
    assert.deepEqual(cancelled(second, [PROGRAMME, second], second), [], 'the first one removed, the second one became the main booking');
    assert.deepEqual(cancelled(second, [KITCHEN, KITCHEN], KITCHEN, undefined, [row('AGAIN', second)]), [], 'added again');
    assert.deepEqual(cancelled(second, [KITCHEN, KITCHEN], KITCHEN, ['KITCHEN']), [], 'removed in the corrected form');
});

test('a comment that disappeared is found', () => {
    const [before, after] = [{ activity: 'Герой чекає біля входу' }, { activity: null }].map(comments => booking('event', { programId: 'anim60', comments }));
    assert.deepEqual(lost({ bookings: [row('MAIN', after)], journal: save(1, { main: [before, after] }) }), ['MAIN comment']);
});

test('a programme that is not in the catalogue and lost its name is found', () => {
    const [before, after] = ['Квест від батьків', 'Інше (вкажіть)'].map(programName => booking('event', { programId: 'custom', programName }));
    const catalogue = { catalogue_name: 'Інше (вкажіть)', is_custom: true };
    const journal = save(1, { main: [before, after] });
    assert.deepEqual(lost({ bookings: [row('MAIN', after, { ...catalogue, program_name: after.programName })], journal }), ['MAIN name']);
    assert.deepEqual(lost({ bookings: [row('MAIN', before, { ...catalogue, program_name: 'Квест бабусі' })], journal }), []);
    assert.deepEqual(lost({ bookings: [row('MAIN', after, { ...catalogue, is_custom: false, program_name: after.programName })], journal }), []);
});

test('one booking with a programme and a kitchen keeps its guests in the record before the save', () => {
    const both = { ...KITCHEN, programId: 'anim60' };
    const emptied = { ...EMPTY, programId: 'anim60', price: 1500 };
    const journal = [
        { id: 1, at: '01.01.2027 10:00:00', action: 'create', data: { id: 'ONE', ...both } },
        { id: 2, at: '02.01.2027 10:00:00', action: 'edit', data: { id: 'ONE', ...emptied, audit: { from: { price: 7380, bookingPackage: both.extraData.bookingPackage } } } }
    ];
    const { found } = findLostParts({ bookings: [row('ONE', emptied, { group_id: null })], journal });
    assert.deepEqual(found.map(({ lost: part, guests, positions, sumBefore, sumNow, savedAt }) => ({ part, guests, positions, sumBefore, sumNow, savedAt })),
        [{ part: 'kitchen', guests: 20, positions: 2, sumBefore: 7380, sumNow: 1500, savedAt: '02.01.2027 10:00:00' }]);
});
