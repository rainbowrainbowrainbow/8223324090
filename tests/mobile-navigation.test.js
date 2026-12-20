'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initial, decision, validPolicy, register, KEY } = require('../services/mobileNavigation');
const { validateSettingKey } = require('../services/booking');

test('mobile defaults and individual exceptions leave account capabilities intact', () => {
    for (const role of ['admin','director','vice_director','manager','senior_manager']) {
        const user = Object.freeze({ id: 3, role, platformRole: role });
        assert.deepEqual(decision(user, initial), { userId: 3, enabled: true, manage: false });
        assert.equal(decision(user, { ...initial, users: { 3: false } }).enabled, false);
    }
    const staff = { id: 4, role: 'art_director' };
    assert.equal(decision(staff, initial).enabled, false);
    assert.equal(decision(staff, { ...initial, users: { 4: true } }).enabled, true);
    assert.equal(validateSettingKey(KEY), false);
});

test('only the platform owner with account management can change mobile policy', async () => {
    const owner = { id: 1, role: 'creator', platformRole: 'creator' };
    assert.equal(decision(owner, initial).manage, true);
    const routes = {};
    register({ get: (p,h) => { routes['GET'+p] = h; }, put: (p,h) => { routes['PUT'+p] = h; } },
        { query() { assert.fail('unauthorized query'); } }, () => {});
    for (const user of [{ ...owner, imp: true }, { ...owner, platformRole: 'manager' },
        { role: 'director', platformRole: 'director' }]) {
        for (const method of ['GET','PUT']) {
            let result;
            await routes[method + '/mobile-navigation/policy']({ user }, { set() {}, sendStatus(code) { result = code; } }, assert.fail);
            assert.equal(result, 403);
        }
    }
});

test('policy validates known roles and active account IDs with explicit boolean values', () => {
    const staff = [{ id: 1, role: 'creator' }, { id: 2, role: 'manager' }];
    assert.ok(validPolicy(initial, staff));
    assert.ok(validPolicy({ ...initial, users: { 2: false } }, staff));
    for (const users of [{ 2: 'false' }, { 1: true }, { 42: true }, [], { constructor: true }]) {
        assert.ok(!validPolicy({ ...initial, users }, staff));
    }
    for (const roles of [['unknown'], ['creator'], ['admin','admin']]) assert.ok(!validPolicy({ ...initial, roles }, staff));
});
