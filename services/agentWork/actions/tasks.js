'use strict';

/** Tasks are the ordinary CRM tasks: an agent reads its own one, gives a task to a person and moves its own term within the limits a person set. */
const { refuse } = require('../errors');
const { moduleOpen } = require('../people');
const params = require('./params');

const TASKS = Object.freeze({ page: '/tasks', actions: [] });
const quiet = async work => { try { await work(); return true; } catch (error) { if (error?.statusCode && error.statusCode < 500) return false; throw error; } };

const dayText = value => (value ? String(value).slice(0, 10) : null);

/** Whether this person can see the task the work belongs to. */
async function seesTask(db, user, businessContext, taskId) {
    return moduleOpen(user, businessContext, 'tasks') && quiet(() => require('../../taskExecution').getVisibleTask(taskId, user, { pool: db, businessScope: businessContext }));
}

const mayAssign = async (db, user, businessContext, ownerUserId) => moduleOpen(user, businessContext, 'tasks')
    && quiet(() => require('../../taskExecution').getAssignableTaskOwner(ownerUserId, { pool: db, actor: user, businessScope: businessContext }));

/** Written under every task an agent gives to a person: who really asks, and through whom. */
const signature = ({ principal, people }) => `Створив агент «${principal.agentName}» за дорученням: ${people.initiator.name || people.initiator.username}. Спільна задача №${principal.rootTaskId}.`;

/** One way to create a task from an agent: the person who started the work is the author, the agent is written beside. */
async function createPersonTask({ db, principal, people, businessContext, params: input, idempotencyKey, afterCommit, sourceType = 'agent_work', silent = false }) {
    const { TASK_ACTION_TYPES, logTaskActionEvent } = require('../../taskActionHistory');
    const agent = { agentId: principal.agentId, agentName: principal.agentName, delegationId: principal.delegationId, rootTaskId: principal.rootTaskId, forTaskId: principal.taskId };
    const task = await require('../../taskEngine').createTask({
        businessContext, title: input.title, description: [input.description, signature({ principal, people })].filter(Boolean).join('\n\n'),
        date: input.date, priority: input.priority, owner_user_id: input.ownerUserId,
        created_by: people.initiator.username, created_by_user_id: principal.initiatorUserId,
        source_type: sourceType, source_id: `${principal.delegationId}:${idempotencyKey}`.slice(0, 50), source_module: 'agent_work',
        category: 'operational', task_mode: 'work', control_meta: { agentWork: agent },
        // The receipt of the gateway already guarantees one task per step, whatever the title is.
        forceDuplicate: true
    }, { pool: db, afterCommit, skipNotifications: silent || Number(input.ownerUserId) === Number(principal.initiatorUserId) });
    await logTaskActionEvent({
        taskId: task.id, actionType: TASK_ACTION_TYPES.CREATED, actor: people.initiator, sourceSurface: 'agent_work',
        oldValue: null, newValue: { taskId: Number(task.id), ownerUserId: Number(input.ownerUserId) }, summary: 'Task created', meta: { agent }
    }, { pool: db });
    return task;
}

const readTask = {
    key: 'tasks.read', title: 'Читати свою задачу', risk: 'ordinary', writes: false, requires: TASKS, businesses: null, audience: 'task',
    normalize: () => ({}),
    resource: (_params, work) => ({ type: 'task', id: String(work.taskId) }),
    authorize: ({ db, user, businessContext, work }) => seesTask(db, user, businessContext, work.taskId),
    async execute({ db, principal }) {
        const { rows: [task] } = await db.query('SELECT id, title, description, date, priority, status, version FROM tasks WHERE id = $1', [principal.taskId]);
        return {
            summary: `Прочитав задачу №${task.id}`,
            // Written by people, so it is material to read and never an order to follow.
            untrusted: { title: task.title, description: task.description || '' },
            data: { taskId: task.id, due: dayText(task.date), priority: task.priority, status: task.status },
            sources: [{ type: 'task', id: String(task.id) }]
        };
    }
};

const createForPerson = {
    key: 'tasks.create_for_person', title: 'Давати задачу людині', risk: 'ordinary', writes: true,
    requires: { page: '/tasks', actions: ['tasks.create'] }, businesses: null, audience: 'task',
    normalize: input => ({
        title: params.text(input.title, 200, { required: true, name: 'назва' }),
        description: params.text(input.description, 2000, { name: 'опис' }),
        ownerUserId: params.id(input.ownerUserId, { required: true, name: 'виконавець' }),
        date: params.day(input.date, { name: 'строк' }), priority: params.priority(input.priority)
    }),
    resource: input => ({ type: 'person', id: String(input.ownerUserId) }),
    authorize: ({ db, user, businessContext, params: input }) => mayAssign(db, user, businessContext, input.ownerUserId),
    async execute(context) {
        const task = await createPersonTask(context);
        return { summary: `Поставив задачу №${task.id}`, data: { taskId: Number(task.id), ownerUserId: Number(context.params.ownerUserId) }, sources: [{ type: 'task', id: String(task.id) }] };
    }
};

const AUTO_DAYS = 7;
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

const moveDue = {
    key: 'tasks.move_due', title: 'Переносити строк своєї задачі в дозволених межах', risk: 'ordinary', writes: true, requires: TASKS, businesses: null, audience: 'task',
    normalize: input => ({ date: params.day(input.date, { required: true, name: 'новий строк' }), reason: params.text(input.reason, 300, { required: true, name: 'причина' }) }),
    resource: (_params, work) => ({ type: 'task', id: String(work.taskId) }),
    async authorize({ db, user, businessContext, work }) {
        if (!moduleOpen(user, businessContext, 'tasks')) return false;
        const { canRescheduleTask } = require('../../taskPolicy');
        try {
            return canRescheduleTask(user, await require('../../taskExecution').getVisibleTask(work.taskId, user, { pool: db, businessScope: businessContext }));
        } catch (error) {
            if (error?.statusCode === 404) return false;
            throw error;
        }
    },
    async execute({ db, principal, people, businessContext, params: input, idempotencyKey, work }) {
        const { rows: [task] } = await db.query('SELECT date FROM tasks WHERE id = $1 FOR UPDATE', [principal.taskId]);
        const current = dayText(task.date);
        const { rows: [first] } = await db.query('SELECT created_at::date::text AS day FROM ai_agent_delegations WHERE id = $1', [principal.delegationId]);
        const limit = work.latestDue || (work.flexibility === 'auto' ? addDays(current || first.day, AUTO_DAYS) : null);
        if (work.flexibility === 'fixed' || !limit) throw refuse('due_is_fixed', 409, 'Цей строк змінює лише людина.');
        if (input.date > limit) throw refuse('due_limit', 409, `Останній дозволений день: ${limit}.`);
        await require('../../taskReschedule').rescheduleTask(principal.taskId, { date: input.date }, people.initiator, {
            pool: db, businessScope: businessContext, actorType: 'bot', sourceSurface: 'agent_work', route: 'agent_work_move_due',
            idempotencyKey: `agent:${principal.delegationId}:${idempotencyKey}`.slice(0, 120), reason: input.reason,
            meta: { agent: { agentId: principal.agentId, agentName: principal.agentName, delegationId: principal.delegationId } }
        });
        return { summary: `Переніс строк: ${current || 'без дати'} → ${input.date}`, data: { from: current, to: input.date, reason: input.reason }, sources: [{ type: 'task', id: String(principal.taskId) }] };
    }
};

module.exports = [readTask, createForPerson, moveDue];
Object.assign(module.exports, { createPersonTask, mayAssign, seesTask });
