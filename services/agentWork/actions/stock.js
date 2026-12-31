'use strict';

/** Reading the warehouse and open purchases. Nothing here changes a quantity. Sums and prices are left out on purpose. */
const { todayKyivDate } = require('../../taskScheduling');
const { refuse } = require('../errors');
const { moduleOpen, sectionOpen } = require('../people');
const params = require('./params');

const MAX_ITEMS = 20;
const MAX_LINES = 50;
// The order is placed or being placed. A draft only says that somebody thinks about it, so it is a warning and not a delivery.
const ON_THE_WAY = Object.freeze(['approved', 'in_progress', 'purchased']);
const OPEN_LISTS = Object.freeze(['draft', ...ON_THE_WAY]);

const snapshot = {
    key: 'stock.snapshot', title: 'Бачити залишки на складі', risk: 'ordinary', writes: false,
    requires: { page: '/warehouse', actions: [] }, businesses: null, audience: 'task',
    normalize(input) {
        const stockItemId = params.id(input.stockItemId, { name: 'позиція складу' });
        const query = params.text(input.query, 120, { name: 'назва' });
        if (!stockItemId && !params.stems(query).length) throw refuse('bad_params', 400, 'Вкажіть позицію складу або її назву.');
        return { stockItemId, query: stockItemId ? null : query, locationId: params.id(input.locationId, { name: 'місце' }) };
    },
    resource: input => ({ type: 'warehouse_stock', id: String(input.stockItemId || 'search') }),
    records: input => [{ type: 'warehouse_location', id: input.locationId }],
    authorize: async ({ user, businessContext }) => moduleOpen(user, businessContext, 'warehouse'),
    async execute({ db, businessContext, params: input }) {
        const { rows } = await db.query(
            `SELECT stock.id, stock.name, stock.unit, stock.quantity, stock.min_quantity, stock.location_id, place.name AS location_name,
                    stock.updated_at AT TIME ZONE 'UTC' AS updated_at
               FROM warehouse_stock stock LEFT JOIN warehouse_locations place ON place.id = stock.location_id AND COALESCE(place.business_context, 'event_genix') = $1
              WHERE COALESCE(stock.business_context, 'event_genix') = $1 AND stock.is_active IS NOT FALSE
                AND ($2::int IS NULL OR stock.id = $2) AND ($3::text[] IS NULL OR LOWER(stock.name) LIKE ALL ($3))
                AND ($4::int IS NULL OR stock.location_id = $4)
              ORDER BY stock.name, stock.id LIMIT ${MAX_ITEMS}`,
            [businessContext, input.stockItemId, input.query ? params.stems(input.query).map(params.likeStem) : null, input.locationId]);
        const items = rows.map(row => ({
            stockItemId: row.id, name: row.name, unit: row.unit, quantity: row.quantity === null ? null : Number(row.quantity),
            minQuantity: row.min_quantity === null ? null : Number(row.min_quantity), locationId: row.location_id, locationName: row.location_name,
            // The warehouse has no reservations yet: unknown is not zero.
            reserved: null, updatedAt: row.updated_at
        }));
        return {
            summary: items.length ? `Знайшов позицій: ${items.length}` : 'Такої позиції на складі немає',
            data: { items, exact: Boolean(input.stockItemId) },
            sources: items.map(item => ({ type: 'warehouse_stock', id: String(item.stockItemId), at: item.updatedAt }))
        };
    }
};

const openItems = {
    key: 'procurement.open_items', title: 'Бачити відкриті закупівлі', risk: 'ordinary', writes: false,
    requires: { page: '/warehouse', actions: ['warehouse.procurement.manage'] },
    // Purchases have no company mark in the database: they belong to the park.
    businesses: ['event_genix'], audience: 'task',
    normalize(input) {
        const stockItemId = params.id(input.stockItemId, { name: 'позиція складу' });
        const name = params.text(input.name, 120, { name: 'назва' });
        if (!stockItemId && !params.stems(name).length) throw refuse('bad_params', 400, 'Вкажіть позицію складу або її назву.');
        return { stockItemId, name };
    },
    resource: input => (input.stockItemId ? { type: 'warehouse_stock', id: String(input.stockItemId) } : { type: 'procurement_items', id: 'search' }),
    // The gate of the page itself (routes/procurement.js): while it is closed for a person, their agent sees no purchases either.
    authorize: async ({ user, businessContext }) => moduleOpen(user, businessContext, 'warehouse') && sectionOpen(user, businessContext, 'contractors_procurement'),
    async execute({ db, businessContext, params: input }) {
        const { rows } = await db.query(
            `SELECT item.id, item.list_id, list.title, list.status, list.planned_date, COALESCE(item.contractor_id, list.contractor_id) AS contractor_id,
                    item.name, item.unit, item.quantity, COALESCE(item.received_quantity, 0) AS received, item.is_purchased
               FROM procurement_items item JOIN procurement_lists list ON list.id = item.list_id
              WHERE list.status = ANY($1::text[])
                AND (COALESCE(item.warehouse_stock_id, item.stock_id) = $2
                     OR (COALESCE(item.warehouse_stock_id, item.stock_id) IS NULL AND $3::text[] IS NOT NULL AND LOWER(item.name) LIKE ALL ($3)))
                -- The purchase has no company mark, but the position it is for has one.
                AND NOT EXISTS (SELECT 1 FROM warehouse_stock stock WHERE stock.id = COALESCE(item.warehouse_stock_id, item.stock_id) AND COALESCE(stock.business_context, 'event_genix') <> $4)
              ORDER BY list.planned_date NULLS LAST, item.id LIMIT ${MAX_LINES}`,
            [OPEN_LISTS, input.stockItemId, params.stems(input.name).length ? params.stems(input.name).map(params.likeStem) : null, businessContext]);
        const today = todayKyivDate();
        const items = rows.map(row => {
            const confirmed = ON_THE_WAY.includes(row.status);
            const left = Math.max(Number(row.quantity || 0) - Number(row.received || 0), 0);
            // The column is a text: anything that is not a day is no day.
            const plannedDate = /^\d{4}-\d{2}-\d{2}/.test(row.planned_date || '') ? row.planned_date.slice(0, 10) : null;
            return {
                listId: row.list_id, itemId: row.id, listTitle: row.title, status: row.status, name: row.name, unit: row.unit,
                quantity: Number(row.quantity || 0), received: Number(row.received || 0), onTheWay: confirmed ? left : 0, inDraft: confirmed ? 0 : left,
                plannedDate, contractorId: row.contractor_id, confirmed,
                // It had to be here before today and is not: nobody may count on it.
                overdue: confirmed && left > 0 && plannedDate !== null && plannedDate < today
            };
        });
        const sum = (field, lines = items) => lines.reduce((total, item) => total + item[field], 0);
        return {
            summary: items.length ? `Відкритих закупівель: ${items.length}` : 'Відкритих закупівель немає',
            data: { items, onTheWay: sum('onTheWay', items.filter(item => !item.overdue)), overdue: sum('onTheWay', items.filter(item => item.overdue)), draftsOnly: sum('inDraft') },
            sources: items.map(item => ({ type: 'procurement_list', id: String(item.listId) }))
        };
    }
};

module.exports = [snapshot, openItems];
