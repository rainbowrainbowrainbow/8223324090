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
    window.CSS = { escape: String };
    window.requestAnimationFrame = () => 0;
    window.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    if (options.savedExtras) window.localStorage.setItem('eg_sidebar_extra_menu_items_v3', JSON.stringify(options.savedExtras));
    if (options.savedGroups) window.localStorage.setItem('pzp_sidebar_groups', JSON.stringify(options.savedGroups));
    if (options.savedGroups) window.localStorage.setItem('pzp_sidebar_group_state_version', 'seven-groups-v1');
    vm.runInContext(SIDEBAR, dom.getInternalVMContext(), { filename: 'js/components/sidebar.js' });
    vm.runInContext("Sidebar.render('#sidebarLinks', { refreshOperational: false })", dom.getInternalVMContext());
    const links = selector => [...window.document.querySelectorAll(selector)].map(link => link.getAttribute('href')).sort();
    return {
        // A page stands in the favorites or in its group, never in both.
        all: links('#sidebarLinks a.sbn-row, #sidebarDesignExtras a.sbn-row'),
        system: links('[data-group-key="system"] a.sbn-row'),
        hr: links('[data-group-key="team"] a.sbn-row'),
        product: links('[data-group-key="product"] a.sbn-row'),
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
    document.getElementById('sidebarAlertsButton').click();
    assert.equal(menuOpenWhenPanelOpened, false);
    assert.equal(document.getElementById('sidebarNav').classList.contains('open'), false);
});

test('the menu has seven groups in the approved order and every page stands in one of them', t => {
    const { document, window } = renderSidebar(t, 'creator');
    const titles = [...document.querySelectorAll('#sidebarLinks [data-group-key]')].map(group => group.dataset.groupKey);
    assert.deepEqual(titles, ['today', 'sales', 'money', 'product', 'creative', 'team', 'system']);
    const nav = window.eval('Sidebar').NAV_ITEMS;
    const labels = Object.fromEntries([...nav].filter(item => item.type === 'group').map(item => [item.key, item.label]));
    assert.deepEqual({ ...labels }, {
        today: 'Сьогодні', sales: 'Клієнти й продажі', money: 'Гроші', product: 'Продукти й склад',
        creative: 'Творчість', team: 'Команда', system: 'Система'
    });
    const pages = [...nav].filter(item => item.href);
    assert.equal(new Set(pages.map(item => item.href)).size, pages.length, 'no page is listed twice');
    for (const page of pages) assert.ok(labels[page.group], `${page.href} belongs to a known group`);
    const at = href => pages.find(item => item.href === href)?.group;
    assert.deepEqual(['/', '/dashboard', '/maysternya-doli'].map(at), ['today', 'today', 'today']);
    assert.deepEqual(['/certificates', '/customers'].map(at), ['sales', 'sales']);
    assert.deepEqual(['/finance', '/cashier-payments', '/accounting-deposits'].map(at), ['money', 'money', 'money']);
    assert.deepEqual(['/warehouse', '/center?tab=tickets', '/kitchen-queue'].map(at), ['product', 'product', 'product']);
    assert.deepEqual(['/afisha', '/designs', '/graduation'].map(at), ['creative', 'creative', 'creative']);
});

