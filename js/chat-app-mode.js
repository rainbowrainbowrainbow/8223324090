/* "Genix Чат" home-screen app: two sections, "Чати" and "Мої задачі", and an optional account-controlled sidebar.
 * It is the one app offered for a phone. The older "Event Genix" icon is still installed on some
 * phones and is sent here on launch (js/mobile-navigation.js); on a computer it opens the full CRM.
 * So the chat app is told apart by the start_url marker from chat-manifest.json.
 * Must load in <head>: it takes the CRM menu out while the page is being parsed, so
 * the menu stays dormant until an authorized user expands the toolbar.
 * This is not access control: the server still decides what each user may open. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmChatApp = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const MARKER_KEY = 'crm:chat-app';
    const CRM_MODE_KEY = 'crm:chat-app-menu';
    const LINKS = [
        { href: '/chat', label: 'Чати' },
        { href: '/profile?tab=myday', label: 'Мої задачі' }
    ];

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

    const pure = { resolveChatApp, MARKER_KEY, CRM_MODE_KEY, LINKS };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    function read(storage, key = MARKER_KEY) {
        try { return global[storage].getItem(key); } catch (e) { return null; }
    }
    function write(storage, key = MARKER_KEY) {
        try { global[storage].setItem(key, '1'); } catch (e) { /* storage blocked */ }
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

    // ---------- shell: one bar with two sections instead of the CRM menu ----------

    const CRM_MENU_IDS = ['sidebarNav', 'sidebarOverlay'];

    function currentPath() {
        return global.location.pathname.replace(/\.html$/, '');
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

    function createNav() {
        const nav = document.createElement('nav');
        nav.id = 'chatAppNav';
        nav.className = 'chat-app-nav';
        nav.setAttribute('aria-label', 'Genix Чат');
        LINKS.forEach(({ href, label }) => {
            const link = document.createElement('a');
            link.href = href;
            link.textContent = label;
            if (href.split('?')[0] === currentPath()) link.setAttribute('aria-current', 'page');
            if (href === '/chat') link.addEventListener('click', showChatList);
            nav.appendChild(link);
        });
        return nav;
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
        // The sections take the place of the CRM ☰; the rest of the bar (sign out, theme) stays.
        const toggle = document.getElementById('sidebarToggle');
        if (toggle && !document.getElementById('chatAppNav')) toggle.after(createNav());
        detachMenu();
    }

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
    document.addEventListener('DOMContentLoaded', () => {
        const nav = document.getElementById('chatAppNav');
        if (!nav || typeof MutationObserver !== 'function') return;
        new MutationObserver(restoreCrmMode).observe(nav, { childList: true });
        restoreCrmMode();
    });

    // Shared CRM scripts would add these to every signed-in page.
    global.CRM_ASSISTANT_RAIL_DISABLED = true;
    global.CrmDayPanel = Object.freeze({ init() {} });

    if (document.readyState === 'loading') {
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(applyShell) : null;
        observer?.observe(document.documentElement, { childList: true, subtree: true });
        document.addEventListener('DOMContentLoaded', () => {
            observer?.disconnect();
            applyShell();
        });
    } else {
        applyShell();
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
        get menuEnabled() { return menuEnabled; },
        /** The person is working in CRM mode; a short access re-check does not end it. */
        get crmMode() { return crmMode; },
        /** CRM mode was chosen earlier and returns once the server confirms the button. */
        get crmModePending() { return crmModeSaved && !crmMode; }
    });
}));
