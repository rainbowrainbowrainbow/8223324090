'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { businessModuleCatalog, configuredBusinessModuleEnabled } = require('../services/businessModuleRegistry');

const SIDEBAR = fs.readFileSync(path.join(__dirname, '../js/components/sidebar.js'), 'utf8');
const MODULES = ['dashboard', 'timeline', 'tasks', 'customers', 'leads', 'omni', 'programs', 'settings'];

function renderSidebar(t, role, options = {}) {
    const context = options.context === undefined ? 'event_genix' : options.context;
    const status = options.status || (context ? 'ready' : 'selection_required');
    const modules = options.modules || MODULES;
    const membership = { businessContext: context, role, accessMode: 'membership', businessModules: modules };
    const user = {
        id: 101, username: 'sidebar_navigation_fixture', role, roles: [role, ...(options.extraRoles || [])],
        extraRoles: options.extraRoles || [], pageDenylist: options.pageDenylist || [],
        activeBusinessContext: context, activeBusinessMembership: membership,
        membershipMode: 'membership', accessContext: { status },
        businessMembershipAccess: { configured: true, membershipEnabled: true, activeMembership: membership }
    };
    const profile = context && status === 'ready' ? {
        key: context, accessMode: 'membership',
        gamificationAvailable: options.gamificationAvailable === true,
        modules: { source: 'business_registry', enabled: Object.fromEntries(
            businessModuleCatalog(context).map(({ key }) => [key,
                configuredBusinessModuleEnabled({ contextKey: context, modules }, key)])
        ) },
        timeline: { mode: options.education ? 'education' : (context === 'event_genix' ? 'park' : 'simple'), roomTimelineEnabled: true }
    } : null;
    const dom = new JSDOM(options.withShell
        ? '<!doctype html><button id="sidebarToggle" type="button">Menu</button><aside id="sidebarNav"><div id="sidebarLinks" class="sidebar-links"></div></aside><div id="sidebarOverlay" class="hidden"></div>'
        : '<!doctype html><div id="sidebarLinks" class="sidebar-links"></div>', {
        url: options.url || 'https://sidebar.test/', runScripts: 'outside-only'
    });
    t.after(async () => {
        if (options.withShell) await new Promise(resolve => setTimeout(resolve, 350));
        dom.window.close();
    });
    const window = dom.window;
    if (options.mobile) Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    window.AppState = { currentUser: user };
    window.RolePreview = {
        getPreviewRole: () => options.previewRole || null,
        getEffectiveRole: () => options.previewRole || role
    };
    window.CrmBusinessContext = {
        current: () => context,
        canAccess: () => options.businessAllowed !== false,
        hasModule: (_context, moduleId) => profile?.modules.enabled[moduleId] === true,
        activeProfile: () => profile,
        profileFor: target => target === context ? profile : null
    };
    window.canAccessPage = options.canAccessPage || (page => resolveCapability(options.previewRole
        ? { role: options.previewRole, roles: [options.previewRole] } : user, page, { type: 'page' }).allowed);
    window.resolveCapability = options.resolveCapability || resolveCapability;
    window.requestAnimationFrame = () => 0;
    window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    if (options.savedExtras) window.localStorage.setItem('eg_sidebar_extra_menu_items_v3', JSON.stringify(options.savedExtras));
    vm.runInContext(SIDEBAR, dom.getInternalVMContext(), { filename: 'js/components/sidebar.js' });
    vm.runInContext("Sidebar.render('#sidebarLinks', { refreshOperational: false })", dom.getInternalVMContext());
    const links = selector => [...window.document.querySelectorAll(selector)].map(link => link.getAttribute('href')).sort();
    return {
        all: links('#sidebarLinks a.sbn-row'),
        system: links('[data-group-key="system"] a.sbn-row'),
        hr: links('[data-group-key="team"] a.sbn-row'),
        groups: [...window.document.querySelectorAll('#sidebarLinks [data-group-key]')].map(group => group.dataset.groupKey).sort(),
        user, profile, document: window.document, window
    };
}

