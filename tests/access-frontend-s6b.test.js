'use strict';

// Access audit 2026-12-11, stream S6b (AC-22 UI side, AC-26): page scripts and the
// sidebar show controls from the same registry right the server checks, not role lists.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const registry = require('../config/permissionRegistry');
const policy = require('../services/accountAccessPolicy');
const { DASHBOARD_WIDGET_CAPABILITIES } = require('../services/dashboardWidgetAccess');
const { pageCapabilityDecision } = require('../middleware/auth');

const ROOT = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.ok(start >= 0 && end > start, `unable to locate ${startMarker}`);
    return source.slice(start, end);
}

function loadFrontendResolver() {
    const source = read('js/auth.js');
    const body = sliceBetween(source, 'function _normalizePagePath(page)', "if (typeof window !== 'undefined')");
    const catalog = policy.buildCapabilityCatalog();
    const sandbox = {
        PAGE_ACCESS: catalog.pageRoles,
        ACTION_PERMISSIONS: catalog.actionRoles,
        PAGE_CAPABILITY_ALIASES: catalog.pageAliases,
        ACTION_CAPABILITY_ALIASES: catalog.actionAliases,
        ACTION_LEGACY_KEYS: catalog.actionLegacyKeys,
        ACTION_LEGACY_DENY_KEYS: catalog.actionLegacyDenyKeys,
        ACTION_IMPLIED_BY: catalog.actionImpliedBy || {},
        EXPLICIT_ALLOW_DISABLED_PAGES: new Set(catalog.explicitAllowDisabledPages),
        EXPLICIT_ALLOW_DISABLED_ACTIONS: new Set(catalog.explicitAllowDisabledActions),
        NON_DELEGABLE_ACTIONS: new Set(catalog.nonDelegableActions),
        AppState: { currentUser: null, authPermissions: null },
        frontendResolver: null
    };
    vm.runInNewContext(`${body}\nfrontendResolver = resolveCapability;`, sandbox, { filename: 'js/auth.js' });
    return sandbox.frontendResolver;
}

const frontendResolve = loadFrontendResolver();

const SAMPLE_USERS = [
    ...registry.ROLE_HIERARCHY.map(role => ({ role })),
    { role: 'instructor', extra_roles: ['manager'] },
    { role: 'accountant', extra_roles: ['admin'] },
    { role: 'animator', action_allowlist: ['products.manage'] },
    { role: 'manager', action_denylist: ['center.prices.manage', 'certificates.manage', 'customers.children.review'] }
];

function frontendAllows(user, key, type = 'action') {
    return frontendResolve(user, key, { type, ignoreServer: true }).allowed === true;
}

test('AC-22 rights used by the UI resolve the same on frontend and server for every role', () => {
    const keys = [
        'products.manage', 'center.prices.manage', 'certificates.manage', 'timeline.resources.manage',
        'graduation.analytics.view', 'customers.manage', 'customers.children.review', 'view_revenue',
        'finance.deposits.confirm', 'hr.staff.create', 'hr.staff.blacklist.view'
    ];
    for (const key of keys) {
        assert.ok(registry.ACTION_PERMISSION_BY_KEY[key] || policy.resolveCapability({ role: 'creator' }, key).key, `${key} must exist`);
        for (const user of SAMPLE_USERS) {
            assert.equal(frontendAllows(user, key), policy.resolveCapability(user, key).allowed, `${key} ${JSON.stringify(user)}`);
        }
    }
});

