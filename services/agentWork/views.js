'use strict';

/**
 * What people see of the work of agents. Everybody who sees the task sees the state; the words of a question or a report are only for
 * those who have a part in the work and hold every right its data came from. The owner of the task without access to the warehouse
 * does not learn the balance from a report. Computed for one person at the moment they ask, never stored.
 */
const { taskUrl } = require('../../js/task-links');
const approvals = require('./approvals');
const { placeOf } = require('./approvalPlaces');
const { isManager, listAgents, loadAgent, readyAgents, requirePerson, whyUnavailable } = require('./agents');
const { EVENT_LABELS } = require('./audit');
const { readsSourceChat } = require('./closedChat');
const { CLOSED_STATES, EXECUTORS, ROLES, STATE_LABELS, reasonText } = require('./constants');
const { rolesOf } = require('./decisions');
const { refuse } = require('./errors');
const { can, loadPerson } = require('./people');
const { loadUsedActions, readsData } = require('./readers');
const { urgentToday } = require('./safety');
const { MANAGE_RIGHT } = require('./settings');
const { WORK_COLUMNS, WORK_TABLES } = require('./store');
const { seenTask, usesTasks, visibleTaskSql } = require('./taskAccess');

const PAGE = 30;
const MAX_ATTENTION = 200;
const workUrl = id => `/agents?work=${id}`;
const day = value => (value ? String(value).slice(0, 10) : null);

const hasPart = roles => Object.values(roles).some(Boolean);

/** May this person read the words of this work, and not only its state? The words of a chat they are not in stay closed for a director too. */
async function readsWork(db, person, work, used = null) {
    if (!hasPart(rolesOf(person, work))) return false;
    const actions = (used || await loadUsedActions(db, [work.root_task_id])).get(work.root_task_id);
    return readsData(person, actions) && (!actions.has('chat.read_source') || await readsSourceChat(db, person, work.root_task_id));
}

const LIST_COLUMNS = `${WORK_COLUMNS}, COALESCE(NULLIF(responsible.name, ''), responsible.username) AS responsible_name, responsible.is_active IS NOT FALSE AND responsible.id IS NOT NULL AS responsible_active,
    COALESCE(NULLIF(initiator.name, ''), initiator.username) AS initiator_name, COALESCE(NULLIF(agent_owner.name, ''), agent_owner.username) AS agent_owner_name,
    COALESCE(NULLIF(source_author.name, ''), source_author.username) AS source_author_name,
    (SELECT report.body->>'risk' = 'true' FROM ai_agent_reports report WHERE report.delegation_id = work.id ORDER BY report.round DESC LIMIT 1) AS reported_risk`;
const LIST_TABLES = `${WORK_TABLES} LEFT JOIN users responsible ON responsible.id = task.owner_user_id LEFT JOIN users initiator ON initiator.id = work.initiator_user_id
    LEFT JOIN users agent_owner ON agent_owner.id = agent.owner_user_id LEFT JOIN users source_author ON source_author.id = work.source_author_user_id`;
// A person with a part in the work. Managers see all work of the business, but only on tasks that are open to them.
const partSql = (me, manager) => `(${manager} OR task.owner_user_id = ${me} OR work.initiator_user_id = ${me} OR agent.owner_user_id = ${me})`;

/** The line of one piece of work: enough for a list, with nothing the agent has written. */
const line = (person, work) => ({
    id: work.id, state: work.state, stateLabel: STATE_LABELS[work.state], reason: work.state_reason === 'risk' ? null : reasonText(work.state_reason),
    risk: !CLOSED_STATES.includes(work.state) && (work.state_reason === 'risk' || work.reported_risk === true),
    version: work.version, round: work.round, url: workUrl(work.id),
    task: { id: work.task_id, title: work.task_title, due: day(work.task_date), priority: work.task_priority, closed: ['done', 'archived', 'cancelled'].includes(work.task_status), url: taskUrl(work.task_id) },
    agent: { id: work.agent_id, name: work.agent_name, avatar: work.avatar, roleLabel: ROLES[work.role_key]?.label || 'Помічник', ownerName: work.agent_owner_name, status: work.agent_status },
    responsible: work.responsible_user_id ? { id: work.responsible_user_id, name: work.responsible_name } : null, initiator: work.initiator_user_id ? { id: work.initiator_user_id, name: work.initiator_name } : null,
    mine: Number(work.responsible_user_id) === Number(person.id), createdAt: work.created_at, updatedAt: work.updated_at, startedAt: work.started_at, submittedAt: work.submitted_at, closedAt: work.closed_at
});

