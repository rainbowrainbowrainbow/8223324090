const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');

require('../js/account-access-editor.js');
const editor = global.AccountAccessEditor;

test('effective access draft uses deny, allow, role preset, then default deny', () => {
    const model = editor.createModel({
        user: { username: 'qa.admin' },
        initial: { role: 'admin', actionAllowlist: [], actionDenylist: [] },
        actions: [
            { key: 'hr.schedule.view', label: 'Schedule', defaultRoles: ['admin'], delegable: true },
            { key: 'hr.reports.view', label: 'Reports', defaultRoles: [], delegable: true }
        ]
    });
    const schedule = model.config.capabilities.find(item => item.key === 'hr.schedule.view');
    const reports = model.config.capabilities.find(item => item.key === 'hr.reports.view');

    assert.equal(model.decision(schedule).allowed, true);
    assert.equal(model.decision(schedule).source, 'role_preset');
    assert.equal(model.decision(reports).allowed, false);
    assert.equal(model.decision(reports).source, 'default_deny');

    model.setMode(reports, 'allow');
    assert.equal(model.decision(reports).source, 'explicit_allow');
    assert.equal(model.isDirty(), true);

    model.setMode(schedule, 'deny');
    assert.equal(model.decision(schedule).allowed, false);
    assert.equal(model.decision(schedule).source, 'explicit_deny');
    assert.deepEqual(model.draft.actionAllowlist, ['hr.reports.view']);
    assert.deepEqual(model.draft.actionDenylist, ['hr.schedule.view']);
});

test('one capability cannot remain in allow and deny arrays', () => {
    const model = editor.createModel({
        initial: {
            role: 'animator',
            actionAllowlist: ['edit_booking'],
            actionDenylist: ['edit_booking']
        },
        actions: [{ key: 'edit_booking', label: 'Edit', defaultRoles: [], delegable: true }]
    });
    const definition = model.config.capabilities[0];
    model.setMode(definition, 'allow');
    assert.deepEqual(model.draft.actionAllowlist, ['edit_booking']);
    assert.deepEqual(model.draft.actionDenylist, []);
    model.setMode(definition, 'deny');
    assert.deepEqual(model.draft.actionAllowlist, []);
    assert.deepEqual(model.draft.actionDenylist, ['edit_booking']);
    model.setMode(definition, 'inherited');
    assert.deepEqual(model.draft.actionAllowlist, []);
    assert.deepEqual(model.draft.actionDenylist, []);
});

test('page modules support inherited, allow and deny with canonical draft keys', () => {
    const definition = { key: '/reports', canonicalPath: '/reports', aliases: ['/reports.html'], label: 'Reports', defaultRoles: ['senior_manager'] };
    const model = editor.createModel({
        initial: { role: 'senior_manager', pageAllowlist: ['/reports.html', '/reports'], pageDenylist: [] },
        pages: [definition]
    });
    const reports = model.config.capabilities[0];

    assert.deepEqual(model.draft.pageAllowlist, ['/reports']);
    assert.deepEqual(model.draft.pageDenylist, []);
    assert.equal(model.decision(reports).source, 'explicit_allow');

    model.setMode(reports, 'deny');
    assert.deepEqual(model.draft.pageAllowlist, []);
    assert.deepEqual(model.draft.pageDenylist, ['/reports']);
    assert.deepEqual(model.effectiveDiff()[0].previousMode, 'allow');
    assert.deepEqual(model.effectiveDiff()[0].nextMode, 'deny');
    assert.equal(model.decision(reports).source, 'explicit_deny');

    model.setMode(reports, 'allow');
    assert.deepEqual(model.draft.pageAllowlist, ['/reports']);
    assert.deepEqual(model.draft.pageDenylist, []);

    model.setMode(reports, 'inherited');
    assert.deepEqual(model.draft.pageAllowlist, []);
    assert.deepEqual(model.draft.pageDenylist, []);
    assert.equal(model.decision(reports).source, 'role_preset');

    const conflictingStoredState = editor.createModel({
        initial: { role: 'senior_manager', pageAllowlist: ['/reports.html'], pageDenylist: ['/reports'] },
        pages: [definition]
    });
    assert.deepEqual(conflictingStoredState.draft.pageAllowlist, []);
    assert.deepEqual(conflictingStoredState.draft.pageDenylist, ['/reports']);
});

test('stored-list diff ignores canonical key ordering', () => {
    const model = editor.createModel({
        initial: { role: 'admin', pageAllowlist: ['/reports', '/customers'] },
        pages: [
            { key: '/reports', canonicalPath: '/reports', label: 'Reports', group: 'Sales', defaultRoles: ['admin'] },
            { key: '/customers', canonicalPath: '/customers', label: 'Customers', group: 'Sales', defaultRoles: ['admin'] }
        ]
    });
    model.draft = { ...model.draft, pageAllowlist: ['/customers', '/reports'] };
    assert.equal(model.isDirty(), false);
    assert.deepEqual(model.diff(), []);
});

