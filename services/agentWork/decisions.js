'use strict';

/**
 * What people decide about the work of an agent: answer, approve, accept, return, stop, start again.
 * Only a person closes a task. Every press carries what the person saw, so an answer to an old screen changes nothing.
 */
const approvals = require('./approvals');
const params = require('./actions/params');
const { isManager, loadAgent, requirePerson, whyUnavailable } = require('./agents');
const { audit, recordEvent } = require('./audit');
const { TEXT } = require('./constants');
const { refuse } = require('./errors');
const { finishWork, inTransaction, lockTree, lockWork, openDescendants, queueRun } = require('./store');
const { seenTask } = require('./taskAccess');

const notFound = () => refuse('work_not_found', 404, 'Роботу не знайдено.');
const same = (left, right) => Boolean(left) && Number(left) === Number(right);

/** What this person is for this work. The owner of the task answers for the result; others only started it or own the agent. */
function rolesOf(person, work) {
    return {
        responsible: same(work.responsible_user_id, person.id), initiator: same(work.initiator_user_id, person.id),
        agentOwner: same(work.owner_user_id, person.id), manager: isManager(person)
    };
}

/** The locked work for a decision of this person. Somebody with no part in it hears «не знайдено». */
async function workFor(client, person, id, businessContext) {
    await lockTree(client, id);
    const work = await lockWork(client, id, businessContext);
    if (!work) throw notFound();
    const roles = rolesOf(person, work);
    if (!Object.values(roles).some(Boolean) || !await seenTask(client, person, businessContext, work.task_id)) throw notFound();
    return { work, roles };
}

const kick = () => require('./dispatcher').kick();

/** Nobody accepts a report or lets a step through that they may not read: the words stay closed, so the press is closed too. */
async function requireReader(client, person, work) {
    if (!await require('./views').readsWork(client, person, work)) throw refuse('report_closed', 403, 'Дані цього звіту вам закриті, тож вирішує той, хто має до них доступ.');
}

/** The answer continues the same task. A question of an earlier round, or one already answered, takes no second answer. */
async function answerQuestion(db, { user, businessContext, questionId, answer }) {
    const { person } = await requirePerson(db, user, businessContext);
    const text = params.text(answer, TEXT.answer, { required: true, name: 'відповідь' });
    const id = params.id(questionId, { required: true, name: 'запитання' });
    const workId = await inTransaction(db, async client => {
        const { rows: [head] } = await client.query('SELECT delegation_id FROM ai_agent_questions WHERE id = $1', [id]);
        const { work, roles } = await workFor(client, person, head?.delegation_id, businessContext);
        if (!roles.responsible && !roles.initiator) throw notFound();
        const { rows: [question] } = await client.query('SELECT * FROM ai_agent_questions WHERE id = $1 FOR UPDATE', [id]);
        if (question.state === 'answered' && same(question.answered_by_user_id, person.id) && question.answer === text) return work.id;
        if (question.state !== 'open' || question.round !== work.round || work.state !== 'needs_input') throw refuse('question_closed', 409, 'На це запитання вже не треба відповідати. Оновіть сторінку.');
        await client.query("UPDATE ai_agent_questions SET state = 'answered', answer = $2, answered_by_user_id = $3, answered_at = NOW() WHERE id = $1", [id, text, person.id]);
        await recordEvent(client, work, 'work.answered', person.id);
        await audit(client, { businessContext, kind: 'decision', decision: 'info', code: 'answered', agentId: work.agent_id, actorUserId: person.id, delegationId: work.id, taskId: work.task_id });
        const { rowCount: left } = await client.query("SELECT 1 FROM ai_agent_questions WHERE delegation_id = $1 AND state = 'open'", [work.id]);
        if (!left) await queueRun(client, work, 'answered');
        return work.id;
    });
    kick();
    return workId;
}

