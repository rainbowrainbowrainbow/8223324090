'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { taskParkScheduleDeadlineSql } = require('./taskAutomationPolicy');
const { normalizeUserId } = require('./taskPolicy');

// Keep the Park appointments pinned to HR identities rather than account display
// names or broad CRM roles. The matching name also guards against ID reuse.
const PARK_SCHEDULE_SUPERVISORS = Object.freeze([
    [770, 'Федорова Наталія'],
    [751, 'Шарлай Сергій']
]);

function buildParkScheduleSupervisorMatch(user, params, alias = 't') {
    const userId = normalizeUserId(user);
    if (!userId || user.role === 'guest' || user.is_active === false || user.isActive === false) return 'FALSE';
    if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid task SQL alias');
    const actor = '$' + params.push(userId);
    const staffIds = '$' + params.push(PARK_SCHEDULE_SUPERVISORS.map(([id]) => id));
    const staffNames = '$' + params.push(PARK_SCHEDULE_SUPERVISORS.map(([, name]) => name));
    return `(${taskParkScheduleDeadlineSql(alias)}
        AND COALESCE(${alias}.visibility, 'team') = 'team'
        AND COALESCE(${alias}.task_mode, 'work') = 'work'
        AND ${alias}.archived_at IS NULL AND ${alias}.status IS DISTINCT FROM 'cancelled'
        AND EXISTS (
            SELECT 1
            FROM employee_profiles ep
            JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
            JOIN unnest(${staffIds}::int[], ${staffNames}::text[]) supervisor(staff_id, name)
              ON supervisor.staff_id = s.id AND supervisor.name = s.name
            JOIN users u ON u.id = ep.user_id AND u.is_active IS TRUE
            JOIN business_memberships bm ON bm.user_id = u.id AND bm.is_active IS TRUE
            JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
            JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
            JOIN organization_memberships om ON om.user_id = u.id AND om.organization_id = o.id AND om.is_active IS TRUE
            WHERE ep.user_id = ${actor} AND ep.is_active IS TRUE
              AND b.context_key = '${DEFAULT_BUSINESS_CONTEXT}' AND b.status = 'active' AND b.access_mode = 'membership'
              AND (SELECT COUNT(*) FROM employee_profiles p
                   WHERE p.staff_id = s.id AND p.is_active IS TRUE AND p.user_id IS NOT NULL) = 1
              AND (SELECT COUNT(*) FROM employee_profiles p
                   WHERE p.user_id = u.id AND p.is_active IS TRUE) = 1
        ))`;
}

module.exports = { buildParkScheduleSupervisorMatch };
