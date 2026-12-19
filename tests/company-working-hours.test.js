'use strict';

const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { settingsCache } = require('../services/cache');
const {
    COMPANY_WORKING_HOURS_KEY, loadCompanyWorkingHours, normalizeCompanyWorkingHours, saveCompanyWorkingHours, weekReminderAt
} = require('../services/companyWorkingHours');

const DEFAULTS = { weekday: { start: '12:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } };
const CHANGED = { weekday: { start: '09:30', end: '19:00' }, weekend: { start: '11:00', end: '18:00' } };
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function fakeDb(value) {
    const db = {
        value,
        query: async (sql, params) => {
            assert.equal(params[0], COMPANY_WORKING_HOURS_KEY);
            if (/^INSERT INTO settings/.test(sql)) db.value = params[1];
            return { rows: db.value === undefined ? [] : [{ value: db.value }] };
        }
    };
    return db;
}

beforeEach(() => settingsCache.invalidate(COMPANY_WORKING_HOURS_KEY));

test('a week from Friday is the next Friday at 12:00 in Kyiv, whatever the time of day', () => {
    // Friday 18 December 2026, 17:45 and 00:10 in Kyiv (UTC+2).
    for (const now of ['2026-12-18T15:45:00Z', '2026-12-17T22:10:00Z']) {
        assert.equal(weekReminderAt(DEFAULTS, new Date(now)).toISOString(), '2026-12-25T10:00:00.000Z');
    }
});

test('a weekend reminder takes the weekend hours, and changed hours move both', () => {
    const saturday = new Date('2026-12-19T09:00:00Z');
    assert.equal(weekReminderAt(DEFAULTS, saturday).toISOString(), '2026-12-26T08:00:00.000Z');
    assert.equal(weekReminderAt(CHANGED, saturday).toISOString(), '2026-12-26T09:00:00.000Z');
    assert.equal(weekReminderAt(CHANGED, new Date('2026-12-18T15:45:00Z')).toISOString(), '2026-12-25T07:30:00.000Z');
});

test('the opening hour stays the same when the clocks change during the week', () => {
    // Kyiv moves to summer time on Sunday 28 March 2027: 12:00 is 09:00 UTC from then on.
    assert.equal(weekReminderAt(DEFAULTS, new Date('2027-03-26T10:00:00Z')).toISOString(), '2027-04-02T09:00:00.000Z');
});

test('without a saved or readable setting the booking hours are used', async () => {
    for (const value of [undefined, 'not json', '{"weekday":{"start":"20:00","end":"12:00"}}']) {
        settingsCache.invalidate(COMPANY_WORKING_HOURS_KEY);
        assert.deepEqual(await loadCompanyWorkingHours(fakeDb(value)), DEFAULTS);
    }
});

test('saved hours are read back at once', async () => {
    const db = fakeDb();
    assert.deepEqual(await loadCompanyWorkingHours(db), DEFAULTS);
    await saveCompanyWorkingHours(db, { ...CHANGED, extra: 'dropped' });
    assert.deepEqual(JSON.parse(db.value), CHANGED);
    assert.deepEqual(await loadCompanyWorkingHours(db), CHANGED);
});

test('a wrong time or a day that ends before it starts is refused and not stored', async () => {
    const bad = [null, {}, { weekday: CHANGED.weekday },
        { ...CHANGED, weekend: { start: '20:00', end: '10:00' } },
        { ...CHANGED, weekday: { start: '9:00', end: '18:00' } },
        { ...CHANGED, weekday: { start: '12:00', end: '24:00' } },
        { ...CHANGED, weekday: { start: '12:00', end: '12:00' } }];
    const db = fakeDb();
    for (const value of bad) {
        assert.equal(normalizeCompanyWorkingHours(value), null);
        await assert.rejects(saveCompanyWorkingHours(db, value), { statusCode: 400 });
    }
    assert.equal(db.value, undefined);
});

test('reading and changing the hours needs the existing settings right', () => {
    const route = read('routes/settings.js');
    assert.match(route, /router\.get\('\/settings\/company-working-hours', requireSettingsManagement,/);
    assert.match(route, /router\.put\('\/settings\/company-working-hours', requireSettingsManagement,/);
});