test('Park admins can see every team bucket while other business presets stay scoped', t => {
    const park = renderSidebar(t, 'admin');
    for (const bucket of ['workers', 'interns', 'reserve', 'dismissed']) {
        assert.equal(park.window.HrTeamBucketAccess.canSeeBucket(bucket, park.user), true, bucket);
    }
    // AC-25: the blacklist bucket follows hr.staff.blacklist.view (the server filters those rows).
    assert.equal(park.window.HrTeamBucketAccess.canSeeBucket('blacklist', park.user),
        resolveCapability(park.user, 'hr.staff.blacklist.view').allowed);
    const foreign = renderSidebar(t, 'admin', { context: 'dar' });
    assert.equal(foreign.window.HrTeamBucketAccess.canSeeBucket('reserve', foreign.user), false);
    assert.equal(foreign.window.HrTeamBucketAccess.canSeeBucket('blacklist', foreign.user), false);
});

test('mobile menu changes once per button activation and never on pointer release alone', t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, mobile: true });
    window.eval('Sidebar.initToggle(); Sidebar.initToggle();');
    const toggle = document.getElementById('sidebarToggle');
    const sidebar = document.getElementById('sidebarNav');
    const overlay = document.getElementById('sidebarOverlay');
    toggle.dispatchEvent(new window.Event('pointerup', { bubbles: true }));
    assert.equal(sidebar.classList.contains('open'), false, 'opening before click can retarget the touch click to the overlay');
    toggle.click();
    assert.equal(sidebar.classList.contains('open'), true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(overlay.classList.contains('hidden'), false);
    assert.equal(document.body.classList.contains('sidebar-mobile-open'), true);
    toggle.click();
    assert.equal(sidebar.classList.contains('open'), false, 'keyboard/programmatic activation must not be swallowed after a touch');
    toggle.click();
    overlay.dispatchEvent(new window.Event('pointerup', { bubbles: true }));
    assert.equal(sidebar.classList.contains('open'), true, 'overlay stays until the completed click');
    overlay.click();
    assert.equal(sidebar.classList.contains('open'), false);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(overlay.getAttribute('aria-hidden'), 'true');
    assert.equal(document.body.classList.contains('sidebar-mobile-open'), false);
});

test('alerts opened from the phone menu close the menu first, so the panel is not left under it', t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, mobile: true });
    window.eval('Sidebar.initToggle();');
    let menuOpenWhenPanelOpened = null;
    window.toggleAlertsPanel = () => { menuOpenWhenPanelOpened = document.body.classList.contains('sidebar-mobile-open'); };
    document.getElementById('sidebarToggle').click();
    assert.equal(document.body.classList.contains('sidebar-mobile-open'), true);
    document.getElementById('focusChipAlerts').click();
    assert.equal(menuOpenWhenPanelOpened, false);
    assert.equal(document.getElementById('sidebarNav').classList.contains('open'), false);
});

test('team money reports sit right under finance with their own name', t => {
    const { document } = renderSidebar(t, 'creator');
    const rows = [...document.querySelectorAll('[data-group-key="sales"] a.sbn-row')];
    const finance = rows.findIndex(row => row.getAttribute('href') === '/finance');
    assert.ok(finance >= 0);
    assert.equal(rows[finance + 1].getAttribute('href'), '/reports');
    assert.match(rows[finance + 1].textContent, /Фінзвіти команди/);
});

