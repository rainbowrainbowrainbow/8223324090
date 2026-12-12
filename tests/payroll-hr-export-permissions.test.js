'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { canUseAction, requireAction } = require('../middleware/auth');

const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function runActionGuards(user, actions) {
    let cursor = 0;
    let handlerCalled = false;
    let response = null;
    const req = { user };
    const res = {
        status(statusCode) {
            response = { statusCode };
            return this;
        },
        json(payload) {
            response = { ...response, payload };
            return this;
        }
    };
    const next = () => {
        if (cursor === actions.length) {
            handlerCalled = true;
            return;
        }
        requireAction(actions[cursor++])(req, res, next);
    };
    next();
    return { handlerCalled, response };
}

test('payroll read and export require their separate payroll capabilities (AC-12)', () => {
    const accountant = { id: 1, role: 'accountant' };
    const hr = { id: 10, role: 'hr' };
    const manager = { id: 2, role: 'manager' };
    const creator = { id: 3, role: 'creator' };
    const guards = ['hr.payroll.view', 'hr.payroll.export'];
    const denied = { handlerCalled: false, response: { statusCode: 403, payload: { error: 'Insufficient permissions' } } };

    // Payroll export is a payroll right now, not the global export_data.
    for (const user of [accountant, hr, creator]) {
        assert.equal(canUseAction(user, 'hr.payroll.view'), true, `${user.role} keeps payroll read`);
        assert.equal(canUseAction(user, 'hr.payroll.export'), true, `${user.role} exports payroll`);
        assert.deepEqual(runActionGuards(user, guards), { handlerCalled: true, response: null });
    }
    assert.equal(canUseAction(accountant, 'export_data'), false, 'payroll export does not grant the global export');

    assert.equal(canUseAction(manager, 'hr.payroll.view'), false, 'export_data does not grant payroll read');
    assert.equal(canUseAction(manager, 'hr.payroll.export'), false, 'export_data does not grant payroll export');
    assert.equal(canUseAction(manager, 'export_data'), true, 'manager still has generic export capability');
    assert.deepEqual(runActionGuards(manager, guards), denied);
});

test('explicit export_data or hr.payroll.export deny overrides a role default before an export handler', () => {
    const denied = { handlerCalled: false, response: { statusCode: 403, payload: { error: 'Insufficient permissions' } } };
    for (const key of ['export_data', 'hr.payroll.export']) {
        const creatorWithDeniedExport = { id: 4, role: 'creator', action_denylist: [key] };
        assert.equal(canUseAction(creatorWithDeniedExport, 'hr.payroll.view'), true);
        assert.equal(canUseAction(creatorWithDeniedExport, 'hr.payroll.export'), false, key);
        assert.deepEqual(runActionGuards(creatorWithDeniedExport, ['hr.payroll.view', 'hr.payroll.export']), denied);
    }
});

test('HR report export requires its HR capability and export_data', () => {
    const security = { id: 5, role: 'security' };
    const creator = { id: 6, role: 'creator' };

    assert.equal(canUseAction(security, 'hr.reports.export'), true);
    assert.equal(canUseAction(security, 'export_data'), false);
    assert.deepEqual(runActionGuards(security, ['hr.reports.export', 'export_data']), {
        handlerCalled: false,
        response: { statusCode: 403, payload: { error: 'Insufficient permissions' } }
    });

    assert.equal(canUseAction(creator, 'hr.reports.export'), true);
    assert.equal(canUseAction(creator, 'export_data'), true);
    assert.deepEqual(runActionGuards(creator, ['hr.reports.export', 'export_data']), { handlerCalled: true, response: null });
});