test('tabs of one page share one row, stay addable to the favourites and win there', t => {
    const TABS = { '/programs': ['kitchen-cakes', 'kitchen-menu', 'catalogs'], '/sound#projects': ['library', 'announcements'], '/omni': ['accounts'] };
    const row = (document, href) => document.querySelector(`#sidebarNav a.sbn-row[href="${href}"]`);
    const active = document => [...document.querySelectorAll('#sidebarNav a.sbn-row.is-active')].map(item => item.getAttribute('href'));
    for (const [page, tabs] of Object.entries(TABS)) {
        for (const tab of tabs) {
            const href = `${page.split('#')[0]}#${tab}`;
            const { document, window } = renderSidebar(t, 'creator', { withShell: true, url: `https://sidebar.test${href}` });
            assert.ok(row(document, page), page);
            assert.equal(row(document, href), null, `${href} has no row of its own`);
            assert.deepEqual(active(document), [page], href);
            assert.ok(window.eval('Sidebar').mobileItems().some(item => item.key === href), `${href} can still stand in the phone panel`);

            document.querySelector('[data-sidebar-favorites-edit="start"]').click();
            document.querySelector('[data-sidebar-favorite-remove]').click();
            document.querySelector('[data-sidebar-favorites-add]').click();
            document.querySelector(`#sidebarAddFavorite [data-sidebar-add-href="${href}"]`).click();
            document.querySelector('[data-sidebar-favorites-edit="done"]').click();
            assert.ok(row(document, href), `${href} is a favourite`);
            assert.ok(row(document, page), `${page} stays in its group`);
            assert.deepEqual(active(document), [href], 'the favourite tab is the active row');
        }
    }
});

test('the kitchen starts with cakes in the favourites when it may open products', t => {
    const cakes = (role, options) => renderSidebar(t, role, { withShell: true, ...options })
        .document.querySelector('#sidebarDesignExtras a[href="/programs#kitchen-cakes"]');
    const canAccessPage = () => true;
    const allowed = { canAccessPage, resolveCapability: () => ({ allowed: true }) };
    for (const role of ['head_chef', 'cook', 'head_pastry', 'pastry_chef']) assert.ok(cakes(role, allowed), role);
    assert.equal(cakes('manager', allowed), null);
    assert.equal(cakes('cook'), null, 'the page access itself is not changed');
});

test('the kitchen queue takes no favourite place from the creator and can still be added by hand', t => {
    const favorite = '#sidebarDesignExtras a[href="/kitchen-queue"]';
    const inGroup = '[data-group-key="product"] a[href="/kitchen-queue"]';
    for (const savedExtras of [undefined, [{ href: '/chat', label: 'Чат' }]]) {
        const { document } = renderSidebar(t, 'creator', { withShell: true, savedExtras });
        assert.equal(document.querySelector(favorite), null);
        assert.ok(document.querySelector(inGroup), 'the page stays in its group');
        assert.ok(document.querySelector('#sidebarDesignExtras a[href="/afisha"]'), 'no usual page is pushed out');
    }
    const { document } = renderSidebar(t, 'creator', { withShell: true, savedExtras: [{ href: '/chat', label: 'Чат' }] });
    document.querySelector('[data-group-key="product"] [data-sidebar-favorite-star="/kitchen-queue"]').click();
    assert.ok(document.querySelector(favorite), 'an own choice is kept');
    for (const role of ['manager', 'cook', 'head_chef']) {
        assert.ok(renderSidebar(t, role, { withShell: true }).document.querySelector(favorite), role);
    }
});

