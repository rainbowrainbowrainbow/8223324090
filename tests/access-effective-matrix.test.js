'use strict';

// AC-36 / AC-37 guardrail: declared (registry) vs effective (real narrowers) access.
// Regenerate the snapshot with `npm run access:snapshot`; trim the allowlist with
// `npm run access:snapshot -- --allowlist`. See docs/access-decisions/README.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const matrixLib = require('../scripts/lib/effective-access-matrix');
const eff = require('../services/effectiveAccessMatrix');

let matrixPromise = null;
function matrix() {
    if (!matrixPromise) matrixPromise = matrixLib.computeMatrix();
    return matrixPromise;
}

test('every declared != effective cell is allowlisted with an audit id or declared via registry narrowedBy', async t => {
    const allowlist = matrixLib.readJson(matrixLib.ALLOWLIST_FILE);
    assert.ok(allowlist, 'docs/access-baseline/effective-allowlist.json must exist');
    const result = matrixLib.compareWithAllowlist(await matrix(), allowlist);
    for (const warning of result.warnings) t.diagnostic(`warn: ${warning}`);
    assert.deepEqual(result.failures, [], `New access gaps:\n${result.failures.join('\n')}`);
});

test('allowlist entries name an owner decision that exists in docs/access-decisions', () => {
    const allowlist = matrixLib.readJson(matrixLib.ALLOWLIST_FILE);
    const ids = new Set([...Object.values(allowlist.gaps), ...Object.values(allowlist.roleGates)].map(entry => entry.ac));
    for (const id of ids) {
        assert.ok(fs.existsSync(path.join(matrixLib.DECISIONS_DIR, `${id}.md`)), `missing docs/access-decisions/${id}.md`);
    }
});

test('committed effective snapshot is current (drift warns; release notes read the diff)', async t => {
    const committed = matrixLib.readJson(matrixLib.SNAPSHOT_FILE);
    assert.ok(committed, 'docs/access-baseline/effective.json must exist: run npm run access:snapshot');
    assert.equal(committed.schema, 'eventgenix.effective-access.v1');
    const current = matrixLib.snapshotFrom(await matrix());
    const diff = matrixLib.diffSnapshots(committed, current);
    if (diff.gained.length || diff.lost.length || diff.changed.length) {
        t.diagnostic('effective.json is stale: run npm run access:snapshot and record the decision behind any change.');
        for (const line of matrixLib.accessChangesMarkdown(diff).split('\n').filter(Boolean)) t.diagnostic(line);
    }
});

