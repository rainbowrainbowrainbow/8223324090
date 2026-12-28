'use strict';

const { businessRecipientSql } = require('./businessUserAccess');
const { findTester, isTestMode } = require('./locationRoundTestMode');
const { staffProfessionCategoryRule } = require('./staffDisplayGroups');
const { taskPersonLabel } = require('./taskExecution');

function worksAs(row, subgroupKeys) {
    return [row.segment_profession || row.profession_key || row.role_type, ...(row.role_keys || [])]
        .some(profession => subgroupKeys.includes(staffProfessionCategoryRule(profession)?.subgroupKey));
}

// The worker has no signed-in user, so membership comes from the business itself (same shift rules as taskShiftAssignment).
// Without subgroup keys it returns everyone on shift.
async function listOnShift(db, businessContext, date, subgroupKeys = null) {
    const params = [date];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    const { rows } = await db.query(
        `SELECT s.id AS staff_id, s.name AS staff_name, s.role_type, hs.profession_key,
                segment.profession_key AS segment_profession, segment.role_keys,
                CASE WHEN users.is_active IS DISTINCT FROM FALSE
                      AND users.id IS NOT NULL ${condition}
                     THEN users.id END AS user_id,
                users.name AS user_name, users.username
         FROM staff_schedule ss
         JOIN staff s ON s.id = ss.staff_id AND s.is_active IS DISTINCT FROM FALSE
         LEFT JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active IS TRUE
         LEFT JOIN users ON users.id = ep.user_id
         LEFT JOIN hr_shifts hs ON hs.staff_id = s.id AND hs.shift_date = ss.date::date
         LEFT JOIN LATERAL (
             SELECT segment.profession_key, ARRAY(
                 SELECT extra.profession_key FROM hr_shift_segment_roles extra WHERE extra.segment_id = segment.id
             ) AS role_keys
             FROM hr_shift_segments segment
             WHERE segment.hr_shift_id = hs.id
               AND ss.date::date + COALESCE(segment.start_day_offset, 0) + segment.planned_start < $1::date + 1
               AND ss.date::date + COALESCE(segment.end_day_offset,
                   CASE WHEN segment.planned_end < segment.planned_start THEN 1 ELSE 0 END) + segment.planned_end > $1::date
         ) segment ON TRUE
         WHERE ss.date::date IN ($1::date, $1::date - 1)
           AND ss.status IN ('working', 'remote')
           AND (
               segment.profession_key IS NOT NULL
               OR (NOT EXISTS (SELECT 1 FROM hr_shift_segments x WHERE x.hr_shift_id = hs.id)
                   AND (ss.date::date = $1::date OR ss.shift_end::time < ss.shift_start::time))
           )
         ORDER BY s.id, users.id`,
        params
    );
    const users = new Map();
    const staff = new Map();
    for (const row of rows.filter(item => !subgroupKeys || worksAs(item, subgroupKeys))) {
        const userId = Number(row.user_id) || null;
        if (userId) users.set(userId, { id: userId, username: row.username, name: taskPersonLabel({ id: userId, name: row.user_name, username: row.username }) });
        staff.set(row.staff_id, { name: row.staff_name, hasAccount: Boolean(userId) || staff.get(row.staff_id)?.hasAccount === true });
    }
    return {
        users: [...users.values()],
        withoutAccount: [...staff.values()].filter(person => !person.hasAccount).map(person => person.name)
    };
}

/** Who carries the round that day. In the test it is always the tester alone, whatever the schedule says. */
async function listAdministratorsOnShift(db, businessContext, date) {
    if (!isTestMode()) return listOnShift(db, businessContext, date, ['administrators']);
    const tester = await findTester(db, businessContext);
    return { users: tester ? [{ id: tester.id, username: tester.username, name: taskPersonLabel(tester) }] : [], withoutAccount: [] };
}

module.exports = { listAdministratorsOnShift, listOnShift };
