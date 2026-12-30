'use strict';

/**
 * «Доручити агенту»: an ordinary task gets an agent that works on it. The person who presses is the initiator, taken from
 * their session; the author of a chat message is only the author of a text. The owner of the task answers for the result.
 */
const { taskUrl } = require('../../js/task-links');
const { lockChatMessageTask, SOURCE_TYPE } = require('../chatMessageTask');
const { titleOf, isRequestMessage } = require('../chatCards/requests');
const { todayKyivDate } = require('../taskScheduling');
const { loadVisibleMessage, messageHash } = require('./actions/chat');
const params = require('./actions/params');
const { eligibleAgents, isOwner, loadAgent, mayDelegateTo, requirePerson, whyUnavailable } = require('./agents');
const { audit, recordEvent } = require('./audit');
const { LIMITS, ROLES, STATE_LABELS, TEXT } = require('./constants');
const { refuse } = require('./errors');
const { can, loadPerson, personName } = require('./people');
const { mayUse } = require('./settings');
const { WORK_COLUMNS, WORK_TABLES, finishWork, inTransaction, lockTree, openDescendants, queueRun } = require('./store');
const { seenTask, usesTasks, visibleTaskSql } = require('./taskAccess');

// Where a person presses. A schedule begins by itself: only services/agentWork/schedules.js may say so, a request never.
const SOURCES = Object.freeze(['task', 'agents_page', 'chat_message', 'supplier_need']);
const FLEXIBILITY = Object.freeze(['fixed', 'flexible', 'auto']);
const OPEN_TASK = "COALESCE(task.status, 'todo') NOT IN ('done', 'archived', 'cancelled')";
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const dayText = value => (value ? String(value).slice(0, 10) : null);

// Words that usually mean this kind of work. It only puts one agent first in the list; the person chooses.
const ROLE_WORDS = Object.freeze({
    maintenance: ['злам', 'полам', 'не прац', 'розет', 'тече', 'протік', 'світл', 'лампоч', 'іскр', 'тріщ', 'ремонт', 'двер', 'замок'],
    procurement: ['закінч', 'закуп', 'замов', 'лишил', 'залиш', 'купити', 'постач', 'бракує', 'капц', 'бахіл'],
    stock: ['склад', 'залишок', 'порахуй', 'інвентар']
});
function suggestRole(text) {
    const words = String(text || '').toLocaleLowerCase('uk');
    return Object.keys(ROLE_WORDS).find(role => ROLE_WORDS[role].some(word => words.includes(word))) || null;
}

function readSource(source, { bySchedule = false } = {}) {
    const kind = String(source?.kind || '');
    if (!(bySchedule ? kind === 'schedule' : SOURCES.includes(kind))) throw refuse('bad_source', 400, 'Невідомо, звідки доручення.');
    const id = source.id === undefined || source.id === null || source.id === '' ? null : String(source.id).slice(0, 80);
    if (!id && !['agents_page'].includes(kind)) throw refuse('bad_source', 400, 'Невідомо, звідки доручення.');
    return { kind, id };
}

/** Open work that began from the same place. */
async function findOpenBySource(db, businessContext, { kind, id }) {
    const condition = kind === 'task' ? 'work.task_id = $2::int' : 'work.source_kind = $3 AND work.source_id = $2 AND work.parent_id IS NULL';
    if (!id || kind === 'agents_page' || (kind === 'task' && !/^\d{1,9}$/.test(id))) return null;
    const { rows: [work] } = await db.query(
        `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.business_context = $1 AND ${condition} AND work.state NOT IN ('accepted', 'stopped')
          ORDER BY work.id DESC LIMIT 1`, kind === 'task' ? [businessContext, id] : [businessContext, id, kind]);
    return work || null;
}

const brief = work => ({
    id: work.id, ref: work.correlation_id, taskId: work.task_id, taskUrl: taskUrl(work.task_id), rootTaskId: work.root_task_id,
    agent: { id: work.agent_id, name: work.agent_name, avatar: work.avatar }, state: work.state, stateLabel: STATE_LABELS[work.state], version: work.version
});

