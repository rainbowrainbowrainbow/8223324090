'use strict';

/** Whose eyes the words of agents are for: a report may be read by somebody who may read everything it was made from. */
const { registry: builtIn } = require('./actions');
const { isManager } = require('./agents');
const { missingRight } = require('./people');

const DONE = "journal.kind = 'action' AND journal.decision = 'allow' AND journal.code IN ('done', 'repeated')";

/** Which actions the agents of each tree have used: their data may be in any text of that tree. */
async function loadUsedActions(db, rootTaskIds) {
    const used = new Map(rootTaskIds.map(id => [id, new Set()]));
    if (!rootTaskIds.length) return used;
    const { rows } = await db.query(
        `SELECT DISTINCT work.root_task_id, journal.action_key FROM ai_agent_delegations work JOIN ai_agent_audit journal ON journal.delegation_id = work.id
          WHERE work.root_task_id = ANY($1::int[]) AND ${DONE}`, [rootTaskIds]);
    for (const row of rows) used.get(row.root_task_id).add(row.action_key);
    return used;
}

/** The same for each part of one tree: what a part used itself and what the parts below it have told it. */
async function loadStepActions(db, rootTaskId) {
    const { rows } = await db.query(
        `SELECT work.id, work.parent_id, ARRAY(SELECT DISTINCT journal.action_key FROM ai_agent_audit journal WHERE journal.delegation_id = work.id AND ${DONE}) AS used
           FROM ai_agent_delegations work WHERE work.root_task_id = $1 ORDER BY work.id DESC`, [rootTaskId]);
    const steps = new Map(rows.map(row => [row.id, new Set(row.used)]));
    // A part is always younger than the one that asked for it, so everything below is complete before it goes up.
    for (const row of rows) for (const key of steps.get(row.id)) steps.get(row.parent_id)?.add(key);
    return steps;
}

/**
 * The right to read data these actions have brought. A section that has not said it (`reveals`) keeps its data for those who may do the action
 * themselves, also when the action writes: a draft of a purchase brings its sum. An action that is not in the CRM any more leaves its report to the managers.
 */
function readsData(person, usedActions, { registry = builtIn } = {}) {
    for (const key of usedActions) {
        const action = registry.get(key);
        if (!action) { if (isManager(person)) continue; return false; }
        if (missingRight(person, action.reveals || action.requires)) return false;
    }
    return true;
}

module.exports = { loadStepActions, loadUsedActions, readsData };