/** Work a person started or answers for, the work of their agents, and for a manager all of the business. Parts are inside their work. */
async function listWork(db, { user, businessContext, state = 'open', agentId = null, before = null }) {
    const { person } = await requirePerson(db, user, businessContext);
    if (!usesTasks(person, businessContext)) return { items: [], next: null };
    const values = [businessContext, person.id, isManager(person), Number(agentId) || null, Number(before) || null];
    const closed = state === 'closed';
    const { rows } = await db.query(
        `SELECT ${LIST_COLUMNS} FROM ${LIST_TABLES}
          WHERE work.business_context = $1 AND ${partSql('$2', '$3')} AND ($4::int IS NULL OR work.agent_id = $4) AND ($5::int IS NULL OR work.id < $5)
            AND ($4::int IS NOT NULL OR work.parent_id IS NULL) AND work.state ${closed ? 'IN' : 'NOT IN'} ('accepted', 'stopped') AND ${visibleTaskSql(person, values)}
          ORDER BY work.id DESC LIMIT ${PAGE + 1}`, values);
    const items = rows.slice(0, PAGE);
    const steps = await loadSteps(db, items.map(work => work.root_task_id));
    return {
        items: items.map(work => ({ ...line(person, work), steps: (steps.get(work.root_task_id) || []).filter(step => step.parentId === work.id).map(({ parentId, ...step }) => step) })),
        next: rows.length > PAGE ? items.at(-1).id : null
    };
}

/** The parts agents passed to each other, by the main task. */
async function loadSteps(db, rootTaskIds) {
    const steps = new Map();
    if (!rootTaskIds.length) return steps;
    const { rows } = await db.query(
        `SELECT work.id, work.root_task_id, work.parent_id, work.state, work.task_id, agent.name AS agent_name, agent.avatar FROM ai_agent_delegations work JOIN ai_agents agent ON agent.id = work.agent_id
          WHERE work.root_task_id = ANY($1::int[]) AND work.parent_id IS NOT NULL ORDER BY work.id`, [rootTaskIds]);
    for (const row of rows) {
        if (!steps.has(row.root_task_id)) steps.set(row.root_task_id, []);
        steps.get(row.root_task_id).push({ id: row.id, parentId: row.parent_id, agentName: row.agent_name, avatar: row.avatar, state: row.state, stateLabel: STATE_LABELS[row.state], taskId: row.task_id });
    }
    return steps;
}

async function loadWork(db, id, businessContext) {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) return null;
    const { rows: [work] } = await db.query(`SELECT ${LIST_COLUMNS} FROM ${LIST_TABLES} WHERE work.id = $1 AND work.business_context = $2`, [number, businessContext]);
    return work || null;
}

/**
 * What this work has really made, by the receipts of the CRM and not by the words of the agent: the action itself writes the line and the address
 * (`data.url`). One line for one address, the first: a repeated purchase is the same purchase.
 */
async function madeBy(db, workId) {
    const { rows } = await db.query(
        `SELECT text, url FROM (SELECT DISTINCT ON (result->'data'->>'url') id, result->>'summary' AS text, result->'data'->>'url' AS url FROM ai_agent_actions
            WHERE delegation_id = $1 AND result->'data'->>'url' ~ '^/[^/]' ORDER BY result->'data'->>'url', id) made ORDER BY id`, [workId]);
    return rows;
}

const reportView = row => ({
    round: row.round, summary: row.summary, facts: row.body.facts || [], actions: row.body.actions || [], notDone: row.body.notDone || [], unknown: row.body.unknown || [], risk: row.body.risk === true,
    decision: row.decision, comment: row.comment, decidedBy: row.decided_by_name || null, decidedAt: row.decided_at, createdAt: row.created_at
});