/** Open tasks that share words with this text, for «Можливо, така задача вже є». */
async function similarTasks(db, person, businessContext, text) {
    const stems = params.stems(text).filter(stem => !/^\d+$/.test(stem));
    if (stems.length < 2) return [];
    const values = [businessContext, stems.map(params.likeStem)];
    const visible = visibleTaskSql(person, values);
    const { rows } = await db.query(
        `SELECT task.id, task.title, task.date, COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name,
                (SELECT COUNT(*) FROM unnest($2::text[]) AS stem WHERE LOWER(task.title) LIKE stem)::int AS hits
           FROM tasks task LEFT JOIN users owner ON owner.id = task.owner_user_id
          WHERE COALESCE(task.business_context, 'event_genix') = $1 AND ${OPEN_TASK} AND task.created_at > NOW() - INTERVAL '30 days'
            AND LOWER(task.title) LIKE ANY ($2::text[]) AND ${visible}
          ORDER BY hits DESC, task.id DESC LIMIT 20`, values);
    return rows.filter(row => row.hits >= 2).slice(0, 3).map(row => ({ id: row.id, title: row.title, due: dayText(row.date), ownerName: row.owner_name, url: taskUrl(row.id) }));
}

// A task is seen by more people than a chat of a few, so the words of such a chat stay there.
const quoteOf = message => (message.closed ? 'Почалося з повідомлення в чаті, який бачать не всі.' : `Повідомлення: ${message.author_name} · ${message.channel_name}\n«${message.content}»`);

/** What the window shows before the press: whose words, which agents can take it, whether it is already in work. Changes nothing. */
async function preview(db, { user, businessContext, source: rawSource, title = null, roleKey = null }) {
    const { person } = await requirePerson(db, user, businessContext);
    const source = readSource(rawSource);
    let text = title, author = null, task = null;
    if (source.kind === 'chat_message') {
        const message = businessContext === 'event_genix' ? await loadVisibleMessage(db, person, source.id) : null;
        if (!message) throw refuse('source_not_found', 404, 'Повідомлення вже недоступне.');
        if (await isRequestMessage(db, Number(source.id))) throw refuse('source_is_request', 409, 'Це прохання. Спершу натисніть «Беру» під ним, а потім доручіть задачу агентові.');
        text = message.content || '';
        author = { name: message.author_name, channel: message.channel_name, at: message.created_at, text: text.slice(0, 600), mine: Number(message.user_id) === Number(person.id), closed: message.closed };
    } else if (source.kind === 'task') {
        task = await seenTask(db, person, businessContext, source.id);
        if (!task) throw refuse('task_not_found', 404, 'Задачу не знайдено.');
        text = task.title;
    }
    const open = await findOpenBySource(db, businessContext, source);
    const agents = await eligibleAgents(db, { user, businessContext });
    const wanted = roleKey || suggestRole(text) || 'general';
    agents.sort((left, right) => (right.roleKey === wanted) - (left.roleKey === wanted) || right.mine - left.mine);
    return {
        source: { ...source, author }, initiator: { id: person.id, name: personName(person) },
        task: task && { id: task.id, title: task.title, due: dayText(task.date), priority: task.priority, ownerUserId: task.owner_user_id, ownerName: task.owner_name || task.owner_username, url: taskUrl(task.id) },
        suggested: { title: titleOf(text || '') || '', priority: 'normal' },
        duplicate: open && await seenTask(db, person, businessContext, open.task_id) ? brief(open) : open ? { hidden: true } : null,
        similar: task || open ? [] : await similarTasks(db, person, businessContext, text),
        agents: agents.map(agent => ({
            id: agent.id, name: agent.name, avatar: agent.avatar, roleKey: agent.roleKey, roleLabel: agent.roleLabel, owner: agent.owner, mine: agent.mine, executor: agent.executor,
            suggested: agent.roleKey === wanted, plan: ROLES[agent.roleKey]?.plan || '', criterion: ROLES[agent.roleKey]?.criterion || '',
            // The person sees the real day and may change it; an agent that always asks offers none.
            due: (agent.deadlineMode || 'ask') === 'ask' ? null : addDays(todayKyivDate(), agent.defaultDueDays ?? 1)
        })),
        today: todayKyivDate()
    };
}

