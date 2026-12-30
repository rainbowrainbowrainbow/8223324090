'use strict';

/**
 * One approval allows one action with exactly the facts a person saw: supplier, items, sum, term, version. For an action of an agent
 * it holds every parameter of the call as well, so a value its author forgot to show cannot change after the «yes».
 * Another sum or resource gives another hash, so the old approval no longer fits. It works once and for 24 hours.
 * People use it without agents too (purchases), so nothing here asks whether agents are switched on.
 * Only a person can decide: the decision needs a live account with the right, and an agent has no account.
 */
const { ACTION_PERMISSION_BY_KEY } = require('../../config/permissionRegistry');
const { hashOf, plain } = require('./facts');
const { refuse } = require('./errors');
const { can, loadPerson } = require('./people');

const CRITICAL_RIGHT = 'agents.approve_critical';
const DEFAULT_HOURS = 24;
const TEXT = { action: 64, subject: 80, title: 500, comment: 1000 };

/** What the approval is given for. A person's own action has no parameters apart from the facts. */
const factsHash = (facts, params) => (params === undefined ? hashOf(facts) : hashOf({ facts, params }));
const cut = (value, max) => { const text = String(value ?? '').trim(); return text ? text.slice(0, max) : null; };

function view(row) {
    return row && {
        id: row.id, actionKey: row.action_key, title: row.title, state: row.state, level: row.level, permission: row.permission_key,
        subject: { type: row.subject_type, id: row.subject_id, version: row.subject_version },
        facts: row.facts, factsHash: row.facts_hash, approverUserId: row.approver_user_id, requestedByUserId: row.requested_by_user_id,
        agentId: row.agent_id, delegationId: row.delegation_id, taskId: row.task_id,
        decidedByUserId: row.decided_by_user_id, decidedAt: row.decided_at, comment: row.comment,
        createdAt: row.created_at, expiresAt: row.expires_at
    };
}

/** «director» is the short name of the right to allow critical things; a section may name its own right instead. */
function audienceOf({ level, permission, approverUserId }) {
    if (level === 'responsible') {
        if (!Number.isSafeInteger(Number(approverUserId)) || Number(approverUserId) < 1) throw refuse('bad_approval', 400, 'Не вказано, хто погоджує.');
        return { level, permission: null, approver: Number(approverUserId) };
    }
    const right = level === 'director' ? CRITICAL_RIGHT : level === 'permission' ? permission : null;
    if (!right || !ACTION_PERMISSION_BY_KEY[right]) throw refuse('bad_approval', 400, 'Невідоме право для погодження.');
    return { level: 'permission', permission: right, approver: null };
}

/**
 * Asks for a decision inside the caller's transaction. The same facts give back the same request; other facts withdraw the old one,
 * so a person never has two answers to give about one thing. An agent only replaces what its own work asked for: while another work
 * or a person waits for an answer about the same thing, it is refused. A person's request goes before the request of an agent.
 */
