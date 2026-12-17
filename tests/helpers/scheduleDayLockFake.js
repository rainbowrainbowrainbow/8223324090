'use strict';

// Answers the queries of the shared past-day guard (services/scheduleDayLock.js) inside fake pg
// clients: open payroll period, default settings, and a server date before the fixtures' dates,
// so tests that are not about the lock keep testing what they test.
const SCHEDULE_DAY_LOCK_FAKE_TODAY = '2026-01-01';

function scheduleDayLockQueryResult(sql, { today = SCHEDULE_DAY_LOCK_FAKE_TODAY, lockedMonths = [] } = {}, params = []) {
    const text = String(sql);
    if (/pg_advisory_xact_lock\(hashtext\(\$1\)\)/.test(text)) return { rows: [{}] };
    if (/FROM payroll_period_locks/.test(text)) {
        return lockedMonths.includes(params[0]) ? { rows: [{ period_month: params[0], is_locked: true }] } : { rows: [] };
    }
    if (/FROM settings WHERE key = \$1/.test(text) && params[0] === 'schedule_day_lock') return { rows: [] };
    if (/AS today$/.test(text.trim()) && /Europe\/Kyiv/.test(text)) return { rows: [{ today }] };
    if (/FROM schedule_unlock_requests/.test(text) && /status = 'approved'/.test(text)) return { rows: [] };
    return null;
}

module.exports = { SCHEDULE_DAY_LOCK_FAKE_TODAY, scheduleDayLockQueryResult };
