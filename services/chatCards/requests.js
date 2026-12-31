'use strict';

/**
 * «Прохання» in the chat: the author asks, the first colleague who presses «Беру» becomes the owner of an ordinary CRM task.
 * The card keeps no state of its own: chat_record_cards.record_id is the number of that task ('' until somebody takes it),
 * who has it and whether it is done is read from the task. A cancelled task frees the request again.
 * Access: docs/access-decisions/ACCESS-2026-12-29-chat-requests.md
 */
const { createLogger } = require('../../utils/logger');
const { taskUrl } = require('../../js/task-links');
const { resolveCapability } = require('../accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { SOURCE_TYPE } = require('../chatMessageTask');
const { TASK_ACTION_TYPES, logTaskActionEvent } = require('../taskActionHistory');
const { TASK_STATE } = require('./cleaning');

const log = createLogger('ChatRequests');
const KIND = 'request';
const TITLE_MAX = 100;
const SURFACE = 'chat_request';
// Requests older than this are read on opening, but open pages are not told about changes made elsewhere.
const WATCHED_DAYS = 30;

const requestCard = () => ({ kind: KIND, recordId: '', metadata: { recordCard: { kind: KIND } } });
const usesTasks = user => resolveCapability(user, '/tasks', { type: 'page' }).allowed === true;
const REQUEST_TASK = "task.id = CASE WHEN card.kind = 'request' THEN NULLIF(card.record_id, '')::int END";

/** The task behind a request, with the moment its owner got it. */
async function loadTask(db, card) {
    const { rows: [task] } = await db.query(
        `SELECT task.id, ${TASK_STATE} AS state, task.owner_user_id, task.created_by_user_id, task.completed_at AT TIME ZONE 'UTC' AS completed_at,
                COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name, taken.at AS taken_at, closed.name AS closed_by
           FROM tasks task LEFT JOIN users owner ON owner.id = task.owner_user_id
           LEFT JOIN LATERAL (SELECT MAX(history.created_at) AS at FROM task_action_history history
                WHERE history.task_id = task.id AND history.action_type IN ($2, $3)) taken ON TRUE
           LEFT JOIN LATERAL (SELECT COALESCE(NULLIF(u.name, ''), u.username) AS name FROM task_action_history history JOIN users u ON u.id = history.actor_user_id
                WHERE history.task_id = task.id AND history.action_type = $4 ORDER BY history.id DESC LIMIT 1) closed ON TRUE
          WHERE task.id = NULLIF($1, '')::int`,
        [card.record_id, TASK_ACTION_TYPES.CREATED, TASK_ACTION_TYPES.OWNER_REASSIGNED, TASK_ACTION_TYPES.COMPLETED]);
    return task || null;
}

async function viewRequest(db, user, card) {
    const task = await loadTask(db, card);
    if (task?.state === 'done') return { state: 'done', by: task.closed_by || task.owner_name || '', at: task.completed_at };
    if (task?.state !== 'open' || !task.owner_user_id) return { state: 'free', canTake: usesTasks(user) };
    const mine = Number(task.owner_user_id) === Number(user.id);
    return {
        state: 'taken', by: task.owner_name || '', at: task.taken_at, mine,
        ...(mine || Number(task.created_by_user_id) === Number(user.id) ? { url: taskUrl(task.id) } : {})
    };
}

function titleOf(text) {
    const line = String(text).trim().split('\n')[0].trim();
    if (line.length <= TITLE_MAX) return line;
    return Array.from(line).slice(0, TITLE_MAX - 1).join('').trimEnd() + '…';
}

async function createRequestTask(client, user, message, afterCommit) {
    const task = await require('../taskEngine').createTask({
        businessContext: DEFAULT_BUSINESS_CONTEXT,
        title: titleOf(message.content), description: message.content,
        owner_user_id: Number(user.id), created_by: message.author_username, created_by_user_id: Number(message.user_id),
        source_type: SOURCE_TYPE, source_id: String(message.id), category: 'operational', task_mode: 'work', task_kind: 'followup',
        // One request, one task: the locked card decides, not the wording of the title.
        forceDuplicate: true
    }, { pool: client, afterCommit, skipNotifications: true });
    await logTaskActionEvent({
        taskId: task.id, actionType: TASK_ACTION_TYPES.CREATED, actor: user, sourceSurface: SURFACE,
        oldValue: null, newValue: { taskId: Number(task.id), ownerUserId: Number(user.id) }, summary: 'Task created'
    }, { pool: client });
    return Number(task.id);
}

/** An open task somebody left without an owner: the person who presses gets this one, not a second. */
async function assignRequestTask(client, user, taskId) {
    const name = user.name || user.username;
    await client.query(
        `UPDATE tasks SET owner_user_id = $2, assigned_to = $3, owner = $3, updated_at = NOW(), version = COALESCE(version, 1) + 1 WHERE id = $1`,
        [taskId, Number(user.id), name]);
    await logTaskActionEvent({
        taskId, actionType: TASK_ACTION_TYPES.OWNER_REASSIGNED, actor: user, sourceSurface: SURFACE,
        oldValue: { ownerUserId: null }, newValue: { ownerUserId: Number(user.id), assignedTo: name }
    }, { pool: client });
}

/** The locked card lets one person through; the second press of the same person and a colleague's press find the task. */
async function takeUnderLock(db, user, messageId) {
    const client = await db.connect();
    const afterCommit = [];
    try {
        await client.query('BEGIN');
        const { rows: [card] } = await client.query(
            `SELECT card.message_id, card.record_id FROM chat_record_cards card WHERE card.message_id = $1 AND card.kind = 'request' FOR UPDATE`, [messageId]);
        const { rows: [message] } = await client.query(
            `SELECT message.id, message.content, message.user_id, author.username AS author_username FROM chat_messages message
               JOIN users author ON author.id = message.user_id WHERE message.id = $1 AND message.deleted_at IS NULL`, [messageId]);
        if (!card || !message) { await client.query('ROLLBACK'); return; }
        if (card.record_id) await client.query('SELECT id FROM tasks WHERE id = $1::int FOR UPDATE', [card.record_id]);
        const task = await loadTask(client, card);
        if (task?.state === 'open' && !task.owner_user_id) await assignRequestTask(client, user, task.id);
        else if (!task || task.state === 'gone') {
            const taskId = await createRequestTask(client, user, message, afterCommit);
            await client.query('UPDATE chat_record_cards SET record_id = $2 WHERE message_id = $1', [messageId, String(taskId)]);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    for (const notify of afterCommit) {
        try { notify(); } catch (error) { log.warn(`Request ${messageId}: notice failed: ${error.message}`); }
    }
}

/** A task may be closed, cancelled or given to somebody else anywhere in the CRM: open pages are told to ask again. Answers how many. */
async function announceChangedRequests(db, messageId = null) {
    const { rows } = await db.query(
        `WITH now_is AS (
            SELECT card.message_id, CASE ${TASK_STATE} WHEN 'open' THEN COALESCE('taken:' || task.owner_user_id, 'free') WHEN 'done' THEN 'done' ELSE 'free' END AS state
              FROM chat_record_cards card LEFT JOIN tasks task ON ${REQUEST_TASK}
             WHERE card.kind = 'request' AND card.created_at > NOW() - make_interval(days => $2) AND ($1::int IS NULL OR card.message_id = $1))
         UPDATE chat_record_cards card SET state = now_is.state FROM now_is
          WHERE now_is.message_id = card.message_id AND COALESCE(card.state, 'free') <> now_is.state RETURNING card.message_id`, [messageId, WATCHED_DAYS]);
    if (rows.length) await require('./records').announceMessages(db, 'card.message_id = ANY($1::int[])', [rows.map(row => row.message_id)]);
    return rows.length;
}

/** Runs one press and answers with the card as it is now. `work` gets the card; its refusal is an { status, error }. */
async function press(db, user, messageId, work) {
    const records = require('./records');
    const card = await records.loadOwnCard(db, user, messageId);
    if (card?.kind !== KIND) return { status: 404 };
    const refused = await work(card);
    await announceChangedRequests(db, card.message_id);
    const [view] = await records.viewRecords(db, user, [card.message_id]);
    if (!view) return { status: 404 };
    return refused ? { ...refused, card: view } : { status: 200, card: view };
}

function takeRequest(db, user, messageId) {
    return press(db, user, messageId, async card => {
        if (!usesTasks(user)) return { status: 403, error: 'Вам недоступний розділ «Задачі», тому взяти прохання не можна.' };
        await takeUnderLock(db, user, card.message_id);
        const view = await viewRequest(db, user, (await require('./records').loadOwnCard(db, user, card.message_id)) || card);
        if (view.mine) return null;
        return { status: 409, error: view.state === 'done' ? 'Це вже зроблено.' : `Уже взяли: ${view.by}.` };
    });
}

/** «Готово» and «Не зможу» belong to the person who has the task now. The task service decides about everything else. */
function changeOwnTask(db, user, messageId, change, reached) {
    return press(db, user, messageId, async card => {
        const before = await loadTask(db, card);
        if (before?.state === 'open' && Number(before.owner_user_id) === Number(user.id)) {
            try {
                await change(before.id);
                return null;
            } catch (error) {
                // Another tab may have done the same a moment earlier: what the task says now decides.
                log.warn(`Request ${card.message_id}: task ${before.id} was not changed: ${error.message}`);
                if ((await loadTask(db, card))?.state === reached) return null;
                return { status: 409, error: error.statusCode && /[а-яіїє]/i.test(error.message) ? error.message : 'Не вдалося змінити задачу. Спробуйте ще раз.' };
            }
        }
        return before?.state === reached ? null : { status: 409, error: 'Це прохання вже не на вас.' };
    });
}

function finishRequest(db, user, messageId) {
    return changeOwnTask(db, user, messageId, async id => {
        const { task } = await require('../taskExecution').completeTask(id, user, { sourceSurface: SURFACE, businessContext: DEFAULT_BUSINESS_CONTEXT });
        // The author learns about it exactly as after «Готово» on the tasks page.
        void require('../taskNotifications').refreshTaskAuthorAlerts(task, user);
    }, 'done');
}

function releaseRequest(db, user, messageId) {
    return changeOwnTask(db, user, messageId, id => require('../taskExecution').cancelTask(id, user, { sourceSurface: SURFACE, businessScope: DEFAULT_BUSINESS_CONTEXT, releasedByOwner: true }), 'gone');
}

/** Such a message gets its only task from «Беру», so the task form must not make another one. */
async function isRequestMessage(db, messageId) {
    if (!(messageId > 0 && messageId <= 2147483647)) return false;
    return (await db.query("SELECT 1 FROM chat_record_cards WHERE message_id = $1 AND kind = 'request'", [messageId])).rowCount > 0;
}

module.exports = { KIND, announceChangedRequests, finishRequest, isRequestMessage, releaseRequest, requestCard, takeRequest, titleOf, viewRequest };