test('payroll and HR export routes place export_data guards before service, database, and workbook work', () => {
    const payrollRoutes = read('routes/payroll.js');
    const hrRoutes = read('routes/hr.js');

    assert.match(payrollRoutes, /router\.get\('\/export', requireAction\('hr\.payroll\.view'\), requireAction\('hr\.payroll\.export'\), async \(req, res\) => \{[\s\S]*?await getSalaryReport\(/);
    assert.match(payrollRoutes, /router\.get\('\/export-xlsx', requireAction\('hr\.payroll\.view'\), requireAction\('hr\.payroll\.export'\), async \(req, res\) => \{[\s\S]*?await getSalaryReport\([\s\S]*?new ExcelJS\.Workbook\(\)/);
    // AC-12: HR report export is gated by the domain right only (no export_data double gate).
    assert.match(hrRoutes, /router\.get\('\/report\/export', requireAction\('hr\.reports\.export'\), async \(req, res\) => \{[\s\S]*?await pool\.query\(/);
    assert.doesNotMatch(hrRoutes, /router\.get\('\/report\/export', [^\n]*export_data/);
});

test('permission registry and frontend keep payroll and HR export controls fail-closed', () => {
    const registry = read('config/permissionRegistry.js');
    const financePage = read('js/finance-page.js');
    const reportsPage = read('js/reports-page.js');
    const hrPage = require('./helpers/hr-page-source').hrPageRuntimeSource();

    assert.match(registry, /api\('routes\/payroll\.js', '\/api\/payroll\/export and \/export-xlsx', 'hr\.payroll\.export'\)/);
    assert.match(registry, /api\('routes\/hr\.js', '\/api\/hr\/report\/export and attendance PDF exports', 'hr\.reports\.export'/);
    assert.doesNotMatch(registry, /api\('routes\/hr\.js', '[^']*', 'export_data'\)/);
    assert.match(financePage, /function financeCanExportPayroll\(\)[\s\S]*?financeCanUsePayrollAction\('hr\.payroll\.view'\)[\s\S]*?financeCanUsePayrollAction\('hr\.payroll\.export'\)/);
    assert.match(reportsPage, /function canExportCanonicalPayroll\(\)[\s\S]*?canAccess\('hr\.payroll\.view'\)[\s\S]*?canAccess\('hr\.payroll\.export'\)/);
    assert.match(hrPage, /function canExportHrReports\(\) \{\s*return canUseHrCapability\('hr\.reports\.export'\);\s*\}/);
});

test('staff schedule XLSX export requires schedule view and hr.schedule.export before workbook work', () => {
    // Access audit AC-08: export has its own right, by default for holders of the business-wide schedule scope.
    const instructor = { id: 7, role: 'instructor' };
    const hr = { id: 8, role: 'hr' };
    const manager = { id: 10, role: 'manager' };
    const deniedDirector = { id: 9, role: 'director', action_denylist: ['hr.schedule.export'] };

    assert.equal(canUseAction(instructor, 'hr.schedule.view'), true);
    assert.equal(canUseAction(instructor, 'hr.schedule.export'), false);
    assert.deepEqual(runActionGuards(instructor, ['hr.schedule.view', 'hr.schedule.export']), {
        handlerCalled: false,
        response: { statusCode: 403, payload: { error: 'Insufficient permissions' } }
    });

    assert.equal(canUseAction(hr, 'export_data'), false, 'hr has no global export_data');
    assert.deepEqual(runActionGuards(hr, ['hr.schedule.view', 'hr.schedule.export']), { handlerCalled: true, response: null });
    assert.equal(canUseAction(manager, 'hr.schedule.export'), false, 'team-scope managers do not export by default');

    assert.deepEqual(runActionGuards(deniedDirector, ['hr.schedule.view', 'hr.schedule.export']), {
        handlerCalled: false,
        response: { statusCode: 403, payload: { error: 'Insufficient permissions' } }
    });

    const staffRoutes = read('routes/staff.js');
    const staffPage = read('js/staff-page.js');
    assert.match(staffRoutes, /router\.post\('\/schedule\/export-xlsx', requireStaffScheduleRead, requireAction\('hr\.schedule\.export'\), async \(req, res\) => \{[\s\S]*?await buildStaffScheduleWorkbookBuffer\(/);
    assert.match(staffPage, /StaffState\.canExportSchedule = StaffState\.canViewSchedule && writable && StaffState\.scheduleAccess\?\.canExport === true/);
    assert.match(staffPage, /async function handleExcelExport\(\) \{[\s\S]*?if \(!StaffState\.canExportSchedule\) \{/);
});
