'use strict';

/**
 * Starts agents and takes their results. A run is claimed in the database with a secret and a lease, so two server processes
 * never do the same work, and a result that comes after a stop, a pause or another run is thrown away.
 * After a restart nothing is lost: an unfinished run is started again from the beginning of its step, and changes already made
 * are not made twice (receipts of the gateway).
 */
const { createLogger } = require('../../utils/logger');
const approvals = require('./approvals');
const { audit, recordEvent } = require('./audit');
const { AGENT_FAILURES, LIMITS, TEXT } = require('./constants');
const { executorFor } = require('./executors');
const { loadRun, localDay, perform, standing } = require('./gateway');
const { hashOf, plain } = require('./facts');
const { afterChange } = require('./notices');
const { loadPerson } = require('./people');
const { loadStepActions, readsData } = require('./readers');
const { TASK_ACTION_TYPES } = require('../taskActionConstants');
const { finishWork, inTransaction, lockTree, lockWork, openDescendants, queueRun, setState } = require('./store');

const log = createLogger('AgentWork');
const NOTHING_ASKED = "work.state = 'needs_approval' AND NOT EXISTS (SELECT 1 FROM action_approvals asked WHERE asked.delegation_id = work.id AND asked.state = 'open')";
const KYIV_DAY = "date_trunc('day', NOW() AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'Europe/Kyiv'";
const KYIV_MONTH = "date_trunc('month', NOW() AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'Europe/Kyiv'";

const database = () => require('../../db').pool;

/**
 * The next run that may start now: the agent is active and not over its limits, and the section is on. Claims go one by one
 * through an advisory lock, so «не більше двох робіт одночасно» holds with any number of processes.
 */
async function claim(db) {
    return inTransaction(db, async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('agent-work:claim', 0))");
        const { rows: [next] } = await client.query(
            `SELECT run.id, run.delegation_id, run.agent_id, work.business_context FROM ai_agent_runs run
               JOIN ai_agent_delegations work ON work.id = run.delegation_id AND work.state = 'queued'
               JOIN ai_agents agent ON agent.id = run.agent_id AND agent.status = 'active'
               JOIN ai_agent_settings setting ON setting.business_context = work.business_context AND setting.mode <> 'off' AND NOT setting.halted
               JOIN tasks task ON task.id = work.task_id
              WHERE run.state = 'queued' AND run.run_after <= NOW()
                AND (SELECT COUNT(*) FROM ai_agent_runs live WHERE live.agent_id = agent.id AND live.state = 'running') < agent.max_parallel
                AND (SELECT COUNT(*) FROM ai_agent_runs today WHERE today.agent_id = agent.id AND today.started_at >= ${KYIV_DAY}) < agent.daily_run_limit
              ORDER BY CASE task.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'low' THEN 3 ELSE 2 END, run.run_after, run.id LIMIT 1`);
        if (!next) return null;
        await lockTree(client, next.delegation_id);
        // The agent before the rows of the work, as everywhere: «Пауза» takes them in the same order.
        await client.query('SELECT id FROM ai_agents WHERE id = $1 FOR SHARE', [next.agent_id]);
        const { rows: [run] } = await client.query(
            `UPDATE ai_agent_runs SET state = 'running', claim_token = gen_random_uuid(), started_at = NOW(), lease_until = NOW() + make_interval(secs => $2)
              WHERE id = $1 AND state = 'queued' RETURNING id, claim_token, delegation_id, attempt`, [next.id, LIMITS.leaseSeconds]);
        // Somebody stopped it a moment ago; the queue may hold more.
        if (!run) return { blocked: true };
        const handle = Object.freeze({ runId: run.id, claimToken: run.claim_token });
        const work = await lockWork(client, run.delegation_id, next.business_context);
        await setState(client, work, 'running');
        await client.query('UPDATE ai_agent_delegations SET started_at = COALESCE(started_at, NOW()) WHERE id = $1', [work.id]);
        // Everything that could have changed while the work waited in the queue is asked before the agent starts.
        const row = await loadRun(client, handle);
        const stop = await blockedBefore(client, row, handle);
        if (stop) {
            await settleRefused(client, row, stop);
            return { blocked: true };
        }
        await recordEvent(client, work, 'work.claimed');
        return { handle, work, attempt: run.attempt, row };
    });
}

