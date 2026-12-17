'use strict';

// One server guard for schedule writes on past days (Г21). A schedule day is writable when its
// payroll period is open and, while «Закривати минулі дні» is on, the day is today or later by the
// Kyiv server date. Attendance writers and the nightly auto-close do not pass through this guard:
// they record facts about a day, they do not change its plan.

const { settingsCache } = require('./cache');
const { lockPayrollPeriodMutation, loadPayrollPeriodLock } = require('./hrPayrollPeriod');

const SCHEDULE_DAY_LOCK_SETTINGS_KEY = 'schedule_day_lock';
const SCHEDULE_DAY_LOCK_TIME_ZONE = 'Europe/Kyiv';
const DEFAULT_SCHEDULE_DAY_LOCK_SETTINGS = Object.freeze({ enabled: true });

const SCHEDULE_DAY_LOCKED = 'SCHEDULE_DAY_LOCKED';
const SCHEDULE_PERIOD_LOCKED = 'SCHEDULE_PERIOD_LOCKED';
const SCHEDULE_DAY_LOCKED_MESSAGE = 'День минув — зміни в минулих днях закрито. Попросіть відкрити період.';
const SCHEDULE_PERIOD_LOCKED_MESSAGE = 'Зарплатний період закрито — графік не змінено.';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeLockDate(value) {
    if (value instanceof Date) {
        // pg parses DATE columns as local midnight, as normalizeShiftDate reads them.
        if (Number.isNaN(value.getTime())) return null;
        return `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    }
    const text = String(value ?? '').trim().slice(0, 10);
    return DATE_RE.test(text) ? text : null;
}

function kyivDateString(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: SCHEDULE_DAY_LOCK_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(now);
    const pick = type => parts.find(part => part.type === type)?.value;
    return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

function normalizeScheduleDayLockSettings(raw = {}) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        enabled: source.enabled !== false
    };
}

async function loadScheduleDayLockSettings(db) {
    const cached = settingsCache.get(SCHEDULE_DAY_LOCK_SETTINGS_KEY);
    let raw = cached;
    if (cached === null) {
        const result = await db.query('SELECT value FROM settings WHERE key = $1', [SCHEDULE_DAY_LOCK_SETTINGS_KEY]);
        raw = result?.rows?.[0]?.value || '';
        settingsCache.set(SCHEDULE_DAY_LOCK_SETTINGS_KEY, raw);
    }
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    return {
        ...normalizeScheduleDayLockSettings(parsed || DEFAULT_SCHEDULE_DAY_LOCK_SETTINGS),
        updatedAt: parsed?.updatedAt || null,
        updatedBy: parsed?.updatedBy || null
    };
}

async function saveScheduleDayLockSettings(db, input = {}, actor = null) {
    const payload = {
        ...normalizeScheduleDayLockSettings(input),
        updatedAt: new Date().toISOString(),
        updatedBy: actor || null
    };
    await db.query(
        `INSERT INTO settings (key, value)
         VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = $2`,
        [SCHEDULE_DAY_LOCK_SETTINGS_KEY, JSON.stringify(payload)]
    );
    settingsCache.invalidate(SCHEDULE_DAY_LOCK_SETTINGS_KEY);
    return payload;
}

// The server's own date decides what «past» means; the client's clock never does.
async function loadScheduleServerToday(db) {
    const result = await db.query(
        `SELECT ((NOW() AT TIME ZONE '${SCHEDULE_DAY_LOCK_TIME_ZONE}')::date)::text AS today`
    );
    return normalizeLockDate(result?.rows?.[0]?.today) || kyivDateString();
}

// «Відкрити період» grants: approved requests of this user that have not expired yet (24h).
// A grant belongs to the person who asked; nobody else edits those days through it.
async function loadActiveScheduleUnlockGrants(db, user, _dates = []) {
    const userId = Number(user?.id ?? user?.userId ?? 0);
    if (!Number.isInteger(userId) || userId <= 0) return [];
    const result = await db.query(
        `SELECT id, date_from::text AS date_from, date_to::text AS date_to, expires_at
         FROM schedule_unlock_requests
         WHERE requester_user_id = $1 AND status = 'approved' AND expires_at > NOW()
         ORDER BY date_from, id`,
        [userId]
    );
    return result?.rows || [];
}

function grantCoversDate(grants, date) {
    return (grants || []).some(grant => {
        const from = normalizeLockDate(grant?.dateFrom ?? grant?.date_from);
        const to = normalizeLockDate(grant?.dateTo ?? grant?.date_to) || from;
        return from && date >= from && date <= to;
    });
}

function uniqueLockDates(input = {}) {
    const values = Array.isArray(input.dates) ? input.dates : [input.date];
    return [...new Set(values.map(normalizeLockDate).filter(Boolean))].sort();
}

// Returns null when every date is writable, otherwise the first refusal as
// { status, code, error, details }. With lockPayroll the payroll month is locked for the rest
// of the transaction, so a period cannot close between this check and the write.
async function checkScheduleDayWritable(db, input = {}) {
    const dates = uniqueLockDates(input);
    if (!dates.length) return null;
    const months = [...new Set(dates.map(date => date.slice(0, 7)))].sort();
    for (const month of months) {
        if (input.lockPayroll !== false) await lockPayrollPeriodMutation(month, db);
        const lock = await loadPayrollPeriodLock(month, db);
        if (lock?.is_locked) {
            return {
                status: 423,
                code: SCHEDULE_PERIOD_LOCKED,
                error: SCHEDULE_PERIOD_LOCKED_MESSAGE,
                details: { month, dates: dates.filter(date => date.startsWith(month)) }
            };
        }
    }
    const settings = await loadScheduleDayLockSettings(db);
    if (!settings.enabled) return null;
    const today = await loadScheduleServerToday(db);
    const pastDates = dates.filter(date => date < today);
    if (!pastDates.length) return null;
    const grants = await loadActiveScheduleUnlockGrants(db, input.user || null, pastDates);
    const lockedDates = pastDates.filter(date => !grantCoversDate(grants, date));
    if (!lockedDates.length) return null;
    return {
        status: 409,
        code: SCHEDULE_DAY_LOCKED,
        error: SCHEDULE_DAY_LOCKED_MESSAGE,
        details: { today, dates: lockedDates }
    };
}

async function assertScheduleDayWritable(db, input = {}) {
    const refusal = await checkScheduleDayWritable(db, input);
    if (!refusal) return null;
    // Lazy: hrShiftSegments also requires this module inside saveHrShiftDayPlan.
    const { HrShiftPlanError } = require('./hrShiftSegments');
    throw new HrShiftPlanError(refusal.code, refusal.error, refusal.details, refusal.status);
}

function isScheduleDayLockCode(code) {
    return code === SCHEDULE_DAY_LOCKED || code === SCHEDULE_PERIOD_LOCKED;
}

// State for the schedule page: the server's today, the toggle and the caller's open grants, so
// a reload (F5) shows the same locks the server enforces.
async function loadScheduleDayLockState(db, user = null) {
    const [settings, today] = await Promise.all([
        loadScheduleDayLockSettings(db),
        loadScheduleServerToday(db)
    ]);
    const grants = settings.enabled ? await loadActiveScheduleUnlockGrants(db, user, []) : [];
    return {
        enabled: settings.enabled,
        today,
        grants: grants.map(grant => ({
            id: grant.id ?? null,
            dateFrom: normalizeLockDate(grant.dateFrom ?? grant.date_from),
            dateTo: normalizeLockDate(grant.dateTo ?? grant.date_to),
            expiresAt: grant.expiresAt ?? grant.expires_at ?? null
        }))
    };
}

module.exports = {
    SCHEDULE_DAY_LOCK_SETTINGS_KEY,
    SCHEDULE_DAY_LOCKED,
    SCHEDULE_PERIOD_LOCKED,
    SCHEDULE_DAY_LOCKED_MESSAGE,
    SCHEDULE_PERIOD_LOCKED_MESSAGE,
    DEFAULT_SCHEDULE_DAY_LOCK_SETTINGS,
    kyivDateString,
    normalizeScheduleDayLockSettings,
    loadScheduleDayLockSettings,
    saveScheduleDayLockSettings,
    loadScheduleServerToday,
    loadActiveScheduleUnlockGrants,
    loadScheduleDayLockState,
    checkScheduleDayWritable,
    assertScheduleDayWritable,
    isScheduleDayLockCode
};
