'use strict';

// Suppliers, stock and purchases for the tests of the suppliers section. Every name, price and phone is invented:
// they follow the approved prototype (docs/specs/suppliers.md).
const { createEventCardFixture, until } = require('./chat-event-cards-fixture');

// The administrator, the accountant and the art director buy, the manager does not: docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md
const ROLES = ['director', 'manager', 'admin', 'accountant', 'art_director', 'reception', 'animator'];

async function createSuppliersFixture(roles = ROLES) {
    const f = await createEventCardFixture(roles, { offDuty: roles.map((_, index) => index) });
    const { db, root, api } = f;
    const actor = role => f.actors.find(item => item.role === role);
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const location = await one("INSERT INTO warehouse_locations (slug, name) VALUES ($1, 'Синтетична рецепція') RETURNING id, name", ['synthetic-' + f.suffix]);
    let number = 0;
    const addStock = (values = {}) => {
        const row = { name: 'Капці синтетичні ' + (++number), quantity: 0, min: 10, unit: 'пара', price: 0, sku: `SL-${number}-${f.suffix}`, category: 'consumable', ...values };
        return one(`INSERT INTO warehouse_stock (name, category, quantity, min_quantity, unit, location_id, purchase_unit_price, sku, business_context)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'event_genix') RETURNING *`,
        [row.name, row.category, row.quantity, row.min, row.unit, location.id, row.price, row.sku]);
    };
    /** The same way as the page: POST /api/contractors with the supplier part. */
    const addSupplier = async (name, body = {}, { person = root, supplier = {} } = {}) => {
        const answer = await api(person, 'POST', '/api/contractors', { name, category: 'consumable', ...body, supplier: { goods: true, services: false, ...supplier } });
        if (answer.status !== 200) throw new Error(`supplier ${name}: ${answer.status} ${JSON.stringify(answer.data)}`);
        return answer.data.contractor;
    };
    const card = async (person, id) => (await api(person, 'GET', `/api/contractors/${id}/card`)).data.supplier;
    const verify = (id, person = root) => api(person, 'POST', `/api/contractors/${id}/verification`, { status: 'verified', note: 'Синтетична перевірка договору' });
    /** By role whoever buys sees prices. The owner may still take them away from one person. */
    const hidePrices = person => db.query("UPDATE business_memberships SET action_denylist = ARRAY['warehouse.procurement.prices'] WHERE user_id = $1", [person.id]);
    return { ...f, actor, one, location, addStock, addSupplier, card, verify, hidePrices };
}

module.exports = { ROLES, createSuppliersFixture, until };
