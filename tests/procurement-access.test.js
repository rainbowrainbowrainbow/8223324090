'use strict';

// Who buys for the park, who sees what it costs and who approves it.
// The decision of the owner: docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md
// The running app: tests/integration/park-procurement-access.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-procurement-access';

const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const { pageCapabilityDecision } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const policy = require('../services/suppliers/policy');

const allowed = (role, key, type = 'action') => resolveCapability({ role }, key, { type }).allowed;
const rolesWith = key => ROLE_HIERARCHY.filter(role => allowed(role, key)).sort();
const BUYERS = ['accountant', 'admin', 'art_director', 'creator', 'director', 'vice_director'];

test('the administrator, the accountant and the art director buy and see prices, a manager does neither', () => {
    assert.deepEqual(rolesWith(policy.MANAGE_RIGHT), BUYERS);
    assert.deepEqual(rolesWith(policy.MONEY_RIGHT), BUYERS, 'nobody buys blindly');
    for (const role of BUYERS) assert.equal(allowed(role, '/warehouse', 'page'), true, `${role} cannot open the page with the purchases`);
});

test('only the owner of the CRM and the director approve', () => {
    assert.deepEqual(rolesWith(policy.APPROVE_RIGHT), ['creator', 'director']);
});

test('purchase prices open no sum in the other sections', () => {
    for (const role of ['admin', 'art_director']) assert.equal(allowed(role, 'view_revenue'), false, role);
});

test('managers keep the stock, the art director and the accountant only look at it', () => {
    const options = { readOnlyRoles: ['accountant', 'art_director'] };
    const may = (user, method) => pageCapabilityDecision(user, '/warehouse', method, options).allowed;
    for (const role of ['manager', 'senior_manager', 'admin']) assert.deepEqual([may({ role }, 'GET'), may({ role }, 'POST')], [true, true], role);
    for (const role of ['accountant', 'art_director']) assert.deepEqual([may({ role }, 'GET'), may({ role }, 'POST')], [true, false], role);
    assert.equal(may({ role: 'art_director', extra_roles: ['admin'] }, 'POST'), true, 'a second role brings its own rights');
});