test('HR Today attendance can be saved as a favorite and follows the existing tab access', t => {
    const href = '/hr#today';
    const addSelector = `#sidebarAddFavorite [data-sidebar-add-href="${href}"]`;
    const favoriteSelector = `#sidebarDesignExtras a[href="${href}"]`;
    const options = { withShell: true, url: 'https://sidebar.test/hr#today' };
    const { document, window, hr } = renderSidebar(t, 'creator', options);

    assert.ok(!hr.includes(href));
    assert.equal(document.querySelector(favoriteSelector), null);
    document.querySelector('[data-sidebar-favorites-edit="start"]').click();
    document.querySelector('[data-sidebar-favorites-add]').click();
    const add = document.querySelector(addSelector);
    assert.match(add.textContent, /Відмічалка на сьогодні/);
    add.click();
    assert.equal(document.querySelector(addSelector), null, 'an added page leaves the list of pages to add');
    document.querySelector('[data-sidebar-favorites-edit="done"]').click();
    assert.ok(document.querySelector(favoriteSelector));

    const saved = JSON.parse(window.localStorage.getItem('eg_sidebar_favorites_v4:101:event_genix'));
    assert.ok(saved.hrefs.includes(href));
    assert.equal(saved.pending, true, 'the edit waits for the server');
    const savedExtras = saved.hrefs.map(savedHref => ({ href: savedHref }));
    const reopened = renderSidebar(t, 'creator', { ...options, savedExtras });
    assert.ok(reopened.document.querySelector(favoriteSelector).classList.contains('is-active'));
    const denied = renderSidebar(t, 'creator', {
        ...options, savedExtras,
        resolveCapability: () => ({ allowed: false })
    });
    assert.equal(denied.document.querySelector(favoriteSelector), null);
    denied.document.querySelector('[data-sidebar-favorites-edit="start"]').click();
    denied.document.querySelector('[data-sidebar-favorites-add]').click();
    assert.equal(denied.document.querySelector(addSelector), null);
});

test('education entry stays visible in default and saved menus only for an allowed education business', t => {
    for (const savedExtras of [null, [{ href: '/chat', label: 'Чат' }]]) {
        const options = { context: 'dar', education: true, withShell: true, savedExtras };
        const rendered = renderSidebar(t, 'creator', options);
        const educationLinks = [...rendered.document.querySelectorAll('#sidebarDesignExtras a.sbn-row')]
            .filter(link => link.textContent.includes('Заняття'));
        assert.equal(educationLinks.length, 1);
        assert.equal(educationLinks[0].getAttribute('href'), '/?businessContext=dar&educationSchedule=today');
        const favorites = rendered.window.localStorage.getItem('eg_sidebar_extra_menu_items_v3');
        if (savedExtras) {
            assert.deepEqual(JSON.parse(favorites).map(item => item.href), ['/profile?tab=myday', '/chat']);
        } else {
            assert.equal(favorites, null);
        }
        assert.ok(rendered.all.includes('/training'), 'HR Training stays in its own menu');
    }
    for (const options of [
        { context: 'event_genix', withShell: true },
        { context: 'dar', education: true, withShell: true, businessAllowed: false },
        { context: 'dar', withShell: true }
    ]) {
        const rendered = renderSidebar(t, 'creator', options);
        assert.equal(rendered.document.querySelectorAll('#sidebarDesignExtras a[href*="educationSchedule"]').length, 0);
    }
});

test('education entry is active for all five tabs, including direct links without date', t => {
    for (const tab of ['today', 'schedule', 'groups', 'attendance', 'reports']) {
        const rendered = renderSidebar(t, 'creator', {
            context: 'dar', education: true, withShell: true,
            url: `https://sidebar.test/?businessContext=dar&educationSchedule=${tab}`
        });
        const link = rendered.document.querySelector('#sidebarDesignExtras a[href*="educationSchedule"]');
        assert.equal(link?.classList.contains('is-active'), true, tab);
    }
});

