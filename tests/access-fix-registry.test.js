'use strict';

// Access audit 2026-12-11, stream S3: registry keys, relation metadata and
// payroll/finance export rights. See docs/audits/access-2026-12-11/STREAMS.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const registry = require('../config/permissionRegistry');
const { resolveCapability } = require('../services/accountAccessPolicy');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const FIXED_KEYS = Object.freeze({
    'hr.schedule.export': 'S1',
    'hr.schedule.scope.profession': 'S1',
    'hr.payroll.export': null,
    'finance.export': null,
    'payroll.adjustments.approve': 'S2',
    'hr.discipline.view': 'S2',
    'chat.channels.manage': 'S5',
    'chat.messages.moderate': 'S5',
    'hr.staff.blacklist.view': 'S2',
    'audit.action_log.view': 'S4',
    'hr.schedule.supervise': 'S4'
});

const allows = (user, key) => resolveCapability(user, key).allowed;

test('every action key named by the access-fix plan exists with a Ukrainian label', () => {
    for (const [key, stream] of Object.entries(FIXED_KEYS)) {
        const entry = registry.ACTION_PERMISSION_BY_KEY[key];
        assert.ok(entry, `${key}: missing`);
        assert.equal(entry.deprecated, false, `${key}: must be active`);
        assert.match(entry.label, /[А-Яа-яІіЇїЄєҐґ]/, `${key}: label must be Ukrainian`);
        assert.ok(['high', 'critical'].includes(entry.risk), `${key}: risk`);
        assert.equal(entry.accessFixStream, stream, `${key}: owning stream block`);
    }
});

test('access-fix marker blocks exist once each, in order, near the end of the action list', () => {
    const source = read('config/permissionRegistry.js');
    const listEnd = source.indexOf('function hrTab(');
    let cursor = 0;
    for (const stream of ['S1', 'S2', 'S4', 'S5', 'S6a', 'S7']) {
        for (const edge of ['begin', 'end']) {
            const marker = `// access-fix:${stream} — ${edge}`;
            const index = source.indexOf(marker);
            assert.ok(index > cursor, `${marker}: missing or out of order`);
            assert.equal(source.indexOf(marker, index + 1), -1, `${marker}: duplicated`);
            assert.ok(index < listEnd, `${marker}: must be inside ACTION_PERMISSIONS`);
            cursor = index;
        }
    }
});

test('default roles of the new keys preserve today\'s access', () => {
    const roles = key => [...registry.ACTION_PERMISSION_BY_KEY[key].defaultRoles].sort();
    assert.deepEqual(roles('hr.schedule.export'), [...registry.ACTION_PERMISSION_BY_KEY['hr.schedule.scope.business'].defaultRoles].sort());
    assert.deepEqual(roles('hr.payroll.export'), [...registry.ACTION_PERMISSION_BY_KEY['hr.payroll.view'].defaultRoles].sort());
    assert.deepEqual(roles('finance.export'), ['accountant', 'creator', 'director']);
    assert.deepEqual(roles('payroll.adjustments.approve'), ['creator', 'director', 'vice_director']);
    assert.deepEqual(roles('hr.discipline.view'), ['creator', 'director', 'hr', 'vice_director']);
    assert.deepEqual(roles('hr.staff.blacklist.view'), ['creator', 'director', 'hr', 'security', 'vice_director']);
    assert.deepEqual(roles('chat.channels.manage'), ['admin', 'creator', 'director']);
    assert.deepEqual(roles('chat.messages.moderate'), ['admin', 'creator', 'director']);
    assert.deepEqual(roles('audit.action_log.view'), ['admin', 'creator', 'director']);
    assert.deepEqual(roles('hr.schedule.supervise'), []);
});

test('reserved keys resolve from role presets but refuse per-user grants', () => {
    // Generic over whatever is still reserved: streams activate their keys one by one.
    const reserved = Object.keys(FIXED_KEYS).filter(key => registry.ACTION_PERMISSION_BY_KEY[key].status === 'reserved');
    for (const key of reserved) {
        const [presetRole] = registry.ACTION_PERMISSION_BY_KEY[key].defaultRoles;
        if (presetRole) {
            assert.equal(allows({ role: presetRole }, key), true, `${key}: role preset`);
            assert.equal(allows({ role: presetRole, action_denylist: [key] }, key), false, `${key}: deny wins`);
        }
        assert.equal(allows({ role: 'animator', action_allowlist: [key] }, key), false, `${key}: grant refused`);
    }
    // Active stream keys accept per-user grants again (S5 landed chat guards).
    assert.equal(allows({ role: 'animator', action_allowlist: ['chat.channels.manage'] }, 'chat.channels.manage'), true);
    assert.equal(allows({ role: 'admin', action_denylist: ['chat.messages.moderate'] }, 'chat.messages.moderate'), false);
});

test('payroll and finance exports use domain rights instead of export_data (AC-12)', () => {
    const payroll = read('routes/payroll.js');
    const finance = read('routes/finance.js');
    assert.doesNotMatch(payroll, /requireAction\('export_data'\)/);
    assert.doesNotMatch(finance, /requireAction\('export_data'\)/);
    assert.match(payroll, /router\.get\('\/export', requireAction\('hr\.payroll\.view'\), requireAction\('hr\.payroll\.export'\)/);
    assert.match(payroll, /router\.get\('\/export-xlsx', requireAction\('hr\.payroll\.view'\), requireAction\('hr\.payroll\.export'\)/);
    assert.match(finance, /const requireFinanceExport = requireAction\('finance\.export'\);/);

    for (const role of ['hr', 'accountant', 'director']) assert.equal(allows({ role }, 'hr.payroll.export'), true, role);
    for (const role of ['manager', 'admin']) assert.equal(allows({ role }, 'hr.payroll.export'), false, role);
    assert.equal(allows({ role: 'accountant' }, 'finance.export'), true);
    assert.equal(allows({ role: 'manager' }, 'finance.export'), false);

    // A stored export_data restriction is not silently discarded.
    assert.equal(allows({ role: 'accountant', action_denylist: ['export_data'] }, 'finance.export'), false);
    assert.equal(allows({ role: 'hr', action_denylist: ['export_data'] }, 'hr.payroll.export'), false);
    assert.equal(allows({ role: 'accountant', action_denylist: ['finance.export'] }, 'finance.export'), false);
});
