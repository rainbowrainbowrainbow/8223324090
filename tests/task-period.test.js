'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { taskActiveUntil, taskPeriodWorkloadDate, validateTaskActiveUntil } = require('../services/taskPeriod');

test('a multi-day task is due today on every day of its period', () => {
    const task = { date: '2026-12-20', active_until: '2026-12-27' };
    assert.equal(taskPeriodWorkloadDate(task, '2026-12-20', '2026-12-19'), '2026-12-20', 'future before the period starts');
    assert.equal(taskPeriodWorkloadDate(task, '2026-12-20', '2026-12-20'), '2026-12-20');
    assert.equal(taskPeriodWorkloadDate(task, '2026-12-20', '2026-12-24'), '2026-12-24');
    assert.equal(taskPeriodWorkloadDate(task, '2026-12-20', '2026-12-27'), '2026-12-27');
    assert.equal(taskPeriodWorkloadDate(task, '2026-12-20', '2026-12-28'), '2026-12-27', 'overdue after the last day');
});

test('a task without a valid period keeps its own date', () => {
    assert.equal(taskPeriodWorkloadDate({ date: '2026-12-20' }, '2026-12-20', '2026-12-24'), '2026-12-20');
    assert.equal(taskActiveUntil({ date: '2026-12-20', activeUntil: '2026-12-19' }), null);
    assert.equal(taskActiveUntil({ date: '', active_until: '2026-12-27' }), null);
    assert.equal(taskActiveUntil({ date: '2026-12-20', activeUntil: '2026-12-27' }), '2026-12-27');
});

test('the period end is validated against its start', () => {
    assert.equal(validateTaskActiveUntil('2026-12-20', ''), null);
    assert.equal(validateTaskActiveUntil('2026-12-20', null), null);
    assert.equal(validateTaskActiveUntil('2026-12-20', '2026-12-20'), '2026-12-20');
    assert.equal(validateTaskActiveUntil('2026-12-20', '2026-12-27'), '2026-12-27');
    for (const [start, end] of [['2026-12-20', '2026-12-19'], ['2026-12-20', '2026-02-30'], ['', '2026-12-27'], ['2026-12-20', 'tomorrow']]) {
        assert.throws(() => validateTaskActiveUntil(start, end), { code: 'INVALID_TASK_PERIOD', statusCode: 400 });
    }
});
