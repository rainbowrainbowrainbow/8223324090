'use strict';

/**
 * The only door between an agent and the CRM. An agent names an action and gives its parameters; everything else
 * (which agent, whose work, which business, which rights) comes from the database at this very moment.
 *
 * Allowed = the action is known ∩ this agent has it ∩ its owner may do it ∩ the person who gave the work may do it
 * ∩ the records are of this company ∩ both may touch this very record ∩ an approval, when the action needs one. Anything unclear is a refusal.
 * Every call leaves one line in ai_agent_audit, also a refused one.
 */
const { createLogger } = require('../../utils/logger');
const approvals = require('./approvals');
const { registry: builtIn, worksIn } = require('./actions');
const { audit, recordEvent } = require('./audit');
const { carriesClosedWords } = require('./closedChat');
const { LIMITS } = require('./constants');
const { AgentWorkError, refuse } = require('./errors');
const { hashOf, plain } = require('./facts');
const { loadPerson, missingRight } = require('./people');
const { findForeignRecord, recordExists } = require('./recordCompany');
const { hasSection, inPilot, loadSettings } = require('./settings');
const { lockTree } = require('./store');

const log = createLogger('AgentWorkGateway');

/**
 * The run with everything it depends on, locked. «Стоп», «Пауза» and a change of rights wait for the action in hand
 * and close the next one: after they answer, nothing more of this work happens.
 */
async function loadRun(client, handle) {
    const { rows: [head] } = await client.query('SELECT delegation_id, agent_id FROM ai_agent_runs WHERE id = $1', [handle.runId]);
    if (!head) return null;
    await lockTree(client, head.delegation_id);
    await client.query('SELECT id FROM ai_agents WHERE id = $1 FOR SHARE', [head.agent_id]);
    const { rows: [run] } = await client.query(
        `SELECT run.id, run.state AS run_state, run.claim_token, run.lease_until > NOW() AS leased, work.*,
                agent.name AS agent_name, agent.owner_user_id, agent.status AS agent_status, agent.business_context AS agent_business,
                agent.grant_version AS agent_grant_version, agent.executor,
                task.business_context AS task_business, task.owner_user_id AS responsible_user_id,
                COALESCE(task.status, 'todo') IN ('done', 'archived', 'cancelled') AS task_closed, run.id AS run_id, work.id AS delegation_id
           FROM ai_agent_runs run
           JOIN ai_agent_delegations work ON work.id = run.delegation_id
           JOIN ai_agents agent ON agent.id = work.agent_id
           JOIN tasks task ON task.id = work.task_id
          WHERE run.id = $1 FOR UPDATE OF run, work`, [handle.runId]);
    return run || null;
}

/** Why this run may do nothing at all, or null, by the state of the work itself. */
async function workRefusal(client, run, handle) {
    if (!run || run.run_state !== 'running' || run.claim_token !== handle.claimToken || !run.leased) return 'stale_run';
    if (run.state !== 'running') return 'work_stopped';
    if (run.agent_status !== 'active') return run.agent_status === 'paused' ? 'agent_paused' : 'agent_revoked';
    if (run.agent_grant_version !== run.grant_version) return 'grant_changed';
    if (run.task_closed) return 'task_closed';
    if (run.agent_business !== run.business_context || (run.task_business || 'event_genix') !== run.business_context) return 'foreign_business';
    const settings = await loadSettings(client, run.business_context);
    if (settings.mode === 'off') return 'agents_off';
    if (settings.halted) return 'agents_halted';
    if (!inPilot(settings, run.owner_user_id) || !inPilot(settings, run.initiator_user_id)) return 'not_in_pilot';
    return null;
}

/**
 * May this run go on: { refusal, people }. Asked before the start, at every action and before the result is taken, so a person who was
 * dismissed or lost the section stops their agents at the next step and not at the next minute.
 */
async function standing(client, run, handle) {
    const refusal = await workRefusal(client, run, handle);
    if (refusal) return { refusal };
    const owner = await loadPerson(client, run.owner_user_id, run.business_context);
    if (!owner) return { refusal: 'owner_inactive' };
    if (!hasSection(owner)) return { refusal: 'owner_no_section' };
    const initiator = Number(run.initiator_user_id) === Number(run.owner_user_id) ? owner : await loadPerson(client, run.initiator_user_id, run.business_context);
    if (!initiator) return { refusal: 'initiator_inactive' };
    if (!hasSection(initiator)) return { refusal: 'initiator_no_section' };
    return { refusal: null, people: { owner, initiator } };
}

