'use strict';

function calendarDate(value) {
    // pg decodes a DATE as midnight in the Node process's local timezone.
    if (value instanceof Date && Number.isFinite(value.getTime())) {
        return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
    }
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function validateTaskActiveUntil(start, value) {
    if (value == null || value === '') return null;
    const firstDay = calendarDate(start);
    const lastDay = calendarDate(value);
    if (firstDay && lastDay && lastDay >= firstDay) return lastDay;
    const error = new Error('Вкажіть дату початку та останній день, який не раніше за неї.');
    error.statusCode = 400;
    error.code = 'INVALID_TASK_PERIOD';
    throw error;
}

function taskActiveUntil(task = {}) {
    const start = calendarDate(task.date);
    const end = calendarDate(task.activeUntil ?? task.active_until);
    return start && end && end >= start ? end : null;
}

function taskPeriodWorkloadDate(task, legacyDate, today) {
    const end = taskActiveUntil(task);
    return end ? [task.date, today, end].sort()[1] : legacyDate;
}

module.exports = { taskActiveUntil, taskPeriodWorkloadDate, validateTaskActiveUntil };
