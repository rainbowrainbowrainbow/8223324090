'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideBookingTask, normalizeBookingTaskRule } = require('../services/bookingTaskRuleDecision');

const rule = { operation: 'banquet_tables', businessContext: 'event_genix', availableMinutesBefore: 120, dueMinutesBefore: 30 };
const booking = {
    id: 'booking-1', banquet_group_id: 'group-1', business_context: 'event_genix',
    date: '2026-11-29', time: '18:00', guest_arrival_time: '17:30',
    duration: 120, status: 'confirmed', banquet_tables: 3
};

test('tables use the group identity and guest arrival time in Kyiv', () => {
    const result = decideBookingTask(rule, booking, Date.parse('2026-11-29T15:10:00Z'));
    assert.deepEqual(result, {
        sourceId: 'group-1',
        availableAt: '2026-11-29T13:30:00.000Z',
        dueAt: '2026-11-29T15:00:00.000Z',
        expiresAt: '2026-11-29T18:00:00.000Z',
        outcome: 'ready', reason: 'due'
    });
    assert.equal(decideBookingTask(rule, booking, Date.parse('2026-11-29T18:00:00Z')).outcome, 'expired');
    assert.equal(decideBookingTask(rule, booking, Date.parse('2026-11-29T13:00:00Z')).outcome, 'waiting');
});

test('a park pinata uses its own booking and a client pinata does not match', () => {
    const printRule = { ...rule, operation: 'pinata_print' };
    const parkPinata = { ...booking, program_id: 'pinata_custom', date: '2026-07-12' };
    const result = decideBookingTask(printRule, parkPinata, Date.parse('2026-07-12T15:20:00Z'));
    assert.equal(result.sourceId, 'booking-1');
    assert.equal(result.dueAt, '2026-07-12T14:30:00.000Z');
    assert.equal(result.outcome, 'ready');
    assert.equal(decideBookingTask(printRule, { ...parkPinata, pinata_mode: 'client' }).reason, 'not_park_pinata');
});

test('cancellation, another business, and missing tables produce explicit reasons', () => {
    assert.equal(decideBookingTask(rule, { ...booking, status: 'cancelled' }).reason, 'booking_cancelled');
    assert.equal(decideBookingTask(rule, { ...booking, business_context: 'another' }).reason, 'different_business');
    assert.equal(decideBookingTask(rule, { ...booking, banquet_tables: null }).reason, 'no_tables');
});

test('rule normalization scopes drafts to the selected business and checks assignment and timing', () => {
    const draft = { ...rule, name: ' Tables ', assignment: { mode: 'shift', professionKey: 'waiter', fallbackUserId: 19 } };
    const saved = normalizeBookingTaskRule(draft, 'test_business');
    assert.equal(saved.state, 'draft');
    assert.equal(saved.name, 'Tables');
    assert.equal(saved.businessContext, 'test_business');
    assert.deepEqual(saved.assignment, { mode: 'shift', professionKey: 'waiter', fallbackUserId: 19 });
    assert.throws(() => normalizeBookingTaskRule({ ...draft, availableMinutesBefore: 10 }, 'test_business'), {
        field: 'availableMinutesBefore'
    });
    assert.throws(() => normalizeBookingTaskRule({ ...draft, assignment: { mode: 'person', userId: '42' } }, 'test_business'), {
        field: 'assignment.userId'
    });
});
