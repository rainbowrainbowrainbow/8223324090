'use strict';

/** Who sees a task, exactly as on its own page (GET /api/tasks/:id): the ordinary scope, or a team task this person gave to somebody. */
const { appendTaskBusinessScopeSql } = require('../taskBusinessScope');
const { buildAuthoredTeamTaskMatch } = require('../taskPersonalScope');
const { buildTaskVisibilityScope } = require('../taskPolicy');
const { canOpen, moduleOpen } = require('./people');

/** A condition for a query over tasks; the caller limits the business. */
const visibleTaskSql = (person, params, alias = 'task') =>
    `(${buildTaskVisibilityScope(person, params, alias).replace(/^AND\s+/, '')} OR ${buildAuthoredTeamTaskMatch(person, params, alias)})`;

const usesTasks = (person, businessContext) => canOpen(person, '/tasks') && moduleOpen(person, businessContext, 'tasks');

/** The task as this person sees it, or null. */
async function seenTask(db, person, businessContext, taskId) {
    if (!usesTasks(person, businessContext)) return null;
    try {
        return await require('../taskExecution').getVisibleTask(taskId, person, { pool: db, businessScope: businessContext });
    } catch (error) {
        if (error?.statusCode !== 404 && error?.statusCode !== 400) throw error;
    }
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) return null;
    const params = [id];
    const authored = buildAuthoredTeamTaskMatch(person, params, 't');
    const { rows: [task] } = await db.query(
        `SELECT t.*, u.name AS owner_name, u.username AS owner_username, u.role AS owner_role FROM tasks t LEFT JOIN users u ON u.id = t.owner_user_id
          WHERE t.id = $1 AND ${authored} ${appendTaskBusinessScopeSql(params, businessContext, 't')}`, params);
    return task || null;
}

module.exports = { seenTask, usesTasks, visibleTaskSql };