async function blockedBefore(client, row, handle) {
    const { refusal } = await standing(client, row, handle);
    if (refusal) return refusal;
    const executor = executorFor(row);
    if (!executor) return 'not_connected';
    const { rows: [tree] } = await client.query(
        'SELECT COUNT(*)::int AS runs FROM ai_agent_runs run JOIN ai_agent_delegations work ON work.id = run.delegation_id WHERE work.root_task_id = $1 AND run.started_at IS NOT NULL', [row.root_task_id]);
    if (tree.runs > LIMITS.runsPerTree) return 'tree_limit';
    if (!executor.paid) return null;
    const { rows: [money] } = await client.query(
        `SELECT agent.monthly_budget_minor AS budget, (SELECT COALESCE(SUM(cost_minor), 0) FROM ai_agent_runs WHERE agent_id = agent.id AND started_at >= ${KYIV_MONTH}) AS spent
           FROM ai_agents agent WHERE agent.id = $1`, [row.agent_id]);
    return Number(money.spent) >= Number(money.budget) ? 'budget' : null;
}

const endRun = (client, runId, state, code = null, outcome = null, cost = 0) => client.query(
    'UPDATE ai_agent_runs SET state = $2, error_code = $3, outcome = $4, cost_minor = $5, finished_at = NOW() WHERE id = $1', [runId, state, code && String(code).slice(0, 48), outcome, cost]);

async function failWork(client, work, reason) {
    await setState(client, work, 'failed', reason);
    await recordEvent(client, work, 'work.failed');
    await audit(client, { businessContext: work.business_context, kind: 'run', decision: 'deny', code: reason, agentId: work.agent_id, ownerUserId: work.owner_user_id,
        initiatorUserId: work.initiator_user_id, delegationId: work.id, taskId: work.task_id });
    await require('./decisions').wakeParent(client, work);
}

/** What the agent gets to work with: its task and the answers of people. Texts of other people come only through an action and are marked `untrusted`. */
async function buildWork(db, { work, row }) {
    const [questions, children, decided, returns] = await Promise.all([
        db.query("SELECT question_key, question, options, answer, answered_at, round FROM ai_agent_questions WHERE delegation_id = $1 AND state = 'answered' ORDER BY id", [work.id]),
        db.query(
            `SELECT child.id, child.step_key, child.state, child.task_id, child.state_reason, agent.name AS agent_name, report.summary, report.body
               FROM ai_agent_delegations child JOIN ai_agents agent ON agent.id = child.agent_id
               LEFT JOIN LATERAL (SELECT summary, body FROM ai_agent_reports WHERE delegation_id = child.id ORDER BY round DESC LIMIT 1) report ON TRUE
              WHERE child.root_task_id = $1 AND child.id <> $2 AND child.parent_id IS NOT NULL ORDER BY child.id`, [work.root_task_id, work.id]),
        db.query("SELECT action_key, state, comment FROM action_approvals WHERE delegation_id = $1 AND state IN ('rejected', 'expired') ORDER BY id", [work.id]),
        db.query("SELECT round, comment FROM ai_agent_reports WHERE delegation_id = $1 AND decision = 'returned' ORDER BY round", [work.id])
    ]);
    // An agent knows no more than its owner and the person who gave the work: a part made from data closed to one of them stays closed.
    const [used, ...readers] = [children.rows.length ? await loadStepActions(db, work.root_task_id) : new Map(),
        ...await Promise.all([work.owner_user_id, work.initiator_user_id].map(id => loadPerson(db, id, work.business_context)))];
    const isOpen = child => readers.every(person => person && readsData(person, used.get(child.id) || []));
    return Object.freeze(plain({
        taskId: work.task_id, goal: work.goal, criterion: work.criterion, round: work.round, input: work.input, source: work.source_kind, title: work.task_title,
        agent: { name: work.agent_name, roleKey: work.role_key }, responsibleUserId: work.responsible_user_id, priority: work.task_priority, due: work.task_date ? String(work.task_date).slice(0, 10) : null,
        flexibility: work.flexibility, latestDue: row.latest_due ? localDay(row.latest_due) : null, today: require('../taskScheduling').todayKyivDate(),
        answers: questions.rows.map(item => ({ key: item.question_key, question: item.question, answer: item.answer, round: item.round })),
        steps: children.rows.map(child => ({ step: child.step_key, state: child.state, reason: child.state_reason, taskId: child.task_id, agentName: child.agent_name,
            ...(isOpen(child) ? { closed: false, summary: child.summary, body: child.body } : { closed: true, summary: null, body: null }) })),
        approvals: decided.rows.map(item => ({ action: item.action_key, state: item.state, comment: item.comment })),
        returns: returns.rows
    }));
}

