'use strict';

function breakError(code, message, statusCode = 409) {
    return Object.assign(new Error(message), { code, statusCode });
}

function assertAttendanceBreakBounds(intervals, clockIn, clockOut) {
    if (intervals?.some(interval => !clockIn || new Date(interval.startedAt) < new Date(clockIn)
        || (clockOut && new Date(interval.endedAt || interval.startedAt) > new Date(clockOut)))) {
        throw breakError('ATTENDANCE_BREAK_OUTSIDE_SHIFT', 'Фактичний час зміни має охоплювати зафіксовані перерви.');
    }
}

// №18 S-3 (owner 2026-12-16): «Виправити час» may delete a break recorded by mistake. The break is found
// by its start time, needs a reason and the current record version; worked minutes follow the usual rules.
function removeBreakInterval({ record, startedAt, reason }) {
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
        throw breakError('ATTENDANCE_BREAK_REASON_REQUIRED', 'Вкажіть причину (до 500 символів).', 400);
    }
    const intervals = record.break_intervals || [];
    const target = typeof startedAt === 'string' ? new Date(startedAt).getTime() : NaN;
    const index = Number.isFinite(target)
        ? intervals.findIndex(interval => new Date(interval.startedAt).getTime() === target) : -1;
    if (index < 0) throw breakError('ATTENDANCE_BREAK_NOT_FOUND', 'Цієї перерви вже немає. Оновіть дані.');
    return { intervals: intervals.filter((_, position) => position !== index), removed: intervals[index] };
}

function resolveBreakMutation({ record, action, version, endedAt, reason, now, startedAt }) {
    if (!['start', 'finish', 'confirm', 'delete'].includes(action)) {
        throw breakError('ATTENDANCE_BREAK_INVALID_ACTION', 'Невідома дія з перервою.', 400);
    }
    if (!record?.clock_in || record.status === 'arrival_cancelled') {
        throw breakError('ATTENDANCE_BREAK_SHIFT_REQUIRED', 'Спочатку відмітьте початок зміни.');
    }
    if (version !== record.record_version) {
        throw breakError('ATTENDANCE_BREAK_STALE', 'Запис змінився. Оновіть дані.');
    }
    if (action === 'delete') return removeBreakInterval({ record, startedAt, reason }).intervals;
    const intervals = record.break_intervals || [];
    const last = intervals.at(-1);
    const open = last && !last.endedAt;
    const nowMs = now.getTime();
    const shiftStart = new Date(record.clock_in).getTime();
    if (action === 'start') {
        if (record.clock_out || record.auto_closed || open || nowMs < shiftStart
            || (last && nowMs < new Date(last.endedAt).getTime())) {
            throw breakError('ATTENDANCE_BREAK_CANNOT_START', 'Перерву можна почати під час відкритої зміни, коли немає іншої перерви.');
        }
        return [...intervals, { startedAt: now.toISOString(), endedAt: null }];
    }

    if (!open) throw breakError('ATTENDANCE_BREAK_NOT_OPEN', 'Відкритої перерви немає.');
    if (action === 'finish' && (record.clock_out || record.auto_closed)) {
        throw breakError('ATTENDANCE_BREAK_CONFIRM_REQUIRED', 'Вкажіть фактичний час завершення перерви.');
    }
    let end = now;
    if (action === 'confirm') {
        if (typeof endedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(endedAt)
            || typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
            throw breakError('ATTENDANCE_BREAK_INVALID_CONFIRMATION', 'Вкажіть час завершення перерви та причину (до 500 символів).', 400);
        }
        end = new Date(endedAt);
    }
    const latest = record.clock_out ? Math.min(nowMs, new Date(record.clock_out).getTime()) : nowMs;
    if (!(end.getTime() > new Date(last.startedAt).getTime() && end.getTime() <= latest)) {
        throw breakError('ATTENDANCE_BREAK_INVALID_END', 'Час завершення має бути після початку перерви та в межах фактичної зміни.', 400);
    }
    return [...intervals.slice(0, -1), { ...last, endedAt: end.toISOString() }];
}

async function recalculateClosedFreelanceBreak(db, record, intervals, staffId, recordDate) {
    if (!record.clock_out) return null;
    const {
        attendancePlanFromCompensationSnapshot,
        calculateHrClockOutPayroll,
        finalizeAttendanceCompensationSnapshot,
        parseAttendanceCompensationSnapshot
    } = require('./hrAttendance');
    const { loadHrShiftDayPlan } = require('./hrShiftSegments');
    const stored = parseAttendanceCompensationSnapshot(record.compensation_snapshot);
    const plan = attendancePlanFromCompensationSnapshot(stored)
        || (await loadHrShiftDayPlan(db, { staffId, shiftDate: recordDate }))?.plan;
    if (!plan?.segments.some(segment => segment.workMode === 'freelance')) return null;
    const fact = calculateHrClockOutPayroll({ ...record, break_intervals: intervals }, {
        recordDate, clockOut: record.clock_out, plan
    });
    return {
        minutes: fact.actualWorkedMinutes,
        snapshot: stored ? finalizeAttendanceCompensationSnapshot(stored, fact.allocation, {
            staffId, recordDate, finalizedAt: record.mutation_time
        }) : null
    };
}