test('page scripts gate AC-22 surfaces by registry rights, not role lists', () => {
    const center = read('js/center-page.js');
    assert.match(center, /canOpenCenterPage = typeof canAccessPage === 'function' && canAccessPage\('\/center'\);/);
    assert.match(center, /isAdminUser = canViewCenterRevenue && typeof canAccess === 'function' && canAccess\('center\.prices\.manage'\);/);
    assert.match(center, /if \(!canOpenCenterPage\) \{/);
    assert.doesNotMatch(center, /ADMIN_ROLES|\.includes\(user\.role\)|user\.role === 'viewer'/);

    const programs = read('js/programs-page.js');
    assert.match(sliceBetween(programs, 'function canManageProducts()', 'function canManageProgramIconSettings'), /canAccess\('products\.manage'\) === true/);
    assert.doesNotMatch(sliceBetween(programs, 'function canManageProducts()', 'function canManageProgramIconSettings'), /'creator'|\.role\b/);

    const settings = read('js/settings.js');
    assert.match(settings, /const manage = typeof canAccess === 'function' && canAccess\('products\.manage'\) === true;/);
    assert.match(settings, /canAccess\('certificates\.manage'\) === true;/);
    assert.match(settings, /const canSeeContractors = typeof canAccessPage === 'function' && canAccessPage\('\/warehouse'\) === true\s+&& typeof canAccess === 'function' && canAccess\('warehouse\.procurement\.manage'\) === true;/);
    assert.match(settings, /if \(!canManageTimelineResources\(\)\) \{/);
    assert.doesNotMatch(settings, /currentUser\.role (===|!==) '(admin|viewer)'/);

    const certificates = read('js/certificates-page.js');
    assert.match(certificates, /cert\.canManageRegistry !== false && typeof canAccess === 'function' && canAccess\('certificates\.manage'\) === true/);

    const profile = read('js/profile-page.js');
    const deposit = sliceBetween(profile, 'function canViewMyDayTaskDeposit()', 'function myDayTaskDetailActions');
    assert.match(deposit, /canAccess\('view_revenue'\) === true/);
    assert.match(deposit, /canAccess\('finance\.deposits\.confirm'\) === true/);
    assert.doesNotMatch(deposit, /getAvailableWorkingRoles|'creator'/);

    const graduation = read('js/graduation.js');
    assert.match(graduation, /canUseGraduationCapability\('graduation\.analytics\.view'\)/);
    assert.doesNotMatch(graduation, /isDirector|userRole|getUserRole|pzp_token'\);\s*if \(!token\) return 'manager'/);

    const warehouse = read('js/warehouse-page.js');
    assert.match(warehouse, /canManage = canWriteWarehousePage\(user\);/);
    assert.doesNotMatch(warehouse, /MANAGE_ROLES/);

    const customers = read('js/customers-page.js');
    assert.match(customers, /const canReviewChildren = customerCapability\(user, 'customers\.children\.review'\);/);
    assert.doesNotMatch(customers, /CUSTOMER_(MANAGE|CREATE)_ROLES|user\.role === 'admin'/);
});

test('timeline resource "+" mirrors the server create guard', () => {
    const context = read('js/timeline-context.js');
    const fn = sliceBetween(context, 'function canManageResources(', 'function storageKey(');
    assert.match(fn, /canUseAction\('settings', user, ctx\)/);
    assert.match(fn, /canUseAction\('create', user, ctx\)/);
    assert.match(fn, /'timeline\.resources\.manage'/);
    const auth = read('js/auth.js');
    assert.match(auth, /setTimelinePermissionHidden\('addLineBtn', timelineResourceMode\s*\? window\.TimelineBusinessContext\?\.canManageResources\?\.\(AppState\.currentUser\) !== true/);
    const route = read('routes/timeline-resources.js');
    assert.match(route, /canUseTimelineAction\(req\.user, context, 'settings'\)/);
    assert.match(route, /canUseAction\(req\.user, 'timeline\.resources\.manage'\)/);
});

test('warehouse write UI matches requirePageCapability with the read-only presets of the accountant and the art director', () => {
    const source = read('js/warehouse-page.js');
    const body = sliceBetween(source, 'const WAREHOUSE_READ_ONLY_ROLE_PRESETS', 'async function initPage');
    const sandbox = { resolveCapability: frontendResolve, AppState: { currentUser: null }, result: null };
    vm.runInNewContext(`${body}\nresult = canWriteWarehousePage;`, sandbox);
    const users = [
        ...registry.ROLE_HIERARCHY.map(role => ({ role })),
        { role: 'accountant', extra_roles: ['manager'] },
        { role: 'accountant', page_allowlist: ['/warehouse'] },
        { role: 'art_director', extra_roles: ['admin'] },
        { role: 'manager', page_denylist: ['/warehouse'] }
    ];
    // The test resolver ignores server snapshots, like a fresh login without permissions.
    const resolver = sandbox.resolveCapability;
    sandbox.resolveCapability = (user, key, context = {}) => resolver(user, key, { ...context, ignoreServer: true });
    for (const user of users) {
        const expected = pageCapabilityDecision(user, '/warehouse', 'POST', { readOnlyRoles: ['accountant', 'art_director'] }).allowed;
        assert.equal(sandbox.result(user), expected, JSON.stringify(user));
    }
});

test('dashboard widget gating mirrors services/dashboardWidgetAccess.js', () => {
    const source = read('js/dashboard-page.js');
    const literal = sliceBetween(source, 'const DASHBOARD_WIDGET_CAPABILITIES = Object.freeze(', ');\n');
    const clientMap = vm.runInNewContext(`(${literal.replace('const DASHBOARD_WIDGET_CAPABILITIES = Object.freeze(', '')})`);
    assert.deepEqual({ ...clientMap }, { ...DASHBOARD_WIDGET_CAPABILITIES });
    // D-36/D-18: widget renderers register in js/dashboard-widgets/ and titles come from the server
    // catalog, so every registered widget type must have a server right.
    const widgetSources = fs.readdirSync(path.join(ROOT, 'js/dashboard-widgets'))
        .map(file => read(`js/dashboard-widgets/${file}`)).join('\n');
    assert.doesNotMatch(widgetSources, /minRole/);
    for (const key of widgetSources.matchAll(/DW\.registry\.register\('([a-z_]+)'/g)) {
        assert.ok(Object.prototype.hasOwnProperty.call(DASHBOARD_WIDGET_CAPABILITIES, key[1]), `${key[1]} must have a server right`);
    }
    assert.doesNotMatch(source, /roleMeetsMinRole|ROLE_LEVEL\[/);
    assert.match(source, /setDashboardWidgetAccess\(data\.widgetAccess\);/);
    assert.match(sliceBetween(source, 'function canUseWidgetForRole', 'function normalizeDashboardServerRevision'), /return canAccessDashboardWidget\(widgetKey\);/);
});

test('sidebar decides every link from page capability and the HR tab registry action', () => {
    const sidebar = read('js/components/sidebar.js');
    assert.doesNotMatch(sidebar, /MAYSTERNYA_ACCESS_OVERRIDES/);
    assert.doesNotMatch(sidebar, /'\/settings'/);
    assert.doesNotMatch(sliceBetween(sidebar, 'const HR_TEAM_BUCKET_VISIBILITY = {', 'default:'), /hr_manager/);
    const hasAccess = sliceBetween(sidebar, 'function hasAccess(item, role)', 'const BUSINESS_MODULE_ACCESS_MAP');
    assert.match(hasAccess, /_sidebarCapabilityAllowed\(user, 'manage_settings'\)/);
    assert.match(hasAccess, /actions\.some\(action => _sidebarCapabilityAllowed\(user, action\)\)/);
    assert.match(sidebar, /bucketId === 'blacklist' && !_sidebarCapabilityAllowed\(user, 'hr\.staff\.blacklist\.view'\)/);

    // Every HR sidebar link carries the actions of the HR tabs it opens (registry HR_TABS).
    const hrItems = [...sidebar.matchAll(/\{ href: '(\/hr(?:#[a-z]+)?)'[^\n]*?capabilityActions: \[([^\]]*)\]/g)]
        .map(match => ({ href: match[1], actions: match[2].split(',').map(value => value.trim().replace(/'/g, '')).filter(Boolean) }));
    assert.deepEqual(hrItems.map(item => item.href).sort(), ['/hr', '/hr#other', '/hr#payroll', '/hr#structure', '/hr#team']);
    const groupTabs = {
        '/hr': ['today', 'schedule', 'reports'],
        '/hr#team': ['team'],
        '/hr#structure': ['structure', 'professions', 'checklists', 'accounts'],
        '/hr#payroll': ['salary', 'profiles', 'zrs', 'kpi'],
        '/hr#other': ['vacancies']
    };
    for (const item of hrItems) {
        const expected = [...new Set(groupTabs[item.href].flatMap(id => registry.HR_TAB_BY_ID[id].frontendActions))].sort();
        assert.deepEqual([...item.actions].sort(), expected, item.href);
    }
});

test('sidebar hasAccess honours page and tab capabilities with no business override', () => {
    const sidebar = read('js/components/sidebar.js');
    const body = [
        sliceBetween(sidebar, 'function _sidebarPageCapability(item = {})', 'function _certificateSidebarLanding'),
        sliceBetween(sidebar, 'function hasAccess(item, role)', 'const BUSINESS_MODULE_ACCESS_MAP')
    ].join('\n');
    const decisions = { pages: new Set(), actions: new Set() };
    const window = {
        canAccessPage: page => decisions.pages.has(page),
        resolveCapability: (_user, key, { type }) => ({ allowed: (type === 'page' ? decisions.pages : decisions.actions).has(key) }),
        canOpenOrganizationSettings: () => false
    };
    const sandbox = { window, _getCurrentSidebarUser: () => ({ role: 'admin' }), _certificateSidebarLanding: () => null, hasAccessFn: null };
    vm.runInNewContext(`${body}\nhasAccessFn = hasAccess;`, sandbox);
    const hasAccess = sandbox.hasAccessFn;
    const payroll = { href: '/hr#payroll', pageAccess: '/hr', capabilityActions: ['hr.payroll.view'] };

    decisions.pages.add('/hr');
    assert.equal(hasAccess(payroll, 'admin'), false, 'HR page alone does not show payroll');
    decisions.actions.add('hr.payroll.view');
    assert.equal(hasAccess(payroll, 'admin'), true);
    assert.equal(hasAccess({ href: '/sales-funnel', access: 'leads' }, 'admin'), false, 'no Maysternya override');
    assert.equal(hasAccess({ href: '#settings', access: 'settings' }, 'admin'), false);
    decisions.actions.add('manage_settings');
    assert.equal(hasAccess({ href: '#settings', access: 'settings' }, 'admin'), true);
});

test('Excel import probe is not sent without hr.staff.create (no 403 in the console)', async () => {
    const source = read('js/hr-team/list.js');
    const body = sliceBetween(source, 'async function loadStaffExcelImportAccess', 'function setTeamCreateAccess');
    let fetches = 0;
    let lastState = null;
    let allowCreate = false;
    const sandbox = {
        canUseHrCapability: key => key === 'hr.staff.create' && allowCreate,
        apiFetchWithAuthRetry: async () => { fetches += 1; return { ok: false, status: 403 }; },
        isCurrentTeamLoad: () => true,
        staffExcelImportPending: false,
        document: { getElementById: () => null },
        exported: null
    };
    vm.runInNewContext(`${body}\nsetStaffExcelImportAccess = v => { exported.state = v; };\nexported.load = loadStaffExcelImportAccess;`, Object.assign(sandbox, { exported: {} }));
    await sandbox.exported.load(1, {});
    assert.equal(fetches, 0);
    allowCreate = true;
    await sandbox.exported.load(1, {});
    assert.equal(fetches, 1);
    lastState = sandbox.exported.state;
    assert.equal(lastState, false, '403 hides the button silently');
});