test('team money reports sit right under finance with their own name', t => {
    const { document } = renderSidebar(t, 'creator');
    const rows = [...document.querySelectorAll('[data-group-key="money"] a.sbn-row')];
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
    document.querySelector('[data-sidebar-favorite-remove]').click();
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

test('pages to add stand in their menu groups, an eighth page is refused and the standard set comes back', t => {
    const { document, window } = renderSidebar(t, 'creator', { withShell: true });
    const favorites = () => [...document.querySelectorAll('[data-sidebar-favorite-row]')].map(row => row.dataset.sidebarFavoriteRow);
    const pick = href => document.querySelector(`#sidebarAddFavorite [data-sidebar-add-href="${href}"]`);
    const search = text => {
        const input = document.querySelector('#sidebarAddFavorite input');
        input.value = text;
        input.oninput();
    };
    const remove = href => document.querySelector(`[data-sidebar-favorite-row="${href}"] [data-sidebar-favorite-remove]`).click();
    const restore = () => document.querySelector('[data-sidebar-favorites-restore]');
    document.querySelector('[data-sidebar-favorites-edit="start"]').click();
    const standard = favorites();
    assert.equal(standard.length, 7);
    if (standard.includes('/afisha')) remove('/afisha');
    document.querySelector('[data-sidebar-favorites-add]').click();

    assert.equal(pick('/afisha').closest('[role="group"]').getAttribute('aria-label'), 'Творчість');
    assert.match(pick('/tasks?view=today').textContent, /Задачі: сьогодні/);
    assert.match(pick('/tasks?view=waiting').textContent, /Задачі: очікують/);
    search('творч');
    assert.ok(pick('/afisha'), 'a group name finds its pages');
    search('афі');
    assert.equal(document.querySelectorAll('[data-sidebar-add-href]').length, 1);
    pick('/afisha').click();
    assert.equal(favorites().length, 7);
    assert.ok(favorites().includes('/afisha'));

    search('');
    const eighth = pick('/customers');
    assert.equal(eighth.disabled, true);
    assert.match(document.querySelector('[data-sidebar-favorites-count]').textContent, /вже 7, а межа 7 сторінок/);
    const notes = [];
    window.showNotification = text => notes.push(text);
    document.querySelector('[data-sidebar-favorites-edit="done"]').click();
    document.querySelector('[data-sidebar-favorite-star="/customers"]').click();
    assert.match(notes.join(), /Приберіть зайву/, 'the star says why the page was not added');
    document.querySelector('[data-sidebar-favorites-edit="start"]').click();
    assert.ok(!favorites().includes('/customers'));

    remove('/chat');
    const own = favorites();
    document.querySelector('[data-sidebar-favorites-add]').click();
    restore().click();
    assert.deepEqual(favorites(), standard);
    assert.equal(restore().textContent, 'Скасувати повернення');
    restore().click();
    assert.deepEqual(favorites(), own, 'a restore by mistake can be taken back');
});

test('a list longer than the limit keeps its pages', t => {
    const longer = ['/customers', '/warehouse', '/finance', '/reports', '/designs', '/graduation', '/sales-funnel', '/omni'];
    const { document } = renderSidebar(t, 'creator', { withShell: true, savedExtras: longer.map(href => ({ href })) });
    const shown = [...document.querySelectorAll('#sidebarDesignExtras a.sbn-row')].map(link => link.getAttribute('href'));
    assert.deepEqual(longer.filter(href => !shown.includes(href)), []);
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
        assert.ok(rendered.all.includes('/training'), 'HR Training stays in the menu');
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
    const creator = renderSidebar(t, 'creator', { withShell: true });
    const director = renderSidebar(t, 'director', { withShell: true });
    assert.equal(director.profile.modules.enabled.hr, false, 'fixture reproduces the unmigrated HR module');
    assert.equal(director.profile.modules.enabled.warehouse, false, 'fixture reproduces the disabled System module');
    // The kitchen queue is the creator's own page: the owner opened it to that role alone.
    assert.ok(creator.all.includes('/kitchen-queue'));
    assert.deepEqual(director.all, creator.all.filter(href => href !== '/kitchen-queue'));
    assert.deepEqual(director.groups, creator.groups);
    assert.deepEqual(director.system, creator.system);
    assert.deepEqual(director.hr, creator.hr);
    for (const href of ['/guardian-ops', '/center', '/timeline-settings', '/demo']) {
        assert.ok(director.system.includes(href), `System restores ${href}`);
    }
    for (const href of ['/center?tab=tickets', '/warehouse']) {
        assert.ok(director.product.includes(href), `Products and stock restores ${href}`);
    }
    assert.equal(director.system.includes('/chat'), false, 'team chat is not duplicated as an assistant entry in System');
    for (const href of ['/hr', '/hr#team', '/hr#structure', '/hr#payroll', '/hr#other', '/checkin']) {
        assert.ok(director.hr.includes(href), `Team restores ${href}`);
    }
    assert.ok(director.all.includes('/training'), 'Training starts in the favorites');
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
        assert.equal(full.system.includes('/game'), false, 'a saved favorite is not repeated in its group');
        assert.equal(renderSidebar(t, role, { gamificationAvailable: true }).system.includes('/game'), true);
        for (const { href } of savedExtras) {
            const selector = `#sidebarDesignExtras a[href="${href}"]`;
            assert.equal(Boolean(park.document.querySelector(selector)), false, href);
            assert.equal(Boolean(full.document.querySelector(selector)), href === '/game', href);
        }
    }
});

test('canonical explicit page denies still remove a director page and all its hash links', t => {
    const director = renderSidebar(t, 'director', { withShell: true, pageDenylist: ['/hr', '/center', '/warehouse'] });
    assert.ok(!director.all.some(href => href === '/hr' || href.startsWith('/hr#')));
    assert.ok(!director.all.some(href => href === '/center' || href.startsWith('/center?')));
    assert.ok(!director.all.includes('/warehouse'));
    assert.ok(director.system.includes('/guardian-ops'), 'unrelated director navigation remains available');
    assert.ok(director.all.includes('/training'), 'unrelated HR links remain available');
});

test('lower roles and an extra director role do not inherit primary-director module visibility', t => {
    for (const role of ['senior_manager', 'manager', 'hr', 'animator']) {
        for (const extraRoles of [[], ['director']]) {
            const rendered = renderSidebar(t, role, { extraRoles });
            assert.ok(!rendered.all.includes('/hr'), `${role}/${extraRoles} keeps HR hidden`);
            assert.ok(!rendered.all.includes('/warehouse'), `${role}/${extraRoles} keeps disabled modules hidden`);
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
    assert.ok(!preview.all.includes('/warehouse'));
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
        assert.ok(!rendered.all.includes('/warehouse'));
        assert.ok(!rendered.system.includes('/guardian-ops'));
    }
});

test('one Product certificate entry stays active on every certificate route', t => {
    for (const route of ['/certificates', '/certificates/check?code=TEST', '/certificates/new', '/certificates/batch']) {
        const rendered = renderSidebar(t, 'creator', { withShell: true, url: `https://sidebar.test${route}` });
        const links = [...rendered.document.querySelectorAll('#sidebarNav a.sbn-row')]
            .filter(link => (link.dataset.pageAccess || link.dataset.sidebarFavorite) === '/certificates');
        assert.equal(links.length, 1, `${route}: one certificate entry`);
        assert.equal(links[0].getAttribute('href'), '/certificates');
        assert.equal(links[0].getAttribute('aria-current'), 'page', `${route}: active entry`);
    }
});

test('certificate entry uses the allowed check route when the registry is denied', t => {
    const checkOnly = renderSidebar(t, 'creator', {
        withShell: true,
        url: 'https://sidebar.test/certificates/check?code=TEST',
        canAccessPage: page => page === '/certificates/check'
    });
    const entry = checkOnly.document.querySelector('#sidebarNav a.sbn-row[data-sidebar-favorite="/certificates"]');
    assert.equal(entry?.getAttribute('href'), '/certificates/check');
    assert.equal(entry?.getAttribute('aria-current'), 'page');

    const denied = renderSidebar(t, 'creator', { withShell: true, canAccessPage: () => false });
    assert.equal(denied.document.querySelector('a.sbn-row[href^="/certificates"]'), null);
});

test('one group is open at a time and the current page opens its group', t => {
    const openGroups = document => [...document.querySelectorAll('#sidebarNav .sbn-group-items.is-open')]
        .map(items => items.closest('.sbn-group').dataset.groupKey);
    const { document, window } = renderSidebar(t, 'creator', { withShell: true, url: 'https://sidebar.test/customers' });
    const press = key => window.eval(`Sidebar.toggleGroup("${key}", document.querySelector('[data-group-key="${key}"] .sbn-group-head'))`);
    assert.deepEqual(openGroups(document), ['sales'], 'the group of the current page');

    press('system');
    assert.deepEqual(openGroups(document), ['system'], 'the other groups close');
    for (const head of document.querySelectorAll('#sidebarNav .sbn-group-head')) {
        const items = head.closest('.sbn-group').querySelector('.sbn-group-items');
        const open = items.classList.contains('is-open');
        assert.equal(head.getAttribute('aria-expanded'), String(open));
        assert.equal(items.hasAttribute('inert'), !open);
    }
    window.eval("Sidebar.render('#sidebarLinks')");
    assert.deepEqual(openGroups(document), ['system'], 'a redraw keeps the pressed group');

    press('system');
    assert.deepEqual(openGroups(document), [], 'all groups can be closed');
    window.eval("Sidebar.render('#sidebarLinks')");
    assert.deepEqual(openGroups(document), []);

    // The next page: no group holds it, so the saved choice is used.
    const next = (groups, url = 'https://sidebar.test/profile') => openGroups(renderSidebar(t, 'creator', {
        withShell: true, url, savedGroups: groups
    }).document);
    assert.deepEqual(next({ team: true }), ['team']);
    assert.deepEqual(next({ team: false }), []);
    assert.deepEqual(next({ team: true }, 'https://sidebar.test/customers'), ['sales']);
    assert.equal(next(null).length, 1, 'a new person sees one open group');
});

test('a favorite is not repeated in its group and comes back to the same place', t => {
    const { document, window } = renderSidebar(t, 'creator', {
        withShell: true, url: 'https://sidebar.test/customers', savedExtras: [{ href: '/chat', label: 'Чат' }]
    });
    const sales = () => [...document.querySelectorAll('[data-group-key="sales"] a.sbn-row')].map(row => row.getAttribute('href'));
    const favorites = () => [...document.querySelectorAll('#sidebarDesignExtras a.sbn-row')].map(row => row.getAttribute('href'));
    const active = () => [...document.querySelectorAll('#sidebarNav a.sbn-row.is-active')].map(row => row.getAttribute('href'));
    const before = sales();
    assert.ok(before.includes('/customers') && !favorites().includes('/customers'));
    assert.deepEqual(active(), ['/customers']);

    document.querySelector('[data-group-key="sales"] [data-sidebar-favorite-star="/customers"]').click();
    assert.ok(favorites().includes('/customers'));
    assert.deepEqual(sales(), before.filter(href => href !== '/customers'));
    assert.deepEqual(active(), ['/customers'], 'the row in the favorites is the only active one');

    document.querySelector('[data-sidebar-favorites-edit="start"]').click();
    document.querySelector('[data-sidebar-favorite-row="/customers"] [data-sidebar-favorite-remove]').click();
    document.querySelector('[data-sidebar-favorites-edit="done"]').click();
    assert.deepEqual(sales(), before, 'the page is back between the same neighbours');
    assert.deepEqual(active(), ['/customers']);
});

test('one row is active on every address of the menu', t => {
    const nav = [...renderSidebar(t, 'creator').window.eval('Sidebar').NAV_ITEMS]
        .filter(item => item.href && !item.educationWorkspace && !item.quickAccessOnly).map(item => item.href);
    for (const href of nav) {
        const { document } = renderSidebar(t, 'creator', { withShell: true, url: `https://sidebar.test${href}` });
        const active = document.querySelectorAll('#sidebarNav a.sbn-row.is-active');
        assert.ok(active.length <= 1, `${href}: ${[...active].map(row => row.getAttribute('href'))}`);
        assert.ok(document.querySelectorAll('#sidebarNav .sbn-group-head.has-active').length <= 1, href);
    }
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

const pause = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

test('phone Back closes the open menu first and keeps the page', async t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, mobile: true, url: 'https://sidebar.test/customers' });
    window.eval('Sidebar.initToggle();');
    const seen = [];
    window.addEventListener('popstate', event => seen.push(event.state));
    const sidebar = document.getElementById('sidebarNav');
    const before = window.history.length;
    document.getElementById('sidebarToggle').click();
    await pause();
    assert.equal(sidebar.classList.contains('open'), true);
    assert.equal(window.history.state?.sidebarLayer, 1, 'the open menu owns one step of history');
    window.history.back();
    await pause(60);
    assert.equal(sidebar.classList.contains('open'), false);
    assert.equal(window.location.pathname, '/customers');
    assert.equal(window.history.state?.sidebarLayer, undefined);
    assert.deepEqual(seen, [], 'pages do not see a step that only closed the menu');

    document.getElementById('sidebarToggle').click();
    await pause();
    document.getElementById('sidebarToggle').click();
    await pause(60);
    assert.equal(window.history.state?.sidebarLayer, undefined, 'closing by hand takes the step away again');
    assert.equal(window.history.length, before + 1, 'repeated opening does not pile up steps');
});

test('Back is left alone on the desktop', async t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, url: 'https://sidebar.test/customers' });
    window.eval('Sidebar.initToggle();');
    const before = window.history.length;
    document.getElementById('sidebarToggle').click();
    await pause();
    assert.equal(window.history.length, before);
});

