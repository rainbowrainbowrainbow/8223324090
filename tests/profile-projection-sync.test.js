'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { createMutationLedger, shouldJoinInFlight, createCompletionGate } = require('../js/profile-projection-sync');

test('forced refresh never joins an older in-flight request', () => {
    assert.equal(shouldJoinInFlight({}, true), true);
    assert.equal(shouldJoinInFlight({ force: false }, true), true);
    assert.equal(shouldJoinInFlight({ force: true }, true), false);
    assert.equal(shouldJoinInFlight({}, false), false);
});

test('ledger reports tasks closed after a request started', () => {
    const ledger = createMutationLedger();
    ledger.recordDone(1);
    const startedAt = ledger.current();
    ledger.recordDone(2);
    ledger.recordDone('3');
    assert.deepEqual(ledger.doneSince(startedAt), ['2', '3']);
    assert.equal(ledger.hasChangedSince(startedAt), true);
    assert.equal(ledger.hasChangedSince(ledger.current()), false);
    assert.deepEqual(ledger.doneSince(ledger.current()), []);
});

test('reopening a task removes it from the re-apply list', () => {
    const ledger = createMutationLedger();
    const startedAt = ledger.current();
    ledger.recordDone(7);
    ledger.recordReopened(7);
    assert.deepEqual(ledger.doneSince(startedAt), []);
    assert.equal(ledger.hasChangedSince(startedAt), true);
});

test('ledger ignores empty ids', () => {
    const ledger = createMutationLedger();
    ledger.recordDone('');
    ledger.recordDone(null);
    assert.deepEqual(ledger.doneSince(0), []);
});

test('completion gate renders once, when the last overlapping completion finishes', () => {
    const gate = createCompletionGate();
    gate.begin();
    gate.begin();
    gate.begin();
    assert.equal(gate.finish(), false);
    assert.equal(gate.finish(), false);
    assert.equal(gate.finish(), true);
    assert.equal(gate.pending(), 0);
    gate.begin();
    assert.equal(gate.finish(), true, 'a lone completion renders immediately');
});

test('a failed completion flushes the render deferred by earlier ones', () => {
    const gate = createCompletionGate();
    gate.begin();
    gate.begin();
    assert.equal(gate.finish(), false);
    assert.equal(gate.abort(), true);
    gate.begin();
    assert.equal(gate.abort(), false, 'nothing was deferred');
    assert.equal(gate.pending(), 0);
});

test('profile page wires the stale-response guards', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'profile-page.js'), 'utf8');
    assert.match(source, /profileProjectionSync\.shouldJoinInFlight\(options, cabinetProjectionInFlightByPath\.has\(cacheKey\)\)/);
    assert.match(source, /reapplyCabinetLocalCompletions\(mutationsAtStart\)/);
    assert.match(source, /noteCabinetLocalMutation\(id, status\)/);
    const html = fs.readFileSync(path.join(__dirname, '..', 'profile.html'), 'utf8');
    assert.ok(html.indexOf('js/profile-projection-sync.js') !== -1 && html.indexOf('js/profile-projection-sync.js') < html.indexOf('js/profile-page.js'));
});
