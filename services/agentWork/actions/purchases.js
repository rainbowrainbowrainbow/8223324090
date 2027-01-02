'use strict';

/**
 * «Надіслати на погодження» for the draft that an agent has just prepared. The section of suppliers owns the purchase, its checks and the
 * approval (services/suppliers/orders.js); an agent only presses the button for its people. It approves nothing and orders nothing.
 */
const chatCard = require('../../suppliers/chatCard');
const notices = require('../../suppliers/notices');
const orders = require('../../suppliers/orders');
const prepareDraft = require('../../suppliers/agentActions').find(action => action.key === 'procurement.prepare_draft');
const { refuse } = require('../errors');
const params = require('./params');

/** An agent sends only what this very work has drafted: the purchase of somebody else waits for a word of that person. */
async function draftedHere(db, rootTaskId, listId) {
    const { rowCount } = await db.query(
        `SELECT 1 FROM ai_agent_actions WHERE root_task_id = $1 AND action_key = $2 AND result->'data'->>'draftId' = $3 AND result->'data'->>'duplicateOf' IS NULL LIMIT 1`,
        [rootTaskId, prepareDraft.key, String(listId)]);
    return rowCount > 0;
}

const requestApproval = {
    key: 'procurement.request_approval', title: 'Надіслати свою закупівлю на погодження', risk: 'ordinary', writes: true, audience: 'task',
    // The same doors as for the draft, whatever the section of suppliers makes of them.
    requires: prepareDraft.requires, reveals: prepareDraft.reveals, businesses: prepareDraft.businesses, authorize: prepareDraft.authorize,
    normalize(input) {
        const totalPrice = Number(input.totalPrice);
        if (!(totalPrice > 0)) throw refuse('bad_params', 400, 'Вкажіть суму закупівлі, яку ви бачили.');
        return { listId: params.id(input.listId, { required: true, name: 'закупівля' }), totalPrice, reason: params.text(input.reason, 500, { name: 'пояснення' }) };
    },
    resource: input => ({ type: 'procurement_list', id: String(input.listId) }),
    async execute({ db, principal, params: input, afterCommit = [] }) {
        const { listId, totalPrice, reason } = input;
        if (!await draftedHere(db, principal.rootTaskId, listId)) throw refuse('purchase_not_own', 403, 'Цю закупівлю підготували не в цій роботі, тому на погодження її надсилає людина.');
        const order = await orders.readOrder(db, listId);
        // The people read the report of the agent, so what goes to the approver must be what the agent has told them.
        if (Number(order.price.total) !== totalPrice) throw refuse('purchase_changed', 409, 'Закупівлю тим часом змінили. Перегляньте її й надішліть самі.');
        // An agent may explain why more is needed beside what is on the way: that is its own calculation. To buy late or above the budget is a choice of a person.
        const choice = order.problems.filter(problem => !problem.hard && problem.code !== 'second_order');
        if (choice.length && !order.reason) throw refuse('purchase_needs_person', 409, `Тут потрібне пояснення людини: ${choice.map(problem => problem.text).join('. ')}.`);
        const actor = { type: 'agent', agentId: principal.agentId, onBehalfOfUserId: principal.initiatorUserId };
        // The facts are read again there under a lock, and other ones are refused by their hash. False: it already waits or is approved as it is.
        const asked = await orders.requestApproval(db, { listId, body: { factsHash: order.factsHash, reason: order.reason || reason || undefined }, actor });
        // As after the button of a person: the chat shows the new state, those who approve get their personal card.
        if (asked) afterCommit.push(() => chatCard.announceSoon({ listId }), () => notices.announceSoon({ listId }));
        return {
            summary: asked ? `Закупівлю №${listId} надіслано на погодження. Нічого не замовлено` : `Закупівлю №${listId} вже надсилали на погодження`,
            data: { listId, asked, url: `/warehouse#procurement/${listId}` }, sources: [{ type: 'procurement_list', id: String(listId) }]
        };
    }
};

module.exports = [requestApproval];