test('page group actions preview effective changes before applying the draft', () => {
    const model = editor.createModel({
        initial: { role: 'senior_manager', pageAllowlist: [], pageDenylist: [] },
        pages: [
            { key: '/reports', canonicalPath: '/reports', label: 'Reports', group: 'Sales', defaultRoles: ['senior_manager'] },
            { key: '/customers', canonicalPath: '/customers', label: 'Customers', group: 'Sales', defaultRoles: ['senior_manager'] }
        ]
    });
    const pages = model.config.capabilities;
    const preview = model.previewGroup(pages, 'deny', 'Sales');

    assert.deepEqual(model.draft.pageDenylist, []);
    assert.equal(preview.changedCount, 2);
    assert.equal(preview.effectiveChanges.length, 2);
    assert.deepEqual(preview.nextState.pageDenylist, ['/reports', '/customers']);

    model.draft = preview.nextState;
    assert.deepEqual(model.draft.pageAllowlist, []);
    assert.deepEqual(model.draft.pageDenylist, ['/reports', '/customers']);
});

test('registry page metadata keeps human labels in the editor model', () => {
    const model = editor.createModel({
        initial: { role: 'admin', pageAllowlist: [] },
        pages: [
            { key: '/demo', label: 'Demo', group: 'Система', defaultRoles: [] },
            { key: '/hermes-studio', label: 'Hermes Studio', group: 'Продукт', defaultRoles: ['admin'] },
            { key: '/booking-summary.html', label: 'Підсумок бронювання', group: 'Система', defaultRoles: [] },
            { key: '/certificates/new', label: 'Видати сертифікат або абонемент', group: 'Продукт', defaultRoles: [] },
            { key: '/accounting-deposits', label: 'Перевірка завдатків', group: 'Продажі та фінанси', defaultRoles: [] }
        ]
    });
    const definitions = new Map(model.config.capabilities.map(definition => [definition.key, definition]));

    assert.equal(definitions.get('/demo').label, 'Demo');
    assert.equal(definitions.get('/hermes-studio').label, 'Hermes Studio');
    assert.equal(definitions.get('/booking-summary.html').label, 'Підсумок бронювання');
    assert.equal(definitions.get('/certificates/new').label, 'Видати сертифікат або абонемент');
    assert.equal(definitions.get('/accounting-deposits').label, 'Перевірка завдатків');
    assert.equal(definitions.get('/accounting-deposits').group, 'Продажі та фінанси');
    assert.equal(Array.from(definitions.values()).some(definition => definition.label === definition.key), false);
});
test('access editor owns its workspace and hr-page no longer uses formModal for access', () => {
    const html = fs.readFileSync(path.join(ROOT, 'hr.html'), 'utf8');
    const bridge = require('./helpers/hr-page-source').hrPageRuntimeSource();
    const moduleSource = fs.readFileSync(path.join(ROOT, 'js', 'account-access-editor.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css', 'account-access-editor.css'), 'utf8');
    const packageJson = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
    const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const start = bridge.indexOf('async function openAccountAccessEditor');
    const end = bridge.indexOf('async function toggleAccountActive', start);
    const accessFunction = bridge.slice(start, end);

    assert.match(html, /css\/account-access-editor\.css/);
    assert.match(html, /js\/account-access-editor\.js/);
    assert.equal(accessFunction.includes('formModal('), false);
    assert.match(accessFunction, /AccountAccessEditor\.open/);
    assert.match(accessFunction, /\/workspace/);
    assert.match(bridge, /accessReturnFocus[\s\S]*data-account-menu-toggle[\s\S]*openAccountAccessEditor\(userId, accessReturnFocus\)/);
    assert.match(moduleSource, /role="dialog" aria-modal="true"/);
    assert.match(moduleSource, /role="alertdialog"/);
    assert.match(moduleSource, /data-action="discard"/);
    assert.match(moduleSource, /ignoreServer: true/);
    assert.match(moduleSource, /pageDenylist/);
    assert.match(moduleSource, /data-group-preview/);
    assert.match(moduleSource, /renderEffectiveDiff/);
    assert.match(moduleSource, /const group = definition\.group \|\| \(definition\.type === 'page'/);
    assert.match(moduleSource, /if \(model\.saving\) return/);
    assert.match(moduleSource, /document\.addEventListener\('keydown'/);
    assert.match(moduleSource, /element\.inert = true/);
    assert.match(css, /body\.account-access-editor-open \.toast-container/);
    assert.match(css, /@media \(max-width: 600px\)/);
    assert.match(packageJson, /test:browser:account-access/);
    assert.match(workflow, /Run access editor lifecycle and focus browser smoke/);
    assert.match(workflow, /test:browser:account-access:lifecycle/);
    assert.match(workflow, /Run access editor dirty draft and failed-save browser smoke/);
    assert.match(workflow, /test:browser:account-access:draft/);
    assert.match(workflow, /Run access editor tri-state page browser smoke/);
    assert.match(workflow, /test:browser:account-access:tri-state/);
    assert.match(workflow, /Run access editor test-backend persistence browser smoke/);
    assert.match(workflow, /test:browser:account-access:backend/);
    assert.match(workflow, /Run access editor mobile browser smoke/);
    assert.match(workflow, /test:browser:account-access:mobile/);
});

test('account access editor cannot draft explicit-allow-disabled Finance access', () => {
    const model = editor.createModel({
        initial: { role: 'senior_manager', pageAllowlist: [], actionAllowlist: [], actionDenylist: [] },
        pages: [{ key: '/finance', label: 'Finance', defaultRoles: ['creator', 'director', 'accountant'], explicitAllow: false }],
        actions: [{ key: 'finance.manage', label: 'Manage finance', defaultRoles: ['creator', 'director', 'accountant'], explicitAllow: false, delegable: true }]
    });
    const financePage = model.config.capabilities.find(item => item.key === '/finance');
    const financeManage = model.config.capabilities.find(item => item.key === 'finance.manage');
    model.setMode(financePage, 'allow');
    model.setMode(financeManage, 'allow');
    assert.deepEqual(model.draft.pageAllowlist, []);
    assert.deepEqual(model.draft.actionAllowlist, []);
    model.setMode(financePage, 'deny');
    assert.deepEqual(model.draft.pageDenylist, ['/finance']);
    assert.equal(model.decision(financePage).source, 'explicit_deny');
    assert.equal(model.decision(financeManage).allowed, false);
});

function membershipProfile(overrides = {}) {
    const membership = { role: 'manager', extraRoles: [], pageAllowlist: ['/reports'], pageDenylist: [],
        actionAllowlist: [], actionDenylist: ['delete_booking'], isDefault: true, isActive: true, organizationRole: 'owner' };
    return {
        userId: 42, canEditAccount: true, membershipContextKeys: ['event_genix', 'dar'],
        organizations: [{ id: 7, name: 'Fixture Organization', slug: 'fixture', role: 'owner', businesses: [
            { id: 11, contextKey: 'event_genix', label: 'Fixture Park', status: 'active', accessMode: 'membership', membership,
                canEdit: true, canDeactivate: true, canManageOrganizationRole: true },
            { id: 12, contextKey: 'dar', label: 'Fixture Dar', status: 'active', accessMode: 'membership',
                membership: { ...membership, role: 'animator', pageAllowlist: [], actionDenylist: [], isDefault: false },
                canEdit: true, canDeactivate: true, canManageOrganizationRole: true }
        ] }], ...overrides
    };
}

function membershipEditor(options = {}) {
    return editor.createModel({ user: { id: 42, username: 'fixture_account' },
        initial: { role: 'creator', extraRoles: [], pageAllowlist: ['/finance'], businessContexts: ['event_genix', 'maysternya_doli'], defaultBusinessContext: 'event_genix' },
        accessProfile: membershipProfile(), ...options });
}

function captureMembershipTransport(t, fail = false) {
    const oldFetch = global.apiFetchWithAuthRetry;
    const oldHeaders = global.getAuthHeaders;
    const requests = [];
    global.getAuthHeaders = () => ({ 'Content-Type': 'application/json', 'X-Business-Context': 'dar', 'X-Business-Scope': 'all', 'X-Business-Contexts': 'dar,event_genix' });
    global.apiFetchWithAuthRetry = async (url, options) => {
        requests.push({ url, ...options, body: options.body ? JSON.parse(options.body) : undefined });
        return { ok: !fail, status: fail ? 403 : 200, async json() { return fail ? { success: false, error: 'Fixture access denied' } : { success: true }; } };
    };
    t.after(() => {
        if (oldFetch) global.apiFetchWithAuthRetry = oldFetch;
        else delete global.apiFetchWithAuthRetry;
        if (oldHeaders) global.getAuthHeaders = oldHeaders;
        else delete global.getAuthHeaders;
    });
    return requests;
}

test('business scope uses membership roles and overrides without inheriting global creator grants', () => {
    const model = membershipEditor();
    assert.equal(editor.switchScope(model, 'business:7:12'), true);
    assert.equal(model.draft.role, 'animator');
    assert.deepEqual(model.draft.pageAllowlist, []);
    assert.equal(model.draft.isDefault, false);
    assert.deepEqual(model.draft.businessContexts, ['dar']);
    assert.equal(model.isDirty(), false);
    assert.equal(editor.switchScope(model, 'business:7:11'), true);
    assert.equal(model.draft.role, 'manager');
    assert.deepEqual(model.draft.actionDenylist, ['delete_booking']);
    assert.equal(editor.switchScope(model, 'account'), true);
    assert.equal(model.draft.role, 'creator');
    assert.deepEqual(model.draft.pageAllowlist, ['/finance']);
});

test('dirty business scope switch waits for an explicit discard decision', () => {
    const model = membershipEditor();
    editor.switchScope(model, 'business:7:11');
    model.draft.role = 'reception';
    assert.equal(editor.requestScope(model, 'business:7:12'), false);
    assert.equal(model.scope, 'business:7:11');
    assert.equal(model.draft.role, 'reception');
    assert.equal(model.confirmClose, true);
    assert.equal(model.pendingScope, 'business:7:12');
    editor.switchScope(model, model.pendingScope);
    assert.equal(model.scope, 'business:7:12');
    assert.equal(model.draft.role, 'animator');
    assert.equal(model.isDirty(), false);
});

test('business save uses membership PUT with exact independent overrides and never invokes global account save', async t => {
    const requests = captureMembershipTransport(t);
    let globalSaves = 0;
    const model = membershipEditor({ onSave() { globalSaves += 1; } });
    editor.switchScope(model, 'business:7:12');
    model.draft.role = 'reception';
    model.draft.isDefault = true;
    model.draft.pageDenylist = ['/reports'];
    const response = await editor.saveDraft(model);
    assert.equal(response.scope, 'business');
    assert.equal(globalSaves, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/organizations/7/members/42');
    assert.equal(requests[0].method, 'PUT');
    assert.equal(requests[0].authBusinessScope, false);
    assert.deepEqual(requests[0].headers, { 'Content-Type': 'application/json' });
    assert.deepEqual(requests[0].body, { businessId: 12, role: 'reception', pageDenylist: ['/reports'], isDefault: true });
});

test('business deactivation uses the selected membership DELETE without changing account roles or defaults', async t => {
    const requests = captureMembershipTransport(t);
    const model = membershipEditor();
    editor.switchScope(model, 'business:7:11');
    model.draft.isActive = false;
    assert.equal(model.isDirty(), true);
    const result = await editor.saveDraft(model);
    assert.equal(result.deactivated, true);
    assert.equal(requests[0].url, '/api/organizations/7/members/42/11');
    assert.equal(requests[0].method, 'DELETE');
    assert.equal(requests[0].body, undefined);
    assert.equal(model.accountInitial.role, 'creator');
});

test('failed membership save preserves the complete dirty draft for correction or retry', async t => {
    captureMembershipTransport(t, true);
    const model = membershipEditor();
    editor.switchScope(model, 'business:7:11');
    model.draft.pageDenylist = ['/reports'];
    const before = structuredClone(model.draft);
    await assert.rejects(editor.saveDraft(model), /Fixture access denied/);
    assert.deepEqual(model.draft, before);
    assert.equal(model.isDirty(), true);
});

test('membership-only owner opens a business directly and cannot switch or save global account state', async () => {
    const model = membershipEditor({ accessProfile: membershipProfile({ canEditAccount: false }) });
    assert.equal(model.scope, 'business:7:11');
    assert.equal(editor.switchScope(model, 'account'), false);
    model.scope = 'account';
    await assert.rejects(editor.saveDraft(model), /глобального доступу/);
});

test('missing membership requires explicit activation and non-platform role instead of copying account rights', async t => {
    const requests = captureMembershipTransport(t);
    const profile = membershipProfile({ canEditAccount: false });
    profile.organizations[0].businesses[0].membership = null;
    profile.organizations[0].businesses[0].canDeactivate = false;
    const model = membershipEditor({ accessProfile: profile });
    assert.equal(model.draft.role, '');
    assert.equal(model.draft.isActive, false);
    assert.deepEqual(model.draft.pageAllowlist, []);
    model.draft.isActive = true;
    await assert.rejects(editor.saveDraft(model), /Оберіть бізнес-роль/);
    model.draft.role = 'creator';
    await assert.rejects(editor.saveDraft(model), /Оберіть бізнес-роль/);
    assert.equal(requests.length, 0);
    model.draft.role = 'animator';
    await editor.saveDraft(model);
    assert.equal(requests[0].body.role, 'animator');
    assert.equal(Object.hasOwn(requests[0].body, 'organizationRole'), false);
});

test('read-only membership flags deny mutation and ownership changes are sent only when authorized and changed', async t => {
    const requests = captureMembershipTransport(t);
    const profile = membershipProfile();
    profile.organizations[0].businesses[0].canEdit = false;
    profile.organizations[0].businesses[0].canDeactivate = false;
    const model = membershipEditor({ accessProfile: profile });
    editor.switchScope(model, 'business:7:11');
    await assert.rejects(editor.saveDraft(model), /недоступна/);
    model.draft.isActive = false;
    await assert.rejects(editor.saveDraft(model), /Деактивація/);
    assert.equal(requests.length, 0);
    editor.switchScope(model, 'business:7:12');
    model.draft.organizationRole = 'admin';
    await editor.saveDraft(model);
    assert.equal(requests[0].body.organizationRole, 'admin');
});

test('global callback preserves read-only membership mirrors while compatibility business edits remain possible', async () => {
    let saved;
    const model = membershipEditor({ onSave(state) { saved = state; return { success: true }; } });
    model.draft.businessContexts = ['dar', 'crm'];
    model.draft.defaultBusinessContext = 'dar';
    model.draft.role = 'director';
    await editor.saveDraft(model);
    assert.deepEqual(saved.businessContexts.sort(), ['crm', 'event_genix']);
    assert.equal(saved.defaultBusinessContext, 'event_genix');
    assert.equal(saved.role, 'director');
});

test('existing creator membership default edits preserve inherited creator fields without assigning them again', async t => {
    const requests = captureMembershipTransport(t);
    const profile = membershipProfile();
    profile.organizations[0].businesses[0].membership.role = 'creator';
    const model = membershipEditor({ accessProfile: profile });
    editor.switchScope(model, 'business:7:11');
    model.draft.isDefault = false;
    await editor.saveDraft(model);
    assert.equal(Object.hasOwn(requests[0].body, 'role'), false);
    assert.equal(requests[0].body.isDefault, false);
});

test('profile target mismatch and loading state fail closed', async () => {
    const model = membershipEditor();
    assert.throws(() => editor.applyAccessProfile(model, membershipProfile({ userId: 99 })), /не відповідає/);
    model.profileLoading = true;
    await assert.rejects(editor.saveDraft(model), /Дочекайтеся/);
});

test('default-only edit leaves role and every override absent so concurrent unrelated changes survive', async t => {
    const requests = captureMembershipTransport(t);
    const model = membershipEditor();
    editor.switchScope(model, 'business:7:12');
    model.draft.isDefault = true;
    await editor.saveDraft(model);
    assert.deepEqual(requests[0].body, { businessId: 12, isDefault: true });
});

// ---------------------------------------------------------------------------
// Access audit 2026-12-11, stream S8: AC-28 (UI), AC-31..AC-35.
// ---------------------------------------------------------------------------

const { buildAccessCatalog, explainEffectiveAccess, historyChanges, listAccessHistory } = require('../services/accessExplain');

const UKRAINIAN_TEXT = /[А-Яа-яІіЇїЄєҐґ]/;

function accountRow(overrides = {}) {
    return {
        id: 5, username: 'fixture.anya', role: 'admin', extra_roles: [], page_allowlist: [], page_denylist: [],
        action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'], default_business_context: 'event_genix',
        is_active: true, ...overrides
    };
}

function membershipDbRow(overrides = {}) {
    return {
        organization_id: 1, organization_slug: 'fixture', organization_name: 'Fixture', organization_role: 'member',
        business_id: 11, context_key: 'event_genix', business_label: 'Fixture Park', access_mode: 'membership', role: 'senior_manager',
        extra_roles: [], page_allowlist: [], page_denylist: [], action_allowlist: [], action_denylist: [],
        is_default: true, business_status: 'active', organization_status: 'active', ...overrides
    };
}

// A query double for the explain pipeline: account, membership, registry, HR profile and staff rows.
function explainDb({ account = accountRow(), memberships = [], registry = memberships, profiles = [], staff = [], history = [] } = {}) {
    const queries = [];
    return {
        queries,
        async query(sql, params) {
            queries.push({ sql, params });
            if (/FROM users WHERE id/.test(sql)) return { rows: Number(params[0]) === Number(account?.id) ? [account] : [] };
            if (/FROM organization_memberships/.test(sql)) return { rows: memberships };
            if (/FROM businesses b JOIN organizations/.test(sql)) return { rows: registry };
            if (/FROM employee_profiles/.test(sql)) return { rows: profiles };
            if (/FROM staff/.test(sql)) return { rows: staff };
            if (/FROM settings/.test(sql)) return { rows: [] };
            if (/FROM account_security_events/.test(sql)) return { rows: history };
            throw new Error(`Unexpected SQL in access editor test: ${sql}`);
        }
    };
}

test('AC-32: one server catalog lists only configurable entries with Ukrainian labels, task groups and role-only reasons', () => {
    const catalog = buildAccessCatalog();
    const byId = new Map(catalog.items.map(item => [item.id, item]));
    const registry = require('../config/permissionRegistry');
    for (const entry of registry.ACTION_PERMISSIONS.filter(item => item.configurable === false || item.deprecated)) {
        assert.equal(byId.has(`action:${entry.key}`), false, `${entry.key} is not configurable and must be hidden`);
    }
    for (const item of catalog.items) {
        assert.match(item.group, UKRAINIAN_TEXT, `${item.id}: group must be a Ukrainian task group`);
        assert.ok(['toggle', 'role_only'].includes(item.grantMode));
        if (item.grantMode === 'role_only') assert.match(item.roleOnlyReason, UKRAINIAN_TEXT);
    }
    assert.equal(byId.get('action:payments.view').label, 'Перегляд платіжних доручень');
    assert.equal(byId.get('action:finance.manage').grantMode, 'role_only');
    assert.equal(byId.get('action:finance.manage').explicitAllow, false);
    assert.equal(byId.get('action:manage_accounts').delegable, false);
    // AC-35: every schedule right lands in one group, so a search for «графік» finds all of them together.
    const schedule = catalog.items.filter(item => item.groupKey === 'schedule').map(item => item.key);
    for (const key of ['hr.schedule.view', 'hr.schedule.manage', 'hr.schedule.scope.business', '/staff']) assert.ok(schedule.includes(key), key);
    assert.deepEqual(byId.get('action:hr.staff.create').impliedBy.map(ref => ref.key), ['hr.staff.manage']);
    assert.ok(byId.get('action:hr.staff.manage').implies.some(ref => ref.key === 'hr.staff.create'));
    assert.ok(byId.get('action:hr.schedule.scope.business').dependsOn.some(ref => ref.key === 'hr.schedule.manage'));
    assert.ok(byId.get('action:hr.schedule.manage').narrowedBy.length > 0);
    assert.ok(byId.get('action:hr.payroll.view').hrTabs.includes('Зарплата'));
});

test('AC-31: explain runs the request pipeline and gives every decision a Ukrainian reason plus grant warnings', async () => {
    const db = explainDb({ account: accountRow({ action_allowlist: ['hr.schedule.view', 'finance.manage', 'hr.schedule.export'], action_denylist: ['create_booking'] }) });
    const result = await explainEffectiveAccess(db, 5, 'event_genix');
    const item = id => result.items.find(entry => entry.id === id);
    assert.equal(result.status.state, 'ready');
    assert.equal(result.accessMode, 'compatibility');
    assert.equal(result.membershipOverridesAccount, false);
    for (const entry of result.items) assert.match(entry.reasonLabel || '', UKRAINIAN_TEXT, `${entry.id}: reason must be Ukrainian`);
    assert.equal(item('action:create_booking').allowed, false);
    assert.equal(item('action:create_booking').notes[0].code, 'deny_overrides_role');
    assert.equal(item('action:finance.manage').allowed, false);
    assert.equal(item('action:finance.manage').warnings[0].code, 'ignored_allow');
    assert.ok(item('action:hr.schedule.view').warnings.some(warning => warning.code === 'redundant_allow'));
    assert.ok(result.hrTabs.some(tab => tab.id === 'accounts' && !tab.visible && tab.missing.some(ref => ref.key === 'manage_accounts')));
    assert.ok(result.counts.warnings >= 2);
    assert.deepEqual(result.businessOptions.map(option => option.key), ['event_genix']);
});

test('AC-31: schedule scope narrowing from HR data replaces the misleading «access granted, inherited from role»', async () => {
    // A Park admin whose role has hr.schedule.manage but only the profession scope (registry), with an admin profile.
    const account = accountRow({ role: 'admin', action_denylist: ['hr.schedule.scope.business'], action_allowlist: ['hr.schedule.scope.profession'] });
    const db = explainDb({
        account,
        profiles: [{ id: 9, role_type: 'admin', company_structure_node_id: null }],
        staff: [{ id: 1, role_type: 'waiter', position: '', secondary_professions: [] }, { id: 2, role_type: 'barista', position: '', secondary_professions: [] }]
    });
    const result = await explainEffectiveAccess(db, 5, 'event_genix');
    const manage = result.items.find(entry => entry.id === 'action:hr.schedule.manage');
    assert.equal(manage.allowed, true);
    assert.equal(result.scopes.schedule.scope, 'profession');
    assert.equal(result.scopes.schedule.count, 2);
    assert.match(manage.narrowing[0].text, /лише своєї професії/);
    assert.equal(manage.narrowing[0].narrowed, true);
});

test('AC-28: in a membership business the explain says the membership overrides the account level', async () => {
    const memberships = [membershipDbRow({ action_denylist: ['create_booking'] })];
    const db = explainDb({ account: accountRow({ role: 'director' }), memberships });
    const result = await explainEffectiveAccess(db, 5, 'event_genix');
    assert.equal(result.accessMode, 'membership');
    assert.equal(result.membershipOverridesAccount, true);
    assert.equal(result.effective.role, 'senior_manager');
    assert.equal(result.account.role, 'director');
    const decision = result.items.find(entry => entry.id === 'action:create_booking');
    assert.equal(decision.allowed, false);
    assert.equal(decision.origin, 'business_membership');
    assert.equal(decision.accountAllowed, true);
    assert.equal(decision.differsFromAccount, true);
    assert.equal(result.businessOptions.find(option => option.key === 'event_genix').accessMode, 'membership');

    const revoked = await explainEffectiveAccess(explainDb({ account: accountRow(), memberships: [], registry: memberships }), 5, 'event_genix');
    assert.equal(revoked.status.state, 'unavailable');
    assert.match(revoked.status.label, UKRAINIAN_TEXT);
    assert.equal(revoked.items.some(entry => entry.allowed), false);
    await assert.rejects(explainEffectiveAccess(explainDb(), 99), error => error.statusCode === 404);
});

test('AC-34: history reads details as "who · when · what changed" and filters by direction', async () => {
    const changes = historyChanges({ oldRole: 'admin', newRole: 'manager', oldActionAllowlist: [], newActionAllowlist: ['view_revenue'],
        oldPageDenylist: ['/reports'], newPageDenylist: [], oldBusinessContexts: ['event_genix'], newBusinessContexts: ['event_genix'] });
    assert.deepEqual(changes.find(change => change.field === 'role'), { field: 'role', label: 'Основна роль', kind: 'role', before: 'admin', after: 'manager' });
    assert.equal(changes.find(change => change.field === 'actionAllowlist').added[0].label, 'Бачити виручку');
    assert.equal(changes.find(change => change.field === 'pageDenylist').removed[0].key, '/reports');
    assert.equal(changes.some(change => change.field === 'businessContexts'), false);
    const membership = historyChanges({ before: { role: 'animator', is_default: false }, after: { role: 'reception', isDefault: true } });
    assert.deepEqual(membership.map(change => change.field), ['role', 'isDefault']);

    const db = explainDb({ history: [
        { id: 2, actor_user_id: 1, actor_username: 'owner', target_user_id: 5, target_username: 'fixture.anya', event_type: 'account_access_updated',
            details: { oldRole: 'admin', newRole: 'manager', sessionsRevoked: true }, created_at: new Date('2026-12-12T10:00:00Z') },
        { id: 1, actor_user_id: 5, actor_username: 'fixture.anya', target_user_id: 7, target_username: 'other', event_type: 'login_failed', details: {}, created_at: '2026-12-11T10:00:00Z' }
    ] });
    const items = await listAccessHistory(db, 5, { direction: 'all' });
    assert.equal(items[0].title, 'Змінено доступ акаунта');
    assert.equal(items[0].direction, 'target');
    assert.equal(items[0].sessionsRevoked, true);
    assert.equal(items[0].at, '2026-12-12T10:00:00.000Z');
    assert.equal(items[1].direction, 'actor');
    assert.deepEqual(db.queries.at(-1).params.slice(0, 2), [5, 'all']);
    const accessOnly = await listAccessHistory(db, 5, { direction: 'bogus', accessOnly: true });
    assert.equal(accessOnly.length, 1);
    assert.equal(db.queries.at(-1).params[1], 'target', 'unknown directions fall back to changes made to the person');
});

test('S8 endpoints are read-only, behind manage_accounts, and account save errors are Ukrainian', () => {
    const routes = fs.readFileSync(path.join(ROOT, 'routes', 'users.js'), 'utf8');
    assert.match(routes, /router\.get\('\/access-catalog', requireAction\('manage_accounts'\)/);
    assert.match(routes, /router\.get\('\/:id\/effective-access', requireAction\('manage_accounts'\)/);
    assert.match(routes, /router\.get\('\/:id\/access-history', requireAction\('manage_accounts'\)/);
    assert.match(routes, /error: err\.statusCode \? accountAccessErrorMessage\(err\)/);
    assert.match(routes, /EXPLICIT_ALLOW_DISABLED_CAPABILITY: 'Цей доступ дає лише роль/);
    const launcher = require('./helpers/hr-page-source').hrPageRuntimeSource();
    const start = launcher.indexOf('async function openAccountAccessEditor');
    const body = launcher.slice(start, launcher.indexOf('async function toggleAccountActive', start));
    assert.match(body, /\/api\/users\/access-catalog/);
    assert.match(body, /catalog: accessCatalog/);
    assert.match(body, /preferBusinessContexts:/);
    assert.match(body, /explicitAllow: action\.explicitAllow !== false/);
    assert.doesNotMatch(body, /creator\/director/);
    assert.doesNotMatch(body, /effective access/);
});

function catalogEditor(extra = {}) {
    return editor.createModel({
        user: { id: 42, username: 'fixture_account' },
        initial: { role: 'admin', businessContexts: ['event_genix'] },
        roleLabels: { admin: 'Адміністратор', director: 'Директор' },
        catalog: { items: [
            { id: 'action:hr.schedule.manage', type: 'action', key: 'hr.schedule.manage', label: 'Керування HR-графіком', group: 'Графік і відвідуваність', risk: 'critical',
                defaultRoles: ['admin'], explicitAllow: true, delegable: true, grantMode: 'toggle', dependsOn: [{ key: 'hr.schedule.view', label: 'Перегляд HR-графіка' }] },
            { id: 'action:hr.schedule.view', type: 'action', key: 'hr.schedule.view', label: 'Перегляд HR-графіка', group: 'Графік і відвідуваність', risk: 'high',
                defaultRoles: ['admin'], explicitAllow: true, delegable: true, grantMode: 'toggle' },
            { id: 'action:finance.manage', type: 'action', key: 'finance.manage', label: 'Керування фінансовими транзакціями', group: 'Фінанси та каса', risk: 'critical',
                defaultRoles: ['director'], explicitAllow: false, delegable: true, grantMode: 'role_only', roleOnlyReason: 'Дає лише роль: окремий дозвіл для цього доступу не діє.' },
            { id: 'action:view_revenue', type: 'action', key: 'view_revenue', label: 'Бачити виручку', group: 'Фінанси та каса', risk: 'critical',
                defaultRoles: ['director'], explicitAllow: true, delegable: true, grantMode: 'toggle' }
        ] },
        ...extra
    });
}

function explainFixture(model, items) {
    editor.applyExplain(model, 'account|event_genix', { requestedBusinessContext: 'event_genix', businessOptions: [], counts: { warnings: 0 }, items });
    model.explainBusiness = 'event_genix';
}

test('AC-31/AC-32: cards show the server decision as «Зараз», a forecast only for changes, and role-only rights without an Allow button', () => {
    const model = catalogEditor();
    explainFixture(model, [
        { id: 'action:hr.schedule.manage', allowed: true, source: 'role_preset', sourceRole: 'admin', reason: 'granted_by_role_preset', reasonLabel: 'Є за роллю',
            narrowing: [{ text: 'Графік лише своєї професії: офіціанти (2 працівники).', narrowed: true }], warnings: [], notes: [] },
        { id: 'action:finance.manage', allowed: false, source: 'default_deny', reason: 'no_matching_grant', reasonLabel: 'Немає ні в ролі, ні в окремих дозволах', narrowing: [], warnings: [], notes: [] }
    ]);
    const manage = model.config.capabilities.find(item => item.key === 'hr.schedule.manage');
    const finance = model.config.capabilities.find(item => item.key === 'finance.manage');
    const html = editor.renderCapabilityCard(model, manage);
    assert.match(html, /Зараз: доступ є/);
    assert.match(html, /Є за роллю «Адміністратор»/);
    assert.match(html, /Графік лише своєї професії/);
    assert.doesNotMatch(html, /Успадковано від ролі/);
    assert.doesNotMatch(html, /прогноз/);
    assert.match(html, /Критично/);
    assert.match(html, /Працює лише разом з «Перегляд HR-графіка»/);

    model.setMode(manage, 'deny');
    const changed = editor.renderCapabilityCard(model, manage);
    assert.match(changed, /Зараз: доступ є/);
    assert.match(changed, /Після збереження \(прогноз\): доступу немає/);

    const financeHtml = editor.renderCapabilityCard(model, finance);
    assert.doesNotMatch(financeHtml, /data-mode="allow"/);
    assert.match(financeHtml, /Лише через роль\./);
    assert.match(financeHtml, /aria-describedby="aaeLock-action_finance_manage"/);
});

test('AC-33: draft warnings flag redundant allows and missing prerequisites; review requires confirming critical grants', () => {
    const model = catalogEditor();
    const view = model.config.capabilities.find(item => item.key === 'hr.schedule.view');
    const manage = model.config.capabilities.find(item => item.key === 'hr.schedule.manage');
    const revenue = model.config.capabilities.find(item => item.key === 'view_revenue');
    model.setMode(view, 'allow');
    assert.match(editor.renderCapabilityCard(model, view), /Окремий дозвіл зайвий/);
    model.setMode(view, 'deny');
    assert.match(editor.renderCapabilityCard(model, manage), /Не працюватиме без: «Перегляд HR-графіка»/);
    model.setMode(revenue, 'allow');
    const summary = editor.reviewSummary(model);
    assert.deepEqual(summary.criticalGrants.map(change => change.definition.key), ['view_revenue']);
    assert.ok(summary.other.some(change => change.definition.key === 'hr.schedule.view'));
});

test('AC-28: the editor opens the membership of the business the owner works in, and stays on the account without one', () => {
    const opened = membershipEditor({ preferBusinessContexts: ['dar', 'event_genix'] });
    assert.equal(opened.scope, 'business:7:12');
    assert.equal(opened.draft.role, 'animator');
    const fallback = membershipEditor({ preferBusinessContexts: ['crm'] });
    assert.equal(fallback.scope, 'account');
    assert.equal(membershipEditor().scope, 'account', 'without a preference the old account default stays');
});

test('reason sentences are Ukrainian for role, implied and explicit decisions', () => {
    const labels = { manager: 'Менеджер' };
    assert.equal(editor.reasonSentence({ source: 'role_preset', sourceRole: 'manager', reason: 'granted_by_role_preset' }, labels), 'Є за роллю «Менеджер»');
    assert.equal(editor.reasonSentence({ source: 'implied', sourceRole: 'manager', impliedBy: { key: 'hr.staff.manage', label: 'Керування HR-даними персоналу' } }, labels),
        'Входить у «Керування HR-даними персоналу» (роль «Менеджер»)');
    assert.equal(editor.reasonSentence({ source: 'default_deny', reason: 'non_delegable_explicit_allow_ignored' }), 'Окремий дозвіл не діє: право дає лише основна роль');
    const source = fs.readFileSync(path.join(ROOT, 'js', 'account-access-editor.js'), 'utf8');
    for (const english of ['Effective allow', 'Effective deny', 'Before / after', 'Preview preset', 'Stored:', 'за замовченням']) {
        assert.equal(source.includes(english), false, `${english} must not be shown`);
    }
    const css = fs.readFileSync(path.join(ROOT, 'css', 'account-access-editor.css'), 'utf8');
    assert.match(css, /\.account-access-editor-root \.sr-only/);
    assert.doesNotMatch(css, /min-height: 34px/);
});
