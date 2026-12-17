'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pageSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'staff-page.js'), 'utf8').replace(/\r\n/g, '\n');

function extractFunction(source, name) {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `${name} exists`);
    const end = source.indexOf('\n}\n', start);
    return source.slice(start, end + 2);
}

function harness({ current, bulkResult = { success: true } }) {
    const calls = { notifications: [], bulk: [], refreshed: [], renders: 0 };
    const state = { schedule: { '7_2026-12-18': current } };
    const factory = new Function('deps', `
        const { StaffState, showNotification, bulkSaveSchedule, refreshScheduleMarkerCell, renderSchedule,
            scheduleCommittedRangeKey, scheduleableStaffErrorMessage, scheduleMarkerRestoreEntry } = deps;
        ${extractFunction(pageSource, 'scheduleMarkerVersion')}
        ${extractFunction(pageSource, 'scheduleMarkerClearGuard')}
        const scheduleEntryPlanUpdatedAt = entry => entry?.plan_updated_at || null;
        const normalizeScheduleStatus = value => value || '';
        ${extractFunction(pageSource, 'showScheduleSavedUndoToast')}
        return showScheduleSavedUndoToast;`);
    const show = factory({
        StaffState: state,
        showNotification: (text, type, options) => calls.notifications.push({ text, type, options }),
        bulkSaveSchedule: async entries => { calls.bulk.push(entries); return bulkResult; },
        refreshScheduleMarkerCell: async (staffId, date) => { calls.refreshed.push([staffId, date]); },
        renderSchedule: () => { calls.renders += 1; },
        scheduleCommittedRangeKey: () => 'range',
        scheduleableStaffErrorMessage: (result, fallback) => result.error || fallback,
        scheduleMarkerRestoreEntry: (staffId, date, entry) => entry ? { staffId, date, status: entry.status } : null
    });
    return { show, calls, state };
}

test('Г10: «Скасувати» restores the previous day through the bulk API', async () => {
    const after = { status: 'dayoff', plan_updated_at: 'v2' };
    const { show, calls } = harness({ current: after });
    show('Зміну збережено', 7, '2026-12-18', { status: 'working' }, after);
    const toast = calls.notifications[0];
    assert.equal(toast.options.durationMs, 7000);
    assert.equal(toast.options.actions[0].label, 'Скасувати');
    await toast.options.actions[0].onClick();
    assert.deepEqual(calls.bulk, [[{ staffId: 7, date: '2026-12-18', status: 'working' }]]);
    assert.deepEqual(calls.refreshed, [[7, '2026-12-18']]);
    assert.equal(calls.renders, 1);
    await toast.options.actions[0].onClick();
    assert.equal(calls.bulk.length, 1, 'a second tap does nothing');
});

test('Г10: an empty cell is emptied again with the guarded clear', async () => {
    const after = { status: 'working', plan_updated_at: 'v1' };
    const { show, calls } = harness({ current: after });
    show('Зміну збережено', 7, '2026-12-18', null, after);
    await calls.notifications[0].options.actions[0].onClick();
    assert.deepEqual(calls.bulk, [[{ staffId: 7, date: '2026-12-18', clear: true, expectedUpdatedAt: 'v1' }]]);
});

test('Г10: undo is skipped when the cell changed after the save', async () => {
    const after = { status: 'working', plan_updated_at: 'v1' };
    const { show, calls } = harness({ current: { status: 'working', plan_updated_at: 'v9' } });
    show('Зміну збережено', 7, '2026-12-18', { status: 'dayoff' }, after);
    await calls.notifications[0].options.actions[0].onClick();
    assert.equal(calls.bulk.length, 0);
    assert.match(calls.notifications.at(-1).text, /вже змінили/);
});

test('Г10: the day plan numbers are collapsed under «Детальніше»', () => {
    assert.match(pageSource, /<details class="sch-plan-summary-numbers" data-plan-numbers/);
    assert.match(pageSource, /textContent = `Детальніше · \$\{formatScheduleMinutes\(metrics\.physicalMinutes\)\}`/);
    // The element survives updates, so a click that blurs a field still opens it.
    assert.match(pageSource, /summary\.querySelector\(':scope > \[data-plan-numbers\]'\)/);
});
