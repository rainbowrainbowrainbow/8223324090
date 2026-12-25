'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'auth.js'), 'utf8').replace(/\r\n/g, '\n');
const pick = name => {
    const found = source.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'));
    assert.ok(found, `${name} must exist`);
    return found[0];
};

function harness(now, pickedDate) {
    const sent = [];
    class FixedDate extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
    }
    const context = vm.createContext({
        Date: FixedDate, Intl, console,
        document: { querySelectorAll: () => [], getElementById: () => null },
        window: {}, localStorage: { getItem: () => '' },
        promptModal: async () => pickedDate,
        getAuthHeaders: () => ({}),
        showNotification() {},
        profileRefreshActiveTab: async () => {},
        fetch: async (url, options) => {
            sent.push(JSON.parse(options.body));
            return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
    });
    vm.runInContext(`const API_BASE = '/api';
${['profileKyivDate', 'profileKyivEveningDeadline', 'profileBuildQuickSchedulePayload', 'profileCloseRescheduleMenus', 'profileQuickReschedule'].map(pick).join('\n')}`, context);
    return { context, sent };
}

test('quick reschedule means 18:00 in Kyiv, in winter and in summer', () => {
    const winter = harness('2026-12-25T10:00:00Z').context.profileBuildQuickSchedulePayload('tomorrow').deadline;
    assert.equal(winter, '2026-12-26T18:00:00+02:00');
    assert.equal(new Date(winter).toISOString(), '2026-12-26T16:00:00.000Z');
    const summer = harness('2026-07-01T10:00:00Z').context.profileBuildQuickSchedulePayload('day_after').deadline;
    assert.equal(summer, '2026-07-03T18:00:00+03:00');
    assert.equal(new Date(summer).toISOString(), '2026-07-03T15:00:00.000Z');
});

test('after midnight in Kyiv tomorrow is counted from the Kyiv day', () => {
    const { context } = harness('2026-12-25T22:30:00Z');
    assert.equal(context.profileBuildQuickSchedulePayload('tomorrow').deadline, '2026-12-27T18:00:00+02:00');
});

test('a date picked by hand is sent as 18:00 in Kyiv too', async () => {
    const { context, sent } = harness('2026-12-25T10:00:00Z', '2027-04-10');
    await context.profileQuickReschedule(5, 'custom', null);
    assert.equal(sent[0].deadline, '2027-04-10T18:00:00+03:00');
});
