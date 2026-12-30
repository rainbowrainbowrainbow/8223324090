'use strict';

// «Капці» of the AI agents with the section of suppliers and without it (services/suppliers comes with its own branch).
// Without it «Закупівлі» of the park is closed: the agent asks what is on the way, and only counts.
// With it the agent sees the purchase that is on the way, finds the supplier and prepares a draft itself.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { todayKyivDate } = require('../../services/taskScheduling');
const { readTarget } = require('../../services/agentWork/executors/understand');

const purchasesOpen = fs.existsSync(path.join(__dirname, '../../services/suppliers/agentActions.js'));

/** 40 pairs are ordered and come in time; a verified supplier has a fresh price. All names and prices are invented. */
async function seedPurchases({ db, api, root }, stock, { until = 'до п’ятниці' } = {}) {
    if (!purchasesOpen) return null;
    const { rows: [list] } = await db.query("INSERT INTO procurement_lists (title, status, planned_date) VALUES ('Замовлені капці', 'approved', $1) RETURNING id", [readTarget(until, todayKyivDate()).date]);
    await db.query('INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, unit) VALUES ($1, $2, $3, 40, $4)', [list.id, stock.id, stock.name, stock.unit]);
    const post = async (address, body) => {
        const answer = await api(root, 'POST', address, body);
        assert.ok(answer.status < 300, `${address}: ${answer.status} ${JSON.stringify(answer.data)}`);
        return answer.data;
    };
    const { contractor } = await post('/api/contractors', { name: 'Лінія догляду', category: 'consumable', supplier: { goods: true, services: false } });
    await post(`/api/contractors/${contractor.id}/verification`, { status: 'verified', note: 'Синтетична перевірка договору' });
    await post(`/api/contractors/${contractor.id}/offers`, {
        stockItemId: stock.id, unitPrice: '29', deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 0, availableQuantity: 500,
        sourceKind: 'call', sourceNote: 'Синтетична розмова', checkedOn: todayKyivDate()
    });
    return { listId: list.id, supplierId: contractor.id };
}

module.exports = { purchasesOpen, seedPurchases };
