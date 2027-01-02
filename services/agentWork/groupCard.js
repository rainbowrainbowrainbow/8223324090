'use strict';

/**
 * The state of the work under the chat message it came from: one card that changes, never a second message.
 * chat_record_cards.record_id is the number of the main task. Everybody in the chat sees which agent took it and where it is;
 * the number of the task, its parts and the links are only for those who see the task. No word of an agent is shown in a chat.
 */
const { taskUrl } = require('../../js/task-links');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { CLOSED_STATES, STATE_LABELS } = require('./constants');
const { personName } = require('./people');

const KIND = 'agent_work';
const HIDDEN = Object.freeze({ state: 'hidden' });
// Older cards are read when somebody opens the chat, but open pages are not told about them.
const WATCHED_DAYS = 30;
const WAITING_STATES = ['needs_input', 'ready_for_review', 'failed'];

/** In the transaction of the delegation. A message that already carries another card keeps it. */
async function postCard(client, { work, message, afterCommit }) {
    const { rowCount } = await client.query(
        `INSERT INTO chat_record_cards (message_id, kind, record_id) VALUES ($1, $2, $3)
         ON CONFLICT (message_id) DO UPDATE SET record_id = EXCLUDED.record_id WHERE chat_record_cards.kind = $2`, [message.id, KIND, String(work.root_task_id)]);
    if (!rowCount) return;
    await client.query("UPDATE chat_messages SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb WHERE id = $1", [message.id, JSON.stringify({ recordCard: { kind: KIND } })]);
    afterCommit.push(() => require('../chatCards/records').announceMessages(require('../../db').pool, 'card.message_id = $1', [message.id]));
}

async function viewAgentWork(db, user, card) {
    const { isManager } = require('./agents');
    const { loadSettings, mayUse } = require('./settings');
    const { seenTask } = require('./taskAccess');
    const settings = await loadSettings(db, DEFAULT_BUSINESS_CONTEXT);
    if (settings.mode === 'off') return HIDDEN;
    const { rows: [work] } = await db.query(
        `SELECT work.*, agent.name AS agent_name, agent.avatar, agent.owner_user_id, task.owner_user_id AS responsible_user_id, COALESCE(task.visibility, 'team') AS visibility
           FROM ai_agent_delegations work JOIN ai_agents agent ON agent.id = work.agent_id JOIN tasks task ON task.id = work.task_id
          WHERE work.task_id = $1::int AND work.parent_id IS NULL AND work.business_context = $2 ORDER BY work.id DESC LIMIT 1`, [card.record_id, DEFAULT_BUSINESS_CONTEXT]);
    const task = work && await seenTask(db, user, DEFAULT_BUSINESS_CONTEXT, work.task_id);
    // A private task leaves no trace for the others.
    if (!work || (!task && work.visibility !== 'team')) return HIDDEN;
    const view = { state: work.state, label: STATE_LABELS[work.state], agentName: work.agent_name, avatar: work.avatar, startedAt: work.started_at };
    if (!task) return view;
    const { rolesOf } = require('./decisions');
    const { loadSteps, whoDecides } = require('./views');
    const part = mayUse(user, settings) && Object.values(rolesOf(user, work)).some(Boolean);
    const steps = CLOSED_STATES.includes(work.state) ? [] : (await loadSteps(db, [work.root_task_id])).get(work.root_task_id) || [];
    // The same rule as in «Потребує моєї уваги», so the card never names somebody who will not be asked.
    const waits = WAITING_STATES.includes(work.state);
    const decides = waits ? await whoDecides(db, work) : null;
    const mine = waits && part && (decides ? Number(decides.id) === Number(user.id) : isManager(user));
    return {
        ...view, taskId: work.task_id, waitsFor: mine ? 'you' : decides ? personName(decides) : waits ? 'керівник' : null,
        steps: steps.filter(step => step.state !== 'stopped').map(step => ({ agentName: step.agentName, label: step.stateLabel, state: step.state })),
        url: part ? `/agents?work=${work.id}` : taskUrl(work.task_id), canAct: mine
    };
}

/** Tells open pages to ask again about cards whose work has moved. Only ids travel. Answers how many. */
async function announce(db) {
    const { rows } = await db.query(
        `WITH now_is AS (
            SELECT card.message_id, LEFT(MD5(COALESCE(STRING_AGG(work.id || work.state, ',' ORDER BY work.id), '')), 16) AS state
              FROM chat_record_cards card LEFT JOIN ai_agent_delegations work ON work.root_task_id = CASE WHEN card.kind = '${KIND}' THEN card.record_id::int END
             WHERE card.kind = '${KIND}' AND card.created_at > NOW() - make_interval(days => $1) GROUP BY card.message_id)
         UPDATE chat_record_cards card SET state = now_is.state FROM now_is
          WHERE now_is.message_id = card.message_id AND card.state IS DISTINCT FROM now_is.state RETURNING card.message_id`, [WATCHED_DAYS]);
    if (rows.length) await require('../chatCards/records').announceMessages(db, 'card.message_id = ANY($1::int[])', [rows.map(row => row.message_id)]);
    return rows.length;
}

module.exports = { KIND, announce, postCard, viewAgentWork };