const lineList = value => (Array.isArray(value) ? value : []).slice(0, TEXT.lines).map(item => String(item ?? '').trim().slice(0, TEXT.line)).filter(Boolean);
const clip = (value, max) => String(value ?? '').trim().slice(0, max);

/** The answer of an agent is data: only known fields of known length are kept, whatever else it sent. */
function readOutcome(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cost = Number.isSafeInteger(raw.costMinor) && raw.costMinor > 0 ? raw.costMinor : 0;
    if (raw.type === 'submit' && clip(raw.summary, 1)) {
        const facts = (Array.isArray(raw.facts) ? raw.facts : []).slice(0, TEXT.lines).map(fact => ({
            label: clip(fact?.label, 80), value: clip(fact?.value, TEXT.line), source: clip(fact?.source, 160) || null })).filter(fact => fact.label && fact.value);
        const data = raw.data && typeof raw.data === 'object' && JSON.stringify(raw.data).length <= 8000 ? plain(raw.data) : {};
        return { type: 'submit', cost, summary: clip(raw.summary, TEXT.summary), body: { facts, actions: lineList(raw.actions), notDone: lineList(raw.notDone), unknown: lineList(raw.unknown), risk: raw.risk === true, data } };
    }
    if (raw.type === 'question' && clip(raw.question, 1)) {
        const options = (Array.isArray(raw.options) ? raw.options : []).slice(0, 8).map(option => clip(option, 120)).filter(Boolean);
        return { type: 'question', cost, key: clip(raw.key, 80) || hashOf(raw.question).slice(0, 40), question: clip(raw.question, TEXT.question), options, risk: raw.risk === true };
    }
    if (raw.type === 'wait_agents') return { type: 'wait_agents', cost };
    if (raw.type === 'wait_approval') return { type: 'wait_approval', cost };
    // The reason goes into the journal, so an agent chooses one of ours and never writes its own.
    if (raw.type === 'fail') return { type: 'fail', cost, code: AGENT_FAILURES.includes(raw.code) ? raw.code : 'gave_up' };
    return null;
}

