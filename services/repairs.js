'use strict';

const { taskIsRepairSql } = require('./taskTaxonomy');
const { taskWorkloadOverdueSql } = require('./taskAutomationPolicy');
const { loadZones } = require('./workZones');

const HELD_DAYS = 30;
const OPEN_LIMIT = 200;
const MAX_REASON = 500;

const kyivDay = column => `(${column} AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date`;
const daysSince = column => `GREATEST((NOW() AT TIME ZONE 'Europe/Kyiv')::date - ${kyivDay(column)}, 0)`;
const isOpen = `COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')`;
// tasks.snoozed_until is a UTC wall-clock column.
const isPostponed = `t.snoozed_until > NOW() AT TIME ZONE 'UTC'`;

// The zone chosen for the task wins; a checklist fault takes the zone of its item.
const repairZoneSql = (alias = 't') => `COALESCE(${alias}.repair_zone_id, (
    SELECT item.zone_id FROM task_checklist_repairs link JOIN task_subtasks item ON item.id = link.subtask_id
    WHERE link.repair_task_id = ${alias}.id AND item.zone_id IS NOT NULL ORDER BY link.subtask_id LIMIT 1))`;

// The chat message a task was made from, or NULL.
const chatMessageIdSql = (alias = 't') =>
    `CASE WHEN ${alias}.source_type = 'chat_message' AND ${alias}.source_id::text ~ '^[0-9]{1,15}$' THEN ${alias}.source_id::text::bigint END`;

const REPAIR_COLUMNS = `${taskIsRepairSql('t')} AS is_repair,
    CASE WHEN ${taskIsRepairSql('t')} THEN (SELECT zone.name FROM work_zones zone WHERE zone.id = ${repairZoneSql('t')}) END AS repair_zone_name,
    CASE WHEN ${taskIsRepairSql('t')} THEN (SELECT message.channel_id FROM chat_messages message WHERE message.id = ${chatMessageIdSql('t')}) END AS chat_channel_id,
    (t.status = 'cancelled' OR COALESCE(${isPostponed}, FALSE)) AS repair_on_hold,
    ${daysSince('t.created_at')} AS open_days`;

function holdReason(value) {
    return String(value ?? '').trim().slice(0, MAX_REASON) || null;
}

function repairOrigin(row) {
    const source = String(row.source_type || '');
    if (source === 'checklist_repair' || row.from_checklist) return 'checklist';
    if (source.startsWith('chat')) return 'chat';
    return 'manual';
}

function repairRow(row) {
    return {
        id: row.id,
        title: row.title,
        zone: row.repair_zone_name || null,
        owner: row.owner_name || row.assigned_to || row.owner || null,
        days: Number(row.open_days || 0),
        overdue: row.is_overdue === true,
        origin: repairOrigin(row),
        ...(row.held && {
            state: row.status === 'cancelled' ? 'cancelled' : 'postponed',
            until: row.status === 'cancelled' ? null : row.held_until,
            reason: row.hold_reason || null
        })
    };
}

/**
 * Repairs that wait for work, and separately those that were cancelled or postponed.
 * `scopeSql(params)` adds the caller's visibility and business conditions, each starting with AND.
 */
async function listRepairs(db, scopeSql) {
    const params = [];
    const scope = scopeSql(params);
    const load = async (condition, held, order) => (await db.query(
        `SELECT t.id, t.title, t.status, t.assigned_to, t.owner, t.source_type, t.hold_reason,
                COALESCE(owner.name, owner.username) AS owner_name, ${REPAIR_COLUMNS},
                EXISTS (SELECT 1 FROM task_checklist_repairs link WHERE link.repair_task_id = t.id) AS from_checklist,
                (${taskWorkloadOverdueSql('t')}) AS is_overdue, ${held} AS held,
                t.snoozed_until AT TIME ZONE 'UTC' AS held_until,
                COUNT(*) OVER ()::int AS total, (SUM(CASE WHEN ${taskWorkloadOverdueSql('t')} THEN 1 ELSE 0 END) OVER ())::int AS overdue_total
         FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
         WHERE ${taskIsRepairSql('t')} AND ${condition} ${scope}
         ORDER BY ${order} LIMIT ${OPEN_LIMIT}`, params)).rows;
    const open = await load(`${isOpen} AND (${isPostponed}) IS NOT TRUE`, false, 'is_overdue DESC NULLS LAST, t.created_at, t.id');
    const held = await load(
        `((${isOpen} AND ${isPostponed})
          OR (t.status = 'cancelled' AND t.updated_at > NOW() AT TIME ZONE 'UTC' - INTERVAL '${HELD_DAYS} days'))`,
        true, 't.updated_at DESC, t.id DESC');
    return {
        open: open.map(repairRow),
        held: held.map(repairRow),
        summary: {
            open: open[0]?.total || 0,
            overdue: open[0]?.overdue_total || 0,
            held: held[0]?.total || 0,
            oldestDays: Math.max(0, ...open.map(row => Number(row.open_days || 0)))
        }
    };
}

async function listRepairZones(db, businessContext) {
    return (await loadZones(db, businessContext)).map(({ id, name }) => ({ id, name }));
}

// Returns the zone id to store: null clears it, undefined means the request says nothing about the zone.
async function parseRepairZone(db, body, { category, businessContext }) {
    const value = body.repairZoneId ?? body.repair_zone_id;
    if (body.repairZoneId === undefined && body.repair_zone_id === undefined) return undefined;
    if (value == null || value === '' || category !== 'repair') return null;
    const zone = (await listRepairZones(db, businessContext)).find(item => item.id === Number(value));
    if (!zone) throw Object.assign(new Error('Виберіть зону зі списку.'), { statusCode: 400, code: 'REPAIR_ZONE_INVALID' });
    return zone.id;
}

module.exports = {
    HELD_DAYS, REPAIR_COLUMNS, chatMessageIdSql, holdReason, listRepairZones, listRepairs, parseRepairZone, repairZoneSql
};
