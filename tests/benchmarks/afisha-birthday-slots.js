'use strict';

// Run manually with Node 22. Compare medians on the same host, not as a CI time limit.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { projectBirthdaySlots } = require('../../services/afishaBirthdaySlots');

function run(days) {
    const dates = Array.from({ length: days }, (_, i) =>
        new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
    const events = dates.map((date, i) => ({
        date, type: 'birthday', id: i + 1, line_id: '1', time: '12:00'
    }));
    const bookings = dates.flatMap(date => Array.from({ length: 50 }, (_, i) => ({
        date, line_id: '1', time: (10 + i % 10) + ':00', duration: 15
    })));
    const samples = [];
    for (let i = -3; i < 15; i++) {
        const start = performance.now();
        const result = projectBirthdaySlots(events, [], bookings);
        const elapsed = performance.now() - start;
        assert.equal(result.length, days);
        for (const row of result) {
            assert.deepEqual(row.birthday_slots.map(slot => slot.time), ['14:15', '18:15']);
        }
        if (i >= 0) samples.push(elapsed);
    }
    return { days, bookings: bookings.length, medianMs: samples.sort((a, b) => a - b)[7] };
}

console.log(JSON.stringify({ node: process.version, results: [1, 7, 31, 90, 180].map(run) }, null, 2));