async function request(client, input) {
    const { level, permission, approver } = audienceOf(input);
    const actionKey = cut(input.actionKey, TEXT.action);
    const subject = { type: cut(input.subject?.type, 40), id: cut(input.subject?.id, TEXT.subject), version: cut(input.subject?.version, 40) };
    const title = cut(input.title, TEXT.title);
    if (!input.businessContext || !actionKey || !subject.type || !subject.id || !title || !input.facts || typeof input.facts !== 'object') {
        throw refuse('bad_approval', 400, 'У запиті на погодження бракує даних.');
    }
    const facts = plain(input.facts);
    const hash = factsHash(facts, input.params);
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : new Date(Date.now() + DEFAULT_HOURS * 3600000);
    if (!(expiresAt > new Date())) throw refuse('bad_approval', 400, 'Строк погодження вже минув.');
    const key = [input.businessContext, actionKey, subject.type, subject.id];
    // Two requests about one thing at the same moment wait for each other here.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`approval:${key.join(':')}`]);
    const { rows: [live] } = await client.query(
        `SELECT *, expires_at <= NOW() AS late FROM action_approvals
          WHERE business_context = $1 AND action_key = $2 AND subject_type = $3 AND subject_id = $4 AND state IN ('open', 'approved') FOR UPDATE`, key);
    if (live && !live.late && input.delegationId && Number(live.delegation_id) !== Number(input.delegationId)) {
        throw refuse('approval_busy', 409, 'Про це саме вже чекає погодження в іншій роботі. Дочекайтеся рішення або спиніть ту роботу.', { approvalId: live.id });
    }
    if (live && !live.late && live.facts_hash === hash && live.level === level && live.permission_key === permission && (live.approver_user_id ?? null) === approver) {
        return { ...view(live), duplicate: true };
    }
    if (live) await client.query('UPDATE action_approvals SET state = $2 WHERE id = $1', [live.id, live.late ? 'expired' : 'withdrawn']);
    const { rows: [row] } = await client.query(
        `INSERT INTO action_approvals (business_context, action_key, subject_type, subject_id, subject_version, level, permission_key, approver_user_id,
                                       title, facts, facts_hash, requested_by_user_id, agent_id, delegation_id, task_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
        [...key, subject.version, level, permission, approver, title, JSON.stringify(facts), hash, input.requestedByUserId || null,
            input.agentId || null, input.delegationId || null, input.taskId || null, expiresAt]);
    return { ...view(row), duplicate: false };
}

/** Whether this person may decide about this request now. */
const mayDecide = (person, row) => Boolean(person)
    && (row.level === 'responsible' ? Number(row.approver_user_id) === Number(person.id) : can(person, row.permission_key));

/**
 * «Погодити» or «Відхилити». `factsHash` is what the person had on the screen: when the request has changed meanwhile,
 * the press is refused instead of allowing something they did not read.
 */
async function decide(db, { user, businessContext, approvalId, factsHash, decision, comment }) {
    if (!['approve', 'reject'].includes(decision)) throw refuse('bad_decision', 400, 'Оберіть «Погодити» або «Відхилити».');
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await decideWithin(client, { user, businessContext, approvalId, factsHash, decision, comment });
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function decideWithin(client, { user, businessContext, approvalId, factsHash, decision, comment }) {
    const { rows: [row] } = await client.query(
        'SELECT *, expires_at <= NOW() AS late FROM action_approvals WHERE id = $1 AND business_context = $2 FOR UPDATE',
        [Number(approvalId) || 0, businessContext]);
    const person = await loadPerson(client, user?.id, businessContext);
    // A stranger learns nothing, not even that such a request exists.
    if (!row || !mayDecide(person, row)) throw refuse('approval_not_found', 404, 'Запит на погодження не знайдено.');
    const wanted = decision === 'approve' ? 'approved' : 'rejected';
    if (row.state === wanted && Number(row.decided_by_user_id) === Number(person.id)) return { ...view(row), repeated: true };
    if (row.state !== 'open') throw refuse('approval_closed', 409, 'Це вже вирішено або запит змінився. Оновіть сторінку.');
    if (row.late) throw refuse('approval_expired', 409, 'Строк запиту минув. Попросіть підготувати його ще раз.');
    if (factsHash !== row.facts_hash) throw refuse('approval_mismatch', 409, 'Умови змінилися. Перегляньте їх ще раз.');
    const { rows: [saved] } = await client.query(
        'UPDATE action_approvals SET state = $2, decided_by_user_id = $3, decided_at = NOW(), comment = $4 WHERE id = $1 RETURNING *',
        [row.id, wanted, person.id, cut(comment, TEXT.comment)]);
    return { ...view(saved), repeated: false };
}

/**
 * Spends an approval in the transaction of the action itself: the action and the spending happen together or not at all.
 * The person who allowed it must still have the right. For `level: 'responsible'` the caller names who answers for the thing now
 * (`approverUserId`): when that is somebody else than the one who said «yes», the approval is void.
 */
async function consume(client, { approvalId, facts, params, businessContext, actionKey, approverUserId = null }) {
    const { rows: [row] } = await client.query(
        'SELECT *, expires_at <= NOW() AS late FROM action_approvals WHERE id = $1 FOR UPDATE', [Number(approvalId) || 0]);
    if (!row || (businessContext && row.business_context !== businessContext) || (actionKey && row.action_key !== actionKey)) {
        throw refuse('approval_not_found', 404, 'Погодження не знайдено.');
    }
    if (row.state === 'used') throw refuse('approval_used', 409, 'Це погодження вже використано.');
    if (row.state === 'rejected') throw refuse('approval_rejected', 409, 'У погодженні відмовлено.');
    if (row.state === 'open') throw refuse('approval_pending', 409, 'Погодження ще немає.');
    if (row.state !== 'approved' || row.late) throw refuse('approval_expired', 409, 'Погодження вже не діє.');
    if (factsHash(facts, params) !== row.facts_hash) throw refuse('approval_mismatch', 409, 'Умови змінилися після погодження. Потрібне нове.');
    if (row.level === 'responsible' && Number(row.approver_user_id) !== Number(approverUserId)) {
        throw refuse('approval_revoked', 409, 'За це тепер відповідає інша людина. Потрібне її погодження.');
    }
    if (!mayDecide(await loadPerson(client, row.decided_by_user_id, row.business_context), row)) {
        throw refuse('approval_revoked', 409, 'Людина, яка погодила, вже не має цього права.');
    }
    const { rows: [used] } = await client.query("UPDATE action_approvals SET state = 'used', used_at = NOW() WHERE id = $1 RETURNING *", [row.id]);
    return view(used);
}

/** The price, the quantity or the supplier changed: the question leaves the list of the person at once. Answers how many. */
async function cancelForSubject(client, { businessContext, subject, reason = null }) {
    const { rowCount } = await client.query(
        `UPDATE action_approvals SET state = 'withdrawn', comment = COALESCE(comment, $4)
          WHERE business_context = $1 AND subject_type = $2 AND subject_id = $3 AND state IN ('open', 'approved')`,
        [businessContext, String(subject.type), String(subject.id), cut(reason, TEXT.comment)]);
    return rowCount;
}

/** What waits for this person in this business. The facts are read only by somebody who may decide. */
async function listOpen(db, { user, businessContext, actionKeys = null }) {
    const { rows } = await db.query(
        `SELECT * FROM action_approvals WHERE business_context = $1 AND state = 'open' AND expires_at > NOW()
            AND ($2::text[] IS NULL OR action_key = ANY($2)) ORDER BY created_at, id LIMIT 200`, [businessContext, actionKeys]);
    return rows.filter(row => mayDecide(user, row)).map(view);
}

/** Closes everything whose time is over and answers with it, so that the work behind it can tell its person. */
async function expireOld(db) {
    const { rows } = await db.query(
        "UPDATE action_approvals SET state = 'expired' WHERE state IN ('open', 'approved') AND expires_at <= NOW() RETURNING *");
    return rows.map(view);
}

module.exports = { CRITICAL_RIGHT, cancelForSubject, consume, decide, decideWithin, expireOld, factsHash, listOpen, mayDecide, request, view };
