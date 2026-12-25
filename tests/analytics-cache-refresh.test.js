'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { analyticsCache, refreshAnalyticsAfterWrite } = require('../services/analyticsCache');

function run(method, statusCode) {
    analyticsCache.set('overview', { data: {}, ts: Date.now() });
    const res = Object.assign(new EventEmitter(), { statusCode });
    let passed = false;
    refreshAnalyticsAfterWrite({ method }, res, () => { passed = true; });
    assert.equal(passed, true);
    res.emit('finish');
    return analyticsCache.size;
}

test('a saved payment drops the ready analytics answers; reads and refused writes keep them', () => {
    assert.equal(run('POST', 200), 0);
    assert.equal(run('PATCH', 200), 0);
    assert.equal(run('DELETE', 204), 0);
    assert.equal(run('GET', 200), 1);
    assert.equal(run('POST', 400), 1);
    analyticsCache.clear();
});

test('the finance and deposit routers refresh the same cache the analytics router reads', () => {
    const read = name => fs.readFileSync(path.join(__dirname, '../routes', name), 'utf8');
    for (const name of ['finance.js', 'banquet-deposits.js']) {
        assert.match(read(name), /router\.use\(refreshAnalyticsAfterWrite\)/, name);
    }
    assert.match(read('analytics.js'), /analyticsCache: cache/);
});
