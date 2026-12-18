/* "Genix Чат" home-screen app: keeps only chat and tasks in the side menu.
 * The full CRM can be installed too and opens the same pages standalone, so the
 * chat app is told apart by the start_url marker from chat-manifest.json.
 * This only tidies the menu. It is not access control: the server still decides
 * what each user may open. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmChatApp = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const MARKER_KEY = 'crm:chat-app';
    const LINKS = [
        { href: '/chat', label: 'Чат' },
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

    const pure = { resolveChatApp, MARKER_KEY, LINKS };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    function read(storage) {
        try { return global[storage].getItem(MARKER_KEY); } catch (e) { return null; }
    }
    function write(storage) {
        try { global[storage].setItem(MARKER_KEY, '1'); } catch (e) { /* storage blocked */ }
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

    function renderMenu() {
        const sidebarLinks = document.getElementById('sidebarLinks');
        if (!sidebarLinks || document.getElementById('chatAppNav')) return;
        const nav = document.createElement('nav');
        nav.id = 'chatAppNav';
        nav.className = 'chat-app-nav';
        nav.setAttribute('aria-label', 'Genix Чат');
        LINKS.forEach(({ href, label }) => {
            const link = document.createElement('a');
            link.href = href;
            link.textContent = label;
            if (href.split('?')[0] === global.location.pathname.replace(/\.html$/, '')) link.setAttribute('aria-current', 'page');
            nav.appendChild(link);
        });
        sidebarLinks.insertAdjacentElement('beforebegin', nav);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderMenu);
    else renderMenu();

    return Object.freeze({ ...pure, active: true });
}));
