/**
 * services/hr.js — HR cron jobs (v15.0)
 *
 * Cron 1: Auto-close — at 23:50 Kyiv closes the day's open shifts at the planned end (or 23:50 when the
 *         plan ends later; owner 2026-12-16); shifts it cannot close by plan go to HR review as before
 * Cron 2: «Не вийшов» notice — computed by js/hr-attendance-rule.js, writes no attendance rows
 */

const { pool } = require('../db');
const { sendTelegramMessage, getConfiguredChatId } = require('./telegram');
const { getKyivDate, getKyivDateStr, getKyivTimeStr } = require('./booking');
const { createLogger } = require('../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { lockAttendanceWriteTarget } = require('./attendanceWriteLock');
const { timeToMinutes, recordAttendanceClockOut } = require('./hrAttendance');
const { classifyAttendance, STATES } = require('../js/hr-attendance-rule');
const { lockPayrollPeriodMutation, acquirePayrollPeriodMutationLock, assertPayrollPeriodOpen } = require('./hrPayrollPeriod');

const log = createLogger('HR');

let autoCloseRunning = false;
let noShowRunning = false;

function buildHrSchedulerContext(options = {}) {
    return {
        db: options.db || options.pool || pool,
        getKyivDate: options.getKyivDate || getKyivDate,
        getKyivDateStr: options.getKyivDateStr || getKyivDateStr,
        getKyivTimeStr: options.getKyivTimeStr || getKyivTimeStr,
        getConfiguredChatId: options.getConfiguredChatId || getConfiguredChatId,
        sendTelegramMessage: options.sendTelegramMessage || sendTelegramMessage,
        lockAttendanceWriteTarget: options.lockAttendanceWriteTarget || lockAttendanceWriteTarget
    };
}

async function getLastSent(key, db = pool) {
    try {
        const r = await db.query("SELECT value FROM settings WHERE key = $1", [`last_hr_${key}`]);
        return r.rows[0]?.value || null;
    } catch { return null; }
}

async function setLastSent(key, dateStr, db = pool) {
    try {
        await db.query(
            "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2",
            [`last_hr_${key}`, dateStr]
        );
        return true;
    } catch (err) {
        log.error(`setLastSent(${key}) error`, err);
        return false;
    }
}

const REVIEW_ESTIMATE_SQL = `
    (tr.record_date + tr.planned_end
        + CASE WHEN tr.planned_end < tr.planned_start THEN INTERVAL '1 day' ELSE INTERVAL '0 day' END)
`;
const DUE_FOR_REVIEW_SQL = `
    tr.record_date BETWEEN ($1::timestamptz AT TIME ZONE 'Europe/Kyiv')::date - 1
                       AND ($1::timestamptz AT TIME ZONE 'Europe/Kyiv')::date
    AND COALESCE(tr.business_context, 'event_genix') = $2
    AND tr.clock_in IS NOT NULL AND tr.clock_out IS NULL
    AND NOT COALESCE(tr.auto_closed, FALSE)
    AND (
        CASE WHEN tr.planned_start IS NOT NULL AND tr.planned_end IS NOT NULL
               AND tr.planned_end <> tr.planned_start
             THEN ((${REVIEW_ESTIMATE_SQL}) AT TIME ZONE 'Europe/Kyiv') + INTERVAL '30 minutes'
             ELSE ((tr.record_date + 1)::timestamp AT TIME ZONE 'Europe/Kyiv')
        END <= $1::timestamptz
    )
    AND NOT EXISTS (
        SELECT 1 FROM hr_audit_log reopened
        WHERE reopened.staff_id = tr.staff_id
          AND reopened.action = 'clock_out_cancelled'
          AND reopened.created_at > $1::timestamptz - INTERVAL '30 minutes'
          AND reopened.details->>'record_id' = tr.id::text
          AND reopened.details->>'record_date' = tr.record_date::text
          AND reopened.details->>'source' = 'hr_today'
          AND NOT EXISTS (
              -- A new arrival can reuse the same attendance row.
              SELECT 1 FROM hr_audit_log arrival
              WHERE arrival.staff_id = tr.staff_id AND arrival.action = 'clock_in'
                AND arrival.id > reopened.id AND arrival.details->>'record_id' = tr.id::text
          )
    )
`;

// Owner decision 2026-12-16: every day at 23:50 Kyiv a shift of that day that is still open is closed at its
// planned end — or at 23:50 when the plan ends later — like «Закрити всі за планом», and keeps
// auto_closed = TRUE so HR sees «закрито автоматично за планом» and can fix it in «Виправити час».
// A missed run (server down at 23:50) catches up for PLAN_CLOSE_DAYS days with the same close time.
// Only with a plan, only when the arrival is before the close time and every break ended by then;
// the rest keeps the review path.
const PLAN_CLOSE_DAYS = 3;
const PLAN_CLOSE_LOCAL_TIME = '23:50';
const PLAN_END_AT_SQL = `((${REVIEW_ESTIMATE_SQL}) AT TIME ZONE 'Europe/Kyiv')`;
const DAY_CUTOFF_AT_SQL = `((tr.record_date + TIME '${PLAN_CLOSE_LOCAL_TIME}') AT TIME ZONE 'Europe/Kyiv')`;
const PLAN_CLOSE_AT_SQL = `LEAST(${PLAN_END_AT_SQL}, ${DAY_CUTOFF_AT_SQL})`;
const DUE_FOR_PLAN_CLOSE_SQL = `
    tr.record_date BETWEEN ($1::timestamptz AT TIME ZONE 'Europe/Kyiv')::date - ${PLAN_CLOSE_DAYS}
                       AND ($1::timestamptz AT TIME ZONE 'Europe/Kyiv')::date
    AND COALESCE(tr.business_context, 'event_genix') = $2
    AND tr.clock_in IS NOT NULL AND tr.clock_out IS NULL
    AND tr.status IS DISTINCT FROM 'arrival_cancelled'
    AND tr.planned_start IS NOT NULL AND tr.planned_end IS NOT NULL AND tr.planned_end <> tr.planned_start
    AND ${DAY_CUTOFF_AT_SQL} <= $1::timestamptz
    AND ${PLAN_CLOSE_AT_SQL} > tr.clock_in
    AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(tr.break_intervals) = 'array' THEN tr.break_intervals ELSE '[]'::jsonb END
        ) AS brk(item)
        WHERE brk.item->>'endedAt' IS NULL OR (brk.item->>'endedAt')::timestamptz > ${PLAN_CLOSE_AT_SQL}
    )
    AND NOT EXISTS (
        SELECT 1 FROM hr_audit_log reopened
        WHERE reopened.staff_id = tr.staff_id
          AND reopened.action = 'clock_out_cancelled'
          AND reopened.created_at > $1::timestamptz - INTERVAL '30 minutes'
          AND reopened.details->>'record_id' = tr.id::text
    )
`;

async function closeOverdueShiftsByPlan(context, scope) {
    const due = await context.db.query(
        `SELECT tr.id, tr.staff_id, tr.record_date::text AS record_date
         FROM hr_time_records tr WHERE ${DUE_FOR_PLAN_CLOSE_SQL}
         ORDER BY tr.record_date, tr.staff_id`,
        scope
    );
    const summary = { processed: due.rows.length, closed: 0, errors: 0, lockedPeriods: 0, leftForReview: 0 };
    for (const candidate of due.rows) {
        let client;
        try {
            client = await context.db.connect();
            await client.query('BEGIN');
            const month = candidate.record_date.slice(0, 7);
            await lockPayrollPeriodMutation(month, client);
            await acquirePayrollPeriodMutationLock(client, month);
            await assertPayrollPeriodOpen(month, client);
            await context.lockAttendanceWriteTarget(client, { staffId: candidate.staff_id, date: candidate.record_date });
            const { rows: [target] } = await client.query(
                `SELECT ${PLAN_CLOSE_AT_SQL} AS close_at, (${REVIEW_ESTIMATE_SQL})::text AS planned_end_local,
                        (${PLAN_CLOSE_AT_SQL} AT TIME ZONE 'Europe/Kyiv')::text AS close_local,
                        ${PLAN_END_AT_SQL} > ${DAY_CUTOFF_AT_SQL} AS cut_at_day_end,
                        tr.auto_closed AS was_queued
                 FROM hr_time_records tr WHERE tr.id = $3 AND ${DUE_FOR_PLAN_CLOSE_SQL} FOR UPDATE`,
                [...scope, candidate.id]
            );
            if (!target) {
                await client.query('ROLLBACK');
                continue;
            }
            const closed = await recordAttendanceClockOut(client, {
                staffId: candidate.staff_id,
                recordDate: candidate.record_date,
                recordId: candidate.id,
                businessContext: scope[1],
                actualTime: new Date(target.close_at).toISOString(),
                settlementMode: 'actual_time',
                performedBy: 'system',
                method: 'auto',
                source: 'hr_auto_close_plan'
            });
            if (closed.alreadyClockedOut) {
                await client.query('ROLLBACK');
                continue;
            }
            await client.query(
                'UPDATE hr_time_records SET auto_closed = TRUE, updated_at = NOW() WHERE id = $1',
                [candidate.id]
            );
            await client.query(
                `INSERT INTO hr_audit_log (action, staff_id, performed_by, details)
                 VALUES ('auto_close', $1, 'system', $2)`,
                [candidate.staff_id, JSON.stringify({
                    record_id: candidate.id,
                    record_date: candidate.record_date,
                    closed_by_plan: true,
                    estimated_end_local: target.planned_end_local,
                    closed_at_local: target.close_local,
                    cut_at_day_end: Boolean(target.cut_at_day_end),
                    clock_out: closed.record?.clock_out ?? null,
                    total_worked_minutes: closed.record?.total_worked_minutes ?? null,
                    was_queued_for_review: Boolean(target.was_queued),
                    time_zone: 'Europe/Kyiv',
                    review_required: false
                })]
            );
            await client.query('COMMIT');
            summary.closed++;
        } catch (err) {
            if (client) await client.query('ROLLBACK').catch(() => {});
            if (err.statusCode === 423) {
                summary.lockedPeriods++;
            } else if (String(err?.code || '').startsWith('ATTENDANCE_')) {
                // The record changed or does not fit the plan: it stays for HR review.
                summary.leftForReview++;
                log.warn('Overdue shift left for HR review instead of plan close', { recordId: candidate.id, code: err.code });
            } else {
                summary.errors++;
                log.error('Unable to close overdue attendance by plan', err);
            }
        } finally {
            client?.release();
        }
    }
    return summary;
}

async function checkHrAutoClose(options = {}) {
    if (autoCloseRunning) return { skipped: true, reason: 'already_running' };
    autoCloseRunning = true;
    try {
        const context = buildHrSchedulerContext(options);
        const now = new Date(options.now ?? Date.now()).toISOString();
        const scope = [now, DEFAULT_BUSINESS_CONTEXT];
        // closeByPlan: false is for tests of the review queue alone; production always closes by plan.
        const byPlan = options.closeByPlan === false
            ? { processed: 0, closed: 0, errors: 0, lockedPeriods: 0, leftForReview: 0 }
            : await closeOverdueShiftsByPlan(context, scope);
        const due = await context.db.query(
            `SELECT tr.id, tr.staff_id, tr.record_date::text AS record_date
             FROM hr_time_records tr WHERE ${DUE_FOR_REVIEW_SQL}
             ORDER BY tr.record_date, tr.staff_id`,
            scope
        );
        let closed = 0;
        let errors = 0;
        let lockedPeriods = 0;
        for (const candidate of due.rows) {
            let client;
            try {
                client = await context.db.connect();
                await client.query('BEGIN');
                const month = candidate.record_date.slice(0, 7);
                await lockPayrollPeriodMutation(month, client);
                await acquirePayrollPeriodMutationLock(client, month);
                await assertPayrollPeriodOpen(month, client);
                await context.lockAttendanceWriteTarget(client, { staffId: candidate.staff_id, date: candidate.record_date });
                const result = await client.query(
                    `UPDATE hr_time_records tr
                     SET auto_closed = TRUE, status = 'manual_review', updated_at = NOW()
                     WHERE tr.id = $3 AND ${DUE_FOR_REVIEW_SQL}
                     RETURNING CASE WHEN tr.planned_end <> tr.planned_start
                        THEN (${REVIEW_ESTIMATE_SQL})::text ELSE NULL END AS estimated_end_local`,
                    [...scope, candidate.id]
                );
                if (result.rows.length) {
                    await client.query(
                        `INSERT INTO hr_audit_log (action, staff_id, performed_by, details)
                         VALUES ('auto_close', $1, 'system', $2)`,
                        [candidate.staff_id, JSON.stringify({
                            record_id: candidate.id,
                            record_date: candidate.record_date,
                            estimated_end_local: result.rows[0].estimated_end_local,
                            time_zone: 'Europe/Kyiv',
                            review_required: true
                        })]
                    );
                }
                await client.query('COMMIT');
                if (result.rows.length) closed++;
            } catch (err) {
                if (client) await client.query('ROLLBACK').catch(() => {});
                if (err.statusCode === 423) {
                    lockedPeriods++;
                } else {
                    errors++;
                    log.error('Unable to queue overdue attendance for review', err);
                }
            } finally {
                client?.release();
            }
        }
        const result = {
            processed: due.rows.length + byPlan.processed,
            closed: closed + byPlan.closed,
            errors: errors + byPlan.errors
        };
        log.info('HR automatic attendance review tick', {
            businessContext: DEFAULT_BUSINESS_CONTEXT,
            ...result,
            closedByPlan: byPlan.closed,
            leftForReview: byPlan.leftForReview,
            lockedPeriods: lockedPeriods + byPlan.lockedPeriods,
            changedBeforeLock: due.rows.length - closed - (errors) - lockedPeriods
        });
        if (errors) {
            const failure = new Error(`checkHrAutoClose failed for ${errors} record(s)`);
            failure.result = result;
            throw failure;
        }
        return result;
    } catch (err) {
        if (options.throwOnError === false) return { failed: true, error: err.message, result: err.result };
        throw err;
    } finally {
        autoCloseRunning = false;
    }
}

/**
 * Cron 2: «Не вийшов» notice (owner block RED-SCHEDULE-ABSENCE, 2026-12-11).
 * Read-only: no attendance row is written any more. «Не вийшов» is computed by the one rule
 * (js/hr-attendance-rule.js: planned start + 5 min passed in Europe/Kyiv, no arrival, no excuse),
 * the same rule every screen and report uses. The scheduler only sends the Telegram notice
 * «Не відмітились на роботі» once per shift, at the minute the shift becomes overdue.
 * Old `no_show` rows written by the former 13:00 writer stay untouched.
 */
const NO_SHOW_NOTICE_KEY = 'no_show_notice';

function parseNoticeState(value, todayStr) {
    try {
        const parsed = JSON.parse(value || 'null');
        if (parsed && parsed.date === todayStr && Array.isArray(parsed.staffIds)) {
            return new Set(parsed.staffIds.map(Number).filter(Number.isInteger));
        }
    } catch { /* stale or legacy marker: start a new day */ }
    return new Set();
}

async function checkHrNoShow(options = {}) {
    if (noShowRunning) {
        return { skipped: true, reason: 'already_running' };
    }
    noShowRunning = true;
    try {
        const context = buildHrSchedulerContext(options);
        const todayStr = context.getKyivDateStr();
        const nowMinutes = timeToMinutes(context.getKyivTimeStr());
        if (nowMinutes === null) return { skipped: true, reason: 'invalid_time', date: todayStr };
        const clock = { date: todayStr, minutes: nowMinutes };

        const scheduled = await context.db.query(
            `SELECT hs.staff_id, s.name AS staff_name, hs.shift_date::text AS shift_date,
                    LEFT(hs.planned_start::text, 5) AS planned_start, LEFT(hs.planned_end::text, 5) AS planned_end,
                    tr.status, tr.clock_in, tr.clock_out
             FROM hr_shifts hs
             JOIN staff s ON s.id = hs.staff_id AND s.is_active = true
             LEFT JOIN hr_time_records tr ON tr.staff_id = hs.staff_id AND tr.record_date = hs.shift_date
              AND COALESCE(tr.business_context, 'event_genix') = $2
             WHERE hs.shift_date = $1
             ORDER BY hs.planned_start, s.name`,
            [todayStr, DEFAULT_BUSINESS_CONTEXT]
        );
        const overdue = scheduled.rows.filter(row => classifyAttendance({
            date: row.shift_date || todayStr,
            plannedStart: row.planned_start,
            plannedEnd: row.planned_end,
            scheduled: true,
            record: row.status || row.clock_in ? row : null,
            now: clock
        })?.state === STATES.ABSENT && !row.clock_in);

        const notified = parseNoticeState(await getLastSent(NO_SHOW_NOTICE_KEY, context.db), todayStr);
        const fresh = overdue.filter(row => !notified.has(Number(row.staff_id)));
        if (fresh.length > 0) {
            const alerts = fresh.map(row => `• ${row.staff_name} — зміна з ${row.planned_start}`);
            const chatId = await context.getConfiguredChatId();
            if (chatId) {
                const text = `⚠️ <b>HR: Не відмітились на роботі</b>\n\n${alerts.join('\n')}`;
                await context.sendTelegramMessage(chatId, text, { company: DEFAULT_BUSINESS_CONTEXT });
            }
            for (const row of fresh) notified.add(Number(row.staff_id));
            const saved = await setLastSent(NO_SHOW_NOTICE_KEY,
                JSON.stringify({ date: todayStr, staffIds: [...notified] }), context.db);
            if (!saved) throw new Error('checkHrNoShow failed to save notice marker');
            log.info(`HR no-show notice: ${fresh.length} new`);
        }
        return {
            date: todayStr,
            processed: scheduled.rows.length,
            overdue: overdue.length,
            notified: fresh.length,
            marked: 0
        };
    } catch (err) {
        log.error('checkHrNoShow error', err);
        if (options.throwOnError === false) return { failed: true, error: err.message };
        throw err;
    } finally {
        noShowRunning = false;
    }
}

function __resetHrSchedulerStateForTests() {
    autoCloseRunning = false;
    noShowRunning = false;
}

module.exports = { checkHrAutoClose, checkHrNoShow, __resetHrSchedulerStateForTests };