test('the active row follows the address inside one page', async t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, url: 'https://sidebar.test/sound#library' });
    window.eval('Sidebar.init("#sidebarLinks");');
    await pause();
    const current = () => [...document.querySelectorAll('#sidebarLinks a.sbn-row[aria-current="page"]')].map(row => row.getAttribute('href'));
    assert.deepEqual(current(), ['/sound#projects'], 'a tab belongs to the row of its page');
    assert.equal(document.querySelector('#sidebarLinks a.sbn-row[href="/sound#library"]'), null);
    window.location.hash = '#log';
    await pause(40);
    assert.deepEqual(current(), ['/sound#projects']);
    const active = [...document.querySelectorAll('#sidebarLinks a.sbn-row.is-active')].map(row => row.getAttribute('href'));
    assert.deepEqual(active, ['/sound#projects'], 'the colour and the spoken state agree');
});

test('the menu comes back to its place on the next page and lets the person move it', t => {
    const { window, document } = renderSidebar(t, 'creator', { withShell: true, url: 'https://sidebar.test/customers' });
    const sidebar = document.getElementById('sidebarNav');
    let height = 900;
    Object.defineProperties(sidebar, { clientHeight: { value: 600 }, scrollHeight: { get: () => height } });
    const key = SIDEBAR.match(/MENU_SCROLL_KEY = '([^']+)'/)[1];
    window.sessionStorage.setItem(key, '240');
    window.eval('Sidebar.init("#sidebarLinks");');
    height = 1200;
    window.eval('Sidebar.render("#sidebarLinks", { refreshOperational: false });');
    assert.equal(sidebar.scrollTop, 240);
    sidebar.dispatchEvent(new window.Event('wheel'));
    sidebar.scrollTop = 80;
    height = 1500;
    window.eval('Sidebar.render("#sidebarLinks", { refreshOperational: false });');
    assert.equal(sidebar.scrollTop, 80, 'a later redraw does not take the menu away from the person');
    window.dispatchEvent(new window.Event('pagehide'));
    assert.equal(window.sessionStorage.getItem(key), '80');
});