/** The due date by the rule of the agent. «Запитувати» never guesses. */
function dueFor(agent, given) {
    const date = params.day(given, { name: 'строк' });
    if (date) return date;
    if (agent.deadline_mode === 'ask') throw refuse('due_required', 400, 'Вкажіть строк: цей агент завжди про нього питає.');
    return addDays(todayKyivDate(), agent.default_due_days);
}

/** The task the agent will work on: a given one, the one already made from this message, or a new ordinary task. */
async function settleTask(client, { person, businessContext, source, task: input = {}, agent, message, afterCommit }) {
    const { canMutateTask } = require('../taskPolicy');
    const given = input.id || (source.kind === 'task' ? source.id : null);
    const found = given ? null : message && await lockChatMessageTask(client, { actorUserId: person.id, sourceId: message.id, businessContext });
    const existing = given || found?.id;
    if (existing) {
        const task = await seenTask(client, person, businessContext, existing);
        if (!task) throw refuse('task_not_found', 404, 'Задачу не знайдено.');
        if (!canMutateTask(person, task)) throw refuse('task_forbidden', 403, 'Цю задачу може доручити лише її відповідальний або керівник.');
        if (['done', 'archived', 'cancelled'].includes(task.status)) throw refuse('task_closed', 409, 'Задачу вже закрито.');
        if (!task.owner_user_id) throw refuse('task_without_owner', 409, 'Спершу призначте в задачі відповідального.');
        return task;
    }
    if (!can(person, 'tasks.create')) throw refuse('forbidden', 403, 'Ви не можете створювати задачі.');
    const title = params.text(input.title, TEXT.title, { required: true, name: 'назва задачі' });
    const ownerId = params.id(input.ownerUserId, { name: 'відповідальний' }) || person.id;
    if (Number(ownerId) !== Number(person.id)) {
        await require('../taskExecution').getAssignableTaskOwner(ownerId, { pool: client, actor: person, businessScope: businessContext });
    }
    const { TASK_ACTION_TYPES, logTaskActionEvent } = require('../taskActionHistory');
    const task = await require('../taskEngine').createTask({
        businessContext, title, description: [params.text(input.description, 2000, { name: 'опис' }), message && quoteOf(message)].filter(Boolean).join('\n\n') || null,
        date: dueFor(agent, input.date), priority: params.priority(input.priority), owner_user_id: ownerId, created_by: person.username, created_by_user_id: person.id,
        ...(message ? { source_type: SOURCE_TYPE, source_id: String(message.id) } : { source_type: 'manual' }),
        category: 'operational', task_mode: 'work', source_module: 'agent_work', forceDuplicate: true
    }, { pool: client, afterCommit, skipNotifications: Number(ownerId) === Number(person.id) });
    await logTaskActionEvent({
        taskId: task.id, actionType: TASK_ACTION_TYPES.CREATED, actor: person, sourceSurface: 'agent_work', oldValue: null,
        newValue: { taskId: Number(task.id), ownerUserId: Number(ownerId) }, summary: 'Task created'
    }, { pool: client });
    return task;
}

/** Writes the work and puts its first run in the queue. */
async function insertWork(client, { agent, businessContext, task, initiatorId, source, message = null, goal, criterion, flexibility = 'fixed', latestDue = null, input = {}, parent = null, stepKey = null, idempotencyKey = null }) {
    const { rows: [row] } = await client.query(
        `INSERT INTO ai_agent_delegations (business_context, task_id, root_task_id, parent_id, depth, step_key, agent_id, grant_version, initiator_user_id,
                source_kind, source_id, source_author_user_id, source_channel_id, source_hash, goal, criterion, flexibility, latest_due, input, idempotency_key, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, COALESCE($21::uuid, gen_random_uuid())) RETURNING *`,
        [businessContext, task.id, parent ? parent.root_task_id : task.id, parent?.delegation_id || null, parent ? parent.depth + 1 : 0, stepKey, agent.id, agent.grant_version, initiatorId,
            source.kind, source.id, message?.user_id || null, message?.channel_id || null, message ? messageHash(message) : null, goal, criterion, flexibility, latestDue, JSON.stringify(input),
            idempotencyKey, parent?.correlation_id || null]);
    const work = { ...row, agent_name: agent.name, avatar: agent.avatar };
    await recordEvent(client, work, 'work.assigned', parent || source.kind === 'schedule' ? null : initiatorId);
    await queueRun(client, work, 'assigned');
    return work;
}

