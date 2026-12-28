'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js/staff-page.js'), 'utf8');
const helpers = ['cloneScheduleDate', 'parseScheduleDateInput', 'scheduleRangeDayCount', 'validateScheduleRange'];
const code = helpers.map(name => {
    const start = source.indexOf('function ' + name + '(');
    assert.notEqual(start, -1, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
}).join('\n');
const limit = Number(source.match(/const STAFF_SCHEDULE_MAX_RANGE_DAYS = (\d+);/)[1]);
const api = vm.runInNewContext(code + '\n({ scheduleRangeDayCount, validateScheduleRange })',
    { Date, STAFF_SCHEDULE_MAX_RANGE_DAYS: limit });

test('schedule counts calendar days inclusively, including both Kyiv clock changes', t => {
    const previous = process.env.TZ;
    t.after(() => {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
    });
    assert.equal(limit, 31);
    for (const zone of ['Europe/Kyiv', 'UTC', 'America/Los_Angeles']) {
        process.env.TZ = zone;
        if (zone === 'Europe/Kyiv') {
            assert.equal(new Date(2026, 2, 30) - new Date(2026, 2, 29), 23 * 3600000);
            assert.equal(new Date(2026, 9, 26) - new Date(2026, 9, 25), 25 * 3600000);
        }
        for (const [from, to, days] of [
            ['2026-03-29', '2026-03-30', 2], ['2026-10-25', '2026-10-26', 2],
            ['2026-03-01', '2026-03-31', 31], ['2026-03-01', '2026-04-01', 32],
            ['2026-10-01', '2026-10-31', 31], ['2026-10-01', '2026-11-01', 32],
            ['2026-12-31', '2027-01-01', 2], ['2026-12-31', '2026-12-31', 1],
            ['2024-02-28', '2024-03-01', 3], ['2026-02-28', '2026-03-01', 2],
            ['2026-03-08', '2026-03-09', 2], ['2026-11-01', '2026-11-02', 2]
        ]) {
            const label = [zone, from, to].join(' ');
            const result = api.validateScheduleRange(from, to);
            assert.equal(result.ok, days <= limit, label);
            if (result.ok) assert.equal(result.days, days, label);
            else assert.match(result.error, /31/, label);
        }
        const late = new Date(2026, 11, 31, 23, 59, 59, 999);
        const early = new Date(2027, 0, 1, 0, 0, 0, 0);
        assert.equal(api.scheduleRangeDayCount(late, early), 2);
        assert.equal(late.getHours(), 23);
        for (const [from, to] of [['', ''], ['2026-02-29', '2026-03-01'], ['2026-04-01', '2026-03-31']]) {
            assert.equal(api.validateScheduleRange(from, to).ok, false);
        }
    }
});