test('every owner-decision record in docs/access-decisions has the required fields', () => {
    const files = fs.readdirSync(matrixLib.DECISIONS_DIR).filter(name => name.endsWith('.md') && name !== 'README.md');
    assert.ok(files.length >= 38, 'the 2026-12-11 audit decisions are seeded');
    for (const file of files) {
        const text = fs.readFileSync(path.join(matrixLib.DECISIONS_DIR, file), 'utf8');
        assert.match(text, /^- Decided: \d{4}-\d{2}-\d{2}, by /m, `${file}: date and decider`);
        assert.match(text, /^## Decision$/m, `${file}: decision section`);
    }
});

test('a test expecting 403 for a registry-granted role cites docs/access-decisions/<id>.md', () => {
    const allowlist = matrixLib.readJson(matrixLib.FORBIDDEN_TEST_ALLOWLIST_FILE, { tests: {} });
    const findings = matrixLib.forbiddenTestFindings();
    const violations = findings.filter(finding => (!finding.references.length && !allowlist.tests[finding.id])
        || finding.missing.length);
    assert.deepEqual(violations.map(finding => `${finding.id} (granted: ${finding.granted.join(' ')}`
        + `${finding.missing.length ? `; missing ${finding.missing.join(', ')}` : ''})`), [],
    'Expecting 403 where the registry grants access codifies a narrowing: cite the owner decision file.');
});

test('the 403 rule detects an uncited narrowing and accepts a cited one', () => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'access-403-'));
    try {
        fs.writeFileSync(path.join(dir, 'sample.test.js'), [
            "test('hr cannot export', () => { const user = { role: 'hr' }; check('hr.reports.export'); assert.equal(res.status, 403); });",
            "test('admin narrowed by decision', () => { // docs/access-decisions/AC-12.md",
            "  const user = { role: 'admin' }; check('hr.reports.export'); assert.equal(res.status, 403); });"
        ].join('\n'));
        const findings = matrixLib.forbiddenTestFindings({ testsDir: dir });
        assert.equal(findings.length, 2);
        assert.deepEqual(findings[0].references, []);
        assert.deepEqual(findings[1].references, ['AC-12']);
        assert.deepEqual(findings[1].missing, []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('forbidden-test allowlist only lists tests that still match', () => {
    const allowlist = matrixLib.readJson(matrixLib.FORBIDDEN_TEST_ALLOWLIST_FILE, { tests: {} });
    const current = new Set(matrixLib.forbiddenTestFindings().filter(finding => !finding.references.length).map(finding => finding.id));
    const stale = Object.keys(allowlist.tests).filter(id => !current.has(id));
    for (const id of stale) console.warn(`warn: forbidden-test allowlist entry no longer matches, trim it: ${id}`);
});

test('comparison: new gap fails, fixed allowlisted gap warns, shrinking an allowlisted gap fails', () => {
    const base = { routeChains: {}, roleGates: {}, gaps: {} };
    const allowlist = { gaps: { 'schedule.plan|admin|admin|membership': { ac: 'AC-01', declared: 'business', effective: 'profession:admin' } },
        roleGates: { 'routes/x.js|GET /|requireRole(\'admin\')': { ac: 'AC-21', expanded: ['hr'], narrowed: [] } } };

    const fresh = matrixLib.compareWithAllowlist({ ...base, gaps: {
        'schedule.plan|hr|admin|membership': { declared: 'business', effective: 'team:none', ac: 'AC-03', narrowedBy: null } } }, allowlist);
    assert.equal(fresh.failures.length, 1);
    assert.match(fresh.failures[0], /new gap schedule\.plan\|hr/);
    assert.ok(fresh.warnings.some(message => /now passes/.test(message)));

    const shrunk = matrixLib.compareWithAllowlist({ ...base, gaps: {
        'schedule.plan|admin|admin|membership': { declared: 'business', effective: 'team:none', ac: 'AC-01', narrowedBy: null } } }, allowlist);
    assert.match(shrunk.failures.join('\n'), /effective access shrank/);

    const declared = matrixLib.compareWithAllowlist({ ...base, gaps: {
        'schedule.plan|hr|admin|membership': { declared: 'business', effective: 'team:none', ac: 'AC-03', narrowedBy: 'hr.schedule.manage' } } }, allowlist);
    assert.equal(declared.failures.length, 0, 'narrowedBy in the registry declares the narrowing');

    const gates = matrixLib.compareWithAllowlist({ ...base, roleGates: {
        'routes/x.js|GET /|requireRole(\'admin\')': { effective: ['admin', 'hr', 'manager'], expanded: ['hr', 'manager'], narrowed: [] } } },
    allowlist);
    assert.match(gates.failures.join('\n'), /lets in roles the literal does not name: manager/);
});

test('no requireRole/requireMinRole gate is left in routes (legacy role hierarchy removed)', async () => {
    const gates = (await matrix()).roleGates;
    assert.deepEqual(Object.keys(gates), []);
    const auth = require('../middleware/auth');
    assert.equal(auth.requireRole, undefined);
    assert.equal(auth.requireMinRole, undefined);
    // The former requireRole('admin', 'user') gate keeps its role set through the registry action.
    const dedup = matrixLib.routeChain({ file: 'routes/tasks.js', method: 'GET', path: '/dedup-report' });
    assert.ok(dedup.gates.some(gate => gate.kind === 'action' && gate.key === 'tasks.ai_tools.use'));
    assert.ok(eff.allowed({ role: 'instructor' }, 'tasks.ai_tools.use'), "former 'user' expansion kept instructors");
    assert.ok(!eff.allowed({ role: 'head_chef' }, 'tasks.ai_tools.use'));
});

test('route guard chains are read from source, including constants bound to guards', () => {
    const finance = matrixLib.routeChain({ file: 'routes/finance.js', method: 'GET', path: '/export' });
    assert.equal(finance.found, true);
    assert.ok(finance.gates.some(gate => gate.kind === 'action' && gate.key === 'finance.export'),
        'a const bound to requireAction(...) is resolved');
    assert.ok(finance.gates.some(gate => gate.kind === 'action' && gate.key === 'finance.access'), 'router.use(requireAction(...)) applies');
    assert.deepEqual(matrixLib.resolveRoleList("'a', ...ANY_ROLE", 'routes/finance.js').includes('waiter'), true);
    assert.equal(matrixLib.resolveRoleList('...SOME_IMPORTED_LIST', 'routes/finance.js'), null);
});

test('synthetic profile DB reproduces the schedule narrowers per profile count and mode', async () => {
    const membership = eff.membershipUser('manager');
    assert.equal(await eff.effectiveScheduleScope(eff.createSyntheticProfileDb([]), membership), 'team:none');
    const single = await eff.effectiveScheduleScope(eff.createSyntheticProfileDb(['manager']), membership);
    assert.match(single, /^(team:structure_node|profession:)/);
    const compat = eff.compatibilityUser('manager');
    assert.equal(eff.declaredScheduleScope(compat), eff.declaredScheduleScope(membership));
    assert.equal(await eff.effectiveScheduleScope(eff.createSyntheticProfileDb([]), eff.membershipUser('waiter')), 'read');
});

test('release helper renders «Зміни доступу» from a snapshot diff', () => {
    const before = { cells: { 'schedule.plan|admin|admin|membership': 'business=>profession:admin', 'export.payroll|hr|none|membership': 'true=>true' },
        roleGates: { 'routes/x.js|GET /|requireRole(\'admin\')': 'admin,hr' } };
    const after = { cells: { 'schedule.plan|admin|admin|membership': 'business=>business', 'export.payroll|hr|none|membership': 'true=>false' },
        roleGates: { 'routes/x.js|GET /|requireRole(\'admin\')': 'admin' } };
    const diff = matrixLib.diffSnapshots(before, after);
    assert.equal(diff.gained.length, 1);
    assert.equal(diff.lost.length, 2);
    const markdown = matrixLib.accessChangesMarkdown(diff);
    assert.match(markdown, /^## Зміни доступу/);
    assert.match(markdown, /Отримали доступ/);
    assert.match(markdown, /Графік: план: profession:admin → business: admin \(профіль admin\)/);
    assert.match(markdown, /Втратили доступ/);
    assert.match(matrixLib.accessChangesMarkdown(matrixLib.diffSnapshots(before, before)), /Без змін/);
    // A role literal replaced by a registry action is reported apart, not as lost access.
    const retired = matrixLib.diffSnapshots(before, { ...before, roleGates: {} });
    assert.equal(retired.lost.length, 0);
    assert.deepEqual(retired.retiredGates, ["routes/x.js|GET /|requireRole('admin')"]);
    assert.match(matrixLib.accessChangesMarkdown(retired), /Перевірку за роллю прибрано \(1 маршрутів\).*routes\/x\.js \(1\)/);
});

test('baseline account audit reports effective narrowing from the real resolvers', async () => {
    const { auditAccountEffective } = require('../services/baselineAccessAudit');
    const { buildMembershipAccess } = require('../services/businessMembership');
    const access = buildMembershipAccess({}, [{ business_context: 'event_genix', business_id: 1, organization_id: 1,
        role: 'manager', is_active: true, organization_membership_active: true, business_status: 'active',
        organization_status: 'active' }], 'event_genix');
    const report = await auditAccountEffective({ user: { id: 8, role: 'manager' }, access,
        profiles: [{ profession: 'admin' }, { profession: 'waiter' }] });
    assert.equal(report.effectiveScopes.schedulePlan.declared, 'team');
    assert.ok(report.effectiveScopes.schedulePlan.effective, 'effective scope is classified');
    assert.ok(Array.isArray(report.declaredNotEffective));
    assert.equal(report.automaticFix, false);
});

test('hardcoded-role ratchet catches each pattern and ignores non-role sets', () => {
    const { scanText, compare, countByFile } = require('../scripts/check-hardcoded-roles');
    const sample = [
        "router.get('/x', requireRole('admin'), handler);",
        "router.get('/y', requireMinRole('manager'), handler);",
        "if (['creator', 'director'].includes(req.user.role)) {}",
        "if (req.user.role === 'admin') {}",
        "const ROLES = new Set(['creator', 'director', 'hr']);",
        "const STATUSES = new Set(['todo', 'done']);",
        '// requireRole(\'admin\') in a comment is ignored'
    ].join('\n');
    const findings = scanText('routes/sample.js', sample);
    assert.deepEqual(findings.map(finding => finding.kind).sort(),
        ['includes-role', 'requireMinRole', 'requireRole', 'role-compare', 'role-set']);
    const allowed = { files: countByFile(findings.slice(1)) };
    const result = compare(findings, allowed);
    assert.equal(result.failures.length, 1, 'an occurrence beyond the allowlist fails');
    assert.equal(compare(findings.slice(1), { files: countByFile(findings) }).trimmable.length, 1);
});
