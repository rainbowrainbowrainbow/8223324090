'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CLOSING_ITEMS, HANDOVER_TOPICS } = require('../config/shiftClosing');
const { workDay } = require('../services/shiftClosing');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the closing list keeps the 13 approved items and the handover its six topics', () => {
    assert.equal(CLOSING_ITEMS.length, 13);
    assert.equal(new Set(CLOSING_ITEMS).size, 13);
    assert.equal(CLOSING_ITEMS[0], 'Організувати прибирання всіх зон.');
    assert.equal(CLOSING_ITEMS[12], 'Закрити приміщення.');
    assert.deepEqual(HANDOVER_TOPICS.map(topic => topic.key), ['cash', 'deliveries', 'events', 'problems', 'staff', 'trainees']);
});

test('the evening shift keeps its list after midnight, in winter and in summer', () => {
    for (const [now, day] of [
        ['2027-01-10T21:59:00Z', '2027-01-10'],
        ['2027-01-10T22:30:00Z', '2027-01-10'],
        ['2027-01-11T03:59:00Z', '2027-01-10'],
        ['2027-01-11T04:00:00Z', '2027-01-11'],
        ['2027-07-10T21:30:00Z', '2027-07-10'],
        ['2027-07-11T03:00:00Z', '2027-07-11'],
        ['2026-12-31T22:30:00Z', '2026-12-31']
    ]) assert.equal(workDay(new Date(now)), day, now);
});

test('the list stays off until a manager turns it on, and the closing tab starts hidden', () => {
    const migration = read('db/migrations/541_shift_closing.sql');
    assert.match(migration, /enabled boolean NOT NULL DEFAULT false/);
    assert.doesNotMatch(migration, /INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM/i);
    assert.match(read('job-instructions.html'), /data-ji-view="closing"[^>]*hidden>Закриття зміни</);
});
