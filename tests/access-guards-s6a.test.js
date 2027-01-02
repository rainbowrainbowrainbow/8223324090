'use strict';

// Access audit 2026-12-11, stream S6a: AC-21, AC-22 (API side), AC-23, AC-24.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-s6a';

const { resolveCapability } = require('../services/accountAccessPolicy');
const { ROLE_HIERARCHY, ACTION_PERMISSION_BY_KEY, PAGE_PERMISSION_BY_KEY } = require('../config/permissionRegistry');
const { requirePageCapability, pageCapabilityDecision } = require('../middleware/auth');
const {
    DASHBOARD_WIDGET_CAPABILITIES,
    canAccessDashboardWidget,
    accessibleDashboardWidgets
} = require('../services/dashboardWidgetAccess');
const { canRescheduleKitchenServing } = require('../services/kitchenQueue');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sorted = list => [...list].sort();
const allowedRoles = (key, type = 'action') => ROLE_HIERARCHY
    .filter(role => resolveCapability({ role }, key, { type }).allowed);

function runGuard(guard, user, method = 'GET') {
    let status = 200;
    let nextCalled = false;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    guard({ user, method }, res, () => { nextCalled = true; });
    return nextCalled ? 200 : status;
}

test('AC-23: page capability guard honors role presets, explicit allow and explicit deny', () => {
    const guard = requirePageCapability('/reports');
    assert.equal(runGuard(guard, { role: 'senior_manager' }), 200);
    assert.equal(runGuard(guard, { role: 'senior_manager', page_denylist: ['/reports'] }), 403, 'explicit deny reaches the API');
    assert.equal(runGuard(guard, { role: 'manager' }), 403);
    assert.equal(runGuard(guard, { role: 'manager', page_allowlist: ['/reports'] }), 200, 'explicit allow reaches the API');
    assert.equal(runGuard(guard, null), 401);
});

test('AC-23: an accountant page preset is read-only, another role or explicit allow still writes', () => {
    // /hr carries the accountant operational preset.
    const options = { readOnlyRoles: ['accountant'] };
    const guard = requirePageCapability('/hr', options);
    assert.equal(runGuard(guard, { role: 'accountant' }, 'GET'), 200);
    assert.equal(runGuard(guard, { role: 'accountant' }, 'POST'), 403);
    assert.equal(runGuard(guard, { role: 'accountant', roles: ['hr'] }, 'POST'), 200);
    assert.equal(runGuard(guard, { role: 'hr' }, 'DELETE'), 200);
    assert.equal(pageCapabilityDecision({ role: 'accountant' }, '/hr', 'PATCH', options).reason, 'read_only_role_preset');

    const center = requirePageCapability('/center', options);
    assert.equal(runGuard(center, { role: 'accountant', page_allowlist: ['/center'] }, 'POST'), 200,
        'an explicit page allow is an owner decision and is not narrowed to read-only');
});

test('AC-23: listed routers are guarded by their page capability', () => {
    const expectations = [
        ['routes/customers.js', /router\.use\(requirePageCapability\('\/customers'\)\)/],
        ['routes/leads.js', /router\.use\(requirePageCapability\('\/sales-funnel', \{ readOnlyRoles: \['accountant'\] \}\)\)/],
        ['routes/reports.js', /router\.use\(requirePageCapability\('\/reports'\)\)/],
        ['routes/center.js', /router\.use\(requirePageCapability\('\/center', \{ readOnlyRoles: \['accountant'\] \}\)\)/],
        ['routes/designs.js', /router\.use\(requirePageCapability\('\/designs', \{ readOnlyRoles: \['accountant'\] \}\)\)/],
        ['routes/warehouse.js', /const requireWarehouseManage = requirePageCapability\('\/warehouse', \{ readOnlyRoles: \['accountant', 'art_director'\] \}\)/],
        ['routes/hermes-studio.js', /requirePageCapability\('\/hermes-studio', \{ readOnlyRoles: \['accountant'\] \}\)/],
        ['routes/guardian.js', /pageCapabilityDecision\(req\.user, GUARDIAN_PAGE, req\.method\)/],
        ['routes/art-director.js', /router\.use\(requirePageCapability\('\/art', \{ readOnlyRoles: \['accountant'\] \}\)\)/],
        ['routes/graduation.js', /const requireGraduationWork = requirePageCapability\('\/graduation', \{ readOnlyRoles: \['accountant'\] \}\)/]
    ];
    for (const [file, pattern] of expectations) assert.match(read(file), pattern, file);
});

