'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { getPermissions } = require('../config/roles');
const { businessModuleCatalog, configuredBusinessModuleEnabled } = require('../services/businessModuleRegistry');

const SIDEBAR = fs.readFileSync(path.join(__dirname, '../js/components/sidebar.js'), 'utf8');
const MODULES = ['dashboard', 'timeline', 'tasks', 'customers', 'leads', 'omni', 'programs', 'settings'];
const STORAGE_KEY = 'eg_task_entry_scope_v1';

function sidebarFor(t, role, scope) {
    const membership = { businessContext: 'event_genix', role, accessMode: 'membership', businessModules: MODULES };
    const user = {
        id: 101, username: 'task_entry_fixture', role, roles: [role], extraRoles: [], pageDenylist: [],
        activeBusinessContext: 'event_genix', activeBusinessMembership: membership, membershipMode: 'membership',
        accessContext: { status: 'ready' },
        businessMembershipAccess: { configured: true, membershipEnabled: true, activeMembership: membership }
    };
    const profile = {
        key: 'event_genix', accessMode: 'membership', gamificationAvailable: false,
        modules: { source: 'business_registry', enabled: Object.fromEntries(businessModuleCatalog('event_genix').map(({ key }) =>
            [key, configuredBusinessModuleEnabled({ contextKey: 'event_genix', modules: MODULES }, key)])) },
        timeline: { mode: 'park', roomTimelineEnabled: true }
    };
    const dom = new JSDOM('<!doctype html><button id="sidebarToggle" type="button">Menu</button><aside id="sidebarNav"><div id="sidebarLinks" class="sidebar-links"></div></aside><div id="sidebarOverlay" class="hidden"></div>', { url: 'https://sidebar.test/', runScripts: 'outside-only' });
    t.after(async () => { await new Promise(resolve => setTimeout(resolve, 350)); dom.window.close(); });
    const { window } = dom;
    window.AppState = { currentUser: user };
    window.RolePreview = { getPreviewRole: () => null, getEffectiveRole: () => role };
    window.CrmBusinessContext = {
        current: () => 'event_genix', canAccess: () => true, hasModule: (_c, id) => profile.modules.enabled[id] === true,
        activeProfile: () => profile, profileFor: () => profile
    };
    window.canAccessPage = page => resolveCapability(user, page, { type: 'page' }).allowed;
    window.resolveCapability = resolveCapability;
    window.requestAnimationFrame = () => 0;
    window.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    if (scope) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ key: `101:${role}`, scope }));
    vm.runInContext(SIDEBAR, dom.getInternalVMContext(), { filename: 'js/components/sidebar.js' });
    vm.runInContext("Sidebar.render('#sidebarLinks', { refreshOperational: false })", dom.getInternalVMContext());
    const hrefs = [...window.document.querySelectorAll('#sidebarNav a[href]')].map(a => a.getAttribute('href'))
        .concat([...window.document.querySelectorAll('[data-sidebar-extra-page]')].map(input => input.value));
    return { window, hrefs };
}

test('task manager signal matches the permissions the My Day composer uses', t => {
    const { window } = sidebarFor(t, 'director', 'manager');
    const isManager = window.CrmTaskEntry.isManagerPermissions;
    for (const role of ['director', 'senior_manager', 'manager', 'hr', 'senior_instructor']) {
        assert.equal(isManager(getPermissions({ role })), true, role);
    }
    for (const role of ['instructor', 'security', 'admin', 'accountant']) {
        assert.equal(isManager(getPermissions({ role })), false, role);
    }
    assert.equal(isManager(null), false);
});

test('non-manager task links lead to My Day, managers and unknown scope keep Task Center', t => {
    const member = sidebarFor(t, 'instructor', 'member').window.CrmTaskEntry;
    for (const href of ['/tasks', '/tasks?view=my', '/tasks?view=today', '/tasks?view=waiting', '/tasks?source=center-ops']) {
        assert.equal(member.href(href), '/profile?tab=myday', href);
    }
    assert.equal(member.href('/tasks?open=42&businessContext=dar'), '/profile?tab=myday&open=42&businessContext=dar');
    assert.equal(member.href('/profile?tab=myday'), '/profile?tab=myday');
    assert.equal(member.href('/staff'), '/staff');
    for (const scope of ['manager', null]) {
        const api = sidebarFor(t, 'director', scope).window.CrmTaskEntry;
        assert.equal(api.href('/tasks?view=my'), '/tasks?view=my', String(scope));
        assert.equal(api.href('/tasks?open=42'), '/tasks?open=42', String(scope));
    }
});

test('Task Center nav entries are hidden for non-managers and kept for managers', t => {
    const taskLinks = hrefs => hrefs.filter(href => href === '/tasks' || href.startsWith('/tasks?'));
    const manager = sidebarFor(t, 'director', 'manager');
    assert.ok(taskLinks(manager.hrefs).includes('/tasks'));
    const member = sidebarFor(t, 'instructor', 'member');
    assert.deepEqual(taskLinks(member.hrefs), []);
    assert.equal(sidebarFor(t, 'instructor', null).hrefs.includes('/tasks'), true, 'unknown scope must not hide the entry');
});

function coalesceContext() {
    const start = SIDEBAR.indexOf('    function _coalesceSidebarRequest(');
    const end = SIDEBAR.indexOf('    async function _fetchBusinessLiveCounters(', start);
    assert.ok(start >= 0 && end > start);
    const context = vm.createContext({
        _state: { requestCache: new Map() }, _sidebarRequestScopeKey: url => url,
        SIDEBAR_OPERATIONAL_REQUEST_TTL: 60000, Date, Map, Promise
    });
    vm.runInContext(SIDEBAR.slice(start, end), context);
    return context;
}

test('forced sidebar read never joins an older in-flight request and cannot be overwritten by it', async () => {
    const ctx = coalesceContext();
    const pending = [];
    const factory = () => new Promise(resolve => pending.push(resolve));
    const first = ctx._coalesceSidebarRequest('task-cabinet', '/api/x', factory, {});
    const joined = ctx._coalesceSidebarRequest('task-cabinet', '/api/x', factory, {});
    await Promise.resolve();
    assert.equal(pending.length, 1, 'normal reads still join the in-flight request');
    const forced = ctx._coalesceSidebarRequest('task-cabinet', '/api/x', factory, { force: true });
    await Promise.resolve();
    assert.equal(pending.length, 2, 'forced read starts its own request');
    pending[1]({ v: 'new' });
    assert.deepEqual(await forced, { v: 'new' });
    pending[0]({ v: 'old' });
    assert.deepEqual(await first, { v: 'old' });
    await joined;
    const cached = await ctx._coalesceSidebarRequest('task-cabinet', '/api/x', factory, {});
    assert.deepEqual(cached, { v: 'new' }, 'a stale response must not replace the newer cache entry');
});
