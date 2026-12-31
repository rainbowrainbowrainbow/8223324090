'use strict';

/** The sums of a purchase and «Доставлено», counted from its lines after every change. */

// A purchase checkbox cannot substitute for a warehouse receipt. A manual,
// unlinked line retains its existing checkbox-based accounting.
const STOCK_LINE = '(warehouse_stock_id IS NOT NULL OR stock_id IS NOT NULL OR COALESCE(received_quantity, 0) > 0)';
const PENDING_RECEIPT = `(${STOCK_LINE} AND COALESCE(received_quantity, 0) < quantity)`;

// Every part of a purchase with an approval has its own price in the story; a line keeps only the last one. The older purchases have no story.
const PARTS = `SELECT j.id, (part->>'itemId')::int AS item_id, (part->>'quantity')::int AS quantity, part->>'price' AS price,
        to_char(j.created_at AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM-DD') AS day, j.actor_user_id
    FROM procurement_journal j CROSS JOIN LATERAL jsonb_array_elements(j.details->'lines') part
   WHERE j.procurement_list_id = $1 AND j.event = 'order.received'`;

/** What has arrived so far, part by part: [{ item_id, quantity, price, day, actor_user_id }] */
const receivedParts = async (db, listId) => (await db.query(PARTS + ' ORDER BY j.id', [listId])).rows;

async function recalcTotals(listId, client, { settle = false } = {}) {
    await client.query(`
        UPDATE procurement_lists SET
            total_estimated = totals.estimated,
            total_actual = totals.actual,
            status = CASE
                WHEN status = 'delivered' AND totals.missing_stock THEN 'in_progress'
                WHEN $2 AND status <> 'cancelled' AND NOT totals.has_open_item THEN 'delivered'
                ELSE status
            END,
            updated_at = NOW()
        FROM (
            SELECT ROUND(COALESCE(SUM(quantity * COALESCE(unit_price, estimated_price)), 0)) AS estimated,
                   ROUND(COALESCE(SUM(COALESCE(parts.paid, (CASE
                       WHEN ${STOCK_LINE} THEN COALESCE(received_quantity, 0)
                       WHEN is_purchased THEN quantity
                       ELSE 0
                   END)::bigint * COALESCE(actual_price, estimated_price))), 0)) AS actual,
                   BOOL_OR(${PENDING_RECEIPT}) AS missing_stock,
                   BOOL_OR(${PENDING_RECEIPT} OR NOT COALESCE(is_purchased, false)) AS has_open_item
            FROM procurement_items
            LEFT JOIN (SELECT part.item_id, SUM(part.quantity * part.price::numeric) AS paid FROM (${PARTS}) part GROUP BY part.item_id) parts
                ON parts.item_id = procurement_items.id
            WHERE list_id = $1
        ) totals
        WHERE id = $1
    `, [listId, settle]);
}

module.exports = { PENDING_RECEIPT, STOCK_LINE, recalcTotals, receivedParts };
