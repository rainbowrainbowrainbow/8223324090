'use strict';

const { loadParkWorkParticipants } = require('./parkWorkModuleAccess');
const { activeStaffWhere } = require('./staffOperationalFilters');
const {
    decorateStaffRowsWithDisplayGroups,
    listStaffScheduleCategoryContract,
    loadStaffDisplayGroupContext
} = require('./staffDisplayGroups');

/**
 * Departments and their subgroups as the schedule shows them, with the chat users in each one.
 * Only people who can use chat are returned, so this never offers more than GET /users does.
 * Adding them to a channel still goes through the usual member route, one person at a time.
 */
async function listChatDepartments(db) {
    const eligible = await loadParkWorkParticipants(db, 'chat');
    const userIds = [...eligible.keys()];
    if (!userIds.length) return [];
    const [result, displayGroupContext] = await Promise.all([
        db.query(
            `SELECT ep.user_id, s.id, s.role_type, s.department, s.secondary_professions, s.company_structure_node_id
             FROM employee_profiles ep
             JOIN staff s ON s.id = ep.staff_id
             WHERE ep.is_active IS TRUE
               AND ep.user_id = ANY($1::integer[])
               AND ${activeStaffWhere('s', { poolMode: 'core', includeFreelance: true })}`,
            [userIds]
        ),
        loadStaffDisplayGroupContext(db)
    ]);

    const people = new Map();
    const add = (key, userId) => {
        if (!people.has(key)) people.set(key, new Set());
        people.get(key).add(userId);
    };
    for (const staff of decorateStaffRowsWithDisplayGroups(result.rows, { displayGroupContext })) {
        for (const { displayGroup, subgroupKey } of staff.schedule_category_memberships) {
            add(displayGroup, Number(staff.user_id));
            if (subgroupKey) add(`${displayGroup}/${subgroupKey}`, Number(staff.user_id));
        }
    }

    const { groups, subGroups } = listStaffScheduleCategoryContract(displayGroupContext);
    const departments = [];
    const push = (key, label, parentKey) => {
        if (people.has(key)) departments.push({ key, label, parentKey, userIds: [...people.get(key)].sort((a, b) => a - b) });
    };
    for (const group of groups) {
        if (group.key === 'ungrouped') continue;
        push(group.key, group.label, null);
        for (const sub of subGroups[group.key] || []) {
            // «Аніматори → Аніматори» would only repeat the department.
            if (sub.label !== group.label) push(`${group.key}/${sub.key}`, sub.label, group.key);
        }
    }
    return departments;
}

module.exports = { listChatDepartments };
