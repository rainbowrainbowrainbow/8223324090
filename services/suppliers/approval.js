'use strict';

/**
 * The only door from purchases to the shared approvals (services/agentWork/approvals.js, table action_approvals). They belong to
 * the section of AI agents and are used here unchanged: one approval allows one order with exactly the facts a person saw.
 * Nothing else in this section knows how they are stored. Spec: docs/specs/suppliers.md, stage 4
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const approvals = require('../agentWork/approvals');
const { SupplierError } = require('./errors');
const { APPROVAL_HOURS, APPROVE_RIGHT } = require('./policy');

const ACTION = 'procurement.place_order';
const SUBJECT = 'procurement_list';
const subject = listId => ({ type: SUBJECT, id: String(listId) });

/** Their refusal → our answer, with the same code and words. */
async function ask(work) {
    try {
        return await work();
    } catch (error) {
        if (error?.name === 'AgentWorkError') throw new SupplierError(error.statusCode, error.code, error.message);
        throw error;
    }
}

/** The last request about this purchase, whatever became of it, or null. */
async function latest(db, listId) {
    const { rows: [row] } = await db.query(
        `SELECT *, expires_at <= NOW() AS late FROM action_approvals
          WHERE business_context = $1 AND action_key = $2 AND subject_type = $3 AND subject_id = $4 ORDER BY id DESC LIMIT 1`,
        [DEFAULT_BUSINESS_CONTEXT, ACTION, SUBJECT, String(listId)]);
    return row ? { ...approvals.view(row), late: row.late } : null;
}

/** The same for a list of purchases: `{ state, late }` as JSON, or NULL. */
const latestSql = listId => `(SELECT jsonb_build_object('state', aa.state, 'late', aa.expires_at <= NOW()) FROM action_approvals aa
    WHERE aa.business_context = '${DEFAULT_BUSINESS_CONTEXT}' AND aa.action_key = '${ACTION}' AND aa.subject_type = '${SUBJECT}' AND aa.subject_id = ${listId}::text
    ORDER BY aa.id DESC LIMIT 1)`;

/** `validUntil` is the last day of the price: an approval never outlives it. */
function request(client, { listId, title, facts, actor, validUntil = null, taskId = null, delegationId = null }) {
    const limit = Date.now() + APPROVAL_HOURS * 3600000;
    const priceEnd = validUntil ? Date.parse(validUntil + 'T21:00:00Z') : limit;
    return ask(() => approvals.request(client, {
        businessContext: DEFAULT_BUSINESS_CONTEXT, actionKey: ACTION, subject: subject(listId), title, facts, level: 'permission', permission: APPROVE_RIGHT,
        requestedByUserId: actor.userId || actor.onBehalfOfUserId || null, agentId: actor.agentId || null, taskId, delegationId,
        expiresAt: new Date(Math.min(limit, Math.max(priceEnd, Date.now() + 3600000)))
    }));
}

const decide = (client, { user, approvalId, factsHash, decision, comment }) => ask(() => approvals.decideWithin(client, {
    user, businessContext: DEFAULT_BUSINESS_CONTEXT, approvalId, factsHash, decision, comment
}));

/** Spends the approval in the transaction of the order. Other facts, another day or a person who lost the right refuse here. */
const consume = (client, { approvalId, facts }) => ask(() => approvals.consume(client, { approvalId, facts, businessContext: DEFAULT_BUSINESS_CONTEXT, actionKey: ACTION }));

const cancel = (client, listId, reason) => approvals.cancelForSubject(client, { businessContext: DEFAULT_BUSINESS_CONTEXT, subject: subject(listId), reason });

module.exports = { ACTION, cancel, consume, decide, hashOf: approvals.factsHash, latest, latestSql, request };