test('the remembered menu belongs to one person and never widens access', t => {
    const KEY = SIDEBAR.match(/LAST_MENU_KEY = '([^']+)'/)[1];
    const creator = renderSidebar(t, 'creator', { withShell: true });
    creator.document.body.classList.add('shell-ready');
    creator.window.eval("Sidebar.render('#sidebarLinks', { refreshOperational: false });");
    const saved = creator.window.localStorage.getItem(KEY);
    assert.ok(saved, 'a confirmed menu is remembered');
    assert.ok(Object.values(JSON.parse(saved).pages).flat().length > 10);

    const animator = renderSidebar(t, 'animator', { withShell: true });
    const own = animator.all;
    animator.window.localStorage.setItem(KEY, saved);
    animator.window.eval("Sidebar.render('#sidebarLinks', { refreshOperational: false });");
    const shown = [...animator.document.querySelectorAll('#sidebarNav a.sbn-row')].map(row => row.getAttribute('href')).sort();
    assert.deepEqual(shown, own, 'the list of another person is ignored');
});

test('the dot on a closed group is silent for a screen reader without urgent work', t => {
    const { document } = renderSidebar(t, 'creator', { withShell: true });
    const signals = [...document.querySelectorAll('.sbn-group-signal')];
    assert.ok(signals.length > 0);
    for (const signal of signals) {
        assert.equal(signal.getAttribute('aria-hidden'), 'true');
        assert.ok(signal.textContent.trim() || signal.getAttribute('aria-label'), 'the dot has words for a screen reader');
    }
});

