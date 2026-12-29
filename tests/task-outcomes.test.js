'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { classifyTaskKpiEligibility, taskKpiStatusSql } = require('../services/taskAutomationPolicy');
const { canDecideExcuse, canMarkMissed, canMarkMistake, canRequestExcuse } = require('../services/taskOutcome');
const { withTaskDrawerContract } = require('../services/taskDetailContract');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const owner = { id: 11, role: 'waiter', username: 'owner' };
const admin = { id: 12, role: 'admin', username: 'admin' };
const task = extra => ({
    id: 1, status: 'todo', owner_user_id: 11, visibility: 'team', deadline: new Date('2026-12-20T10:00:00Z'), ...extra
});

test('a missed task stays in the indicators, an accepted reason and a mistake leave them', () => {
    const closed = { status: 'archived', archived_at: new Date() };
    const verdict = extra => classifyTaskKpiEligibility(task({ source_type: 'manual', created_by: 'manager', ...extra }));
    assert.deepEqual(verdict({ ...closed, outcome: 'missed' }), verdict({}), 'the same as the open overdue task it was');
    assert.equal(verdict({}).eligible, true);
    for (const extra of [closed, { outcome: 'excused' }, { ...closed, outcome: 'excused' }, { ...closed, outcome: 'created_by_mistake' }]) {
        assert.equal(verdict(extra).reason, 'archived_or_cancelled', JSON.stringify(extra));
    }
    assert.match(taskKpiStatusSql('t'), /outcome, ''\) = 'missed'\) THEN 'todo'/);
});

test('the assignee explains and closes, somebody else decides', () => {
    assert.equal(canRequestExcuse(owner, task()), true);
    assert.equal(canMarkMissed(owner, task()), true);
    assert.equal(canMarkMistake(owner, task()), false);
    const asked = task({ excuse_requested_at: new Date() });
    assert.equal(canRequestExcuse(owner, asked), false, 'one request per task');
    assert.equal(canDecideExcuse(owner, asked), false);
    assert.equal(canDecideExcuse(admin, asked), true);
    assert.equal(canDecideExcuse(admin, { ...asked, owner_user_id: admin.id }), false, 'nobody judges their own task');
    assert.equal(canDecideExcuse(admin, { ...asked, co_assignee_user_ids: [admin.id] }), false);
    assert.equal(canDecideExcuse(admin, task()), false, 'nothing to decide without a request');
});

test('tasks without a deadline, private and finished tasks have no such actions', () => {
    for (const other of [{ deadline: null }, { visibility: 'private' }, { task_mode: 'personal' }, { status: 'done' }]) {
        assert.equal(canRequestExcuse(owner, task(other)), false, JSON.stringify(other));
        assert.equal(canMarkMissed(owner, task(other)), false, JSON.stringify(other));
    }
});

test('the card gets its buttons from the server', () => {
    const own = withTaskDrawerContract(task(), owner).drawer.actions;
    assert.deepEqual([own.markMissed, own.requestExcuse, own.decideExcuse, own.markMistake], [true, true, false, false]);
    const card = read('js/profile-my-day.js');
    for (const action of ['requestExcuse', 'decideExcuse', 'markMissed', 'markMistake']) assert.match(card, new RegExp(`actions\\.${action}`));
    const page = read('js/profile-page.js');
    for (const url of ['/outcome', '/excuse', '/excuse-decision']) assert.ok(page.includes(`taskPath + '${url}'`), url);
    const labels = read('js/ui.js');
    for (const type of ['task_outcome_set', 'task_excuse_requested', 'task_excuse_decided']) assert.ok(labels.includes(type), type);
});

test('indicator queries read the task status through the shared rule', () => {
    for (const file of ['services/payroll.js', 'routes/hr.js', 'services/parkHrMonthlyReportRead.js', 'services/profileEmployeeMonths.js']) {
        assert.match(read(file), /taskKpiStatusSql\((?:'t')?\)\} NOT IN/, file);
    }
});
