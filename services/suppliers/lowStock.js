'use strict';

/**
 * Little is left on the shelf and there is an automatic rule for this item: CRM writes down a need and people do the rest. Nothing is ordered,
 * no supplier is chosen and no approval is asked. It replaces the requests with buttons in Telegram that went around the approval.
 * Spec: docs/specs/suppliers.md, «Automatic needs»
 */
const { createLogger } = require('../../utils/logger');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { inTransaction } = require('./errors');
const needs = require('./needs');
const { ofPark } = require('./parkWarehouse');
const { stockFacts } = require('./stockFacts');

const log = createLogger('LowStockNeeds');
// Whoever closed a need knows why. CRM does not open the same one again sooner than this.
const QUIET_DAYS = 7;

/**
 * Rules of the park whose item is at its minimum and has no need: neither an open one nor one that a person closed lately.
 * A need that ended with goods on the shelf was not refused by anybody, so it keeps nothing quiet.
 */
async function dueRules(db, stockId = null) {
    const { rows } = await db.query(
        `SELECT rule.stock_id, rule.reorder_quantity, c.name AS supplier
           FROM auto_order_rules rule
           JOIN warehouse_stock ws ON ws.id = rule.stock_id AND ws.is_active AND ${ofPark('ws')}
           LEFT JOIN contractors c ON c.id = rule.contractor_id
          WHERE rule.is_active AND ${ofPark('rule')} AND ws.quantity <= ws.min_quantity AND ($3::int IS NULL OR rule.stock_id = $3)
            AND NOT EXISTS (
                SELECT 1 FROM procurement_needs n LEFT JOIN procurement_lists pl ON pl.id = n.procurement_list_id
                 WHERE n.business_context = $1 AND n.warehouse_stock_id = rule.stock_id
                   AND (n.status = 'open' OR (n.updated_at > NOW() - make_interval(days => $2) AND pl.status IS DISTINCT FROM 'delivered')))
          ORDER BY rule.stock_id`, [DEFAULT_BUSINESS_CONTEXT, QUIET_DAYS, stockId]);
    return rows;
}

/** → the number of the new need, or null when there is nothing to write down. */
function openOne(pool, stockId) {
    return inTransaction(pool, async client => {
        // A person may be writing down the same shortage at this very moment: theirs wins.
        await needs.lockShortage(client, stockId);
        const [rule] = await dueRules(client, stockId);
        if (!rule) return null;
        const { item, onShelf, incoming, suggested } = await stockFacts(client, stockId);
        if (onShelf + incoming > item.minQuantity) return null;
        const { id } = await needs.openNeed(client, {
            body: {
                stockItemId: stockId, quantity: rule.reorder_quantity > 0 ? rule.reorder_quantity : Math.max(suggested, 1),
                note: `На складі ${onShelf} ${item.unit}, мінімум ${item.minQuantity}.${rule.supplier ? ` У правилі вказано постачальника «${rule.supplier}».` : ''}`
            },
            source: { kind: 'low_stock' }, actor: { type: 'system' }
        });
        return id;
    });
}

async function openLowStockNeeds(pool) {
    let opened = 0;
    for (const { stock_id: stockId } of await dueRules(pool)) {
        try {
            if (await openOne(pool, stockId)) opened += 1;
        } catch (error) {
            log.error(`Item ${stockId}: the need was not written down`, error);
        }
    }
    if (opened) log.info(`Automatic needs opened: ${opened}`);
    return opened;
}

module.exports = { QUIET_DAYS, openLowStockNeeds };
