'use strict';

/**
 * Two personal cards for everybody who may approve purchases: one is waiting for a decision, one came dearer than was approved.
 * What a card says is read from the purchase when its owner opens the chat, so no sum is in the message, the push or an event.
 * Spec: docs/specs/suppliers.md, «Who is told»
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { inWorkingHours } = require('./personalAgentWork');

const APPROVAL = 'purchase_approval';
const DEARER = 'purchase_dearer';
const LOOKBACK_HOURS = 72;
// The owner asks and allows with one press. A question that is still open after this is a question to the others.
const OWN_DECISION_MS = 30000;
const MAX_LINES = 5;

function mayApprove(person) {
    const { can } = require('../agentWork/people');
    const { APPROVE_RIGHT, MONEY_RIGHT } = require('../suppliers/policy');
    return can(person, APPROVE_RIGHT) && can(person, MONEY_RIGHT) && require('../suppliers/chatCard').worksWithPurchases(person);
}

const approvers = participants => [...participants.values()].filter(mayApprove).map(person => Number(person.id));

/** Of these subjects, those that nobody has a card about yet. */
async function untold(client, kind, subjects) {
    if (!subjects.length) return [];
    const { rows } = await client.query('SELECT DISTINCT subject_key FROM chat_personal_cards WHERE kind = $1 AND subject_key = ANY($2)', [kind, subjects]);
    const told = new Set(rows.map(row => row.subject_key));
    return subjects.filter(subject => !told.has(subject));
}

/** A person asks while at work and waits for the answer, so it goes out at any hour. An agent may ask at night, and that can wait till the morning. */
async function collectWaiting(client, { participants, now = Date.now(), add }) {
    const waiting = new Map((await require('../suppliers/approval').waiting(client)).map(asked => [`${asked.subject.id}:${asked.id}`, asked]));
    for (const subject of await untold(client, APPROVAL, [...waiting.keys()])) {
        const asked = waiting.get(subject);
        if (asked.agentId) {
            if (!inWorkingHours(now)) continue;
        } else if (Date.now() - new Date(asked.createdAt) < OWN_DECISION_MS && mayApprove(participants.get(Number(asked.requestedByUserId)))) continue;
        const people = approvers(participants);
        if (people.length) await add(subject, people);
    }
}

/** Once per purchase and day, whatever number of its lines came that day: the card counts them all. */
async function collectDearer(client, { participants, add }) {
    const { rows } = await client.query(
        `SELECT DISTINCT j.procurement_list_id AS list_id, to_char(j.created_at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS day
           FROM procurement_journal j CROSS JOIN LATERAL jsonb_array_elements(j.details->'lines') part
           JOIN procurement_items item ON item.id = (part->>'itemId')::int AND item.list_id = j.procurement_list_id
          WHERE j.event = 'order.received' AND j.business_context = $1 AND j.created_at > NOW() - make_interval(hours => $2)
            AND (part->>'price')::numeric > COALESCE(item.unit_price, item.estimated_price)`, [DEFAULT_BUSINESS_CONTEXT, LOOKBACK_HOURS]);
    const { dearerOn } = require('../suppliers/orders');
    for (const subject of await untold(client, DEARER, rows.map(row => `${row.list_id}:${row.day}`))) {
        const people = approvers(participants);
        // The exact price may have more digits than an invoice: 24,13 for 24,125 is not dearer.
        if (people.length && await dearerOn(client, ...subject.split(':'))) await add(subject, people);
    }
}

const purchaseUrl = listId => '/warehouse#procurement/' + Number(listId);
const priced = (quantity, price) => `${quantity} × ${require('../suppliers/money').words(price)}`;

async function viewWaiting(db, user, card) {
    const [listId, approvalId] = card.subject_key.split(':');
    const asked = mayApprove(user) ? await require('../suppliers/approval').withNames(db, approvalId) : null;
    if (!asked) return { state: 'closed' };
    const { items, supplierName, totalPrice } = asked.facts;
    const known = { what: items.length === 1 ? items[0].name : `${items[0].name} і ще ${items.length - 1}`, url: purchaseUrl(listId) };
    if (asked.state === 'open' && !asked.late) {
        return {
            ...known, state: 'open', supplier: supplierName || null, total: require('../suppliers/money').words(totalPrice), until: asked.expiresAt,
            lines: items.slice(0, MAX_LINES).map(item => ({ name: item.name, count: priced(item.quantity, item.unitPrice) })), linesTotal: items.length,
            askedBy: asked.agentId ? 'агент' : asked.requestedBy, askedAt: asked.createdAt
        };
    }
    if (['approved', 'used', 'rejected'].includes(asked.state)) return { ...known, state: asked.state === 'rejected' ? 'rejected' : 'approved', by: asked.decidedBy, at: asked.decidedAt };
    return { ...known, state: asked.state === 'withdrawn' ? 'withdrawn' : 'expired' };
}

/** A purchase that somebody has already decided about is not a question any more. */
async function stillWaiting(db, card) {
    const asked = await require('../suppliers/approval').withNames(db, card.subject_key.split(':')[1]);
    return asked?.state === 'open' && !asked.late;
}

async function viewDearer(db, user, card) {
    const [listId, day] = card.subject_key.split(':');
    const found = mayApprove(user) ? await require('../suppliers/orders').dearerOn(db, listId, day) : null;
    if (!found) return { state: 'closed' };
    const { words } = require('../suppliers/money');
    return {
        state: 'open', title: found.title, supplier: found.supplier, more: words(found.more), receivedBy: found.receivedBy.join(', '), url: purchaseUrl(listId),
        lines: found.lines.slice(0, MAX_LINES).map(line => ({ name: line.name, count: priced(line.quantity, line.finalPrice), agreed: words(line.unitPrice) })), linesTotal: found.lines.length
    };
}

module.exports = {
    [APPROVAL]: { text: 'Закупівля чекає вашого погодження', collect: collectWaiting, isCurrent: stillWaiting, view: viewWaiting },
    [DEARER]: { text: 'Закупівля вийшла дорожчою, ніж погодили', collect: collectDearer, view: viewDearer }
};