/** One piece of work with its whole course, for the person who opened it. */
async function openWork(db, { user, businessContext, id }) {
    const { person } = await requirePerson(db, user, businessContext);
    const work = await loadWork(db, id, businessContext);
    if (!work || !hasPart(rolesOf(person, work)) || !await seenTask(db, person, businessContext, work.task_id)) throw refuse('work_not_found', 404, 'Роботу не знайдено.');
    const roles = rolesOf(person, work);
    const reads = await readsWork(db, person, work);
    const open = !CLOSED_STATES.includes(work.state);
    const [events, questions, reports, asked, steps, agent, parent] = await Promise.all([
        db.query(`SELECT event.name, event.created_at, COALESCE(NULLIF(actor.name, ''), actor.username) AS actor_name FROM ai_agent_events event LEFT JOIN users actor ON actor.id = event.actor_user_id
                   WHERE event.delegation_id = $1 ORDER BY event.sequence DESC LIMIT 100`, [work.id]),
        db.query(`SELECT question.*, COALESCE(NULLIF(author.name, ''), author.username) AS answered_by_name FROM ai_agent_questions question LEFT JOIN users author ON author.id = question.answered_by_user_id
                   WHERE question.delegation_id = $1 AND question.state <> 'withdrawn' ORDER BY question.id`, [work.id]),
        db.query(`SELECT report.*, COALESCE(NULLIF(author.name, ''), author.username) AS decided_by_name FROM ai_agent_reports report LEFT JOIN users author ON author.id = report.decided_by_user_id
                   WHERE report.delegation_id = $1 ORDER BY report.round DESC`, [work.id]),
        db.query("SELECT * FROM action_approvals WHERE delegation_id = $1 AND state <> 'withdrawn' ORDER BY id", [work.id]),
        loadSteps(db, [work.root_task_id]), loadAgent(db, work.agent_id, businessContext),
        work.parent_id ? loadWork(db, work.parent_id, businessContext) : null
    ]);
    const openQuestion = work.state === 'needs_input' ? questions.rows.find(row => row.state === 'open' && row.round === work.round) : null;
    return {
        ...line(person, work), hidden: !reads, roles, source: await sourceView(db, person, work),
        goal: work.goal, criterion: work.criterion, flexibility: work.flexibility, latestDue: day(work.latest_due),
        parent: parent && await seenTask(db, person, businessContext, parent.task_id) ? { id: parent.id, title: parent.task_title, agentName: parent.agent_name, url: workUrl(parent.id) } : null,
        steps: (steps.get(work.root_task_id) || []).filter(step => step.parentId === work.id).map(({ parentId, ...step }) => ({ ...step, url: workUrl(step.id) })),
        question: openQuestion && reads ? { id: openQuestion.id, text: openQuestion.question, options: openQuestion.options, askedAt: openQuestion.created_at, canAnswer: roles.responsible || roles.initiator } : null,
        answers: reads ? questions.rows.filter(row => row.state === 'answered').map(row => ({ question: row.question, answer: row.answer, by: row.answered_by_name, at: row.answered_at, round: row.round })) : [],
        approvals: asked.rows.map(row => approvalView(person, row, reads)),
        reports: reads ? reports.rows.map(reportView) : [],
        made: reads ? await madeBy(db, work.id) : [],
        events: events.rows.map(row => ({ name: row.name, label: EVENT_LABELS[row.name] || 'Подія', at: row.created_at, by: row.actor_name })),
        can: {
            decide: reads && work.state === 'ready_for_review' && !work.parent_id && (roles.responsible || roles.manager || (roles.initiator && Number((await whoDecides(db, work))?.id) === Number(person.id))),
            stop: open, retry: work.state === 'failed' && Boolean(agent) && !whyUnavailable(agent), reassign: work.state === 'failed' && !work.parent_id
        }
    };
}

/** An approval of this work. Its facts are only for people who may decide, or who read the work anyway. */
function approvalView(person, row, reads) {
    const decides = approvals.mayDecide(person, row) && (row.level === 'permission' || reads);
    const view = approvals.view(row);
    return {
        id: view.id, title: view.title, state: view.state, stateLabel: APPROVAL_LABELS[view.state], expiresAt: view.expiresAt, decidedAt: view.decidedAt,
        ...(decides || reads ? { facts: factLines(view.facts), comment: view.comment } : { hidden: true }),
        ...(decides && view.state === 'open' ? { canDecide: true, factsHash: view.factsHash } : { canDecide: false })
    };
}

