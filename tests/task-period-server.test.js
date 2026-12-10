'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { isCalendarDateText, taskSafeDateSql, taskWorkloadOverdueSql } = require('../services/taskAutomationPolicy');
const { deriveTaskIntelligence } = require('../services/taskIntelligence');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('only real calendar days pass the task date check', () => {
    for (const value of ['2026-12-10', '2028-02-29', '2026-01-31']) assert.equal(isCalendarDateText(value), true, value);
    for (const value of ['2026-02-31', '2027-02-29', '2026-13-01', '2026-00-10', '0000-01-01', '2026-1-1', '', null, 'tomorrow']) {
        assert.equal(isCalendarDateText(value), false, String(value));
    }
});

test('task date SQL casts behind a nested CASE so an impossible day yields NULL', () => {
    const sql = taskSafeDateSql('t.date');
    assert.match(sql, /THEN CASE WHEN/);
    assert.match(sql, /make_date/);
    assert.match(taskWorkloadOverdueSql('t', '$1::date'), /< \$1::date$/);
});

test('the daily overdue check uses the shared workload day, so periods turn overdue after the last day', () => {
    const scheduler = read('services/scheduler.js');
    assert.match(scheduler, /taskWorkloadOverdueSql\('t', '\$1::date'\)/);
});

test('shared task ordering and Hermes due day cast the stored day safely', () => {
    const { canonicalTaskOrderSql } = require('../services/taskScheduling');
    const order = canonicalTaskOrderSql('t');
    assert.match(order, /make_date/);
    assert.doesNotMatch(order, /THEN LEFT\(t\.date, 10\)::date END/);
    const hermes = read('routes/hermes.js');
    assert.match(hermes, /TASK_DUE_DATE_SQL = `COALESCE\([\s\S]*?taskSafeDateSql\('LEFT\(t\.date, 10\)'\)/);
});

test('the Telegram /tasks queries put LIMIT at the end', () => {
    const bot = read('services/bot.js');
    assert.doesNotMatch(bot, /LIMIT 200\s*\n\s*(AND|ORDER BY)/);
    assert.equal((bot.match(/ORDER BY[^`]*\n\s*LIMIT 200`/g) || []).length >= 2, true);
});

test('risk scoring treats a period task as due every day of the period and uses the Kyiv day', () => {
    const task = { status: 'todo', owner_user_id: 1, date: '2026-12-10', active_until: '2026-12-15' };
    assert.deepEqual(deriveTaskIntelligence(task, { today: '2026-12-11' }).riskTypes, ['deadline_today']);
    assert.deepEqual(deriveTaskIntelligence(task, { today: '2026-12-15' }).riskTypes, ['deadline_today']);
    assert.deepEqual(deriveTaskIntelligence(task, { today: '2026-12-16' }).riskTypes, ['task_overdue']);
    // 23:30 UTC on 10.12 is 01:30 on 11.12 in Kyiv: due today, not overdue.
    const late = { status: 'todo', owner_user_id: 1, deadline: '2026-12-10T23:30:00Z' };
    assert.deepEqual(deriveTaskIntelligence(late, { today: '2026-12-11' }).riskTypes, ['deadline_today']);
    assert.deepEqual(deriveTaskIntelligence({ status: 'todo', owner_user_id: 1, date: '2026-12-10' }, { today: '2026-12-11' }).riskTypes, ['task_overdue']);
});
