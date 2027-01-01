'use strict';

const { createLogger } = require('../utils/logger');
const shiftConfig = require('../config/shiftTaskOwners');
const { bookingInstant } = require('./bookingTaskRuleDecision');

const log = createLogger('ShiftTaskOwner');
const DEFAULT_CONTEXT = 'event_genix';
const DAY_MS = 86_400_000;
// A clock-in says who really came only for a moment that is close to now.
const CLOCK_IN_WINDOW_MS = 2 * 3_600_000;
const WORKDAY_TIMES = Object.freeze(['10:00', '12:00', '15:00', '18:00']);

const localWorkTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

async function scheduledOwnerIds(query, professionKey, dueAt) {
    const [day, time] = localWorkTime.format(new Date(dueAt)).split(' ');
    const { rows } = await query.query(
        `SELECT DISTINCT ep.user_id AS id
         FROM staff_schedule ss
         JOIN staff s ON s.id = ss.staff_id AND s.is_active IS DISTINCT FROM FALSE
         JOIN employee_profiles ep ON ep.staff_id = ss.staff_id AND ep.is_active IS TRUE
         LEFT JOIN hr_shifts hs ON hs.staff_id = ss.staff_id AND hs.shift_date = ss.date::date
         WHERE ss.date BETWEEN (($1::date - 1)::text) AND $1::text
           AND ss.status = 'working' AND ep.user_id IS NOT NULL
           AND (
               EXISTS (
                   SELECT 1 FROM hr_shift_segments segment
                   WHERE segment.hr_shift_id = hs.id
                     AND segment.cancelled_at IS NULL
                     AND hs.shift_date + segment.planned_start + COALESCE(segment.start_day_offset, 0) * INTERVAL '1 day' <= $1::date + $2::time
                     AND $1::date + $2::time < hs.shift_date + segment.planned_end
                         + COALESCE(segment.end_day_offset, (segment.planned_end < segment.planned_start)::int) * INTERVAL '1 day'
                     AND (segment.profession_key = $3 OR EXISTS (
                         SELECT 1 FROM hr_shift_segment_roles role
                         WHERE role.segment_id = segment.id AND role.profession_key = $3
                     ))
               )
               OR (
                   NOT EXISTS (SELECT 1 FROM hr_shift_segments segment WHERE segment.hr_shift_id = hs.id)
                   AND ss.profession_key = $3
                   AND ss.date::date + NULLIF(ss.shift_start, '')::time <= $1::date + $2::time
                   AND $1::date + $2::time < ss.date::date + NULLIF(ss.shift_end, '')::time
                       + (NULLIF(ss.shift_end, '')::time < NULLIF(ss.shift_start, '')::time)::int * INTERVAL '1 day'
               )
           )`,
        [day, time, professionKey]
    );
    return rows.map(row => Number(row.id));
}

const canonicalName = value => String(value || '').trim().toLocaleLowerCase('uk');
const kyivDay = value => localWorkTime.format(new Date(value)).split(' ')[0];

/** Moments to look for a person when the work belongs to a day, not to an hour. */
function workdayMoments(date, now = Date.now()) {
    const today = kyivDay(now);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') && date > today ? date : today;
    const nextDay = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
    const later = [day, nextDay]
        .flatMap(value => WORKDAY_TIMES.map(time => bookingInstant(value, time)))
        .filter(moment => moment > now);
    return day === today ? [now, ...later] : later;
}

/**
 * Background jobs have no signed-in user; this actor only scopes the lookup to one business.
 * The access policy reads the membership from businessMembershipAccess and the SQL scope from
 * activeBusinessMembership: with only one of them a membership business finds nobody.
 */
function systemActorForBusiness(business) {
    const membership = business?.id ? {
        businessContext: business.context_key, businessId: Number(business.id), organizationId: Number(business.organization_id)
    } : null;
    return {
        role: 'creator',
        businessMembershipAccess: { membershipEnabled: business?.access_mode === 'membership', activeMembership: membership },
        activeBusinessMembership: membership
    };
}

async function systemBusinessActor(query, businessContext) {
    const { rows: [business] } = await query.query(
        `SELECT b.id, b.context_key, b.organization_id, b.access_mode
         FROM businesses b JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
         WHERE b.status = 'active' AND b.context_key = $1`, [businessContext]
    );
    if (!business && businessContext !== DEFAULT_CONTEXT) return null;
    return systemActorForBusiness(business);
}

async function clockedInUserIds(query, userIds, at) {
    const { rows } = await query.query(
        `SELECT DISTINCT ep.user_id AS id
         FROM hr_time_records record
         JOIN employee_profiles ep ON ep.staff_id = record.staff_id AND ep.is_active IS TRUE
         WHERE ep.user_id = ANY($1::int[]) AND record.clock_in IS NOT NULL AND record.clock_out IS NULL
           AND record.record_date BETWEEN $2::date - 1 AND $2::date`,
        [userIds, kyivDay(at)]
    );
    return new Set(rows.map(row => Number(row.id)));
}

