/**
 * What has to be bought or ordered, and from whom it is better: /api/procurement/needs.
 * Mounted by routes/procurement.js, which has already checked the company, the right to purchases and hides sums.
 * Spec: docs/specs/suppliers.md
 */
const router = require('express').Router();
const { pool } = require('../db');
const { canUseAction, requireAction } = require('../middleware/auth');
const { createLogger } = require('../utils/logger');
const { readMessage, sourceOf, withMessages } = require('../services/suppliers/chatSource');
const { SupplierError, inTransaction, sendSupplierError } = require('../services/suppliers/errors');
const { userActor } = require('../services/suppliers/journal');
const { hintOf } = require('../services/suppliers/messageHint');
const needs = require('../services/suppliers/needs');
const orders = require('../services/suppliers/orders');
const { CATEGORIES } = require('../services/suppliers/policy');
const { stockFacts } = require('../services/suppliers/stockFacts');
const log = createLogger('ProcurementNeeds');

const rightsOf = user => ({ canSeePrices: canUseAction(user, 'warehouse.procurement.prices') });

// A budget is a sum: whoever does not see sums does not write them either.
function guardBudget(req, res, next) {
    if (req.body?.budgetAmount === undefined || canUseAction(req.user, 'warehouse.procurement.prices')) return next();
    return res.status(403).json({ success: false, code: 'forbidden', error: 'Бюджет може вказати людина, яка бачить суми.' });
}

const answer = (label, work) => async (req, res) => {
    try {
        res.json({ success: true, ...await work(req, res) });
    } catch (error) {
        sendSupplierError(res, error, log, label);
    }
};

async function oneNeed(req, needId) {
    const need = await needs.getNeed(pool, needId);
    return { need: { ...need, sources: await withMessages(pool, req.user, need.sources) }, rights: rightsOf(req.user) };
}

router.get('/', answer('Needs list error', async req => ({
    needs: await needs.listNeeds(pool, { status: req.query.status }), categories: CATEGORIES, rights: rightsOf(req.user)
})));

// What is known about an item before anybody opens a need for it.
router.get('/stock/:stockItemId', answer('Stock facts error', async req => {
    const facts = await stockFacts(pool, req.params.stockItemId);
    return { stock: facts, openNeedId: await needs.openNeedOf(pool, facts.item.id), rights: rightsOf(req.user) };
}));

// «Потреба в закупівлі» under a chat message: its text and what CRM has understood from it. A person checks both.
router.get('/message/:messageId', answer('Message for a need error', async req => {
    const message = await readMessage(pool, req.user, req.params.messageId);
    if (!message) throw new SupplierError(404, 'message_not_found', 'Повідомлення не знайдено. Можливо, його видалили.');
    const written = (await needs.needsOfMessage(pool, message.messageId)).filter(need => need.status === 'open');
    return { message, hint: await hintOf(pool, message.text), needs: written.map(({ id, title }) => ({ id, title })), rights: rightsOf(req.user) };
}));

router.post('/', guardBudget, answer('Open need error', async (req, res) => {
    const body = req.body || {};
    const source = await sourceOf(pool, req.user, body.source);
    const saved = await inTransaction(pool, client => needs.openNeed(client, { body, source, actor: userActor(req.user) }));
    if (!saved.joined) res.status(201);
    res.locals.needId = saved.id;
    return { joined: saved.joined, ...await oneNeed(req, saved.id) };
}));

router.get('/:id', answer('Need error', req => oneNeed(req, req.params.id)));

router.put('/:id', guardBudget, answer('Edit need error', async req => {
    const actor = userActor(req.user);
    await inTransaction(pool, async client => {
        const { procurement_list_id: listId } = await needs.loadNeed(client, req.params.id, { lock: true });
        await needs.editNeed(client, { needId: req.params.id, body: req.body || {}, actor });
        // The budget and the day are a part of what was approved.
        if (listId) await orders.changed(client, (await orders.lockPurchase(client, listId)).id, actor);
    });
    return oneNeed(req, req.params.id);
}));

router.post('/:id/close', answer('Close need error', async req => {
    await inTransaction(pool, client => needs.closeNeed(client, { needId: req.params.id, body: req.body || {}, actor: userActor(req.user) }));
    return oneNeed(req, req.params.id);
}));

// The order of the offers is an order of prices, so it is only for those who see prices.
router.get('/:id/compare', requireAction('warehouse.procurement.prices'), answer('Compare offers error', async req => {
    const need = needs.shapeNeed(await needs.loadNeed(pool, req.params.id));
    return { comparison: await needs.compareFor(pool, need, { priority: req.query.priority }) };
}));

// «Підготувати замовлення»: the chosen offer becomes a draft of a purchase. Nothing leaves the CRM here.
router.post('/:id/draft', requireAction('warehouse.procurement.prices'), answer('Prepare order error', async (req, res) => {
    const prepared = await inTransaction(pool, client => orders.prepareDraft(client, { needId: req.params.id, body: req.body || {}, actor: userActor(req.user) }));
    if (prepared.result === 'created') res.status(201);
    const { listId: purchaseId, ...told } = prepared;
    return { ...told, purchaseId, ...await oneNeed(req, req.params.id) };
}));

module.exports = router;
