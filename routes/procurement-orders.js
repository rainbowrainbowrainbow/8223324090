/**
 * The approval and the order of one purchase: /api/procurement/orders/:id, where :id is the purchase itself.
 * Mounted by routes/procurement.js, which has already checked the company, the right to purchases and hides sums.
 * Nothing here writes to a supplier or pays. Spec: docs/specs/suppliers.md, stage 4
 */
const router = require('express').Router();
const { pool } = require('../db');
const { canUseAction, requireAction } = require('../middleware/auth');
const { createLogger } = require('../utils/logger');
const { inTransaction, sendSupplierError } = require('../services/suppliers/errors');
const { userActor } = require('../services/suppliers/journal');
const orders = require('../services/suppliers/orders');
const log = createLogger('ProcurementOrders');

const rightsOf = user => {
    const canSeePrices = canUseAction(user, 'warehouse.procurement.prices');
    return { canSeePrices, canApprove: canSeePrices && canUseAction(user, 'warehouse.procurement.approve') };
};

/** `work(client, input)` runs in one transaction; the answer is the purchase as it is after it. */
const act = (label, work) => async (req, res) => {
    try {
        const extra = work ? await inTransaction(pool, client => work(client, { listId: req.params.id, body: req.body || {}, actor: userActor(req.user), user: req.user })) : {};
        res.json({ success: true, ...extra, order: await orders.readOrder(pool, req.params.id), rights: rightsOf(req.user) });
    } catch (error) {
        sendSupplierError(res, error, log, label);
    }
};

router.get('/:id', act('Purchase approval error'));

// Whoever asks, decides or orders answers for the sum, so they have to see it.
router.post('/:id/request', requireAction('warehouse.procurement.prices'), act('Request approval error', async (client, input) => ({ repeated: !await orders.requestApproval(client, input) })));

router.post('/:id/decision', requireAction('warehouse.procurement.approve'), requireAction('warehouse.procurement.prices'), act('Decide approval error', async (client, input) => { await orders.decide(client, input); }));

router.post('/:id/place', requireAction('warehouse.procurement.prices'), act('Place order error', async (client, input) => ({ repeated: await orders.placeOrder(client, input) })));

module.exports = router;