/** Shares automatic tasks between people on the same shift. */
async function leastBusyOwner(query, owners, at) {
    if (owners.length === 1) return owners[0];
    const { rows } = await query.query(
        `SELECT owner_user_id AS id, COUNT(*)::int AS count FROM tasks
         WHERE owner_user_id = ANY($1::int[]) AND date = $2 AND archived_at IS NULL
           AND control_meta ? 'shiftAssignment'
         GROUP BY owner_user_id`,
        [owners.map(owner => owner.id), kyivDay(at)]
    );
    const counts = new Map(rows.map(row => [Number(row.id), row.count]));
    return [...owners].sort((a, b) => (counts.get(a.id) || 0) - (counts.get(b.id) || 0) || a.id - b.id)[0];
}

/**
 * First person on shift, by profession order and then by moment.
 * It only chooses who is asked to do the work and never grants access.
 */
async function findShiftTaskOwner(query, {
    businessContext = DEFAULT_CONTEXT, professions, at, namedPerson = null, preferredOwnerId = null, now = Date.now()
}) {
    const nobody = reason => ({ owner: null, reason, professionKey: null });
    if (!shiftConfig.SHIFT_TASK_OWNERS_ENABLED) return nobody('disabled');
    const actor = await systemBusinessActor(query, businessContext);
    if (!actor) return nobody('business_unavailable');
    const { getAssignableTaskOwners } = require('./taskExecution');
    const moments = [...new Set([at].flat())].filter(Number.isFinite);
    for (const professionKey of professions) {
        for (const moment of moments) {
            const ids = await scheduledOwnerIds(query, professionKey, moment);
            let owners = await getAssignableTaskOwners(ids, { pool: query, businessContext, actor });
            if (!owners.length) continue;
            const named = namedPerson
                ? owners.filter(owner => [owner.name, owner.username].map(canonicalName).includes(canonicalName(namedPerson))) : [];
            if (named.length === 1) return { owner: named[0], reason: 'named_person', professionKey };
            const preferred = owners.find(owner => owner.id === preferredOwnerId);
            if (preferred) return { owner: preferred, reason: 'on_shift', professionKey };
            if (owners.length > 1 && Math.abs(moment - now) <= CLOCK_IN_WINDOW_MS) {
                const present = await clockedInUserIds(query, owners.map(owner => owner.id), moment);
                const came = owners.filter(owner => present.has(owner.id));
                if (came.length) owners = came;
            }
            return { owner: await leastBusyOwner(query, owners, moment), reason: 'on_shift', professionKey };
        }
    }
    return nobody('nobody_on_shift');
}

/** A failed lookup must not stop the task itself: the task is then created without a person. */
async function pickShiftTaskOwner(query, { transaction = false, ...options }) {
    if (!shiftConfig.SHIFT_TASK_OWNERS_ENABLED) return { owner: null, reason: 'disabled', professionKey: null };
    if (transaction) await query.query('SAVEPOINT shift_task_owner');
    try {
        const result = await findShiftTaskOwner(query, options);
        if (transaction) await query.query('RELEASE SAVEPOINT shift_task_owner');
        return result;
    } catch (error) {
        if (transaction) await query.query('ROLLBACK TO SAVEPOINT shift_task_owner');
        log.warn(`Shift owner lookup failed: ${error.message}`);
        return { owner: null, reason: 'lookup_failed', professionKey: null };
    }
}

function shiftOwnerFields(owner) {
    return owner ? { owner_user_id: owner.id, assigned_to: owner.label, owner: owner.label } : {};
}

/** The person behind a stored user id, or null when that account cannot own tasks. */
async function assignableOwnerById(query, { businessContext = DEFAULT_CONTEXT, userId }) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const actor = await systemBusinessActor(query, businessContext);
    if (!actor) return null;
    const { getAssignableTaskOwners } = require('./taskExecution');
    const [owner] = await getAssignableTaskOwners([id], { pool: query, businessContext, actor });
    return owner || null;
}

/** True when a rule or template names a real person instead of leaving the task to the shift. */
async function namesActiveUser(query, value) {
    const name = String(value || '').trim();
    if (!name) return false;
    const { rows } = await query.query(
        `SELECT 1 FROM users WHERE COALESCE(is_active, true) = true
           AND (LOWER(username) = LOWER($1) OR LOWER(name) = LOWER($1)) LIMIT 1`, [name]
    );
    return rows.length > 0;
}

module.exports = {
    assignableOwnerById,
    findShiftTaskOwner,
    namesActiveUser,
    pickShiftTaskOwner,
    scheduledOwnerIds,
    shiftOwnerFields,
    systemActorForBusiness,
    systemBusinessActor,
    workdayMoments
};