/** «Погодити» or «Відхилити» one exact action. After either the agent goes on: with the action, or with the refusal in its report. */
async function decideApproval(db, { user, businessContext, approvalId, factsHash, decision, comment }) {
    const { person } = await requirePerson(db, user, businessContext);
    const result = await inTransaction(db, async client => {
        const { rows: [head] } = await client.query('SELECT delegation_id FROM action_approvals WHERE id = $1 AND business_context = $2', [Number(approvalId) || 0, businessContext]);
        if (!head?.delegation_id) throw refuse('approval_not_found', 404, 'Запит на погодження не знайдено.');
        // The work first, the approval second: the agent takes the locks in the same order.
        await lockTree(client, head.delegation_id);
        const work = await lockWork(client, head.delegation_id, businessContext);
        const { rows: [asked] } = await client.query('SELECT level FROM action_approvals WHERE id = $1', [Number(approvalId)]);
        if (asked.level === 'responsible') {
            // The task has gone to somebody else meanwhile: the answer is theirs now.
            if (!same(await require('./views').approverOf(client, work), person.id)) throw refuse('approval_not_found', 404, 'Запит на погодження не знайдено.');
            await requireReader(client, person, work);
        }
        const approval = await approvals.decideWithin(client, { user: person, businessContext, approvalId, factsHash, decision, comment });
        if (approval.repeated) return { approval, work };
        await recordEvent(client, work, 'approval.decided', person.id);
        await audit(client, { businessContext, kind: 'approval', decision: decision === 'approve' ? 'allow' : 'deny', code: approval.state, agentId: work.agent_id, actorUserId: person.id,
            delegationId: work.id, taskId: work.task_id, approvalId: approval.id, actionKey: approval.actionKey, resourceType: approval.subject.type, resourceId: approval.subject.id, payloadHash: approval.factsHash });
        if (work.state === 'needs_approval') await queueRun(client, work, 'approved');
        return { approval, work };
    });
    kick();
    return result.approval;
}

/** Ends a part another agent did, together with the main work. `person` is who ended it, or null when the CRM does not know. */
async function closeChild(client, person, child, businessContext) {
    const { cancelTask, completeTask } = require('../taskExecution');
    const accepted = child.state === 'ready_for_review';
    await finishWork(client, child, accepted ? 'accepted' : 'stopped', { reason: accepted ? null : 'parent_closed', personId: person?.id || null });
    if (accepted) await client.query("UPDATE ai_agent_reports SET decision = 'accepted', decided_by_user_id = $2, decided_at = NOW() WHERE delegation_id = $1 AND round = $3 AND decision IS NULL", [child.id, person?.id || null, child.round]);
    if (!person || ['done', 'archived', 'cancelled'].includes(child.task_status)) return;
    const options = { pool: client, businessScope: businessContext, sourceSurface: 'agent_work' };
    await client.query('SAVEPOINT child_task');
    try {
        // The part an agent did for this task ends with it. A task the agent gave to a person is not touched.
        await (accepted ? completeTask : cancelTask)(child.task_id, person, options);
    } catch (error) {
        if (!(error?.statusCode >= 400 && error.statusCode < 500)) throw error;
        await client.query('ROLLBACK TO SAVEPOINT child_task');
    }
    await client.query('RELEASE SAVEPOINT child_task');
}

/**
 * «Прийняти й закрити» or «Повернути» with a comment. Accepting completes the ordinary task by the ordinary rules, in the name
 * of this person; the parts other agents did for it are accepted together. `version` is the version on the screen.
 */
async function decideWork(db, { user, businessContext, id, decision, comment, version }) {
    if (!['accept', 'return'].includes(decision)) throw refuse('bad_decision', 400, 'Оберіть «Прийняти» або «Повернути».');
    const { person } = await requirePerson(db, user, businessContext);
    const note = params.text(comment, TEXT.comment, { required: decision === 'return', name: 'що доробити' });
    const afterCommit = [];
    const workId = await inTransaction(db, async client => {
        const { work, roles } = await workFor(client, person, id, businessContext);
        // The person who gave the work accepts it only instead of a responsible one who may not read the report.
        if (!roles.responsible && !roles.manager && !(roles.initiator && same((await require('./views').whoDecides(client, work))?.id, person.id))) {
            throw refuse('forbidden', 403, 'Приймає роботу відповідальний за задачу або керівник.');
        }
        if (work.state === 'accepted' && decision === 'accept' && same(work.closed_by_user_id, person.id)) return work.id;
        if (work.state !== 'ready_for_review') throw refuse('not_ready', 409, 'Зараз немає звіту, який можна прийняти. Оновіть сторінку.');
        if (Number(version) !== work.version) throw refuse('changed', 409, 'Звіт змінився. Перегляньте його ще раз.');
        await requireReader(client, person, work);
        await client.query('UPDATE ai_agent_reports SET decision = $3, comment = $4, decided_by_user_id = $5, decided_at = NOW() WHERE delegation_id = $1 AND round = $2',
            [work.id, work.round, decision === 'accept' ? 'accepted' : 'returned', note, person.id]);
        await audit(client, { businessContext, kind: 'decision', decision: 'info', code: decision === 'accept' ? 'accepted' : 'returned', agentId: work.agent_id, actorUserId: person.id, delegationId: work.id, taskId: work.task_id });
        if (decision === 'return') {
            await client.query('UPDATE ai_agent_delegations SET round = round + 1, submitted_at = NULL WHERE id = $1', [work.id]);
            work.round += 1;
            await recordEvent(client, work, 'review.returned', person.id);
            await queueRun(client, work, 'returned');
            return work.id;
        }
        for (const child of await openDescendants(client, work)) await closeChild(client, person, child, businessContext);
        await finishWork(client, work, 'accepted', { personId: person.id });
        const { task } = await require('../taskExecution').completeTask(work.task_id, person, {
            pool: client, businessScope: businessContext, sourceSurface: 'agent_work', route: 'agent_work_accept',
            historyMeta: { agent: { agentId: work.agent_id, agentName: work.agent_name, delegationId: work.id } }
        });
        afterCommit.push(() => require('../taskNotifications').refreshTaskAuthorAlerts(task, person));
        return work.id;
    });
    for (const notify of afterCommit) await Promise.resolve().then(notify).catch(() => {});
    kick();
    return workId;
}