/**
 * Gives a task to an agent. A repeated press, a second tab or a lost answer end in the same work: the request has a key,
 * and one message, one need and one task have only one open work each.
 */
async function delegate(db, input) {
    const { user, businessContext } = input;
    const { person, settings } = await requirePerson(db, user, businessContext);
    if (settings.halted) throw refuse('agents_halted', 409, 'Агентів зараз спинено. Спробуйте, коли їх знову запустять.');
    // Only services/agentWork/schedules.js gives this function: is the schedule still due? A request can bring no function.
    const stillDue = typeof input.bySchedule === 'function' ? input.bySchedule : null;
    const source = readSource(input.source, { bySchedule: Boolean(stillDue) });
    const goal = params.text(input.goal, TEXT.goal, { name: 'що зробити' });
    const criterion = params.text(input.criterion, TEXT.criterion, { name: 'коли готово' });
    const flexibility = input.flexibility === undefined ? 'fixed' : input.flexibility;
    if (!FLEXIBILITY.includes(flexibility)) throw refuse('bad_params', 400, 'Невідоме правило строку.');
    const latestDue = params.day(input.latestDue, { name: 'останній день' });
    const idempotencyKey = params.text(input.idempotencyKey, 120, { required: true, name: 'ключ запиту' });
    const afterCommit = [];
    const outcome = await inTransaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent-work:${businessContext}:${source.kind}:${source.id || idempotencyKey}`]);
        if (stillDue) await stillDue(client);
        const { rows: [same] } = await client.query(
            `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.initiator_user_id = $1 AND work.business_context = $2 AND work.idempotency_key = $3`, [person.id, businessContext, idempotencyKey]);
        if (same) return { duplicate: true, work: same };
        const agent = await loadAgent(client, input.agentId, businessContext, { lock: 'FOR SHARE OF agent' });
        // An agent this person may not use looks the same as one that does not exist.
        if (!agent || !(mayDelegateTo(person, agent))) throw refuse('agent_not_found', 404, 'Агента не знайдено.');
        if (whyUnavailable(agent)) throw refuse('agent_unavailable', 409, `Агент зараз не працює: ${whyUnavailable(agent).toLowerCase()}.`);
        if (!isOwner(person, agent) && !mayUse(await loadPerson(client, agent.owner_user_id, businessContext), settings)) {
            throw refuse('agent_unavailable', 409, 'Агент зараз не працює: у його власника немає доступу до розділу «Агенти».');
        }
        let message = null;
        if (source.kind === 'chat_message') {
            message = businessContext === 'event_genix' ? await loadVisibleMessage(client, person, source.id) : null;
            if (!message) throw refuse('source_not_found', 404, 'Повідомлення вже недоступне.');
            if (await isRequestMessage(client, Number(source.id))) throw refuse('source_is_request', 409, 'Це прохання. Спершу натисніть «Беру» під ним.');
        }
        const open = await findOpenBySource(client, businessContext, source);
        if (open && open.state !== 'failed') return { duplicate: true, work: open };
        const task = await settleTask(client, { person, businessContext, source, task: { ...input.task, id: input.task?.id || open?.task_id }, agent, message, afterCommit });
        // The task itself is the turnstile: two people cannot give it to two agents at once.
        await client.query('SELECT id FROM tasks WHERE id = $1 FOR UPDATE', [task.id]);
        const { rows: [before] } = await client.query("SELECT id FROM ai_agent_delegations WHERE task_id = $1 AND state NOT IN ('accepted', 'stopped')", [task.id]);
        if (before) await lockTree(client, before.id);
        const { rows: [busy] } = await client.query(
            `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.task_id = $1 AND work.state NOT IN ('accepted', 'stopped') FOR UPDATE OF work`, [task.id]);
        if (busy && busy.state !== 'failed') return { duplicate: true, work: busy };
        // Work that did not succeed goes to another agent: the old one is closed, its history stays with the task.
        if (busy) for (const old of [...await openDescendants(client, busy), busy]) await finishWork(client, old, 'stopped', { reason: 'replaced', personId: person.id });
        const role = ROLES[agent.role_key];
        const work = await insertWork(client, {
            agent, businessContext, task, initiatorId: person.id, source, message, goal: goal || task.title, criterion: criterion || role?.criterion || null,
            flexibility, latestDue, input: readInput(input.input), idempotencyKey
        });
        // A schedule begins by itself, so the journal does not say that this person has pressed anything.
        await audit(client, { businessContext, kind: 'delegation', decision: 'allow', code: stillDue ? 'scheduled' : 'assigned', agentId: agent.id, ownerUserId: agent.owner_user_id, initiatorUserId: person.id,
            actorUserId: stillDue ? null : person.id, delegationId: work.id, taskId: task.id, resourceType: source.kind, resourceId: source.id });
        if (message) await require('./groupCard').postCard(client, { work, message, person, afterCommit });
        return { duplicate: false, work };
    });
    for (const notify of afterCommit) await Promise.resolve().then(notify).catch(() => {});
    if (outcome.duplicate && !await seenTask(db, person, businessContext, outcome.work.task_id)) {
        throw refuse('already_in_work', 409, 'Над цим уже працює агент, але задача вам недоступна.');
    }
    require('./dispatcher').kick();
    return { duplicate: outcome.duplicate, delegation: brief(outcome.work) };
}

const readInput = value => (value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(value).length <= 4000 ? value : {});

/**
 * An agent asks another one: a step of the same work with its own ordinary task. The person who started the work stays
 * the initiator and the owner of the task still answers for everything, so nobody gets more rights on the way.
 */
async function createChild({ db: client, principal, people, businessContext, params: wanted, afterCommit }) {
    const { rows: [parent] } = await client.query(
        `SELECT ${WORK_COLUMNS}, work.id AS delegation_id FROM ${WORK_TABLES} WHERE work.id = $1`, [principal.delegationId]);
    // The gateway holds the lock of the tree, so two agents cannot open the same step at the same moment.
    const { rows: [target] } = wanted.agentId
        ? { rows: [await loadAgent(client, wanted.agentId, businessContext)] }
        : await client.query(
            `SELECT agent.* FROM ai_agents agent WHERE agent.business_context = $1 AND agent.role_key = $2 AND agent.status = 'active' AND agent.executor = 'script'
                AND agent.id <> $3 AND (agent.owner_user_id = $4 OR agent.accepts_agents) ORDER BY (agent.owner_user_id = $4) DESC, agent.id LIMIT 1`,
            [businessContext, wanted.roleKey, principal.agentId, principal.ownerUserId]);
    const agent = target && await loadAgent(client, target.id, businessContext);
    if (!agent || whyUnavailable(agent) || !(Number(agent.owner_user_id) === Number(principal.ownerUserId) || agent.accepts_agents)) {
        throw refuse('agent_not_found', 404, 'Такого агента немає або він не приймає роботу від інших агентів.');
    }
    const { rows: [same] } = await client.query(
        `SELECT ${WORK_COLUMNS} FROM ${WORK_TABLES} WHERE work.root_task_id = $1 AND work.step_key = $2 AND work.state <> 'stopped'`, [parent.root_task_id, wanted.step]);
    if (same) {
        const { rows: ancestors } = await client.query(
            `WITH RECURSIVE above AS (SELECT id, parent_id FROM ai_agent_delegations WHERE id = $1
                UNION SELECT up.id, up.parent_id FROM ai_agent_delegations up JOIN above ON above.parent_id = up.id) SELECT id FROM above`, [parent.id]);
        // Waiting for a step that waits for us would never end.
        if (ancestors.some(row => row.id === same.id)) throw refuse('cycle', 409, 'Агенти передають цей крок одне одному по колу.');
        return childResult(same, true);
    }
    const { rows: chain } = await client.query(
        `WITH RECURSIVE above AS (SELECT id, parent_id, agent_id FROM ai_agent_delegations WHERE id = $1
            UNION SELECT up.id, up.parent_id, up.agent_id FROM ai_agent_delegations up JOIN above ON above.parent_id = up.id) SELECT agent_id FROM above`, [parent.id]);
    if (Number(agent.id) !== Number(principal.agentId) && chain.some(row => row.agent_id === agent.id)) throw refuse('cycle', 409, 'Агенти передають роботу одне одному по колу.');
    if (parent.depth + 1 > LIMITS.depth) throw refuse('too_deep', 409, 'Робота вже передана занадто глибоко.');
    const { rows: [tree] } = await client.query('SELECT COUNT(*)::int AS size FROM ai_agent_delegations WHERE root_task_id = $1 AND parent_id IS NOT NULL', [parent.root_task_id]);
    if (tree.size >= LIMITS.childrenPerTree) throw refuse('too_many_steps', 409, 'В одній роботі забагато кроків.');
    if (!parent.responsible_user_id) throw refuse('task_without_owner', 409, 'У задачі немає відповідального.');
    const { createPersonTask } = require('./actions/tasks');
    const task = await createPersonTask({
        db: client, principal, people, businessContext, idempotencyKey: `step:${wanted.step}`, afterCommit, silent: true,
        // The name in front tells people that this part is done by an agent and not by them.
        params: { title: `${agent.name} · ШІ: ${wanted.goal.split('\n')[0]}`.slice(0, TEXT.title), description: null, ownerUserId: parent.responsible_user_id, date: dayText(parent.task_date), priority: parent.task_priority }
    });
    const work = await insertWork(client, {
        agent, businessContext, task, initiatorId: principal.initiatorUserId, source: { kind: 'agent', id: String(parent.id) }, goal: wanted.goal, criterion: ROLES[agent.role_key]?.criterion || null,
        input: readInput(wanted.input), parent, stepKey: wanted.step
    });
    await audit(client, { businessContext, kind: 'delegation', decision: 'allow', code: 'passed_on', agentId: agent.id, ownerUserId: agent.owner_user_id, initiatorUserId: principal.initiatorUserId,
        delegationId: work.id, taskId: task.id, resourceType: 'agent', resourceId: String(principal.agentId) });
    afterCommit.push(() => require('./dispatcher').kick());
    return childResult(work, false);
}

const childResult = (work, reused) => ({
    summary: reused ? `Ця частина вже є: задача №${work.task_id}` : `Попросив: ${work.agent_name}, задача №${work.task_id}`,
    data: { delegationId: work.id, taskId: work.task_id, agentName: work.agent_name, state: work.state, reused }, sources: [{ type: 'task', id: String(work.task_id) }]
});

/** What agents do about these records, for the pages of other sections. Work on tasks the person cannot see is left out. */
async function statesForSource(db, { user, businessContext, kind, ids }) {
    const { person } = await requirePerson(db, user, businessContext);
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 100);
    if (!wanted.length || !usesTasks(person, businessContext)) return [];
    const values = [businessContext, wanted];
    if (kind !== 'task') values.push(String(kind));
    const visible = visibleTaskSql(person, values);
    const { rows } = await db.query(
        `SELECT DISTINCT ON (key) * FROM (SELECT ${WORK_COLUMNS}, ${kind === 'task' ? 'work.task_id::text' : 'work.source_id'} AS key
            FROM ${WORK_TABLES} WHERE work.business_context = $1 AND ${kind === 'task' ? 'work.task_id::text = ANY($2::text[])' : 'work.source_id = ANY($2::text[]) AND work.source_kind = $3'}
             AND work.state <> 'stopped' AND ${visible}) found ORDER BY key, id DESC`, values);
    const { rolesOf } = require('./decisions');
    return rows.map(work => ({
        sourceId: work.key, ...brief(work), mine: Number(work.responsible_user_id) === Number(person.id),
        // The page of the work opens only for people who have a part in it.
        url: Object.values(rolesOf(person, work)).some(Boolean) ? `/agents?work=${work.id}` : null
    }));
}

module.exports = { SOURCES, brief, createChild, delegate, findOpenBySource, preview, statesForSource, suggestRole };
