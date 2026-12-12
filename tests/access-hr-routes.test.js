'use strict';

// Access audit 2026-12-11, stream S2: AC-10, AC-12, AC-13, AC-25, AC-27 (and AC-05 wiring).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    resolveStaffOperation,
    impliedByKeys,
    canDeleteStaff,
    canImportStaff,
    canReadAttendance,
    requireStaffCapability,
    bodyTouchesSelfScopeFields,
    isOwnStaffCard,
    isOwnAccount
} = require('../services/staffOperationAccess');
const { canUseAction } = require('../middleware/auth');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function runGuard(guard, user) {
    let statusCode = 200;
    let payload = null;
    let nextCalled = false;
    const res = {
        status(code) { statusCode = code; return this; },
        json(body) { payload = body; return this; }
    };
    guard({ user }, res, () => { nextCalled = true; });
    return { nextCalled, statusCode, payload };
}

test('AC-27: staff operation implications come from the registry impliedBy', () => {
    assert.ok(impliedByKeys('hr.staff.create').includes('hr.staff.manage'));
    assert.ok(impliedByKeys('hr.staff.profile.edit').includes('hr.staff.manage'));
    const hr = { id: 11, role: 'hr' };
    assert.equal(resolveStaffOperation(hr, 'hr.staff.profile.edit'), 'hr.staff.manage');
    assert.equal(resolveStaffOperation(hr, 'hr.staff.create'), 'hr.staff.manage');
    const deniedHr = { id: 12, role: 'hr', action_denylist: ['hr.staff.profile.edit'] };
    assert.equal(resolveStaffOperation(deniedHr, 'hr.staff.profile.edit'), null, 'explicit deny beats implication');
    const delegated = { id: 13, role: 'animator', action_allowlist: ['hr.staff.profile.edit'] };
    assert.equal(resolveStaffOperation(delegated, 'hr.staff.profile.edit'), 'hr.staff.profile.edit');
    assert.equal(resolveStaffOperation({ id: 14, role: 'animator' }, 'hr.staff.profile.edit'), null);
});

test('AC-27: one guard per resource for delete, import and attendance read', () => {
    for (const role of ['creator', 'director', 'hr']) {
        const user = { id: 20, role };
        assert.equal(canDeleteStaff(user), canUseAction(user, 'hr.staff.manage'), `${role} delete`);
        assert.equal(canImportStaff(user), Boolean(resolveStaffOperation(user, 'hr.staff.create')), `${role} import`);
        assert.equal(canReadAttendance(user), canUseAction(user, 'hr.attendance.view'), `${role} attendance`);
    }
    const animator = { id: 21, role: 'animator' };
    assert.equal(canDeleteStaff(animator), false);
    assert.equal(canImportStaff(animator), false);
    const denied = runGuard(requireStaffCapability(canDeleteStaff, 'nope'), animator);
    assert.equal(denied.nextCalled, false);
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.payload.code, 'HR_CAPABILITY_REQUIRED');
    assert.equal(runGuard(requireStaffCapability(canDeleteStaff, 'nope'), { id: 22, role: 'director' }).nextCalled, true);

    const staffRoutes = read('routes/staff.js');
    const hrRoutes = read('routes/hr.js');
    assert.match(staffRoutes, /router\.delete\('\/:id', requireStaffCapability\(canDeleteStaff,/);
    assert.match(hrRoutes, /router\.delete\('\/staff\/:id', requireStaffCapability\(canDeleteStaff,/);
    assert.match(staffRoutes, /const requireStaffExcelImportRole = requireStaffCapability\(canImportStaff,/);
    assert.match(staffRoutes, /router\.get\('\/attendance', requireAction\('hr\.attendance\.view'\)/);
    assert.match(hrRoutes, /return \[isRead \? 'hr\.attendance\.view' : 'hr\.schedule\.manage'\];/);
    assert.doesNotMatch(staffRoutes, /requireRole\('creator', 'director'\)/);
});

test('AC-27: /api/employees uses hr.staff.manage, account links still need manage_accounts', () => {
    const employees = read('routes/employees.js');
    assert.match(employees, /router\.use\(requireAction\('hr\.staff\.manage'\)\);/);
    assert.doesNotMatch(employees, /requireRole\(/);
    assert.match(employees, /function ensureActorCanManageAccountId[\s\S]*?ensureManageAccounts\(actor\);[\s\S]*?isOwnAccount\(actor, userId\)/);
});

test('AC-10: scope-defining fields and own-card detection', async () => {
    assert.equal(bodyTouchesSelfScopeFields({ phone: '1' }), false);
    for (const field of ['role_type', 'roleType', 'secondary_professions', 'secondaryProfessions', 'company_structure_node_id', 'companyStructureNodeId']) {
        assert.equal(bodyTouchesSelfScopeFields({ [field]: null }), true, field);
    }
    const calls = [];
    const db = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ own_card: params[1] === 5 }] }; } };
    assert.equal(await isOwnStaffCard(db, { id: 3 }, 5), true);
    assert.equal(await isOwnStaffCard(db, { id: 3 }, '6'), false);
    assert.equal(await isOwnStaffCard(db, { id: null }, 5), false);
    assert.equal(calls.length, 2);
    assert.match(calls[0].sql, /employee_profiles[\s\S]*user_id = \$1 AND staff_id = \$2 AND is_active IS TRUE/);
    assert.equal(isOwnAccount({ id: 7 }, '7'), true);
    assert.equal(isOwnAccount({ id: 7 }, 8), false);
    assert.equal(isOwnAccount({}, undefined), false);
});

test('AC-10: both staff paths refuse own scope-field changes, account links refuse self', () => {
    const hrRoutes = read('routes/hr.js');
    const staffRoutes = read('routes/staff.js');
    assert.match(hrRoutes, /\(roleTypeChanged \|\| secondaryChanged \|\| structureChanged\) && await isOwnStaffCard\(pool, req\.user, req\.params\.id\)/);
    assert.match(hrRoutes, /professionsChanged && await isOwnStaffCard\(client, req\.user, req\.params\.id\)/);
    assert.match(hrRoutes, /await isOwnStaffCard\(client, req\.user, staff\.id\)[\s\S]{0,200}STAFF_SELF_SCOPE_EDIT_FORBIDDEN/);
    assert.match(staffRoutes, /changed && await isOwnStaffCard\(client, req\.user, req\.params\.id\)\) return selfScopeForbidden\(res\)/);
    assert.match(staffRoutes, /isOwnAccount\(req\.user, targetAccount\.id\)\) throw accountManagementError\(SELF_SCOPE_ERROR\)/);
    assert.match(staffRoutes, /targetAccounts\.some\(account => isOwnAccount\(req\.user, account\.id\)\)/);
});

