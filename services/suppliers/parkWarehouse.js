'use strict';

/**
 * Contractors and purchases carry no business, so they belong to Park. Stock, places and dishes do carry one. Whatever a
 * purchase or a supplier card reads from them is joined through `ofPark`, and a number that comes with a request goes through
 * `assertParkNumbers` before it is written: otherwise Park would read and move the warehouse of another company.
 * docs/access-decisions/ACCESS-2026-12-30-park-procurement-open.md
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { SupplierError } = require('./errors');

const ofPark = alias => `COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = '${DEFAULT_BUSINESS_CONTEXT}'`;

const stockNotFound = () => new SupplierError(404, 'stock_not_found', 'Товар складу не знайдено. Оберіть товар повторно.');
const locationNotFound = () => new SupplierError(404, 'location_not_found', 'Локацію складу не знайдено. Оберіть локацію повторно.');

async function assertAll(db, table, ids, notFound) {
    const wanted = [...new Set(ids.filter(Boolean).map(Number))];
    if (!wanted.length) return;
    const { rows } = await db.query(`SELECT item.id FROM ${table} item WHERE item.id = ANY($1::int[]) AND ${ofPark('item')}`, [wanted]);
    if (rows.length !== wanted.length) throw notFound();
}

/** A missing number and a number of another company get the same answer. Empty ones are allowed. */
async function assertParkNumbers(db, { stock = [], locations = [] }) {
    await assertAll(db, 'warehouse_stock', stock, stockNotFound);
    await assertAll(db, 'warehouse_locations', locations, locationNotFound);
}

module.exports = { assertParkNumbers, ofPark, stockNotFound };
