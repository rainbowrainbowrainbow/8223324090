'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    isShiftCloseReminderDue,
    isShiftFromPreviousDay,
    saleMayFinishInPreviousDayShift
} = require('../services/payments/shiftDay');

// Kyiv is UTC+2 in December and UTC+3 in July.
const shift = opened => ({ status: 'open', opened_at: opened });

test('a shift belongs to a previous day by the Kyiv calendar, not by UTC or by age', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T21:59:59Z')), false);
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T22:00:00Z')), true);

    const summer = shift('2026-07-01T08:00:00Z');
    assert.equal(isShiftFromPreviousDay(summer, new Date('2026-07-01T20:59:59Z')), false);
    assert.equal(isShiftFromPreviousDay(summer, new Date('2026-07-01T21:00:00Z')), true);
});

test('the provider opening time wins over the local one', () => {
    const opened = { status: 'open', opened_at: '2026-12-22T21:59:00Z', provider_opened_at: '2026-12-22T22:00:30Z' };
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T10:00:00Z')), false);
});

test('a closed shift or a shift without an opening time never blocks sales', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    assert.equal(isShiftFromPreviousDay({ status: 'closing', opened_at: '2026-12-20T10:00:00Z' }, now), false);
    assert.equal(isShiftFromPreviousDay({ status: 'open' }, now), false);
    assert.equal(isShiftFromPreviousDay({ status: 'open', opened_at: 'broken' }, now), false);
    assert.equal(isShiftFromPreviousDay(null, now), false);
});

test('only a sale started minutes before midnight may finish in the previous shift', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    const now = new Date('2026-12-23T22:10:00Z');
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T21:55:00Z', now), true);
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T22:05:00Z', now), false);
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T21:30:00Z', now), false);
    assert.equal(saleMayFinishInPreviousDayShift(opened, null, now), false);
});

test('the close reminder shows only in the evening of the shift day', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-23T17:59:00Z')), false);
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-23T18:00:00Z')), true);
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-24T18:00:00Z')), false);
    assert.equal(isShiftCloseReminderDue({ ...opened, status: 'closed' }, new Date('2026-12-23T18:00:00Z')), false);
});
