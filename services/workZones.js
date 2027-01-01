'use strict';

const { businessRecipientSql } = require('./businessUserAccess');
const { listOnShift } = require('./locationRoundShift');
const { STAFF_SCHEDULE_SUBGROUPS, staffProfessionCategoryRule } = require('./staffDisplayGroups');
const { checklistError, isGameArea, parkRepairOwner } = require('./taskChecklists');
const { taskPersonLabel } = require('./taskExecution');

const ZONE_GROUPS = Object.values(STAFF_SCHEDULE_SUBGROUPS).flat().map(({ key, label }) => ({ key, name: label }));

const kyivDate = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(now);

async function loadZones(db, businessContext) {
    return (await db.query(
        `SELECT * FROM work_zones WHERE business_context = $1 AND archived_at IS NULL ORDER BY sort_order, id`, [businessContext]
    )).rows;
}

// The item's own zone decides. The title is only read for old checklists that were created before zones existed.
async function zoneOfItem(db, item, businessContext) {
    const { rows } = await db.query(
        `SELECT zone.* FROM work_zones zone
         WHERE zone.business_context = $1
           AND CASE WHEN $2::int IS NULL THEN $3::boolean AND zone.code = 'games' ELSE zone.id = $2 END`,
        [businessContext, item.zone_id || null, isGameArea(item.title)]
    );
    return rows[0] || null;
}

async function listAccounts(db, businessContext, ids) {
    const params = [ids];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    const { rows } = await db.query(
        `SELECT users.id, users.name, users.username FROM users
         WHERE users.id = ANY($1::int[]) AND users.is_active IS DISTINCT FROM FALSE ${condition}`, params);
    return rows;
}

async function listGroupMembers(db, businessContext, groupKeys) {
    const params = [];
    const { condition } = businessRecipientSql(businessContext, params, 'users');
    const { rows } = await db.query(
        `SELECT users.id, users.name, users.username, staff.role_type,
                ARRAY(SELECT extra.profession_key FROM staff_profession_rates extra WHERE extra.staff_id = staff.id) AS extra
         FROM users
         JOIN employee_profiles profile ON profile.user_id = users.id AND profile.is_active IS TRUE
         JOIN staff ON staff.id = profile.staff_id AND staff.is_active IS DISTINCT FROM FALSE
         WHERE users.is_active IS DISTINCT FROM FALSE ${condition}
         ORDER BY COALESCE(users.name, users.username), users.id`, params);
    return rows.filter(row => [row.role_type, ...row.extra]
        .some(profession => groupKeys.includes(staffProfessionCategoryRule(profession)?.subgroupKey)));
}

// Who may get a task about this item: the responsible person, the deputy or any member of the zone's groups.
// A group never has a default person, the reporter picks one.
async function zoneResponsible(db, { task, item, user, businessScope, businessContext, now = new Date() }) {
    const none = { zone: null, people: [], defaultOwnerId: null };
    // A round passes only the item: it has already checked its own task.
    if (task && (task.task_mode !== 'work' || task.visibility !== 'team')) return none;
    const zone = await zoneOfItem(db, item, businessContext);
    if (!zone) {
        const owner = user && isGameArea(item.title) ? await parkRepairOwner(db, user, businessScope) : null;
        return owner ? { ...none, people: [{ ...owner, zone: true }], defaultOwnerId: owner.id } : none;
    }
    const groups = zone.group_keys || [];
    const shift = await listOnShift(db, businessContext, kyivDate(now), groups.length ? groups : null);
    const onShift = new Set(shift.users.map(person => person.id));
    const wanted = [zone.owner_user_id, zone.deputy_user_id].filter(Boolean).map(Number);
    const found = groups.length
        ? await listGroupMembers(db, businessContext, groups)
        : (await listAccounts(db, businessContext, wanted)).sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));
    const people = new Map(found.map(row => [row.id, { id: row.id, label: taskPersonLabel(row) }]));
    if (groups.length) shift.users.forEach(person => people.set(person.id, { id: person.id, label: person.name }));
    const list = [...people.values()].map(person => ({ ...person, zone: true, onShift: onShift.has(person.id) }));
    let defaultOwnerId = null;
    if (groups.length) {
        list.sort((a, b) => Number(b.onShift) - Number(a.onShift));
    } else if (list.length) {
        const [first, second] = list;
        defaultOwnerId = second && second.onShift && !first.onShift ? second.id : first.id;
    }
    return { zone: { id: zone.id, name: zone.name, group: groups.length > 0, assigned: list.length > 0 }, people: list, defaultOwnerId };
}

// Returns the person only when this item's zone allows the assignment.
async function zoneAssignee(db, context, userId) {
    const { people } = await zoneResponsible(db, context);
    return people.find(person => person.id === Number(userId)) || null;
}

async function assertZones(db, businessContext, ids) {
    const known = new Set((await loadZones(db, businessContext)).map(zone => zone.id));
    if (ids.some(id => id !== null && !known.has(id))) throw checklistError('Зону не знайдено. Онови сторінку.', 404, 'WORK_ZONE_NOT_FOUND');
}

module.exports = { ZONE_GROUPS, assertZones, loadZones, zoneAssignee, zoneResponsible };
