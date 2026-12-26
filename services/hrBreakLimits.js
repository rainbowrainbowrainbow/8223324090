'use strict';

const { createLogger } = require('../utils/logger');
const log = createLogger('HrBreakLimits');

// Break limits only warn. They never block a break or a shift and never reach payroll:
// attendance and pay calculations keep reading break_intervals alone.
const BREAK_LIMIT_FIELDS = Object.freeze([
    { column: 'break_max_count', camel: 'breakMaxCount', max: 20, label: 'Кількість перерв за зміну' },
    { column: 'break_max_total_minutes', camel: 'breakMaxTotalMinutes', max: 480, label: 'Хвилин перерв за зміну' }
]);

// An omitted field keeps the current value; null or an empty string clears the limit.
function normalizeBreakLimitInput(body = {}, current = {}) {
    const limits = {};
    for (const { column, camel, max, label } of BREAK_LIMIT_FIELDS) {
        const sent = body[column] !== undefined ? body[column] : body[camel];
        if (sent === undefined) {
            limits[column] = current[column] ?? null;
            continue;
        }
        const text = sent === null ? '' : String(sent).trim();
        if (!text) {
            limits[column] = null;
            continue;
        }
        const value = /^\d{1,6}$/.test(text) ? Number(text) : NaN;
        if (!(value >= 1 && value <= max)) {
            return { error: `${label}: вкажіть ціле число від 1 до ${max} або залиште поле порожнім.` };
        }
        limits[column] = value;
    }
    return { limits };
}

// The profession worked longer that day owns the rules. On a tie the main profession wins,
// otherwise the first shift block. Without a plan the main profession applies.
function resolveBreakProfessionKey({ segments = [], primaryProfessionKey = null } = {}) {
    const minutes = new Map();
    const ordered = [...(segments || [])].sort((left, right) => (
        Number(left.startMinutes ?? 0) - Number(right.startMinutes ?? 0)
    ));
    for (const segment of ordered) {
        if (!segment?.professionKey) continue;
        const length = Number(segment.durationMinutes ?? (segment.endMinutes - segment.startMinutes)) || 0;
        minutes.set(segment.professionKey, (minutes.get(segment.professionKey) || 0) + length);
    }
    if (!minutes.size) return primaryProfessionKey || null;
    const longest = Math.max(...minutes.values());
    const tied = [...minutes.keys()].filter(key => minutes.get(key) === longest);
    return tied.includes(primaryProfessionKey) ? primaryProfessionKey : tied[0];
}

async function readBreakRules(db, { staffId, recordDate }) {
    const { loadHrShiftDayPlan } = require('./hrShiftSegments');
    const day = await loadHrShiftDayPlan(db, { staffId, shiftDate: recordDate });
    const { rows: [staff] } = await db.query('SELECT role_type FROM staff WHERE id = $1', [staffId]);
    const professionKey = resolveBreakProfessionKey({
        segments: day?.plan?.segments,
        primaryProfessionKey: staff?.role_type || null
    });
    if (!professionKey) return null;
    const { rows: [profession] } = await db.query(
        'SELECT break_max_count, break_max_total_minutes FROM hr_professions WHERE key = $1',
        [professionKey]
    );
    return {
        professionKey,
        maxCount: profession?.break_max_count ?? null,
        maxTotalMinutes: profession?.break_max_total_minutes ?? null
    };
}

// The rules are fixed by the first break of the day. The lookup runs inside a savepoint, because a
// failure here must not stop a person from starting a break.
async function resolveStoredBreakRules(db, { record, action, staffId, recordDate }) {
    if (action !== 'start' || record.break_intervals?.length) return record.break_rules || null;
    let savepoint = false;
    try {
        await db.query('SAVEPOINT break_limit_rules');
        savepoint = true;
        const rules = await readBreakRules(db, { staffId, recordDate });
        await db.query('RELEASE SAVEPOINT break_limit_rules');
        return rules;
    } catch (err) {
        if (savepoint) await db.query('ROLLBACK TO SAVEPOINT break_limit_rules');
        log.warn('Break limits skipped for this shift', { recordId: record.id, message: err.message });
        return null;
    }
}

// Whole minutes spent on breaks. A running break counts up to now only while the shift is open:
// after the shift is closed its real length is unknown until a manager confirms it.
function breakTotals(intervals = [], { now, clockOut, autoClosed } = {}) {
    let milliseconds = 0;
    for (const interval of intervals) {
        const end = interval.endedAt || (clockOut || autoClosed ? null : now);
        if (!end) continue;
        const length = new Date(end).getTime() - new Date(interval.startedAt).getTime();
        if (length > 0) milliseconds += length;
    }
    return { count: intervals.length, minutes: Math.floor(milliseconds / 60000) };
}

function breakLimitWarnings({ intervals = [], rules, now = new Date(), clockOut = null, autoClosed = false } = {}) {
    if (!rules || !intervals.length) return [];
    const totals = breakTotals(intervals, { now, clockOut, autoClosed });
    const warnings = [];
    if (rules.maxCount != null && totals.count > rules.maxCount) {
        warnings.push(`Перевищено ліміт перерв: ${totals.count} з ${rules.maxCount} за зміну`);
    }
    if (rules.maxTotalMinutes != null && totals.minutes > rules.maxTotalMinutes) {
        warnings.push(`Перевищено ліміт часу перерв: ${totals.minutes} хв з ${rules.maxTotalMinutes} хв`);
    }
    return warnings;
}

function recordBreakWarnings(record, intervals, now = new Date()) {
    return breakLimitWarnings({
        intervals, rules: record?.break_rules, now, clockOut: record?.clock_out, autoClosed: record?.auto_closed
    });
}

module.exports = {
    normalizeBreakLimitInput,
    resolveBreakProfessionKey,
    resolveStoredBreakRules,
    breakLimitWarnings,
    recordBreakWarnings
};