const OUTCOMES = {
    async submit(client, work, outcome) {
        // What agents were asked for this round and never came back does not go on behind the report.
        for (const child of await openDescendants(client, work)) {
            if (child.state !== 'ready_for_review') await finishWork(client, child, 'stopped', { reason: 'parent_closed' });
        }
        await client.query('INSERT INTO ai_agent_reports (delegation_id, round, summary, body) VALUES ($1, $2, $3, $4)', [work.id, work.round, outcome.summary, JSON.stringify(outcome.body)]);
        await client.query("UPDATE action_approvals SET state = 'withdrawn' WHERE delegation_id = $1 AND state IN ('open', 'approved')", [work.id]);
        await setState(client, work, 'ready_for_review');
        await client.query('UPDATE ai_agent_delegations SET submitted_at = NOW() WHERE id = $1', [work.id]);
        await recordEvent(client, work, 'report.submitted');
        await require('./decisions').wakeParent(client, work);
    },
    async question(client, work, outcome) {
        const { rows } = await client.query('SELECT question_key FROM ai_agent_questions WHERE delegation_id = $1 AND round = $2', [work.id, work.round]);
        // An agent that asks the same again, or asks without an end, needs a person and not one more answer.
        if (rows.some(row => row.question_key === outcome.key) || rows.length >= LIMITS.questionsPerRound) return failWork(client, work, 'bad_outcome');
        await client.query(
            'INSERT INTO ai_agent_questions (delegation_id, round, question_key, question, options, asked_user_id) VALUES ($1, $2, $3, $4, $5, $6)',
            [work.id, work.round, outcome.key, outcome.question, JSON.stringify(outcome.options), work.responsible_user_id]);
        await setState(client, work, 'needs_input', outcome.risk ? 'risk' : null);
        return recordEvent(client, work, 'work.needs_input');
    },
    async wait_agents(client, work) {
        const { rows: [steps] } = await client.query(
            `WITH RECURSIVE above AS (SELECT id, parent_id FROM ai_agent_delegations WHERE id = $1
                UNION SELECT up.id, up.parent_id FROM ai_agent_delegations up JOIN above ON above.parent_id = up.id)
             SELECT COUNT(*) FILTER (WHERE parent_id = $1)::int AS own, COUNT(*) FILTER (WHERE parent_id = $1 AND busy)::int AS own_busy, COUNT(*) FILTER (WHERE busy)::int AS busy
               FROM (SELECT parent_id, state IN ('queued', 'running', 'needs_input', 'needs_approval', 'waiting_agents', 'paused') AS busy
                       FROM ai_agent_delegations WHERE root_task_id = $2 AND id NOT IN (SELECT id FROM above)) steps`, [work.id, work.root_task_id]);
        if (!steps.own && !steps.busy) return failWork(client, work, 'bad_outcome');
        await recordEvent(client, work, 'work.waiting_agents');
        if (steps.own_busy) return setState(client, work, 'waiting_agents');
        // A step somebody else in this work already asked for: nobody will wake us, so the agent looks again a little later.
        // Every look is a run, and the limit of runs of one work ends a wait that has no end.
        return queueRun(client, work, steps.own ? 'children_done' : 'other_step', { delaySeconds: steps.own ? 0 : LIMITS.lookAgainSeconds });
    },
    async wait_approval(client, work) {
        const { rows: [asked] } = await client.query("SELECT COUNT(*) FILTER (WHERE state = 'open')::int AS open, COUNT(*)::int AS all FROM action_approvals WHERE delegation_id = $1", [work.id]);
        if (!asked.all) return failWork(client, work, 'bad_outcome');
        // The person may have decided before the agent finished its step.
        return asked.open ? setState(client, work, 'needs_approval') : queueRun(client, work, 'approved');
    },
    fail: (client, work, outcome) => failWork(client, work, outcome.code)
};

/** Writes the result under the same locks and the same questions as an action: a stopped or revoked agent leaves no result. */
async function finish(db, handle, raw) {
    return inTransaction(db, async client => {
        const row = await loadRun(client, handle);
        const { refusal } = await standing(client, row, handle);
        if (refusal) {
            if (row) {
                await audit(client, { businessContext: row.business_context, kind: 'run', decision: 'deny', code: 'late_result', agentId: row.agent_id, delegationId: row.delegation_id, runId: row.run_id, taskId: row.task_id });
                if (row.run_state === 'running' && row.claim_token === handle.claimToken) await settleRefused(client, row, refusal);
            }
            return refusal;
        }
        const outcome = readOutcome(raw);
        const work = await lockWork(client, row.delegation_id, row.business_context);
        await endRun(client, row.run_id, outcome ? 'finished' : 'failed', outcome ? null : 'bad_outcome', outcome?.type || null, outcome?.cost || 0);
        if (!outcome) await failWork(client, work, 'bad_outcome');
        else await OUTCOMES[outcome.type](client, work, outcome);
        return null;
    });
}

/** The run is ours but may not go on: its lease ran out, the task was closed, somebody lost a right. */
async function settleRefused(client, row, refusal) {
    const work = await lockWork(client, row.delegation_id, row.business_context);
    await endRun(client, row.run_id, 'stopped', refusal);
    if (work.state !== 'running') return;
    if (refusal === 'task_closed') await finishWork(client, work, 'stopped', { reason: refusal });
    else if (refusal === 'stale_run' || refusal === 'agents_halted' || refusal === 'agents_off') await queueRun(client, work, 'resumed');
    else await failWork(client, work, refusal);
}

/** The executor broke or ran out of time: twice again after a while, then a person decides. */
async function retryLater(db, handle, attempt, code) {
    await inTransaction(db, async client => {
        const row = await loadRun(client, handle);
        if (!row || row.run_state !== 'running' || row.claim_token !== handle.claimToken) return;
        const work = await lockWork(client, row.delegation_id, row.business_context);
        await endRun(client, row.run_id, 'failed', code);
        if (work.state !== 'running') return;
        if (attempt < LIMITS.attempts) await queueRun(client, work, 'retry', { attempt: attempt + 1, delaySeconds: LIMITS.retrySeconds[attempt - 1] });
        else await failWork(client, work, code);
    });
}

