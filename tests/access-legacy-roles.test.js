'use strict';

// AC-21/AC-37 follow-up: the legacy role hierarchy (LEGACY_ROLE_MAP, requireRole,
// requireMinRole) is gone. Every former role gate is a registry action whose default
// roles equal the roles that gate admitted, so effective access is unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { ROLE_HIERARCHY, ACTION_PERMISSIONS } = require('../config/permissionRegistry');
const { ACTION_PERMISSION_TEST_CONTRACTS } = require('../config/permissionTestContracts');
const auth = require('../middleware/auth');

const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

// The role sets the removed gates admitted (production 0.86.1, docs/access-baseline/effective.json
// roleGates before this change). 'admin' expanded to ADMIN_LEVEL, 'manager' to MANAGER_UP,
// 'user' to ADMIN_LEVEL plus instructors; creator always passed.
const MANAGER_UP = ['creator', 'director', 'vice_director', 'senior_manager', 'manager'];
const ADMIN_LEVEL = [...MANAGER_UP, 'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin'];
const EXPECTED = {
    'notes.use': ROLE_HIERARCHY,
    'gamification.play': ROLE_HIERARCHY,
    'chat.access': ROLE_HIERARCHY,
    'gamification.manage': ADMIN_LEVEL,
    'catalogs.manage': ADMIN_LEVEL,
    'warehouse.procurement.manage': ADMIN_LEVEL,
    'demo.manage': ADMIN_LEVEL,
    'sound.access': [...MANAGER_UP, 'art_director', 'admin'],
    'sound.manage': ADMIN_LEVEL,
    'tasks.ai_tools.use': [...ADMIN_LEVEL, 'senior_instructor', 'instructor'],
    'tasks.subtasks.manage': [...ADMIN_LEVEL, 'senior_instructor', 'instructor'],
    'backup.manage': ['creator', 'director'],
    'settings.advanced.manage': ['creator', 'director'],
    'hr.qa.multi_segment.run': ['creator', 'director'],
    'business_cards.manage': ['creator', 'director', 'vice_director', 'art_director'],
    'business_cards.delete': ['creator', 'director'],
    'business_cards.social_rules.manage': ['creator', 'director', 'art_director'],
    'content.posts.review': ['creator', 'director', 'vice_director', 'art_director'],
    'content.templates.manage': ['creator', 'director', 'art_director'],
    'content.accounts.manage': ['creator', 'director'],
    'marketing.ai.generate': ['creator', 'director', 'vice_director', 'art_director', 'marketer'],
    'marketing.publish': ['creator', 'director', 'vice_director', 'art_director'],
    'marketing.publish_scheduled': ['creator', 'director'],
    'scripts.manage': ['creator', 'director', 'vice_director', 'senior_manager'],
    'analytics.view': MANAGER_UP,
    'reports.view': MANAGER_UP,
    'tasks.work_queue.view': MANAGER_UP,
    'omnichannel.connections.manage': MANAGER_UP,
    'omnichannel.lead_assistant.use': [...MANAGER_UP, 'marketer'],
    'omnichannel.replies.supervise': MANAGER_UP,
    'leads.substitution.manage': [...MANAGER_UP, 'marketer'],
    'support.retention.run': MANAGER_UP,
    'workers.manage': MANAGER_UP,
    'finance.access': ['creator', 'director', 'accountant'],
    'finance.accounts.manage': ADMIN_LEVEL,
    'leads.product_requests.view': ['creator'],
    'products.menu_image.reconcile': ['creator']
};

const legacyEntries = ACTION_PERMISSIONS.filter(entry => entry.accessFixStream === 'legacy-roles');

function runGuard(guard, user) {
    let status = null;
    let passed = false;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    guard({ user, method: 'POST', headers: {}, query: {}, body: {} }, res, () => { passed = true; });
    return { passed, status };
}

