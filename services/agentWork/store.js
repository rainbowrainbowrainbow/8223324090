'use strict';

/** Moving one piece of agent work from state to state. Every function here runs inside the caller's transaction, under the lock of the work. */
const { recordEvent } = require('./audit');
const { WORKING_STATES } = require('./constants');

const WORK_COLUMNS = `work.*, agent.name AS agent_name, agent.role_key, agent.avatar, agent.owner_user_id, agent.status AS agent_status,
    agent.grant_version AS agent_grant_version, agent.executor, task.title AS task_title, task.date AS task_date, task.priority AS task_priority,
    COALESCE(task.status, 'todo') AS task_status, task.owner_user_id AS responsible_user_id`;
const WORK_TABLES = `ai_agent_delegations work JOIN ai_agents agent ON agent.id = work.agent_id JOIN tasks task ON task.id = work.task_id`;

async function lockWork(client, id, businessContext) {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return null;
    const { rows: [work] } = await client.query(
        `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.id = $1 AND work.business_context = $2 FOR UPDATE OF work`, [number, businessContext]);
    return work || null;
}

/**
 * Work passed between agents changes as one tree. Everybody who touches it takes this lock first, then the agent, then the rows of
 * the work: one order everywhere, so a stop, a report and an action never wait for each other in a ring.
 */
async function lockTree(client, workId) {
    const number = Number(workId);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return;
    const { rows: [work] } = await client.query('SELECT root_task_id FROM ai_agent_delegations WHERE id = $1', [number]);
    if (work) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent-tree:${work.root_task_id}`]);
}

async function setState(client, work, state, reason = null) {
    await client.query('UPDATE ai_agent_delegations SET state = $2, state_reason = $3, version = version + 1, updated_at = NOW() WHERE id = $1', [work.id, state, reason]);
    Object.assign(work, { state, state_reason: reason, version: work.version + 1 });
}

/** One more start of the agent for this work. The previous start must be over: one work never has two live runs. */
async function queueRun(client, work, reason, { attempt = 1, delaySeconds = 0 } = {}) {
    await client.query(
        `INSERT INTO ai_agent_runs (delegation_id, agent_id, reason, attempt, run_after) VALUES ($1, $2, $3, $4, NOW() + make_interval(secs => $5))`,
        [work.id, work.agent_id, reason, attempt, delaySeconds]);
    await setState(client, work, 'queued');
}

/** Ends everything that waits inside this work: its run, its questions, its approvals. */
async function closeLoose(client, workIds) {
    await client.query("UPDATE ai_agent_runs SET state = 'stopped', finished_at = NOW() WHERE delegation_id = ANY($1::int[]) AND state IN ('queued', 'running')", [workIds]);
    await client.query("UPDATE ai_agent_questions SET state = 'withdrawn' WHERE delegation_id = ANY($1::int[]) AND state = 'open'", [workIds]);
    await client.query("UPDATE action_approvals SET state = 'withdrawn' WHERE delegation_id = ANY($1::int[]) AND state IN ('open', 'approved')", [workIds]);
}

/** The open work agents passed on from this one, at any depth, locked. */
async function openDescendants(client, work) {
    const { rows } = await client.query(
        `WITH RECURSIVE below AS (
            SELECT id FROM ai_agent_delegations WHERE parent_id = $1
            UNION SELECT child.id FROM ai_agent_delegations child JOIN below ON child.parent_id = below.id)
         SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.id IN (SELECT id FROM below) AND work.state NOT IN ('accepted', 'stopped')
          ORDER BY work.id FOR UPDATE OF work`, [work.id]);
    return rows;
}

async function finishWork(client, work, state, { reason = null, personId = null } = {}) {
    await closeLoose(client, [work.id]);
    await setState(client, work, state, reason);
    await client.query('UPDATE ai_agent_delegations SET closed_at = NOW(), closed_by_user_id = $2 WHERE id = $1', [work.id, personId]);
    await recordEvent(client, work, state === 'accepted' ? 'review.accepted' : 'work.stopped', personId);
}

/** An agent paused, lost its rights or its owner: what it was doing waits for a person, a finished report stays on the desk. */
async function suspendAgentWork(client, agentId, state, reason, personId = null) {
    const { rows } = await client.query(
        `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.agent_id = $1 AND work.state = ANY($2::text[]) ORDER BY work.id FOR UPDATE OF work`, [agentId, WORKING_STATES]);
    for (const work of rows) {
        // A pause keeps the open question and the approval: the person may answer meanwhile.
        if (state === 'paused') await client.query("UPDATE ai_agent_runs SET state = 'stopped', finished_at = NOW() WHERE delegation_id = $1 AND state IN ('queued', 'running')", [work.id]);
        else await closeLoose(client, [work.id]);
        if (state === 'paused' && !['queued', 'running'].includes(work.state)) continue;
        await setState(client, work, state, reason);
        await recordEvent(client, work, state === 'paused' ? 'work.paused' : 'work.failed', personId);
    }
    return rows.length;
}

/** «Продовжити»: whatever the pause interrupted starts again from the beginning of its step. */
async function resumeAgentWork(client, agentId, personId) {
    const { rows } = await client.query(
        `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.agent_id = $1 AND work.state = 'paused' ORDER BY work.id FOR UPDATE OF work`, [agentId]);
    for (const work of rows) {
        await queueRun(client, work, 'resumed');
        await recordEvent(client, work, 'work.resumed', personId);
    }
    return rows.length;
}

async function inTransaction(db, work) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    WORK_COLUMNS, WORK_TABLES, closeLoose, finishWork, inTransaction, lockTree, lockWork, openDescendants, queueRun, resumeAgentWork, setState, suspendAgentWork
};
