'use strict';

const assert = require('node:assert/strict');

/**
 * Walks a purchase the way people do: asked, allowed, ordered. `call(method, path, body)` answers `{ status, data }`.
 * The rules themselves are tested in tests/integration/procurement-orders.integration.test.js.
 */
async function approveAndOrder(call, listId) {
    const path = '/api/procurement/orders/' + listId;
    for (const [step, body] of [['request', {}], ['decision', { decision: 'approve' }], ['place', {}]]) {
        const { order } = (await call('GET', path)).data;
        const answer = await call('POST', `${path}/${step}`, { ...body, factsHash: order.factsHash });
        assert.equal(answer.status, 200, step + ' ' + JSON.stringify(answer.data));
    }
}

module.exports = { approveAndOrder };
