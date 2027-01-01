/* "Genix Чат" home-screen app: a row of tabs chosen by the person's role, and an optional account-controlled sidebar.
 * It is the one app offered for a phone. The older "Event Genix" icon is still installed on some
 * phones and is sent here on launch (js/mobile-navigation.js); on a computer it opens the full CRM.
 * So the chat app is told apart by the start_url marker from chat-manifest.json.
 * Chat, profile and tasks load it in <head>: it takes the CRM menu out while the page is being
 * parsed, so the menu stays dormant until an authorized user expands the toolbar. On the other
 * pages js/mobile-navigation.js adds it later.
 * The tabs are not access control: a tab only appears for a page the person already has, and the
 * server still decides what each user may open. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmChatApp = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const MARKER_KEY = 'crm:chat-app';
    const CRM_MODE_KEY = 'crm:chat-app-menu';
    const TABS_KEY = 'crm:chat-app-tabs';

    // ---------- tabs by role (the owner's decision of 2026-12-24) ----------

    const TABS = {
        chat: ['Чати', '/chat', 'chat'],
        day: ['Мій день', '/profile?tab=myday', 'sun'],
        timeline: ['Таймлайн', '/', 'clock'],
        schedule: ['Графік', '/staff', 'calendar'],
        salary: ['Зарплата', '/profile?tab=salary', 'wallet'],
        kitchen: ['Свята', '/kitchen-queue', 'party'],
        leads: ['Ліди', '/sales-funnel', 'funnel'],
        omni: ['Комунікації', '/omni', 'mail'],
        payments: ['Оплата', '/cashier-payments', 'receipt'],
        deposits: ['Завдатки', '/accounting-deposits', 'coins'],
        hr: ['Працівники', '/hr', 'people'],
        finance: ['Фінанси', '/finance', 'chart'],
        reports: ['Фінзвіти', '/reports', 'chart'],
        center: ['Керування', '/center', 'sliders'],
        checkin: ['Check-in', '/checkin', 'camera'],
        afisha: ['Афіша', '/afisha', 'mask'],
        sound: ['Звук', '/sound', 'mask'],
        customers: ['Клієнти', '/customers', 'people'],
        certificates: ['Сертифікати', '/certificates', 'page'],
        warehouse: ['Склад', '/warehouse', 'box'],
        tasks: ['Центр задач', '/tasks', 'page'],
        programs: ['Продукти', '/programs', 'box'],
        dashboard: ['Дашборд', '/dashboard', 'chart'],
        training: ['Навчання', '/training', 'page'],
        graduation: ['Випускний', '/graduation', 'page'],
        art: ['Арт', '/art', 'mask'],
        room: ['Кімната', '/room', 'box'],
        shop: ['Магазин', '/shop', 'wallet'],
        game: ['Гра', '/game', 'party'],
        quiz: ['Квіз', '/quiz', 'page']
    };
    const BASE_TABS = 'chat day';
    const STAFF_TABS = 'chat day schedule salary';
    const DIRECTOR_TABS = 'chat day timeline schedule center reports salary';
    const MANAGER_TABS = 'chat day timeline leads omni schedule payments salary';
    const KITCHEN_TABS = 'chat day kitchen schedule salary';
    const SHOW_TABS = 'chat day timeline schedule salary';
    const ROLE_TABS = {
        // Everything the creator can open.
        creator: 'chat day timeline schedule salary leads omni payments deposits hr finance reports center checkin kitchen afisha sound '
            + 'customers certificates warehouse tasks programs dashboard training graduation art room shop game quiz',
        director: DIRECTOR_TABS,
        vice_director: DIRECTOR_TABS,
        senior_manager: MANAGER_TABS,
        manager: MANAGER_TABS,
        admin: 'chat day timeline payments schedule checkin salary',
        reception: 'chat day timeline payments schedule salary',
        accountant: 'chat day payments deposits finance schedule salary',
        hr: 'chat day schedule hr salary',
        art_director: 'chat day timeline schedule afisha sound salary',
        marketer: 'chat day afisha leads schedule salary',
        animator: SHOW_TABS,
        senior_instructor: SHOW_TABS,
        cook: KITCHEN_TABS,
        head_chef: KITCHEN_TABS,
        security: 'chat day checkin schedule salary',
        it_specialist: STAFF_TABS,
        instructor: STAFF_TABS,
        head_pastry: STAFF_TABS,
        pastry_chef: STAFF_TABS,
        barista: STAFF_TABS,
        waiter: STAFF_TABS,
        wardrobe: STAFF_TABS,
        cleaning: STAFF_TABS,
        dishwasher: STAFF_TABS,
        maintenance: STAFF_TABS
    };
    // The phone dock may share its width with CRM. Allow five compact slots on a phone,
    // then budget room for longer section names as the row grows.
    function tabSlots(width) {
        if (!width) return 5; // Hidden until the app finishes signing in.
        return Math.max(2, Math.min(5, Math.floor(width / 72)), Math.floor(width / 86));
    }

    /** Tab keys of a role in their order; an unknown role gets the two sections everybody has. */
    function tabsForRole(role) {
        return (Object.hasOwn(ROLE_TABS, role) ? ROLE_TABS[role] : BASE_TABS).split(' ');
    }
    function tabPath(key) {
        return TABS[key][1].split('?')[0];
    }

    /**
     * Is this window the chat app, and should the marker be stored for longer than the tab?
     * On iOS every home-screen icon has its own storage, so localStorage is safe there and
     * covers a cold start from a push. Elsewhere localStorage is shared with the CRM app.
     */
    function resolveChatApp({ search, standalone, iosStandalone, sessionMarker, localMarker }) {
        if (!standalone && !iosStandalone) return { active: false, persist: false };
        const launched = new URLSearchParams(search || '').get('source') === 'chat-app';
        const active = launched || sessionMarker === '1' || (Boolean(iosStandalone) && localMarker === '1');
        return { active, persist: active && Boolean(iosStandalone) };
    }

    const pure = { resolveChatApp, MARKER_KEY, CRM_MODE_KEY, TABS, ROLE_TABS, tabsForRole };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    function read(storage, key = MARKER_KEY) {
        try { return global[storage].getItem(key); } catch (e) { return null; }
    }
    function write(storage, key = MARKER_KEY, value = '1') {
        try { global[storage].setItem(key, value); } catch (e) { /* storage blocked */ }
    }
    function forget(storage, key) {
        try { global[storage].removeItem(key); } catch (e) { /* storage blocked */ }
    }
    function displayStandalone() {
        try { return global.matchMedia('(display-mode: standalone)').matches; } catch (e) { return false; }
    }

    const state = resolveChatApp({
        search: global.location.search,
        standalone: displayStandalone(),
        iosStandalone: navigator.standalone === true,
        sessionMarker: read('sessionStorage'),
        localMarker: read('localStorage')
    });
    if (!state.active) return Object.freeze({ ...pure, active: false });

    write('sessionStorage');
    if (state.persist) write('localStorage');
    document.documentElement.classList.add('chat-app');

    // ---------- shell: the bar and the tabs instead of the CRM menu ----------

    const CRM_MENU_IDS = ['sidebarNav', 'sidebarOverlay'];

    function currentPath() {
        const path = global.location.pathname.replace(/\.html$/, '');
        return { '/index': '/', '/leads': '/sales-funnel' }[path] || path;
    }

    /** On a phone the conversation covers the list, so "Чати" shows the list instead of reloading the page. */
    function showChatList(event) {
        const list = document.getElementById('chatSidebar');
        const back = document.getElementById('chatToggleSidebar');
        if (currentPath() !== '/chat' || !list || !back) return;
        event.preventDefault();
        // The back button is displayed only where the list is a drawer.
        if (back.offsetParent !== null && !list.classList.contains('open')) back.click();
    }

    const ICONS = {
        chat: '<path d="M4 12a8 7 0 1 1 4 6l-4 2 1-4a7 7 0 0 1-1-4z"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M6 6l1 1M17 17l1 1M18 6l-1 1M7 17l-1 1"/>',
        calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
        wallet: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M15 15h3"/>',
        clock: '<path d="M4 6h9M8 12h12M5 18h8"/>',
        party: '<path d="M5 19l4-11 7 7zM14 5c2 0 2 2 4 2M17 11c1-1 2-1 3 0"/>',
        funnel: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
        mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 7l8 6 8-6"/>',
        receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
        people: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 6a3 3 0 0 1 0 5M18 14c2 1 3 3 3 6"/>',
        coins: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 4 14 4 14 0V6M5 12v6c0 4 14 4 14 0v-6"/>',
        chart: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
        sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
        camera: '<rect x="3" y="7" width="18" height="12" rx="2"/><circle cx="12" cy="13" r="3"/><path d="M9 7l1-3h4l1 3"/>',
        mask: '<path d="M5 5h14v7a7 7 0 0 1-14 0zM9 10h1M14 10h1M9 14c2 2 4 2 6 0"/>',
        box: '<path d="M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9"/>',
        page: '<path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>',
        more: '<path stroke-width="3" d="M5 12h.1M12 12h.1M19 12h.1"/>'
    };

    function fillTab(node, label, icon) {
        node.className = 'chat-app-tab';
        node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICONS[icon] + '</svg>';
        const text = document.createElement('span');
        text.textContent = label;
        node.appendChild(text);
        return node;
    }

    function createTab(key) {
        const [label, href, icon] = TABS[key];
        const link = fillTab(document.createElement('a'), label, icon);
        link.href = href;
        link.dataset.tab = key;
        if (key === 'chat') link.addEventListener('click', showChatList);
        return link;
    }

    /** Who is signed in: the photo and the name, which open the profile. */
    function createNav() {
        const nav = document.createElement('div');
        nav.id = 'chatAppNav';
        nav.className = 'chat-app-nav';
        const profile = document.createElement('a');
        profile.className = 'chat-app-profile';
        profile.href = '/profile?tab=settings';
        profile.setAttribute('aria-label', 'Профіль');
        nav.appendChild(profile);
        return nav;
    }

    function createTabs() {
        const tabs = document.createElement('nav');
        tabs.id = 'chatAppTabs';
        tabs.className = 'chat-app-tabs';
        tabs.setAttribute('aria-label', 'Genix Чат');
        const row = document.createElement('div');
        row.className = 'chat-app-tabs-row';
        tabs.appendChild(row);
        if (typeof global.ResizeObserver === 'function') {
            new global.ResizeObserver(resizeTabs).observe(row);
        }
        return tabs;
    }

    function currentUser() {
        return typeof AppState === 'undefined' ? null : AppState.currentUser || null;
    }

    /** Pages of the role that the person already has; a personal ban or another business hides the tab. */
    function openTabs() {
        const keys = tabsForRole(typeof getUserRole === 'function' ? getUserRole() : '');
        if (typeof canAccessPage !== 'function') return keys.filter((key) => BASE_TABS.split(' ').includes(key));
        return keys.filter((key) => canAccessPage(tabPath(key)));
    }

    function tabsOfBusiness(keys) {
        if (typeof Sidebar === 'undefined' || typeof Sidebar.allowsBusinessNavigation !== 'function') return keys;
        return keys.filter((key) => {
            const href = tabPath(key);
            // The game pages are outside the menu, but the menu rule still knows when they are switched off.
            return Sidebar.allowsBusinessNavigation(Sidebar.NAV_ITEMS?.find((entry) => entry.href === href) || { href });
        });
    }

    function savedTabs() {
        const keys = String(read('sessionStorage', TABS_KEY) || BASE_TABS).split(' ');
        return keys.every((key) => Object.hasOwn(TABS, key)) ? keys : BASE_TABS.split(' ');
    }

    /** Until the person's access is confirmed the row shows what this window showed last. */
    function wantedTabs() {
        const status = typeof getPermissionLifecycle === 'function' ? getPermissionLifecycle().status : '';
        // Some pages (warehouse) sign the person in without the shared permission lifecycle.
        const known = currentUser() && (status === 'ready' || (status === 'idle' && !read('sessionStorage', TABS_KEY)));
        if (!known) return savedTabs();
        const keys = tabsOfBusiness(openTabs());
        write('sessionStorage', TABS_KEY, keys.join(' '));
        return keys;
    }

    let currentKeys = [];
    let drawnTabs = '';
    let closeMore = () => {};

    // More opens above the dock or below the header. Keep its entire scrollport visible.
    function fitMore(tabs) {
        const panel = tabs.querySelector('.chat-app-more:not([hidden])');
        if (!panel) return;
        const bar = tabs.getBoundingClientRect();
        const above = panel.getBoundingClientRect().top < bar.top;
        const room = above ? bar.top : global.innerHeight - bar.bottom;
        panel.style.setProperty('--chat-more-room', Math.max(0, Math.floor(room)) + 'px');
        // A height-only resize keeps the same links, so the browser will not refocus them.
        const item = document.activeElement;
        if (panel.contains(item)) {
            const bottom = item.offsetTop + item.offsetHeight;
            if (item.offsetTop < panel.scrollTop) panel.scrollTop = item.offsetTop;
            else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
        }
    }

    function resizeTabs() {
        const tabs = document.getElementById('chatAppTabs');
        if (!tabs) return;
        if (drawTabs(tabs, currentKeys)) markCurrent(tabs);
        fitMore(tabs);
    }

    function drawTabs(tabs, keys) {
        const row = tabs.firstElementChild;
        const slots = tabSlots(row.clientWidth);
        const count = keys.length <= slots ? keys.length : slots - 1;
        const signature = count + ':' + keys.join(' ');
        if (signature === drawnTabs) return false;
        drawnTabs = signature;

        const focused = tabs.contains(document.activeElement) ? document.activeElement : null;
        const oldPanel = tabs.querySelector('.chat-app-more');
        const wasOpen = oldPanel && !oldPanel.hidden;
        const focusKey = focused?.dataset.tab;
        const firstExtra = oldPanel?.firstElementChild?.dataset.tab;
        closeMore();
        closeMore = () => {};
        oldPanel?.remove();
        row.replaceChildren(...keys.slice(0, count).map(createTab));
        const openMore = count < keys.length ? addMore(tabs, row, keys.slice(count)) : null;

        // Follow a focused link across the fold. If the trigger disappears, focus the
        // first link it used to reveal. Never take focus from the conversation.
        const link = focusKey && tabs.querySelector('[data-tab="' + focusKey + '"]');
        if (link ? !row.contains(link) : wasOpen) openMore?.();
        if (focused) {
            const target = link || row.querySelector('button')
                || row.querySelector('[data-tab="' + firstExtra + '"]') || row.firstElementChild;
            target?.focus();
        }
        return true;
    }

    function addMore(tabs, row, keys) {
        const panel = document.createElement('div');
        panel.id = 'chatAppMore';
        panel.className = 'chat-app-more';
        panel.hidden = true;
        panel.append(...keys.map(createTab));
        const button = fillTab(document.createElement('button'), 'Ще', 'more');
        button.type = 'button';
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-controls', panel.id);
        const show = (open) => {
            panel.hidden = !open;
            button.setAttribute('aria-expanded', String(open));
        };
        const outside = (event) => { if (!tabs.contains(event.target)) closeMore(); };
        const escape = (event) => {
            if (event.key !== 'Escape') return;
            closeMore();
            button.focus();
        };
        closeMore = () => {
            show(false);
            document.removeEventListener('click', outside);
            document.removeEventListener('keydown', escape);
        };
        const openMore = () => {
            show(true);
            fitMore(tabs);
            document.addEventListener('click', outside);
            document.addEventListener('keydown', escape);
        };
        button.addEventListener('click', () => panel.hidden ? openMore() : closeMore());
        row.appendChild(button);
        tabs.appendChild(panel);
        return openMore;
    }

    /** "Мій день" and "Зарплата" are sections of one page, so the address needs its tab too. */
    function isCurrent(link) {
        const url = new URL(link.href, global.location.href);
        if (url.pathname !== currentPath()) return false;
        const wanted = url.searchParams.get('tab');
        return !wanted || wanted === (new URLSearchParams(global.location.search).get('tab') || 'myday');
    }

    function markCurrent(tabs) {
        for (const link of document.querySelectorAll('#chatAppTabs a, .chat-app-profile')) {
            if (isCurrent(link)) link.setAttribute('aria-current', 'page');
            else link.removeAttribute('aria-current');
        }
        const row = tabs.firstElementChild;
        row.querySelector('button')?.classList.toggle('has-current', Boolean(tabs.querySelector('.chat-app-more [aria-current]')));
    }

    function syncProfile() {
        const link = document.querySelector('.chat-app-profile');
        const user = currentUser();
        if (!link || !user) return;
        const name = user.name || user.displayName || user.username || '';
        const photo = user.avatar_url || user.avatarUrl || '';
        const emoji = user.avatar_emoji || user.avatarEmoji || '';
        const state = JSON.stringify([name, photo, emoji]);
        if (link.dataset.person === state) return;
        const text = document.createElement('span');
        text.className = 'chat-app-profile-name';
        text.textContent = name;
        link.innerHTML = typeof renderPersonAvatar === 'function' ? renderPersonAvatar(photo, name, { fallback: emoji }) : '';
        link.append(text);
        link.setAttribute('aria-label', 'Профіль: ' + name);
        link.dataset.person = state;
    }

    function syncTabs() {
        const tabs = document.getElementById('chatAppTabs');
        if (!tabs) return;
        currentKeys = wantedTabs();
        drawTabs(tabs, currentKeys);
        markCurrent(tabs);
        syncProfile();
    }

    /** Pages that belong to the app for this person; js/mobile-navigation.js sends other pages back to the chats. */
    function hasPage() {
        const path = currentPath();
        return ['/chat', '/profile', '/tasks'].includes(path) || openTabs().some((key) => tabPath(key) === path);
    }

    const saved = new Map();
    let menuEnabled = false;
    function detachMenu() {
        for (const id of [...CRM_MENU_IDS, 'sidebarToggle']) {
            const node = document.getElementById(id);
            if (!node) continue;
            if (saved.has(id)) { node.remove(); continue; }
            const anchor = document.createComment(id);
            node.replaceWith(anchor);
            saved.set(id, { node, anchor });
        }
    }
    function setMenuEnabled(enabled) {
        if (enabled === menuEnabled) return;
        menuEnabled = enabled;
        if (typeof Sidebar !== 'undefined') Sidebar.setProfileMenuActive?.(enabled);
        document.documentElement.classList.toggle('chat-with-menu', enabled);
        if (enabled) {
            for (const { node, anchor } of saved.values()) anchor.after(node);
        } else {
            document.querySelector('#sidebarNav.open #sidebarMobileClose')?.click();
            detachMenu();
        }
    }

    function applyShell() {
        if (menuEnabled) return;
        // The profile takes the place of the CRM ☰; the rest of the bar (sign out, theme) stays.
        const toggle = document.getElementById('sidebarToggle');
        if (!document.getElementById('chatAppNav')) {
            const nav = createNav();
            // A page without the CRM menu (check-in) gets the same bar in its own header.
            if (toggle) toggle.after(nav);
            else if (document.readyState !== 'loading') document.querySelector('.header')?.append(nav);
            if (nav.isConnected) (nav.closest('.header-content') || nav).after(createTabs());
            syncTabs();
        }
        detachMenu();
    }

    for (const event of ['permissions:lifecycle', 'sidebar:user-ready', 'roleSwitched', 'workingRoleChanged', 'rolePreviewChanged',
        'crmBusinessContextChanged', 'crmBusinessProfileChanged', 'popstate']) {
        global.addEventListener(event, syncTabs);
    }
    global.addEventListener('resize', resizeTabs);
    global.addEventListener('crm:auth-cleared', () => forget('sessionStorage', TABS_KEY));

    // ---------- CRM mode: the person's choice behind the "CRM" button ----------
    // js/mobile-navigation.js draws the button only for people the server allows, and closes the
    // menu itself while it re-checks access. So the choice is taken from taps on the button, never
    // from setMenuEnabled(), and it comes back after a page load only through the same button.

    const CRM_BUTTON = '#chatAppNav .mobile-launch';
    const storages = state.persist ? ['sessionStorage', 'localStorage'] : ['sessionStorage'];
    let crmModeSaved = storages.some((storage) => read(storage, CRM_MODE_KEY) === '1');
    let crmMode = false;

    // Bubble phase: the button's own handler has already opened or closed the menu.
    document.addEventListener('click', (event) => {
        if (!event.target.closest?.(CRM_BUTTON)) return;
        crmModeSaved = menuEnabled;
        for (const storage of storages) (menuEnabled ? write : forget)(storage, CRM_MODE_KEY);
        if (crmMode === menuEnabled) return;
        crmMode = menuEnabled;
        global.dispatchEvent(new CustomEvent('crm:chat-app-mode', { detail: { crmMode } }));
    });

    function restoreCrmMode() {
        if (crmModeSaved && !menuEnabled) document.querySelector(CRM_BUTTON)?.click();
    }
    function watchCrmButton() {
        const nav = document.getElementById('chatAppNav');
        if (!nav || typeof MutationObserver !== 'function') return;
        new MutationObserver(restoreCrmMode).observe(nav, { childList: true });
        restoreCrmMode();
    }

    // Shared CRM scripts would add these to every signed-in page.
    global.CRM_ASSISTANT_RAIL_DISABLED = true;
    global.CrmDayPanel = Object.freeze({ init() {} });

    if (document.readyState === 'loading') {
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(applyShell) : null;
        observer?.observe(document.documentElement, { childList: true, subtree: true });
        document.addEventListener('DOMContentLoaded', () => {
            observer?.disconnect();
            applyShell();
            watchCrmButton();
        });
    } else {
        applyShell();
        watchCrmButton();
    }

    // ---------- tell the service worker that this window is the chat app ----------
    // sw.js sends notification taps here instead of to a CRM window. The window id changes with
    // every document, so this runs on each load, and again when an updated worker takes over.

    function announceWindow() {
        navigator.serviceWorker.ready
            .then((registration) => registration.active?.postMessage({ type: 'crm:chat-app-window' }))
            .catch(() => {});
    }
    // The browser looks for a new release only on a page load or about once a day, while this app is
    // often just woken up. js/auth.js shows the "update" prompt once a new worker is found.
    const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
    let updateCheckedAt = Date.now();
    function checkForUpdate() {
        if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
        if (Date.now() - updateCheckedAt < UPDATE_CHECK_INTERVAL_MS) return;
        updateCheckedAt = Date.now();
        navigator.serviceWorker.ready.then((registration) => registration.update()).catch(() => {});
    }
    if (navigator.serviceWorker) {
        announceWindow();
        document.addEventListener('visibilitychange', checkForUpdate);
        navigator.serviceWorker.addEventListener('controllerchange', announceWindow);
        global.addEventListener('pageshow', (event) => { if (event.persisted) announceWindow(); });
    }

    return Object.freeze({
        ...pure,
        active: true,
        setMenuEnabled,
        syncTabs,
        hasPage,
        get menuEnabled() { return menuEnabled; },
        /** The person is working in CRM mode; a short access re-check does not end it. */
        get crmMode() { return crmMode; },
        /** CRM mode was chosen earlier and returns once the server confirms the button. */
        get crmModePending() { return crmModeSaved && !crmMode; }
    });
}));