test('while a page opens, the frame of the page is shown only to a signed-in person', t => {
    const open = signedIn => {
        const { window, document } = renderSidebar(t, 'creator', { withShell: true, url: 'https://sidebar.test/customers' });
        const app = document.createElement('div');
        app.id = 'mainApp';
        document.body.append(app);
        if (signedIn) window.localStorage.setItem('pzp_token', 'test');
        window.eval('Sidebar.init("#sidebarLinks");');
        return document;
    };
    const known = open(true);
    assert.equal(known.body.classList.contains('shell-preview'), true);
    assert.equal(known.getElementById('crmShellSkeleton').getAttribute('aria-hidden'), 'true');
    const guest = open(false);
    assert.equal(guest.body.classList.contains('shell-preview'), false);
    assert.equal(guest.getElementById('crmShellSkeleton'), null);
});

test('the first frame of a page leaves the sign-in page alone', () => {
    const css = fs.readFileSync(path.join(__dirname, '../css/layout.css'), 'utf8');
    const rules = (css.match(/body\[data-page-group\]:not\([^)]*\)/g) || []).filter(rule => rule.includes('.shell-baseline'));
    assert.ok(rules.length > 0);
    for (const rule of rules) assert.match(rule, /\.auth-screen/, rule);
    for (const rule of rules) assert.match(rule, /\.timeline-dashboard-page/, rule);
});