test('primary director renders the creator business menu except the kitchen queue after membership cutover', t => {
    const creator = renderSidebar(t, 'creator');
    const director = renderSidebar(t, 'director');
    assert.equal(director.profile.modules.enabled.hr, false, 'fixture reproduces the unmigrated HR module');
    assert.equal(director.profile.modules.enabled.warehouse, false, 'fixture reproduces the disabled System module');
    // The kitchen queue is the creator's own page: the owner opened it to that role alone.
    assert.ok(creator.all.includes('/kitchen-queue'));
    assert.deepEqual(director.all, creator.all.filter(href => href !== '/kitchen-queue'));
    assert.deepEqual(director.groups, creator.groups);
    assert.deepEqual(director.system, creator.system);
    assert.deepEqual(director.hr, creator.hr);
    for (const href of ['/guardian-ops', '/center', '/center?tab=tickets', '/timeline-settings', '/warehouse', '/demo']) {
        assert.ok(director.system.includes(href), `System restores ${href}`);
    }
    assert.equal(director.system.includes('/chat'), false, 'team chat is not duplicated as an assistant entry in System');
    for (const href of ['/hr', '/hr#team', '/hr#structure', '/hr#payroll', '/hr#other', '/checkin', '/training']) {
        assert.ok(director.hr.includes(href), `HR restores ${href}`);
    }
    assert.equal(director.user.role, 'director');
    assert.deepEqual(director.user.extraRoles, []);
});

test('game navigation follows the edition even for directors and saved favorites', t => {
    const savedExtras = [
        { href: '/game', label: 'Гра' },
        { href: '/profile?tab=achievements', label: 'Досягнення' },
        { href: '/copilot', label: 'AI менеджер' }
    ];
    for (const role of ['creator', 'director']) {
        const options = { savedExtras, withShell: true };
        const park = renderSidebar(t, role, options);
        const full = renderSidebar(t, role, { ...options, gamificationAvailable: true });
        assert.equal(park.system.includes('/game'), false);
        assert.equal(full.system.includes('/game'), true);
        for (const { href } of savedExtras) {
            const selector = `#sidebarDesignExtras a[href="${href}"]`;
            assert.equal(Boolean(park.document.querySelector(selector)), false, href);
            assert.equal(Boolean(full.document.querySelector(selector)), href === '/game', href);
        }
    }
});

test('canonical explicit page denies still remove a director page and all its hash links', t => {
    const director = renderSidebar(t, 'director', { pageDenylist: ['/hr', '/center', '/warehouse'] });
    assert.ok(!director.all.some(href => href === '/hr' || href.startsWith('/hr#')));
    assert.ok(!director.all.some(href => href === '/center' || href.startsWith('/center?')));
    assert.ok(!director.system.includes('/warehouse'));
    assert.ok(director.system.includes('/guardian-ops'), 'unrelated director navigation remains available');
    assert.ok(director.hr.includes('/training'), 'unrelated HR links remain available');
});

test('lower roles and an extra director role do not inherit primary-director module visibility', t => {
    for (const role of ['senior_manager', 'manager', 'hr', 'animator']) {
        for (const extraRoles of [[], ['director']]) {
            const rendered = renderSidebar(t, role, { extraRoles });
            assert.ok(!rendered.all.includes('/hr'), `${role}/${extraRoles} keeps HR hidden`);
            assert.ok(!rendered.system.includes('/warehouse'), `${role}/${extraRoles} keeps disabled modules hidden`);
            if (resolveCapability(rendered.user, '/programs', { type: 'page' }).allowed) {
                assert.ok(rendered.all.includes('/programs'), 'supported and permitted modules continue to render');
            }
        }
    }
});

test('role preview cannot retain director navigation beyond the preview role business modules', t => {
    const preview = renderSidebar(t, 'director', { previewRole: 'manager' });
    const manager = renderSidebar(t, 'manager');
    assert.deepEqual(preview.all, manager.all);
    assert.ok(!preview.all.includes('/hr'));
    assert.ok(!preview.system.includes('/warehouse'));
});

test('director navigation remains business-scoped and preserves Maysternya restrictions', t => {
    for (const context of ['dar', 'fixture_studio']) {
        const creator = renderSidebar(t, 'creator', { context });
        const director = renderSidebar(t, 'director', { context });
        assert.deepEqual(director.all, creator.all, context);
        assert.ok(!director.all.includes('/maysternya-doli'), 'other businesses do not grant the private MD shell');
    }
    const md = renderSidebar(t, 'director', { context: 'maysternya_doli' });
    assert.ok(!md.all.includes('/hr'));
    assert.ok(!md.all.includes('/warehouse'));
    assert.ok(!md.all.some(href => href === '/' || href.startsWith('/?')), 'MD never adds the Park timeline');
});