const APPROVAL_LABELS = Object.freeze({ open: 'Чекає погодження', approved: 'Погоджено', rejected: 'Відхилено', used: 'Погоджено й виконано', expired: 'Час минув', withdrawn: 'Скасовано' });
// In the order people read them: PostgreSQL does not keep the order of the fields.
const FACT_LABELS = Object.freeze({
    name: 'Що', item: 'Що', supplierName: 'Постачальник', supplier: 'Постачальник', supplierId: 'Постачальник №', contractorId: 'Постачальник №', items: 'Кошик', basket: 'Кошик', quantity: 'Кількість', unit: 'Одиниця',
    unitPrice: 'Ціна', deliveryPrice: 'Доставка', commission: 'Комісія', tax: 'Податок', otherPayments: 'Інші платежі', amount: 'Сума', totalPrice: 'Разом', currency: 'Валюта', budget: 'Бюджет',
    neededBy: 'Потрібно до', expectedOn: 'Очікуємо', deadline: 'Строк', place: 'Куди привезти', recipient: 'Кому', text: 'Текст', reason: 'Причина', url: 'Посилання', version: 'Версія'
});
const FACT_ORDER = Object.keys(FACT_LABELS);
const placeInOrder = key => { const at = FACT_ORDER.indexOf(key); return at < 0 ? FACT_ORDER.length : at; };
/** Everything the decision depends on is shown, also a field this list does not know: nobody approves what they were not told. */
function factLines(facts) {
    const words = value => (value === null || value === undefined ? 'невідомо' : Array.isArray(value) ? value.map(words).join('; ') : typeof value === 'object' ? Object.entries(value).map(([key, item]) => `${FACT_LABELS[key] || key}: ${words(item)}`).join(', ')
        : typeof value === 'boolean' ? (value ? 'так' : 'ні') : String(value));
    return Object.entries(facts || {}).sort(([left], [right]) => placeInOrder(left) - placeInOrder(right)).map(([key, value]) => ({ label: FACT_LABELS[key] || key, value: words(value).slice(0, 1000) }));
}

/** Where the work began. The words of a message are read again now: deleted or closed for this person, they are gone here too. */
async function sourceView(db, person, work) {
    if (work.source_kind !== 'chat_message') return { kind: work.source_kind };
    const message = work.business_context === 'event_genix' ? await require('./actions/chat').loadVisibleMessage(db, person, work.source_id) : null;
    if (!message) return { kind: 'chat_message', gone: true };
    const link = new URLSearchParams({ channelId: message.channel_id, messageId: message.id, seq: message.seq, ...(message.thread_root_id ? { threadRootId: message.thread_root_id } : {}) });
    return { kind: 'chat_message', author: message.author_name, channel: message.channel_name, text: String(message.content || '').slice(0, 600), at: message.created_at, url: `/chat?${link}` };
}

const nameOf = async (db, userId) => (userId ? (await db.query("SELECT COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE id = $1", [userId])).rows[0]?.name || null : null);

/** «Потребує моєї уваги»: what waits for this very person, the most urgent first. One line per piece of work. */
async function attention(db, { user, businessContext }) {
    const { person, settings } = await requirePerson(db, user, businessContext);
    const items = new Map();
    const add = (work, item) => { if (!items.has(work.id)) items.set(work.id, { ...line(person, work), ...item }); };
    if (usesTasks(person, businessContext)) {
        const values = [businessContext, person.id, isManager(person)];
        const { rows } = await db.query(
            `SELECT ${LIST_COLUMNS}, question.id AS question_id, question.question, question.options, question.created_at AS asked_at, report.summary, report.body, report.created_at AS reported_at
               FROM ${LIST_TABLES}
               LEFT JOIN LATERAL (SELECT * FROM ai_agent_questions WHERE delegation_id = work.id AND state = 'open' AND round = work.round ORDER BY id DESC LIMIT 1) question ON work.state = 'needs_input'
               LEFT JOIN LATERAL (SELECT * FROM ai_agent_reports WHERE delegation_id = work.id AND round = work.round) report ON work.state = 'ready_for_review'
              WHERE work.business_context = $1 AND ${partSql('$2', '$3')} AND ${visibleTaskSql(person, values)}
                AND (work.state IN ('needs_input', 'failed') OR (work.state = 'ready_for_review' AND work.parent_id IS NULL))
              ORDER BY work.updated_at LIMIT ${MAX_ATTENTION}`, values);
        const used = await loadUsedActions(db, [...new Set(rows.map(row => row.root_task_id))]);
        const readers = new Map();
        for (const work of rows) {
            const reads = await readsWork(db, person, work, used);
            if (!await waitsFor(db, person, work, used, readers)) continue;
            if (work.state === 'needs_input' && reads && work.question_id) add(work, { type: 'question', risk: work.state_reason === 'risk', question: { id: work.question_id, text: work.question, options: work.options, canAnswer: true }, waitingSince: work.asked_at });
            if (work.state === 'ready_for_review' && reads) add(work, { type: 'review', risk: work.body?.risk === true, summary: work.summary, waitingSince: work.reported_at });
            if (work.state === 'failed') add(work, { type: 'failed', summary: reasonText(work.state_reason), waitingSince: work.updated_at });
        }
    }
    for (const approval of await approvals.listOpen(db, { user: person, businessContext })) {
        const place = approval.delegationId ? null : placeOf(approval);
        if (place) {
            items.set(`section:${approval.id}`, { type: 'section', id: `section:${approval.id}`, task: null, title: approval.title, facts: factLines(approval.facts),
                button: place.button, url: place.url, by: await nameOf(db, approval.requestedByUserId),
                agentName: approval.agentId ? (await loadAgent(db, approval.agentId, businessContext))?.name || null : null, waitingSince: approval.createdAt });
            continue;
        }
        const work = approval.delegationId ? await loadWork(db, approval.delegationId, businessContext) : null;
        // Only the one whose «yes» counts now: after the task has gone to somebody else the old question is nobody's.
        if (!work || (approval.level === 'responsible' && (Number(await approverOf(db, work)) !== Number(person.id) || !await readsWork(db, person, work)))) continue;
        // A holder of the right decides about the action, also when the task itself is closed for them.
        const task = await seenTask(db, person, businessContext, work.task_id);
        const item = { type: 'approval', approval: { id: approval.id, title: approval.title, facts: factLines(approval.facts), factsHash: approval.factsHash, expiresAt: approval.expiresAt, canDecide: true }, waitingSince: approval.createdAt };
        items.set(work.id, { ...line(person, work), ...(task ? {} : { task: null, url: null }), ...item });
    }
    // A schedule the CRM has stopped starts nothing until somebody looks at it, and nobody would notice work that does not come.
    for (const rule of await require('./schedules').stoppedSchedules(db, person, settings, businessContext)) {
        items.set(`schedule:${rule.id}`, { type: 'schedule', id: `schedule:${rule.id}`, scheduleId: rule.id, version: rule.version, task: null, title: rule.title, agent: rule.agent, summary: rule.reason, by: rule.mine ? null : rule.owner?.name || null, waitingSince: rule.updatedAt });
    }
    const order = { urgent: 0, high: 1, normal: 2, low: 3 };
    const kinds = { approval: 0, section: 0, question: 1, failed: 2, schedule: 2, review: 3 };
    const list = [...items.values()].sort((left, right) => (right.risk === true) - (left.risk === true) || (order[left.task?.priority] ?? 2) - (order[right.task?.priority] ?? 2)
        || String(left.task?.due || '9').localeCompare(String(right.task?.due || '9')) || kinds[left.type] - kinds[right.type] || new Date(left.waitingSince) - new Date(right.waitingSince));
    return { items: list, halted: settings.halted };
}

