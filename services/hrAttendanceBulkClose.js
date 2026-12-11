'use strict';

// «Закрити всі за планом» (S-1 A, owner block RED-SCHEDULE-ABSENCE, 2026-12-11).
// The admin confirms a list of unclosed shifts with exit times (planned end by default, editable per
// row). Each row is saved separately through the normal clock-out (recordAttendanceClockOut) with
// the same locks and payroll-period guard as «Зафіксувати завершення»; pay formulas are unchanged.
const { shiftDate, DEFAULT_UNCLOSED_DAYS } = require('./hrAttendanceUnclosed');

const BULK_CLOSE_MAX_ITEMS = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function bulkCloseError(code, message, statusCode = 400) {
    return Object.assign(new Error(message), { code, statusCode });
}

function positiveInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 && number <= 2147483647 ? number : null;
}

function validDate(value) {
    if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Validates the whole request before anything is written; returns normalized items.
function normalizeBulkCloseItems(body = {}) {
    const items = Array.isArray(body?.items) ? body.items : null;
    if (!items || items.length === 0) {
        throw bulkCloseError('ATTENDANCE_BULK_CLOSE_EMPTY', 'Оберіть зміни, які потрібно закрити.');
    }
    if (items.length > BULK_CLOSE_MAX_ITEMS) {
        throw bulkCloseError('ATTENDANCE_BULK_CLOSE_TOO_MANY', `За один раз можна закрити до ${BULK_CLOSE_MAX_ITEMS} змін.`);
    }
    const seen = new Set();
    return items.map((item, index) => {
        const recordId = positiveInteger(item?.record_id);
        const staffId = positiveInteger(item?.staff_id);
        const clockOutDate = item?.clock_out_date;
        const clockOutTime = item?.clock_out_time;
        if (!recordId || !staffId || !validDate(clockOutDate) || typeof clockOutTime !== 'string' || !TIME_RE.test(clockOutTime)
            || typeof item?.clock_in !== 'string' || typeof item?.record_version !== 'string'
            || !item.record_version || item.record_version.length > 64) {
            throw bulkCloseError('ATTENDANCE_BULK_CLOSE_INVALID', `Перевірте рядок ${index + 1}: потрібні зміна, дата й час виходу.`);
        }
        if (seen.has(recordId)) {
            throw bulkCloseError('ATTENDANCE_BULK_CLOSE_DUPLICATE', `Зміна в рядку ${index + 1} повторюється.`);
        }
        seen.add(recordId);
        return { recordId, staffId, clockIn: item.clock_in, recordVersion: item.record_version, clockOutDate, clockOutTime };
    });
}

// The record must be an open shift of the last DEFAULT_UNCLOSED_DAYS days (today included) and the
// exit date must be the shift day or the next day (night shift).
function assertBulkCloseTarget(target, item, today, maxDays = DEFAULT_UNCLOSED_DAYS) {
    if (!target) throw bulkCloseError('ATTENDANCE_RECORD_NOT_FOUND', 'Запис зміни не знайдено. Оновіть список.', 404);
    const recordDate = String(target.record_date).slice(0, 10);
    if (recordDate > today || recordDate < shiftDate(today, -maxDays)) {
        throw bulkCloseError('ATTENDANCE_BULK_CLOSE_OUT_OF_RANGE', 'Цю зміну закривають через «Виправити час».', 409);
    }
    if (![recordDate, shiftDate(recordDate, 1)].includes(item.clockOutDate)) {
        throw bulkCloseError('ATTENDANCE_BULK_CLOSE_DATE', 'Дата виходу — день зміни або наступний день (нічна зміна).');
    }
    return recordDate;
}

module.exports = {
    BULK_CLOSE_MAX_ITEMS,
    bulkCloseError,
    normalizeBulkCloseItems,
    assertBulkCloseTarget
};