/** «Спинити»: this work and everything agents passed on from it. The task itself stays open for a person. */
async function stopWork(db, { user, businessContext, id }) {
    const { person } = await requirePerson(db, user, businessContext);
    const workId = await inTransaction(db, async client => {
        const { work } = await workFor(client, person, id, businessContext);
        if (['accepted', 'stopped'].includes(work.state)) return work.id;
        for (const child of await openDescendants(client, work)) {
            // A report already on the desk of the part is thrown away together with the work it was made for.
            await closeChild(client, person, { ...child, state: child.state === 'ready_for_review' ? 'stopped' : child.state }, businessContext);
        }
        await finishWork(client, work, 'stopped', { reason: 'person_stopped', personId: person.id });
        await audit(client, { businessContext, kind: 'decision', decision: 'info', code: 'stopped', agentId: work.agent_id, actorUserId: person.id, delegationId: work.id, taskId: work.task_id });
        await wakeParent(client, work);
        return work.id;
    });
    kick();
    return workId;
}

/** «Запустити ще раз» after a failure, with the rights the agent has today. */
async function retryWork(db, { user, businessContext, id }) {
    const { person, settings } = await requirePerson(db, user, businessContext);
    if (settings.halted) throw refuse('agents_halted', 409, 'Агентів зараз спинено.');
    const workId = await inTransaction(db, async client => {
        await lockTree(client, id);
        const { rows: [head] } = await client.query('SELECT agent_id FROM ai_agent_delegations WHERE id = $1', [params.id(id, { required: true, name: 'робота' })]);
        const agent = await loadAgent(client, head?.agent_id, businessContext, { lock: 'FOR SHARE OF agent' });
        const { work } = await workFor(client, person, id, businessContext);
        if (['queued', 'running'].includes(work.state)) return work.id;
        if (work.state !== 'failed') throw refuse('not_failed', 409, 'Цю роботу не треба запускати ще раз.');
        if (!agent || whyUnavailable(agent)) throw refuse('agent_unavailable', 409, 'Цей агент більше не працює. Передайте задачу іншому.');
        await client.query('UPDATE ai_agent_delegations SET grant_version = $2 WHERE id = $1', [work.id, agent.grant_version]);
        await recordEvent(client, work, 'work.retried', person.id);
        await audit(client, { businessContext, kind: 'decision', decision: 'info', code: 'retried', agentId: work.agent_id, actorUserId: person.id, delegationId: work.id, taskId: work.task_id });
        await queueRun(client, work, 'retried');
        return work.id;
    });
    kick();
    return workId;
}

/** The part of another agent is over, so the agent that waited for it looks at the result. */
async function wakeParent(client, work) {
    if (!work.parent_id) return false;
    const parent = await lockWork(client, work.parent_id, work.business_context);
    if (parent?.state !== 'waiting_agents') return false;
    const { rowCount: busy } = await client.query(
        "SELECT 1 FROM ai_agent_delegations WHERE parent_id = $1 AND state IN ('queued', 'running', 'needs_input', 'needs_approval', 'waiting_agents', 'paused')", [parent.id]);
    if (busy) return false;
    await queueRun(client, parent, 'children_done');
    return true;
}

module.exports = { answerQuestion, closeChild, decideApproval, decideWork, retryWork, rolesOf, stopWork, wakeParent };
