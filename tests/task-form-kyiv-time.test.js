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

function assistantDraft(now, text) {
    class FixedDate extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
    }
    const source = read('assistant-foundation.js');
    const context = vm.createContext({ Date: FixedDate, Intl, text });
    vm.runInContext(['assistantToday', 'parseTaskDeadline'].map(name => pick(source, name, '    ')).join('\n'), context);
    return vm.runInContext('parseTaskDeadline(text)', context);
}

test('the assistant counts today and tomorrow from the Kyiv day, also just after midnight', () => {
    assert.equal(assistantDraft('2026-12-25T10:00:00Z', 'подзвонити завтра о 12:00').deadline, '2026-12-26T12:00:00');
    assert.equal(assistantDraft('2026-12-25T22:30:00Z', 'подзвонити сьогодні').date, '2026-12-26');
    assert.equal(assistantDraft('2026-12-25T22:30:00Z', 'подзвонити завтра').date, '2026-12-27');
    assert.equal(assistantDraft('2027-03-27T22:30:00Z', 'подзвонити завтра').date, '2027-03-29');
});