/** The tools of one run. The agent sees only this function, not the handle: it can ask, but cannot say who asks. */
function toolsFor(db, handle, options) {
    let left = LIMITS.actionsPerRun;
    return Object.freeze({
        async call(action, params = {}, { key = null } = {}) {
            if (left <= 0) return { ok: false, code: 'action_limit', message: 'Забагато дій за один запуск.' };
            left -= 1;
            return perform(db, handle, { action, params, key }, options);
        }
    });
}

async function runOne(db, claimed, options = {}) {
    const { handle, attempt, row } = claimed;
    const executor = (options.executorFor || executorFor)(row);
    const abort = new AbortController();
    let timer;
    try {
        const work = await buildWork(db, claimed);
        const late = new Promise((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(Object.assign(new Error('timeout'), { code: 'timeout' })); }, (options.runSeconds || LIMITS.runSeconds) * 1000); });
        const outcome = await Promise.race([executor.run({ work, tools: toolsFor(db, handle, options), signal: abort.signal }), late]);
        await finish(db, handle, outcome);
    } catch (error) {
        const code = error?.code === 'timeout' ? 'timeout' : 'executor_error';
        // The message may hold a part of the task, so the log gets the numbers and the kind of the fault only.
        log.warn(`Agent run ${handle.runId} failed on attempt ${attempt}: ${code} ${error?.name || ''} ${error?.code || ''}`);
        await retryLater(db, handle, attempt, code);
    } finally {
        clearTimeout(timer);
    }
}

/** Takes runs until there are none left. Answers how many it has done. */
async function drain(db = database(), options = {}) {
    let taken = 0;
    for (;;) {
        const claimed = await claim(db);
        if (!claimed) return taken;
        taken += 1;
        // Open pages see that the agent has really started, and later what it answered.
        await afterChange(db);
        if (claimed.blocked) continue;
        await runOne(db, claimed, options);
        await afterChange(db);
    }
}

let working = 0;
let again = false;
let stopped = false;

/** Something has been put in the queue. Safe to call at any time: the work itself starts after the current request. */
function kick() {
    if (stopped) return;
    if (working >= LIMITS.parallelRuns) { again = true; return; }
    working += 1;
    setImmediate(async () => {
        try {
            // Also with an empty queue: a person may have just accepted or stopped something.
            if (!await drain()) await afterChange(database());
        } catch (error) {
            log.error(`Agent work queue: ${error.message}`);
        } finally {
            working -= 1;
            if (again) { again = false; kick(); }
        }
    });
}

/** Runs whose process is gone. The receipts keep what they had already changed. */
async function returnLostRuns(db) {
    const { rows } = await db.query("SELECT id, claim_token, attempt FROM ai_agent_runs WHERE state = 'running' AND lease_until < NOW() ORDER BY id LIMIT 50");
    for (const run of rows) await retryLater(db, { runId: run.id, claimToken: run.claim_token }, run.attempt, 'timeout');
    return rows.length;
}

/** The person who closed the task on its own page, or null when it was the CRM itself. */
async function whoClosed(client, work) {
    const { rows: [last] } = await client.query(
        `SELECT actor_user_id FROM task_action_history WHERE task_id = $1 AND actor_user_id IS NOT NULL AND action_type = ANY($2::text[]) ORDER BY id DESC LIMIT 1`,
        [work.task_id, [TASK_ACTION_TYPES.COMPLETED, TASK_ACTION_TYPES.CANCELLED, TASK_ACTION_TYPES.STATUS_CHANGED]]);
    return last ? loadPerson(client, last.actor_user_id, work.business_context) : null;
}