test('Omni opens and leaves the channels by the address alone', () => {
    const omni = fs.readFileSync(path.join(__dirname, '../omni.html'), 'utf8').replace(/\r\n/g, '\n');
    const start = omni.indexOf('        function isChannelsAddress()');
    const end = omni.indexOf('\n        }\n', omni.indexOf('function followOmniAddress()')) + 11;
    assert.ok(start >= 0 && end > start);
    const context = vm.createContext({ window: { location: { hash: '' } }, omniMode: 'inbox', calls: [] });
    vm.runInContext(`function setOmniMode(mode) { omniMode = mode; calls.push(mode); }\n${omni.slice(start, end)}`, context);
    const follow = hash => { context.window.location.hash = hash; vm.runInContext('followOmniAddress()', context); return context.omniMode; };
    assert.equal(follow('#channels'), 'channels');
    assert.equal(follow('#Accounts'), 'channels', 'the old address still works');
    assert.equal(follow(''), 'inbox');
    vm.runInContext("omniMode = 'analytics'", context);
    assert.equal(follow('#other'), 'analytics', 'another tab is not thrown back to the inbox');
    assert.match(omni, /addEventListener\('hashchange', followOmniAddress\)/);
});

test('long ids in Guardian Ops wrap instead of being cut', () => {
    const page = fs.readFileSync(path.join(__dirname, '../guardian-ops.html'), 'utf8');
    assert.match(page, /\.ops-row \{\s*overflow-wrap: anywhere;/);
});