test('legacy role helpers are removed from middleware/auth', () => {
    assert.equal(auth.requireRole, undefined);
    assert.equal(auth.requireMinRole, undefined);
    assert.equal(auth.userMaxRoleLevel, undefined);
    assert.doesNotMatch(read('middleware/auth.js'), /LEGACY_ROLE_MAP\s*=|function requireRole|function requireMinRole/);
});

test('no requireRole/requireMinRole call is left in server code', () => {
    const dirs = ['routes', 'services', 'middleware'];
    const files = ['server.js', ...dirs.flatMap(dir => fs.readdirSync(path.join(ROOT, dir))
        .filter(name => name.endsWith('.js')).map(name => `${dir}/${name}`))];
    for (const file of files) {
        const code = read(file).split(/\r?\n/).filter(line => !/^\s*(\/\/|\*)/.test(line)).join('\n');
        assert.doesNotMatch(code, /\brequire(Role|MinRole)\s*\(/, file);
    }
});

test('every former role gate has a registry action with the exact former role set', () => {
    assert.deepEqual(legacyEntries.map(entry => entry.key).sort(), Object.keys(EXPECTED).sort());
    for (const [key, roles] of Object.entries(EXPECTED)) {
        const granted = ROLE_HIERARCHY.filter(role => auth.canUseAction({ role }, key));
        assert.deepEqual(granted.sort(), [...new Set(roles)].sort(), key);
        assert.ok(ACTION_PERMISSION_TEST_CONTRACTS[key], `${key}: executable contract`);
    }
});

test('each legacy action is enforced where its registry entry says', () => {
    for (const entry of legacyEntries) {
        for (const consumer of entry.apiConsumers) {
            assert.ok(read(consumer.file).includes(`requireAction('${entry.key}')`), `${entry.key}: ${consumer.file}`);
        }
        for (const consumer of entry.backendConsumers.filter(item => item.enforces)) {
            assert.ok(read(consumer.file).includes(consumer.symbol), `${entry.key}: ${consumer.file}`);
        }
    }
    // Both backup entry points (router and the restore pre-parser) use the same action.
    assert.match(read('routes/backup.js'), /router\.use\(requireAction\('backup\.manage'\)\)/);
    assert.match(read('server.js'), /const backupRestorePreParserGuard = requireAction\('backup\.manage'\);/);
});

test('former role gates return 403 outside the role set and pass inside it', () => {
    const cases = [
        ['catalogs.manage', 'hr', 'animator'],
        ['tasks.ai_tools.use', 'instructor', 'head_chef'],
        ['workers.manage', 'manager', 'admin'],
        ['scripts.manage', 'senior_manager', 'manager'],
        ['finance.access', 'accountant', 'senior_manager'],
        ['leads.product_requests.view', 'creator', 'director']
    ];
    for (const [key, inside, outside] of cases) {
        assert.equal(runGuard(auth.requireAction(key), { role: inside }).passed, true, `${key}: ${inside}`);
        const denied = runGuard(auth.requireAction(key), { role: outside });
        assert.equal(denied.passed, false, `${key}: ${outside}`);
        assert.equal(denied.status, 403, `${key}: ${outside} gets 403`);
    }
});

test('access is now editable per account: explicit allow and explicit deny apply', () => {
    const allowed = runGuard(auth.requireAction('catalogs.manage'), { role: 'animator', actionAllowlist: ['catalogs.manage'] });
    assert.equal(allowed.passed, true);
    const deniedByOverride = runGuard(auth.requireAction('catalogs.manage'), { role: 'admin', actionDenylist: ['catalogs.manage'] });
    assert.equal(deniedByOverride.status, 403);
});

test('substitution services check registry actions instead of role lists', () => {
    const sources = read('services/staffSubstitutionSources.js');
    assert.match(sources, /requireSourceAction\(actor, procurement \? 'warehouse\.procurement\.manage' : 'leads\.substitution\.manage'\)/);
    assert.match(read('services/staffSubstitutionReply.js'), /resolveCapability\(actor, 'omnichannel\.replies\.supervise'/);
});