/** The approval this very change needs: spends a given one, or asks for it and answers with its number. */
async function settleApproval(client, { action, run, params, resource, principal, scope, people }) {
    if (action.risk === 'ordinary') return null;
    // The facts are read by the action from the CRM, not taken from the words of the agent.
    const facts = plain(await action.approval.facts(params, { ...scope, principal, people }));
    // A critical thing is decided by the holders of a right, a sensitive one by the person who answers for the task at this moment:
    // after the task has gone to somebody else, a «yes» of the person before says nothing.
    const critical = action.risk === 'critical';
    const audience = critical ? { level: 'permission', permission: action.approval.permission || approvals.CRITICAL_RIGHT }
        : { level: 'responsible', approverUserId: await require('./views').approverOf(client, run) };
    // The person reads the facts, and the approval also holds every parameter, so nothing they were not shown can change behind it.
    const { rows: [last] } = await client.query(
        `SELECT id, state, expires_at <= NOW() AS late FROM action_approvals
          WHERE business_context = $1 AND action_key = $2 AND subject_type = $3 AND subject_id = $4 AND delegation_id = $5 AND facts_hash = $6
            AND level = $7 AND approver_user_id IS NOT DISTINCT FROM $8::int
          ORDER BY id DESC LIMIT 1`,
        [run.business_context, action.key, resource.type, resource.id, run.delegation_id, approvals.factsHash(facts, params), audience.level, audience.approverUserId ?? null]);
    if (last?.state === 'approved' && !last.late) {
        await approvals.consume(client, { approvalId: last.id, facts, params, businessContext: run.business_context, actionKey: action.key, approverUserId: audience.approverUserId });
        return { spent: last.id };
    }
    if (last?.state === 'rejected') throw refuse('approval_rejected', 409, 'У погодженні відмовлено.', { approvalId: last.id });
    const approval = await approvals.request(client, {
        businessContext: run.business_context, actionKey: action.key, subject: { ...resource, version: facts.version }, title: action.title, facts, params, ...audience,
        requestedByUserId: run.initiator_user_id, agentId: run.agent_id, delegationId: run.delegation_id, taskId: run.task_id
    });
    if (!approval.duplicate) await recordEvent(client, { ...run, id: run.delegation_id }, 'approval.requested');
    return { waiting: approval.id };
}

const principalOf = run => Object.freeze({
    kind: 'agent', agentId: run.agent_id, agentName: run.agent_name, ownerUserId: run.owner_user_id, initiatorUserId: run.initiator_user_id,
    delegationId: run.delegation_id, runId: run.run_id, taskId: run.task_id, rootTaskId: run.root_task_id
});
const workOf = run => Object.freeze({
    delegationId: run.delegation_id, taskId: run.task_id, rootTaskId: run.root_task_id, sourceKind: run.source_kind, sourceId: run.source_id,
    sourceHash: run.source_hash, flexibility: run.flexibility, latestDue: run.latest_due ? localDay(run.latest_due) : null
});
// pg gives a DATE as local midnight.
const localDay = date => (typeof date === 'string' ? date.slice(0, 10) : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);

