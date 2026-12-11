/**
 * services/hr.js — HR cron jobs (v15.0)
 *
 * Cron 1: Auto-close — sends overdue shifts to HR review
 * Cron 2: «Не вийшов» notice — computed by js/hr-attendance-rule.js, writes no attendance rows
 */

const { pool } = require('../db');
const { sendTelegramMessage, getConfiguredChatId } = require('./telegram');
const { getKyivDate, getKyivDateStr, getKyivTimeStr } = require('./booking');
const { createLogger } = require('../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { lockAttendanceWriteTarget } = require('./attendanceWriteLock');
const { timeToMinutes } = require('./hrAttendance');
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

async function checkHrAutoClose(options = {}) {
    if (autoCloseRunning) return { skipped: true, reason: 'already_running' };
    autoCloseRunning = true;
    try {
        const context = buildHrSchedulerContext(options);
        const now = new Date(options.now ?? Date.now()).toISOString();
        const scope = [now, DEFAULT_BUSINESS_CONTEXT];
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
        const result = { processed: due.rows.length, closed, errors };
        log.info('HR automatic attendance review tick', {
            businessContext: DEFAULT_BUSINESS_CONTEXT,
            ...result,
            lockedPeriods,
            changedBeforeLock: result.processed - closed - errors - lockedPeriods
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
                await context.sendTelegramMessage(chatId, text);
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
