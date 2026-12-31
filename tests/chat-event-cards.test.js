'use strict';

// Pure rules of the event cards. The running app: tests/integration/chat-event-cards.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../config/permissionRegistry');
const { allowedFields } = require('../services/chatCards/access');
const { describeChange, trackedSnapshot } = require('../services/chatCards/eventData');
const { dueAt, isQaBooking, mergeChanges, queueBookingCardChange } = require('../services/chatCards/cards');
const { servingKey } = require('../services/chatCards/kitchenReady');
const { pickClientMetadata } = require('../services/chatMessageMetadata');

const PLACE = ['date', 'time', 'room'];
const PROGRAM = ['program', 'host', 'child', 'kids'];

test('the default rights are the table of ACCESS-2026-12-28-chat-event-card', () => {
    const roles = key => registry.ACTION_PERMISSION_BY_KEY[key].defaultRoles;
    const fields = role => allowedFields({ id: 1, role }).map(field => field.key);
    assert.deepEqual(fields('waiter'), [...PLACE, ...PROGRAM, 'menu', 'sum']);
    assert.deepEqual(fields('animator'), [...PLACE, ...PROGRAM]);
    assert.deepEqual(fields('reception'), [...PLACE, ...PROGRAM]);
    for (const role of ['cook', 'head_chef']) assert.deepEqual(fields(role), [...PLACE, 'menu']);
    assert.deepEqual(fields('cleaning'), PLACE);
    for (const role of ['creator', 'director', 'manager', 'admin', 'art_director']) {
        assert.deepEqual(fields(role), [...PLACE, ...PROGRAM, 'menu', 'sum', 'customer', 'phone'], role);
    }
    for (const role of ['security', 'marketer', 'hr', 'instructor', 'unknown']) assert.deepEqual(fields(role), [], role);
    assert.deepEqual([...roles('kitchen.queue.mark_ready')].sort(), ['cook', 'creator', 'head_chef', 'manager']);
});

test('an unseen change becomes a task in 2 hours, in 30 minutes on the last day, at once in the last 2 hours', () => {
    const changed = new Date('2031-05-10T08:00:00Z');
    const minutes = hours => (dueAt(changed, new Date(changed.getTime() + hours * 3_600_000)) - changed) / 60_000;
    assert.deepEqual([48, 24, 23.9, 2, 1.9, -1].map(minutes), [120, 120, 30, 30, 0, 0]);
    assert.equal((dueAt(changed, null) - changed) / 60_000, 120);
});

test('several edits are one difference; a value put back disappears', () => {
    const first = { room: { before: 'A', after: 'B' }, time: { before: '14:00', after: '15:00' } };
    assert.deepEqual(mergeChanges(first, { room: { before: 'B', after: 'C' } }), { room: { before: 'A', after: 'C' }, time: first.time });
    assert.deepEqual(mergeChanges(first, { room: { before: 'B', after: 'A' } }), { time: first.time });
    assert.deepEqual(mergeChanges(first, {}), first);
});

const booking = values => ({
    id: 'BK-1', business_context: 'event_genix', status: 'confirmed', date: '2031-05-10', time: '14:00', duration: 120, room: 'A',
    program_name: 'Synthetic', line_id: '', kids_count: 10, price: 5000, extra_data: {}, ...values
});

test('a change says what was and what is, in words people read', async () => {
    const db = { query: async () => ({ rows: [] }) };
    const change = await describeChange(db, trackedSnapshot(booking()), trackedSnapshot(booking({ time: '16:30', price: 12500, date: '2031-06-01' })));
    assert.deepEqual(change, {
        date: { before: '10 травня', after: '1 червня' }, time: { before: '14:00–16:00', after: '16:30–18:30' },
        sum: { before: '5 000 ₴', after: '12 500 ₴' }
    });
    const discount = await describeChange(db, trackedSnapshot(booking({ price: 1000 })), trackedSnapshot(booking({ price: '909.90' })));
    assert.deepEqual(discount, { sum: { before: '1 000 ₴', after: '909,90 ₴' } });
});

test('only a real change of an ordinary confirmed event is queued, without contacts', async () => {
    const queued = async (before, after) => {
        const calls = [];
        await queueBookingCardChange({ query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: '7' }], rowCount: 1 }; } }, before, after, { id: 5 });
        return calls;
    };
    const changed = await queued(booking(), booking({ room: 'B', notes: 'SYNTHETIC_NOTE', group_name: 'SYNTHETIC_GROUP' }));
    assert.equal(changed.length > 0, true);
    assert.doesNotMatch(JSON.stringify(changed), /SYNTHETIC_/);
    const event = changed.find(call => /outbox_events/.test(call.sql));
    assert.deepEqual(JSON.parse(event.params[3]), { booking_id: 'BK-1', business_context: 'event_genix', change_id: 7 }, 'the event only names the row');
    for (const [name, before, after] of [
        ['nothing changed', booking(), booking()], ['only a note', booking(), booking({ notes: 'x' })],
        ['preliminary', booking({ status: 'preliminary' }), booking({ status: 'preliminary', room: 'B' })],
        ['confirmed now', booking({ status: 'preliminary' }), booking({ room: 'B' })],
        ['cancelled now', booking(), booking({ status: 'cancelled', room: 'B' })],
        ['linked program', booking({ linked_to: 'BK-0' }), booking({ linked_to: 'BK-0', room: 'B' })],
        ['another business', booking({ business_context: 'dar' }), booking({ business_context: 'dar', room: 'B' })],
        ['live QA', booking(), booking({ room: 'B', extra_data: { disposableQa: true } })]
    ]) assert.deepEqual(await queued(before, after), [], name);
    assert.equal(isQaBooking(booking({ extra_data: '{"disposable_qa":true}' })), true);
});

test('a client cannot write a card into a message, and a serving key hides the booking', () => {
    assert.equal(pickClientMetadata({ card: { id: 1, kind: 'booking_change' } })?.card, undefined);
    assert.match(servingKey('BK-1', '15:00', 'a'), /^[0-9a-f]{24}$/);
    assert.notEqual(servingKey('BK-1', '15:00', 'a'), servingKey('BK-1', '15:30', 'a'));
    assert.notEqual(servingKey('BK-1', '15:00', 'a'), servingKey('BK-1', '15:00', 'b'), 'other dishes, another key');
});

test('the release controller accepts the migrations of the cards', () => {
    const { classifyMigration } = require('../scripts/production-block-policy');
    const kinds = { '522_chat_event_cards.sql': 'schema', '523_kitchen_ready_marks.sql': 'schema', '525_chat_event_card_rules.sql': 'seed' };
    for (const [file, kind] of Object.entries(kinds)) {
        const path = `db/migrations/${file}`;
        const result = classifyMigration(path, require('node:fs').readFileSync(require('node:path').join(__dirname, '..', path), 'utf8'));
        assert.deepEqual([result.kind, result.red, Boolean(result.safety && result.rollback)], [kind, false, true], file);
    }
});