test('AC-12: HR report export needs only hr.reports.export', () => {
    const hrRoutes = read('routes/hr.js');
    assert.match(hrRoutes, /router\.get\('\/report\/export', requireAction\('hr\.reports\.export'\)/);
    assert.doesNotMatch(hrRoutes, /requireAction\('export_data'\)/);
    const hrPage = read('js/hr-page.js');
    assert.match(hrPage, /function canExportHrReports\(\) \{\s*return canUseHrCapability\('hr\.reports\.export'\);\s*\}/);
});

test('AC-13: payroll adjustment approval and discipline log use registry actions', () => {
    const hrRoutes = read('routes/hr.js');
    assert.match(hrRoutes, /router\.put\('\/salary\/adjustment\/:id\/approve', requireAction\('payroll\.adjustments\.approve'\)/);
    assert.match(hrRoutes, /router\.put\('\/salary\/adjustment\/:id\/reject', requireAction\('payroll\.adjustments\.approve'\)/);
    assert.match(hrRoutes, /router\.get\('\/discipline-log', requireAction\('hr\.discipline\.view'\)/);
    assert.match(hrRoutes, /router\.get\('\/depremium-summary', requireAction\('hr\.discipline\.view'\)/);
    assert.doesNotMatch(hrRoutes, /requireRole\('creator', 'director', 'vice_director'/);
    // The router-level contract resolves the same keys, so a delegated grant is enough.
    assert.match(hrRoutes, /\(\?:approve\|reject\)\$\/\.test\(routePath\)\) return \['payroll\.adjustments\.approve'\]/);
    assert.match(hrRoutes, /routePath\.startsWith\('\/discipline-log'\) \|\| routePath === '\/depremium-summary'\) return \['hr\.discipline\.view'\]/);
});

test('AC-25: blacklist bucket and reasons are filtered on the server', () => {
    const hrRoutes = read('routes/hr.js');
    assert.match(hrRoutes, /function canViewHrBlacklist\(user\) \{\s*return canUseAction\(user, 'hr\.staff\.blacklist\.view'\);/);
    assert.match(hrRoutes, /if \(!canViewHrBlacklist\(req\.user\)\) \{\s*conds\.push\(`COALESCE\(hr_pool_status, 'core'\) <> 'blacklisted'`\);/);
    assert.match(hrRoutes, /res\.json = payload => sendBlacklistSafeJson\(stripHrBlacklistFields\(payload\)\);/);
    assert.match(hrRoutes, /status === 'blacklisted' && !canViewHrBlacklist\(req\.user\)[\s\S]{0,200}HR_BLACKLIST_VIEW_REQUIRED/);
    const hrPage = read('js/hr-page.js');
    assert.match(hrPage, /bucketId === 'blacklist' && !canUseHrCapability\('hr\.staff\.blacklist\.view', user\)\) return false;/);
});

test('AC-05: attendance, shifts, leave and Today buttons use the shared schedule scope resolver', () => {
    const hrRoutes = read('routes/hr.js');
    assert.match(hrRoutes, /const \{ canWriteScheduleTargets, loadLockedStaffScheduleScope, loadStaffScheduleScope \} = require\('\.\.\/services\/staffScheduleScope'\);/);
    assert.doesNotMatch(hrRoutes, /loadLockedTeamScheduleScope|\{ attendance: true \}/);
    assert.match(hrRoutes, /async function canWriteHrScheduleRequest[\s\S]*?loadStaffScheduleScope\(pool, req\.user\)[\s\S]*?canWriteScheduleTargets\(scope, ids\)/);
    assert.match(hrRoutes, /allowedTargets = await canWriteHrScheduleRequest\(req, routePath\)/);
    assert.match(hrRoutes, /const scope = await loadLockedStaffScheduleScope\(client, req\.user, \[staffId\]\);/);
    assert.match(hrRoutes, /can_clock: canWriteScheduleTargets\(attendanceScope, \[s\.id\]\)/);
    const hrPage = read('js/hr-page.js');
    assert.match(hrPage, /if \(ctx\.canClock && !ctx\.historical && item\.can_clock !== false\)/);
});