async function recordAttendanceBreak(db, { recordId, staffId, recordDate, businessContext,
    action, version, endedAt, reason, performedBy, ip, startedAt }) {
    const { rows: [record] } = await db.query(
        `SELECT *, updated_at::text AS record_version, clock_timestamp() AS mutation_time
         FROM hr_time_records
         WHERE id = $1 AND staff_id = $2 AND record_date = $3
           AND COALESCE(business_context, 'event_genix') = $4
         FOR UPDATE`,
        [recordId, staffId, recordDate, businessContext]
    );
    if (!record) throw breakError('ATTENDANCE_BREAK_RECORD_NOT_FOUND', 'Запис зміни не знайдено.', 404);
    const { assertFreelanceAttendanceEditable } = require('./hrFreelanceWork');
    await assertFreelanceAttendanceEditable(db, record.id);
    const intervals = resolveBreakMutation({ record, action, version, endedAt, reason, now: record.mutation_time, startedAt });
    const removed = action === 'delete'
        ? (record.break_intervals || []).find(interval => !intervals.includes(interval)) || null : null;
    const recalculated = await recalculateClosedFreelanceBreak(db, record, intervals, staffId, recordDate);
    const { resolveStoredBreakRules } = require('./hrBreakLimits');
    const breakRules = await resolveStoredBreakRules(db, { record, action, staffId, recordDate });
    const { rows: [updated] } = await db.query(
        `UPDATE hr_time_records SET break_intervals = $2::jsonb,
             total_worked_minutes = COALESCE($3::integer, total_worked_minutes),
             compensation_snapshot = COALESCE($4::jsonb, compensation_snapshot),
             break_rules = $5::jsonb,
             updated_at = clock_timestamp()
         WHERE id = $1 RETURNING id, break_intervals, break_rules, clock_out, auto_closed, updated_at::text AS record_version`,
        [recordId, JSON.stringify(intervals), recalculated?.minutes ?? null,
            recalculated?.snapshot ? JSON.stringify(recalculated.snapshot) : null,
            breakRules ? JSON.stringify(breakRules) : null]
    );
    await db.query(
        `INSERT INTO hr_audit_log (action, staff_id, performed_by, details, ip_address)
         VALUES ('attendance_break', $1, $2, $3, $4)`,
        [staffId, performedBy, JSON.stringify({
            action, recordId, recordDate, businessContext,
            ...(action === 'delete'
                ? { removed, breaksBefore: record.break_intervals?.length || 0, breaksAfter: intervals.length }
                : { before: record.break_intervals?.at(-1) || null, after: intervals.at(-1) }),
            ...(recalculated && { previousWorkedMinutes: record.total_worked_minutes, workedMinutes: recalculated.minutes }),
            ...(['confirm', 'delete'].includes(action) ? { reason: reason.trim() } : {})
        }), ip || null]
    );
    return updated;
}

// UI view of breaks: closed breaks shorter than one minute («18:50–18:50») are noise and are not shown.
// Storage and every calculation keep the full list; this is display-only.
function isZeroMinuteBreak(interval) {
    if (!interval || !interval.startedAt || !interval.endedAt) return false;
    const start = new Date(interval.startedAt).getTime();
    const end = new Date(interval.endedAt).getTime();
    return Number.isFinite(start) && Number.isFinite(end) && end - start < 60000;
}

function visibleBreakIntervals(intervals) {
    const list = Array.isArray(intervals) ? intervals : [];
    const visible = list.filter(interval => !isZeroMinuteBreak(interval));
    return { intervals: visible, hidden: list.length - visible.length };
}

const CANCEL_ARRIVAL_BLOCKED_TEXT = Object.freeze({
    closed: 'Скасувати прихід недоступно: зміну вже завершено.',
    has_break: 'Скасувати прихід недоступно: є перерва — виправте час.',
    auto_closed: 'Скасувати прихід недоступно: зміну закрила система — виправте час.',
    not_manual: 'Скасувати прихід недоступно: прихід відмічено не вручну на «Сьогодні» — виправте час.',
    historical: 'Скасувати прихід можна лише за сьогодні.'
});

// Why «Скасувати прихід» is unavailable. Explains the existing rule; does not change it.
function cancelArrivalBlockedReason(record = {}, { canCancel = false, historical = false } = {}) {
    if (canCancel || !record || !record.clock_in) return null;
    if (historical) return 'historical';
    if (record.clock_out) return 'closed';
    if (record.auto_closed) return 'auto_closed';
    if (Array.isArray(record.break_intervals) && record.break_intervals.length) return 'has_break';
    return 'not_manual';
}

module.exports = {
    assertAttendanceBreakBounds,
    resolveBreakMutation,
    recordAttendanceBreak,
    isZeroMinuteBreak,
    visibleBreakIntervals,
    cancelArrivalBlockedReason,
    CANCEL_ARRIVAL_BLOCKED_TEXT
};