/**
 * Whom a piece of work waits for, whatever it waits for (an answer, a sensitive step, the acceptance of a report): the person who answers
 * for the task; when they left or may not read its data, the person who gave the work. Null means the managers. So nothing waits for
 * nobody, and nobody is asked instead of another. `readers` keeps the people already asked about.
 */
async function whoDecides(db, work, used = null, readers = new Map()) {
    const reader = async id => {
        if (!id) return null;
        if (!readers.has(id)) readers.set(id, await loadPerson(db, id, work.business_context));
        const person = readers.get(id);
        return person && usesTasks(person, work.business_context) && can(person, 'agents.use') && await readsWork(db, person, work, used) ? person : null;
    };
    return await reader(work.responsible_user_id) || await reader(work.initiator_user_id);
}

/** Whose «yes» a sensitive step needs now. When nobody can read the work, it stays with the person who answers for the task. */
const approverOf = async (db, work, readers) => (await whoDecides(db, work, null, readers))?.id ?? work.responsible_user_id;

const waitsFor = async (db, person, work, used, readers) => {
    const decides = await whoDecides(db, work, used, readers);
    return decides ? Number(decides.id) === Number(person.id) : isManager(person);
};

/** The whole start of the page in one answer. */
async function overview(db, { user, businessContext }) {
    const [agents, waiting, work] = [await listAgents(db, { user, businessContext }), await attention(db, { user, businessContext }), await listWork(db, { user, businessContext })];
    const signals = can(await loadPerson(db, user.id, businessContext), MANAGE_RIGHT) ? await urgentToday(db, businessContext) : 0;
    const schedules = await require('./schedules').listSchedules(db, { user, businessContext });
    const ready = await readyAgents(db, { user, businessContext });
    return { agents, ready, ai: Object.values(EXECUTORS).some(executor => executor.ai && executor.connected), attention: waiting.items, halted: waiting.halted, work: work.items, next: work.next, signals, schedules };
}

module.exports = { APPROVAL_LABELS, approverOf, attention, factLines, line, listWork, loadSteps, loadUsedActions, loadWork, openWork, overview, readsWork, whoDecides, workUrl };
