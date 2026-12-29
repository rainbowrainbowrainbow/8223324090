'use strict';

const { taskWorkloadOverdueSql } = require('./taskAutomationPolicy');

const HELD_DAYS = 30;
const OPEN_LIMIT = 200;

const kyivDay = column => `(${column} AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date`;
const daysSince = column => `GREATEST((NOW() AT TIME ZONE 'Europe/Kyiv')::date - ${kyivDay(column)}, 0)`;
const isOpen = `COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')`;
// tasks.snoozed_until is a UTC wall-clock column.
const isPostponed = `t.snoozed_until > NOW() AT TIME ZONE 'UTC'`;

// A breakage reported from any checklist, including a location round. Cleaning is not a repair.
const repairTaskSql = (alias = 't') => `${alias}.source_type = 'checklist_repair'`;

const repairRow = row => ({
    id: row.id,
    title: row.title,
    owner: row.owner_name || row.assigned_to || row.owner || null,
    days: Number(row.open_days || 0),
    overdue: row.is_overdue === true
});

/**
 * Repairs that wait for work, and the number of those cancelled or postponed.
 * `scopeSql(params)` adds the caller's visibility and business conditions, each starting with AND.
 */
async function listRepairs(db, scopeSql) {
    const params = [];
    const scope = scopeSql(params);
    const where = `${repairTaskSql('t')} ${scope}`;
    const overdue = taskWorkloadOverdueSql('t');
    const { rows: open } = await db.query(
        `SELECT t.id, t.title, t.assigned_to, t.owner, COALESCE(owner.name, owner.username) AS owner_name,
                ${daysSince('t.created_at')} AS open_days, (${overdue}) AS is_overdue,
                COUNT(*) OVER ()::int AS total, (COUNT(*) FILTER (WHERE ${overdue}) OVER ())::int AS overdue_total
         FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
         WHERE ${where} AND ${isOpen} AND (${isPostponed}) IS NOT TRUE
         ORDER BY is_overdue DESC NULLS LAST, t.created_at, t.id LIMIT ${OPEN_LIMIT}`, params);
    const { rows: [held] } = await db.query(
        `SELECT COUNT(*)::int AS count FROM tasks t
         WHERE ${where} AND ((${isOpen} AND ${isPostponed})
             OR (t.status = 'cancelled' AND t.updated_at > NOW() AT TIME ZONE 'UTC' - INTERVAL '${HELD_DAYS} days'))`, params);
    return {
        open: open.map(repairRow),
        summary: { open: open[0]?.total || 0, overdue: open[0]?.overdue_total || 0, held: held.count }
    };
}

module.exports = { listRepairs, repairTaskSql };