async function runAction(client, handle, call, registry, trace) {
    const action = registry.get(call.action);
    const run = await loadRun(client, handle);
    if (run) {
        Object.assign(trace, { businessContext: run.business_context, agentId: run.agent_id, ownerUserId: run.owner_user_id, initiatorUserId: run.initiator_user_id,
            delegationId: run.delegation_id, runId: run.run_id, taskId: run.task_id });
    }
    const { refusal, people } = await standing(client, run, handle);
    if (refusal) throw refuse(refusal, 409, 'Ця робота вже не має права діяти.');
    if (!action) throw refuse('unknown_action', 403, 'Такої дії для агентів немає.');
    if (!worksIn(action, run.business_context)) throw refuse('foreign_business', 403, 'У цій компанії такої дії немає.');
    // Known only so that the refusal is explained and written down: no right and no approval opens it for an agent.
    if (action.personOnly) throw refuse('person_only', 403, action.personOnly);
    const { rowCount: granted } = await client.query('SELECT 1 FROM ai_agent_grants WHERE agent_id = $1 AND action_key = $2', [run.agent_id, action.key]);
    if (!granted) throw refuse('not_granted', 403, 'Цьому агентові такої дії не дозволено.');
    if (missingRight(people.owner, action.requires)) throw refuse('owner_no_right', 403, 'Власник агента не має такого права.');
    if (missingRight(people.initiator, action.requires)) throw refuse('initiator_no_right', 403, 'Людина, яка доручила роботу, не має такого права.');

    const work = workOf(run);
    const input = call.params && typeof call.params === 'object' && !Array.isArray(call.params) ? call.params : {};
    const params = plain(action.normalize(input));
    const resource = action.resource(params, work);
    Object.assign(trace, { resourceType: resource.type, resourceId: resource.id, payloadHash: hashOf(params) });
    const company = records => findForeignRecord(client, { action, businessContext: run.business_context, records });
    const strange = await company([resource, ...(action.records ? action.records(params, work) : [])]);
    if (strange) {
        // The agent hears the same about a foreign record and about none. The journal knows which it was; a person may only have left the company.
        if (strange.type !== 'person' && await recordExists(client, strange)) trace.code = 'foreign_record';
        if (!await recordExists(client, resource)) trace.resourceId = null;
        throw refuse('record_not_found', 404, 'Такого запису в цій компанії немає.');
    }
    const scope = { db: client, businessContext: run.business_context, params, work };
    if (await action.authorize({ ...scope, user: people.owner }) !== true) throw refuse('owner_no_access', 403, 'Власник агента не має доступу до цього запису.');
    if (people.initiator !== people.owner && await action.authorize({ ...scope, user: people.initiator }) !== true) {
        throw refuse('initiator_no_access', 403, 'Людина, яка доручила роботу, не має доступу до цього запису.');
    }

    // The key of a step may hold any words of the agent, so only its hash goes further: into the receipt and into the task it creates.
    const said = action.writes ? String(call.key || '').trim() : '';
    const key = said ? hashOf(said) : null;
    if (action.writes) {
        if (!key) throw refuse('key_required', 400, 'Для зміни потрібен ключ кроку.');
        if (action.audience !== 'private' && await carriesClosedWords(client, { run, params })) {
            throw refuse('private_words', 403, 'Це слова з чату, який бачать не всі, тож у спільний запис вони не потраплять. Напишіть своїми словами або запитайте людину.');
        }
        const { rows: [receipt] } = await client.query(
            'SELECT action_key, payload_hash, result FROM ai_agent_actions WHERE root_task_id = $1 AND idempotency_key = $2', [run.root_task_id, key]);
        if (receipt) {
            if (receipt.action_key !== action.key || receipt.payload_hash !== trace.payloadHash) throw refuse('key_reused', 409, 'Цей крок уже виконано з іншими даними.');
            return { code: 'repeated', result: { ...receipt.result, repeated: true } };
        }
    }
    const principal = principalOf(run);
    const everyone = { ...people, responsible: await loadPerson(client, run.responsible_user_id, run.business_context) };
    const approval = await settleApproval(client, { action, run, params, resource, principal, scope, people: everyone });
    if (approval?.waiting) return { code: 'needs_approval', result: { waiting: 'approval', approvalId: approval.waiting } };
    trace.approvalId = approval?.spent;

    const afterCommit = [];
    const done = await action.execute({ ...scope, principal, people: everyone, idempotencyKey: key, afterCommit });
    // The answer names every record it comes from. A foreign one, or no names at all, is a fault of the action: everything it did is undone.
    const foreign = Array.isArray(done?.sources) ? await company(done.sources) : { type: 'unknown', id: null };
    if (foreign) {
        log.error(`Agent action ${action.key} answered with a record outside the company: ${foreign.type} ${foreign.id}`);
        throw refuse('foreign_record', 403, 'CRM зупинила цю дію: вона торкнулася даних іншої компанії.');
    }
    const result = plain(done);
    if (action.writes) {
        await client.query(
            `INSERT INTO ai_agent_actions (business_context, root_task_id, delegation_id, run_id, agent_id, action_key, idempotency_key, payload_hash, approval_id, result)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [run.business_context, run.root_task_id, run.delegation_id, run.run_id, run.agent_id, action.key, key, trace.payloadHash, approval?.spent || null, JSON.stringify(result)]);
    }
    return { code: 'done', result, afterCommit };
}

/**
 * One call of an agent. `handle` { runId, claimToken } is kept by the dispatcher and never given to the executor,
 * so an agent cannot speak for another piece of work. Answers { ok, ... } and throws only when the CRM itself is broken.
 */
async function perform(db, handle, call, { registry = builtIn } = {}) {
    // The journal cannot be erased, so it never keeps a word of an agent: a name that is not an action is only «unknown».
    const trace = { kind: 'action', actionKey: registry.get(call?.action)?.key || 'unknown' };
    const client = await db.connect();
    let outcome;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '15s'");
        outcome = await runAction(client, handle, call || {}, registry, trace);
        await audit(client, { ...trace, decision: 'allow', code: outcome.code });
        await client.query('UPDATE ai_agent_runs SET lease_until = NOW() + make_interval(secs => $2) WHERE id = $1', [handle.runId, LIMITS.leaseSeconds]);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        const refused = asRefusal(error);
        // The refusal is written apart from the transaction it has just undone.
        if (trace.businessContext) await audit(client, { ...trace, decision: 'deny', code: trace.code || refused?.code || 'crm_error' }).catch(journal => log.error(`Audit was not written: ${journal.message}`));
        if (!refused) throw error;
        return { ok: false, code: refused.code, message: refused.message, details: refused.details || undefined };
    } finally {
        client.release();
    }
    for (const notify of outcome.afterCommit || []) {
        try { await notify(); } catch (error) { log.warn(`Agent action ${trace.actionKey}: a notice failed: ${error.message}`); }
    }
    return { ok: true, ...outcome.result };
}

/** A refusal of this section or of a CRM service it called (a closed task, a stale version). Everything else is a fault. */
function asRefusal(error) {
    if (error instanceof AgentWorkError) return error;
    const status = Number(error?.statusCode);
    if (status >= 400 && status < 500) return refuse(String(error.code || 'refused').toLowerCase().slice(0, 48), status, /[а-яіїє]/i.test(error.message) ? error.message : 'CRM відмовила в цій дії.');
    if (typeof error?.code === 'string' && /^[a-z][a-z_]+$/.test(error.code) && !error.severity) return refuse(error.code, 409, /[а-яіїє]/i.test(error.message) ? error.message : 'CRM відмовила в цій дії.');
    return null;
}

module.exports = { loadRun, localDay, perform, standing };
