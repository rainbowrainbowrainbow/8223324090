'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { bookingTshirtSizes } = require('../services/bookingTshirtSizes');

test('a size saved under either booking field satisfies the operational check', () => {
    assert.deepEqual([...bookingTshirtSizes({ tshirt_sizes: { S: 3 } })], [['S', 3]]);
    assert.deepEqual([...bookingTshirtSizes({ tshirtSizes: { M: '2' } })], [['M', 2]]);
    assert.deepEqual([...bookingTshirtSizes({
        tshirtSizes: { S: 1, M: 2 }, tshirt_sizes: { S: 3 }
    })], [['S', 3], ['M', 2]]);
});

test('empty and malformed size counts leave the request for clarification open', () => {
    for (const extraData of [null, {}, { tshirtSizes: [3] }, {
        tshirt_sizes: { S: 0, M: ' ', L: -1, XL: true, XXL: 1.5 }
    }]) {
        assert.equal(bookingTshirtSizes(extraData).size, 0);
    }
});
