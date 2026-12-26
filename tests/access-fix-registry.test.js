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
    'chat.announcements.post': 'S5',
    'chat.mentions.urgent': 'S5',
    'chat.summary.generate': 'S5',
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
    assert.deepEqual(roles('chat.announcements.post'), ['admin', 'creator', 'director', 'senior_manager']);
    assert.deepEqual(roles('chat.mentions.urgent'), ['admin', 'creator', 'director', 'senior_manager']);
    assert.deepEqual(roles('chat.summary.generate'), ['creator', 'director']);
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
    // S4 activated hr.schedule.supervise (AC-18): per-user grants now apply to it.
    assert.equal(allows({ role: 'director', action_allowlist: ['hr.schedule.supervise'] }, 'hr.schedule.supervise'), true);
    assert.equal(allows({ role: 'director' }, 'hr.schedule.supervise'), false);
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

test('impliedBy, dependsOn and narrowedBy are normalized, reference real keys and are exposed in the catalog', () => {
    const { buildCapabilityCatalog } = require('../services/accountAccessPolicy');
    const catalog = buildCapabilityCatalog();
    for (const entry of registry.ACTION_PERMISSIONS) {
        for (const field of ['impliedBy', 'dependsOn', 'narrowedBy']) {
            assert.ok(Array.isArray(entry[field]) && Object.isFrozen(entry[field]), `${entry.key}.${field}: frozen array`);
            assert.equal(new Set(entry[field]).size, entry[field].length, `${entry.key}.${field}: unique`);
            assert.equal(entry[field].includes(entry.key), false, `${entry.key}.${field}: no self reference`);
        }
        for (const key of [...entry.impliedBy, ...entry.dependsOn]) {
            assert.ok(registry.ACTION_PERMISSION_BY_KEY[key]?.deprecated === false, `${entry.key}: ${key} must be an active action`);
        }
        for (const key of entry.narrowedBy) {
            assert.ok(key.startsWith('data:') || registry.ACTION_PERMISSION_BY_KEY[key], `${entry.key}: narrowedBy ${key} must be an action or data:<name>`);
        }
        if (entry.deprecated) continue;
        assert.deepEqual(catalog.actionImpliedBy[entry.key], entry.impliedBy);
        assert.deepEqual(catalog.actionDependsOn[entry.key], entry.dependsOn);
        assert.deepEqual(catalog.actionNarrowedBy[entry.key], entry.narrowedBy);
    }
});

test('AC-27: hr.staff.manage implies hr.staff.create and hr.staff.profile.edit; an explicit deny still wins', () => {
    for (const key of ['hr.staff.create', 'hr.staff.profile.edit']) {
        assert.deepEqual([...registry.ACTION_PERMISSION_BY_KEY[key].impliedBy], ['hr.staff.manage']);
        const implied = resolveCapability({ role: 'admin' }, key);
        assert.equal(implied.allowed, true, key);
        assert.equal(implied.source, 'implied');
        assert.equal(implied.impliedBy, 'hr.staff.manage');
        assert.equal(implied.sourceRole, 'admin');
        assert.equal(allows({ role: 'animator', action_allowlist: ['hr.staff.manage'] }, key), true, `${key} via delegated manage`);
        assert.equal(allows({ role: 'admin', action_denylist: [key] }, key), false, `${key} explicit deny wins`);
        assert.equal(allows({ role: 'hr', action_denylist: ['hr.staff.manage'] }, key), false, `${key} denied manage implies nothing`);
        assert.equal(allows({ role: 'animator' }, key), false, `${key} default deny`);
    }
});

test('AC-14 C: vice_director and hr approve installments and confirm payroll payments again', () => {
    for (const key of ['approve_payroll_installment', 'confirm_payroll_payment']) {
        for (const role of ['creator', 'director', 'vice_director', 'hr', 'accountant']) assert.equal(allows({ role }, key), true, `${role} ${key}`);
        for (const role of ['senior_manager', 'manager', 'admin']) assert.equal(allows({ role }, key), false, `${role} ${key}`);
    }
    for (const key of ['reverse_payroll_payment', 'close_payroll_period']) {
        for (const role of ['vice_director', 'hr']) assert.equal(allows({ role }, key), false, `${role} ${key} unchanged`);
    }
});

test('AC-17 B: accountant pages and task scope are restored; other roles are unchanged', () => {
    const restored = ['/maysternya-doli', '/center', '/art', '/content', '/designer', '/designs', '/hermes-studio',
        '/graduation', '/warehouse', '/training', '/demo', '/programs', '/checkin', '/omni', '/sound',
        '/sales-funnel', '/report-agent'];
    for (const page of restored) assert.equal(resolveCapability({ role: 'accountant' }, page, { type: 'page' }).allowed, true, page);
    assert.equal(allows({ role: 'accountant' }, 'tasks.scope.business'), true);
    const { getPermissions } = require('../config/roles');
    assert.equal(getPermissions({ role: 'accountant' }).taskVisibility, 'all');
    // Not part of the decision: task/booking deletion stays where 30d3f9ed6 left it.
    for (const role of ['accountant', 'manager', 'admin', 'hr']) assert.equal(allows({ role }, 'tasks.delete'), false, `${role} tasks.delete`);
    for (const role of ['accountant', 'hr', 'art_director', 'marketer', 'it_specialist']) {
        for (const key of ['create_booking', 'edit_booking', 'delete_booking']) assert.equal(allows({ role }, key), false, `${role} ${key}`);
    }
    assert.deepEqual([...registry.ACTION_PERMISSION_BY_KEY['tasks.scope.business'].defaultRoles].sort(),
        ['accountant', 'creator', 'director', 'senior_manager', 'vice_director']);
});

test('AC-11 A: permission payload returns canonical action overrides so the session fingerprint stays stable', () => {
    const { normalizeActionOverrideList } = require('../services/accountAccessPolicy');
    assert.deepEqual(normalizeActionOverrideList(['manage_payroll_accrual', 'view_payroll', 'hr.schedule.manage']),
        ['hr.payroll.manage', 'hr.payroll.view', 'hr.schedule.manage']);
    const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
    const route = source.slice(source.indexOf("router.get('/permissions'"), source.indexOf("router.post('/impersonate'"));
    assert.match(route, /actionAllowlist: normalizeActionOverrideList\(/);
    assert.match(route, /actionDenylist: normalizeActionOverrideList\(/);
});
