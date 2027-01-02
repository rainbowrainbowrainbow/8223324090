'use strict';

/** What is on the shelf, what is on its way and what somebody has already begun to order: facts with their sources. */
const { getKyivDateStr } = require('../booking');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const input = require('./input');
const { ofPark, stockNotFound } = require('./parkWarehouse');

// «Погоджено» or later, and not yet on the shelf. A draft promises nothing: it only warns about a second order.
const ORDERED = ['approved', 'in_progress', 'purchased'];
const PLANNED_DAY = "CASE WHEN pl.planned_date ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN pl.planned_date END";

/**
 * `neededOn` decides which orders help: one without a day, with a later one or with a day that has passed is shown but not counted.
 * → { item, onShelf, incoming, orders, drafts, weeklyUse, suggested }
 */
async function stockFacts(db, stockItemId, { neededOn = null, exceptListId = null } = {}) {
    const { rows: [item] } = await db.query(
        `SELECT ws.id, ws.name, ws.unit, ws.category, ws.sku, ws.quantity, ws.min_quantity, ws.location_id, wl.name AS location_name, ws.updated_at
           FROM warehouse_stock ws LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
          WHERE ws.id = $1 AND ws.is_active AND ${ofPark('ws')}`, [input.id(stockItemId) || 0]);
    if (!item) throw stockNotFound();
    const { rows: lines } = await db.query(
        `SELECT pl.id, pl.title, pl.status, ${PLANNED_DAY} AS planned_on, c.name AS supplier, SUM(pi.quantity)::int AS ordered,
                SUM(COALESCE(pi.received_quantity, 0))::int AS received
           FROM procurement_items pi
           JOIN procurement_lists pl ON pl.id = pi.list_id
           LEFT JOIN contractors c ON c.id = pl.contractor_id
          WHERE COALESCE(pi.warehouse_stock_id, pi.stock_id) = $1 AND pl.status = ANY($2) AND pl.id IS DISTINCT FROM $3
          GROUP BY pl.id, c.name HAVING SUM(pi.quantity) > SUM(COALESCE(pi.received_quantity, 0))
          ORDER BY planned_on NULLS LAST, pl.id LIMIT 50`, [item.id, ['draft', ...ORDERED], exceptListId]);
    const { rows: [use] } = await db.query(
        `SELECT COALESCE(-SUM(h.change), 0)::int AS used FROM warehouse_history h
          WHERE h.stock_id = $1 AND h.business_context = $2 AND h.change < 0 AND h.created_at > NOW() - INTERVAL '7 days'`, [item.id, DEFAULT_BUSINESS_CONTEXT]);
    const today = getKyivDateStr();
    const open = lines.map(line => ({
        listId: line.id, title: line.title, status: line.status, plannedOn: line.planned_on, supplier: line.supplier || null, ordered: line.ordered,
        received: line.received, left: line.ordered - line.received,
        overdue: line.status !== 'draft' && Boolean(line.planned_on) && line.planned_on < today,
        inTime: line.status !== 'draft' && Boolean(line.planned_on) && line.planned_on >= today && (!neededOn || line.planned_on <= neededOn)
    }));
    const incoming = open.filter(line => line.inTime).reduce((sum, line) => sum + line.left, 0);
    return {
        item: {
            id: item.id, name: item.name, unit: item.unit, category: item.category || 'general', sku: item.sku || null, minQuantity: item.min_quantity,
            locationId: item.location_id, locationName: item.location_name || null
        },
        onShelf: item.quantity, stockAt: item.updated_at, incoming, orders: open.filter(line => line.status !== 'draft'), drafts: open.filter(line => line.status === 'draft'),
        weeklyUse: use.used, suggested: Math.max(item.min_quantity - item.quantity - incoming, 0)
    };
}

module.exports = { ORDERED, stockFacts };