/** The task was closed or taken from its owner somewhere else in the CRM: the work follows it. */
async function followTasks(db) {
    const { rows } = await db.query(
        `SELECT work.id, work.business_context, COALESCE(task.status, 'todo') AS status, task.owner_user_id FROM ai_agent_delegations work JOIN tasks task ON task.id = work.task_id
          WHERE work.state NOT IN ('accepted', 'stopped') AND COALESCE(task.status, 'todo') IN ('done', 'archived', 'cancelled') ORDER BY work.id LIMIT 100`);
    for (const row of rows) {
        await inTransaction(db, async client => {
            await lockTree(client, row.id);
            const work = await lockWork(client, row.id, row.business_context);
            if (!work || ['accepted', 'stopped'].includes(work.state) || !['done', 'archived', 'cancelled'].includes(work.task_status)) return;
            // «Готово» pressed on the task itself, with a report on the desk, is the same decision as «Прийняти».
            const accepted = work.state === 'ready_for_review' && work.task_status === 'done';
            const person = await whoClosed(client, work);
            const { closeChild, wakeParent } = require('./decisions');
            for (const child of await openDescendants(client, work)) await closeChild(client, person, accepted || child.state !== 'ready_for_review' ? child : { ...child, state: 'stopped' }, row.business_context);
            if (accepted) await client.query("UPDATE ai_agent_reports SET decision = 'accepted', decided_by_user_id = $3, decided_at = NOW() WHERE delegation_id = $1 AND round = $2 AND decision IS NULL", [work.id, work.round, person?.id || null]);
            await finishWork(client, work, accepted ? 'accepted' : 'stopped', { reason: accepted ? null : 'task_closed', personId: person?.id || null });
            await wakeParent(client, work);
        });
    }
    return rows.length + await followApprovals(db);
}

/**
 * A sensitive step waits for the person who answers for the task. When that is somebody else now, the old question and an unused «yes» are
 * taken back. Work whose question is gone (also when a section has withdrawn it after a change) starts again and asks the right person.
 */
async function followApprovals(db) {
    const { loadWork, approverOf } = require('./views');
    const { rows: asked } = await db.query(
        `SELECT id, business_context, delegation_id, approver_user_id FROM action_approvals WHERE state IN ('open', 'approved') AND level = 'responsible' AND delegation_id IS NOT NULL ORDER BY id LIMIT 200`);
    let moved = 0;
    for (const approval of asked) {
        const work = await loadWork(db, approval.delegation_id, approval.business_context);
        if (work && Number(await approverOf(db, work)) === Number(approval.approver_user_id)) continue;
        moved += (await db.query("UPDATE action_approvals SET state = 'withdrawn' WHERE id = $1 AND state IN ('open', 'approved')", [approval.id])).rowCount;
    }
    const { rows } = await db.query(`SELECT work.id, work.business_context FROM ai_agent_delegations work WHERE ${NOTHING_ASKED} ORDER BY work.id LIMIT 50`);
    for (const row of rows) {
        await inTransaction(db, async client => {
            await lockTree(client, row.id);
            const work = await lockWork(client, row.id, row.business_context);
            const { rowCount } = await client.query(`SELECT 1 FROM ai_agent_delegations work WHERE work.id = $1 AND ${NOTHING_ASKED}`, [row.id]);
            if (rowCount) await queueRun(client, work, 'approved');
        });
    }
    return moved + rows.length;
}

/** Nobody decided in time: the agent goes on without the action and says so. */
async function expireApprovals(db) {
    const late = await approvals.expireOld(db);
    for (const approval of late) {
        if (!approval.delegationId) continue;
        await inTransaction(db, async client => {
            await lockTree(client, approval.delegationId);
            const { rows: [head] } = await client.query('SELECT business_context FROM ai_agent_delegations WHERE id = $1', [approval.delegationId]);
            const work = head && await lockWork(client, approval.delegationId, head.business_context);
            if (work?.state === 'needs_approval') await failWork(client, work, 'approval_expired');
        });
    }
    return late.length;
}

/** The minute job. While agents are off everywhere it is one short query. */
async function checkAgentWork(db = database()) {
    const { rowCount: on } = await db.query("SELECT 1 FROM ai_agent_settings WHERE mode <> 'off' LIMIT 1");
    await expireApprovals(db);
    if (!on) return { on: false };
    await returnLostRuns(db);
    await require('./agents').stopAgentsWithoutOwner(db);
    await followTasks(db);
    await require('./schedules').startDue(db);
    kick();
    return { on: true };
}

/** For tests and for the end of the process: nothing new starts from here on. */
function stopDispatcher() { stopped = true; }

module.exports = { checkAgentWork, claim, drain, finish, followTasks, kick, readOutcome, returnLostRuns, runOne, stopDispatcher };