test('missing business selection or unavailable access cannot restore director modules', t => {
    for (const options of [{ context: null }, { status: 'unavailable' }, { status: 'selection_required' }]) {
        const rendered = renderSidebar(t, 'director', options);
        assert.ok(!rendered.all.includes('/hr'));
        assert.ok(!rendered.system.includes('/warehouse'));
        assert.ok(!rendered.system.includes('/guardian-ops'));
    }
});

test('one Product certificate entry stays active on every certificate route', t => {
    for (const route of ['/certificates', '/certificates/check?code=TEST', '/certificates/new', '/certificates/batch']) {
        const rendered = renderSidebar(t, 'creator', { url: `https://sidebar.test${route}` });
        const links = [...rendered.document.querySelectorAll('[data-group-key="product"] a.sbn-row')]
            .filter(link => link.dataset.pageAccess === '/certificates');
        assert.equal(links.length, 1, `${route}: one certificate entry`);
        assert.equal(links[0].getAttribute('href'), '/certificates');
        assert.equal(links[0].getAttribute('aria-current'), 'page', `${route}: active entry`);
    }
});

test('certificate entry uses the allowed check route when the registry is denied', t => {
    const checkOnly = renderSidebar(t, 'creator', {
        url: 'https://sidebar.test/certificates/check?code=TEST',
        canAccessPage: page => page === '/certificates/check'
    });
    const entry = checkOnly.document.querySelector('[data-group-key="product"] a.sbn-row[data-page-access="/certificates"]');
    assert.equal(entry?.getAttribute('href'), '/certificates/check');
    assert.equal(entry?.getAttribute('aria-current'), 'page');

    const denied = renderSidebar(t, 'creator', { canAccessPage: () => false });
    assert.equal(denied.document.querySelector('a.sbn-row[data-page-access="/certificates"]'), null);
});

test('the profile row is a button that opens the account menu', t => {
    const dom = new JSDOM(`<!doctype html><aside id="sidebarNav" class="sidebar-nav">
        <button type="button" id="sidebarIdentityCard" aria-haspopup="menu" aria-expanded="false"><span id="sidebarIdentityAvatar"></span><span id="sidebarIdentityName"></span><span id="sidebarIdentityRole"></span></button>
    </aside>`, { url: 'https://sidebar.test/dashboard', runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    dom.window.AppState = { currentUser: { id: 1, name: 'Тест', username: 'test', role: 'creator' } };
    const context = dom.getInternalVMContext();
    vm.runInContext(SIDEBAR, context, { filename: 'js/components/sidebar.js' });
    vm.runInContext('Sidebar.initUserCard()', context);
    const sidebar = dom.window.document.getElementById('sidebarNav');
    assert.equal(sidebar.classList.contains('has-command-identity'), true);
    assert.equal(dom.window.document.getElementById('sidebarIdentityName').textContent, 'Тест');
    assert.match(SIDEBAR, /<button[^>]*id="sidebarIdentityCard"[^>]*aria-haspopup="menu"/, 'the row is a native button');
});

test('the admin role may open the Sound links; roles without the page still may not', t => {
    const soundLinks = role => {
        const { window } = renderSidebar(t, role);
        const sidebar = window.eval('Sidebar');
        return [...sidebar.NAV_ITEMS].filter(item => String(item.href || '').startsWith('/sound'))
            .filter(item => sidebar.hasAccess(item, role))
            .map(item => String(item.href)).sort();
    };
    assert.deepEqual(soundLinks('admin'), ['/sound#announcements', '/sound#library', '/sound#projects'],
        'owner decision: admin uses the sound library');
    assert.deepEqual(soundLinks('manager'), soundLinks('admin'));
    for (const role of ['hr', 'marketer', 'animator']) assert.deepEqual(soundLinks(role), [], role);
});
