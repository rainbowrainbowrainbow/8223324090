'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8').replace(/\r\n/g, '\n');
const pick = (source, name, indent = '') => {
    const found = source.match(new RegExp(`^${indent}(?:async )?function ${name}\\([\\s\\S]*?^${indent}}`, 'm'));
    assert.ok(found, `${name} must exist`);
    return found[0];
};

async function collaborationDeadline(date, time) {
    const myDay = read('profile-my-day.js');
    const sent = [];
    const fields = {
        '#cabinetTaskTitle': { value: 'Зустріч' },
        '#cabinetTaskDate': { value: date },
        '#cabinetTaskTime': { value: time },
        '#cabinetTaskDetails': { value: '' }
    };
    const context = vm.createContext({
        Date, Intl, Math, window: {},
        cabinetHrReminderScope: () => 'scope',
        setCabinetTaskCreateBusy() {},
        setCabinetTaskComposerStatus() {},
        validateCabinetPlainTaskTitle: () => '',
        readCabinetOwner: () => 7,
        readCabinetCreatePriority: () => 'normal',
        randomCabinetTaskCreateIdempotencyKey: () => 'key',
        apiPost: async (url, body) => { sent.push({ url, body }); return { success: false, status: 400 }; },
        form: { querySelector: selector => fields[selector] || null, querySelectorAll: () => [] }
    });
    vm.runInContext(`
        const PARK_TIME_ZONE = 'Europe/Kyiv';
        ${['localDateTime', 'kyivDateTimeToIso'].map(name => pick(myDay, name, '    ')).join('\n')}
        window.ProfileMyDay = { kyivDateTimeToIso };
        let cabinetTaskCreatePending = false;
        let cabinetLeadCollaboration = { leadId: 3, scope: 'scope', pendingLeadEdits: {} };
        ${pick(read('profile-page.js'), 'submitCabinetLeadCollaboration')}`, context);
    await vm.runInContext('submitCabinetLeadCollaboration(form)', context);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, '/leads/3/collaboration-task');
    assert.equal(sent[0].body.date, date);
    return sent[0].body.deadline;
}

// tasks.deadline has no zone and is read back as UTC, so the form must name the moment itself.
const asStoredUtc = value => new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`).toISOString();

test('a collaboration task keeps the Kyiv time picked in the lead form', async () => {
    assert.equal(asStoredUtc(await collaborationDeadline('2026-12-30', '18:00')), '2026-12-30T16:00:00.000Z');
    assert.equal(asStoredUtc(await collaborationDeadline('2027-07-01', '18:00')), '2027-07-01T15:00:00.000Z');
});