test('AC-23: router page guards keep today\'s role sets (declared = effective)', () => {
    // Former guards and the page presets they were replaced with.
    assert.deepEqual(sorted(allowedRoles('/customers', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin', 'reception']));
    // accountant: read-only page preset restored by AC-17 (S3); writes stay closed.
    assert.deepEqual(sorted(allowedRoles('/sales-funnel', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'marketer', 'accountant']));
    assert.deepEqual(sorted(allowedRoles('/reports', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'accountant']));
    assert.deepEqual(sorted(allowedRoles('/center', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'accountant']));
    // art_director: buys, so the page is open for reading (docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md).
    assert.deepEqual(sorted(allowedRoles('/warehouse', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'accountant', 'art_director']));
    for (const page of ['/sales-funnel', '/center', '/warehouse', '/designs', '/art', '/hermes-studio', '/graduation']) {
        const options = { readOnlyRoles: ['accountant'] };
        assert.equal(pageCapabilityDecision({ role: 'accountant' }, page, 'GET', options).allowed, true, `${page} read`);
        assert.equal(pageCapabilityDecision({ role: 'accountant' }, page, 'POST', options).allowed, false, `${page} write`);
    }
    assert.deepEqual(sorted(allowedRoles('/guardian-ops', 'page')), sorted(['creator', 'director', 'admin', 'security']));
    assert.deepEqual(sorted(allowedRoles('guardian.moderation.manage')), sorted(['creator', 'director', 'admin']));
});

test('AC-24: hr_overview is served only with hr.staff.view', () => {
    assert.equal(DASHBOARD_WIDGET_CAPABILITIES.hr_overview, 'hr.staff.view');
    for (const role of ['it_specialist', 'marketer', 'art_director']) {
        assert.equal(canAccessDashboardWidget({ role }, 'hr_overview'), false, role);
    }
    for (const role of ['hr', 'director', 'manager', 'accountant']) {
        assert.equal(canAccessDashboardWidget({ role }, 'hr_overview'), true, role);
    }
    assert.equal(canAccessDashboardWidget({ role: 'hr', action_denylist: ['hr.staff.view'] }, 'hr_overview'), false,
        'an explicit deny of hr.staff.view hides the widget');
    const route = read('routes/dashboard.js');
    assert.match(route, /const widgetAccess = canAccessDashboardWidget\(req\.user, type\);/);
    assert.match(route, /widgetAccess: accessibleDashboardWidgets\(req\.user\)/);
    assert.doesNotMatch(route, /ROLE_LEVEL/);
});

test('dashboard widgets resolve through registry actions with today\'s role sets', () => {
    // Effective sets of the former DASHBOARD_WIDGET_MIN_ROLES + DEFAULT_WIDGETS check.
    const before = {
        personal_tasker: ['creator'],
        bookings_today: ['accountant', 'admin', 'animator', 'art_director', 'creator', 'director', 'head_chef', 'head_pastry', 'hr', 'instructor', 'it_specialist', 'manager', 'marketer', 'reception', 'senior_instructor', 'senior_manager', 'vice_director'],
        quick_stats: ['accountant', 'admin', 'art_director', 'creator', 'director', 'hr', 'it_specialist', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        exceptions: ['accountant', 'admin', 'art_director', 'creator', 'director', 'hr', 'it_specialist', 'manager', 'marketer', 'reception', 'senior_manager', 'vice_director'],
        team_online: ['creator', 'director', 'hr', 'it_specialist', 'manager', 'senior_manager', 'vice_director'],
        // Leads widgets follow the /sales-funnel page, which now includes the accountant read preset (AC-17).
        leads_new: ['accountant', 'creator', 'director', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        funnel: ['accountant', 'creator', 'director', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        finance_today: ['accountant', 'creator', 'director', 'senior_manager', 'vice_director'],
        currency: ['accountant', 'creator', 'director', 'manager', 'senior_manager', 'vice_director'],
        reports_today: ['creator', 'director', 'senior_manager', 'vice_director'],
        event_risk_summary: ['accountant', 'admin', 'art_director', 'creator', 'director', 'hr', 'it_specialist', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        catalogs: ['accountant', 'admin', 'art_director', 'creator', 'director', 'hr', 'it_specialist', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        account_stats: ['creator', 'director', 'manager', 'senior_manager', 'vice_director'],
        staff_today: ['creator', 'director', 'hr', 'manager', 'senior_manager', 'vice_director'],
        week_bookings: ['accountant', 'admin', 'art_director', 'creator', 'director', 'hr', 'it_specialist', 'manager', 'marketer', 'senior_manager', 'vice_director'],
        team_tasks: ['creator', 'director', 'manager', 'senior_manager', 'vice_director'],
        director_pnl: ['creator', 'director'],
        content_pipeline: ['accountant', 'art_director', 'creator', 'director', 'manager', 'senior_manager', 'vice_director'],
        task_health: ['creator', 'director', 'manager', 'senior_manager', 'vice_director'],
        operations: ['creator', 'director', 'vice_director']
    };
    for (const [widget, roles] of Object.entries(before)) {
        const now = ROLE_HIERARCHY.filter(role => canAccessDashboardWidget({ role }, widget) === true);
        assert.deepEqual(sorted(now), sorted(roles), widget);
    }
    for (const widget of ['tasks', 'my_focus', 'nearest_event', 'my_schedule', 'alerts', 'weather']) {
        assert.equal(ROLE_HIERARCHY.every(role => canAccessDashboardWidget({ role }, widget) === true), true, widget);
    }
    assert.equal(canAccessDashboardWidget({ role: 'creator' }, 'unknown_widget'), null);
    assert.equal(canAccessDashboardWidget({ role: 'marketer', action_allowlist: ['dashboard.widget.director_pnl'] }, 'director_pnl'), true);
    assert.equal(canAccessDashboardWidget({ role: 'director', action_denylist: ['dashboard.widget.director_pnl'] }, 'director_pnl'), false);
    assert.equal(canAccessDashboardWidget({ role: 'animator', roles: ['manager'] }, 'team_tasks'), true, 'extra roles count');
    assert.ok(accessibleDashboardWidgets({ role: 'creator' }).includes('personal_tasker'));
    assert.doesNotMatch(read('config/roles.js'), /DASHBOARD_WIDGET_MIN_ROLES|canAccessDashboardWidget/);
});

test('AC-22: graduation API follows the /graduation page; analytics and settings keep their own rights', () => {
    const route = read('routes/graduation.js');
    assert.doesNotMatch(route, /requireRole|allowAccountantPageRead/);
    assert.match(route, /router\.get\('\/quotes', requireGraduationWork,/);
    assert.match(route, /router\.post\('\/child-packs', requireGraduationWork,/);
    assert.match(route, /router\.post\('\/quotes', requireGraduationWork, requireAction\('view_revenue'\)/);
    assert.match(route, /router\.get\('\/analytics', requireGraduationWork, requireAction\('graduation\.analytics\.view'\)/);
    assert.match(route, /router\.put\('\/settings', requireAction\('manage_settings'\), requireAction\('view_revenue'\)/);
    for (const role of ['vice_director', 'admin', 'art_director', 'marketer', 'manager']) {
        assert.equal(resolveCapability({ role }, '/graduation', { type: 'page' }).allowed, true, role);
    }
    assert.deepEqual(sorted(allowedRoles('graduation.analytics.view')), ['creator', 'director']);
    // Money stays behind view_revenue for the roles that gain graduation work.
    for (const role of ['admin', 'art_director', 'marketer']) {
        assert.equal(resolveCapability({ role }, 'view_revenue', { type: 'action' }).allowed, false, role);
    }
});

test('AC-22: center prices, products, certificates and timeline resources each use one registry right', () => {
    assert.deepEqual(sorted(allowedRoles('center.prices.manage')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager']));
    assert.deepEqual(ACTION_PERMISSION_BY_KEY['center.prices.manage'].dependsOn, ['view_revenue']);
    assert.deepEqual(sorted(allowedRoles('center.prices.manage')), sorted(allowedRoles('/center', 'page').filter(role => role !== 'accountant')),
        'price editing matches who sees the price editor on /center');

    assert.deepEqual(sorted(allowedRoles('products.manage')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin', 'art_director']));
    for (const role of allowedRoles('products.manage')) {
        assert.equal(resolveCapability({ role }, '/programs', { type: 'page' }).allowed, true, `${role} can reach /programs`);
    }
    const products = read('routes/products.js');
    assert.match(products, /router\.post\('\/', requireProductsManage/);
    assert.match(products, /router\.put\('\/:id\/tech-card', requireProductsManage/);
    assert.doesNotMatch(products, /PRODUCT_MUTATION_ROLES|requireRole\('admin', 'manager'\)/);

    assert.deepEqual(sorted(allowedRoles('certificates.manage')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin']));
    assert.match(read('routes/certificates.js'), /return canUseAction\(user, 'certificates\.manage'\);/);

    assert.deepEqual(sorted(allowedRoles('timeline.resources.manage')), sorted(allowedRoles('create_booking')),
        'the timeline "+" is shown for create_booking, so the API right matches it');
    const resources = read('routes/timeline-resources.js');
    assert.match(resources, /if \(!await authorizeTimelineResourceCreate\(req, res, context\)\) return;/);
    assert.match(resources, /Only timeline settings can change an existing resource/);
});

test('AC-21: owned routes no longer use requireRole or requireMinRole', () => {
    const owned = ['center', 'graduation', 'certificates', 'customers', 'reports', 'designs', 'guardian',
        'hermes-studio', 'kitchen-queue', 'dashboard', 'art-director', 'warehouse', 'timeline-resources'];
    for (const name of owned) {
        assert.doesNotMatch(read(`routes/${name}.js`), /requireRole\(|requireMinRole\(/, name);
    }
    // The creator-only reconcile and product-requests inbox moved to registry actions
    // (legacy role hierarchy removal); defaults stay creator-only.
    assert.doesNotMatch(read('routes/products.js'), /requireRole\(|requireMinRole\(/);
    assert.match(read('routes/products.js'), /requireAction\('products\.menu_image\.reconcile'\)/);
    assert.doesNotMatch(read('routes/leads.js'), /requireRole\(|requireMinRole\(/);
    assert.match(read('routes/leads.js'), /requireAction\('leads\.product_requests\.view'\)/);
    assert.deepEqual(sorted(allowedRoles('customers.manage')), sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager']));
    assert.deepEqual(sorted(allowedRoles('leads.manage')), sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager']));
    assert.deepEqual(sorted(allowedRoles('customers.children.review')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'admin']));
    assert.deepEqual(sorted(allowedRoles('/art', 'page')),
        sorted(['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'art_director', 'marketer', 'accountant']));
});

test('AC-21: kitchen queue uses page capability and a registry right instead of primary roles', () => {
    assert.equal(canRescheduleKitchenServing({ role: 'manager' }), true);
    assert.equal(canRescheduleKitchenServing({ role: 'cook' }), false);
    assert.equal(canRescheduleKitchenServing({ role: 'manager', action_denylist: ['kitchen.queue.reschedule'] }), false);
    assert.equal(canRescheduleKitchenServing({ role: 'cook', roles: ['manager'] }), true, 'extra roles count');
    assert.doesNotMatch(read('routes/kitchen-queue.js'), /READ_ROLES/);
    assert.ok(PAGE_PERMISSION_BY_KEY['/kitchen-queue']);
});
