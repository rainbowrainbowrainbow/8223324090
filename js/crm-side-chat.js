/**
 * js/crm-side-chat.js — the chat beside the working page (docs/specs/chat-side.md).
 *
 * «Чат» and «Мої віджети» are two tabs of one right column; js/crm-day-panel.js owns the column and loads this
 * file. The chat is the ordinary chat page in a frame (/chat?embed=1, js/chat-side-mode.js), never a second chat.
 *
 * - The timeline, the schedule and the tasks make room for the column (docked) from 1024 px. Other pages and
 *   narrower tablets get it over the page. Phones do not have it: there the chat is a page of its own.
 * - The frame starts on the first opening and then stays until the page is left, so an unsent file, a voice
 *   message or a scrolled history survives closing the column. The text drafts are stored by the chat itself.
 * - What is open is remembered for this browser tab: the next section opens the same conversation again.
 * - The booking panel stands to the left of the column. Where both do not fit, the column steps aside and returns.
 */
(function initCrmSideChatModule(global) {
    'use strict';

    const doc = global.document;
    const STORE_KEY = 'eg_crm_side_chat_v1';
    const DOCK_MIN_WIDTH = 1024;
    // Below this width the menu folds to icons while the column stands beside the page.
    const FULL_MENU_MIN_WIDTH = 1200;
    const DOCKED_PATHS = Object.freeze(['/', '/index', '/staff', '/tasks']);
    const EXCLUDED_PATHS = Object.freeze(['/chat', '/chat-settings', '/omni', '/guest-chat']);
    // The access of the person is confirmed a moment after the page appears.
    const ACCESS_WAIT_MS = 5000;
    const ACCESS_EVENTS = Object.freeze(['permissions:lifecycle', 'sidebar:user-ready', 'roleSwitched', 'crmBusinessContextChanged',
        'crmBusinessScopeChanged', 'crmBusinessProfileChanged']);

    const ICONS = Object.freeze({
        expand: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
        close: '<path d="M6 6l12 12M18 6 6 18"/>'
    });

    let panel = null;
    let frame = null;
    let channelId = null;
    let allowed = false;
    let accessTimer = 0;
    let foldedMenu = false;
    let focusWish = false;

    const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
    const pagePath = () => String(global.location.pathname || '').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
    const $ = selector => panel?.host.querySelector(selector) || null;

    // ── Where the chat may stand ────────────────────────────────────────────

    // A phone on its side is wide, so the shorter side of the screen decides. The window height does not:
    // the keyboard of a tablet makes it smaller.
    function hasRoom() {
        const shortSide = Math.min(global.screen?.width || 0, global.screen?.height || 0);
        return global.innerWidth > 768 && !(shortSide > 0 && shortSide <= 500);
    }

    function isPossibleHere() {
        return hasRoom() && !EXCLUDED_PATHS.includes(pagePath());
    }

    // The same rule as the «Чат» row of the menu.
    function hasAccess() {
        if (typeof Sidebar === 'undefined' || typeof Sidebar.canOpenItem !== 'function') return false;
        const item = Sidebar.NAV_ITEMS?.find(entry => entry.href === '/chat');
        return Boolean(item) && Sidebar.canOpenItem(item);
    }

    function canDock() {
        return allowed && global.innerWidth >= DOCK_MIN_WIDTH && DOCKED_PATHS.includes(pagePath());
    }

    // ── Memory of this browser tab ──────────────────────────────────────────

    function userKey() {
        const user = (typeof AppState !== 'undefined' && AppState.currentUser) || {};
        return String(user.id ?? user.userId ?? user.username ?? '');
    }

    function readStore() {
        try {
            const saved = JSON.parse(global.sessionStorage.getItem(STORE_KEY) || 'null');
            return saved && saved.user === userKey() ? saved : {};
        } catch {
            return {};
        }
    }

    function remember() {
        if (!panel || !allowed) return;
        try {
            global.sessionStorage.setItem(STORE_KEY, JSON.stringify({ user: userKey(), open: panel.isWanted(), tab: panel.tab(), channelId }));
        } catch { /* storage blocked: the next section starts without the chat */ }
    }

    // ── The frame ───────────────────────────────────────────────────────────

    function setMessage(text, action = '') {
        const box = $('.crm-side-chat__state');
        if (!box) return;
        box.hidden = !text;
        box.innerHTML = text ? `<p>${text}</p>${action}` : '';
    }

    function chatUrl(embedded) {
        const query = new URLSearchParams();
        if (embedded) query.set('embed', '1');
        if (channelId) query.set('channelId', String(channelId));
        return `/chat${query.size ? `?${query}` : ''}`;
    }

    function onFrameLoad() {
        let path = '';
        try { path = frame.contentWindow.location.pathname; } catch { /* another origin */ }
        if (/^\/chat(\.html)?\/?$/.test(path)) setMessage('');
        else noteSignedOut();
    }

    function ensureFrame() {
        const box = $('.crm-side-chat');
        if (frame || !box) return;
        setMessage('Відкриваю чат…');
        frame = doc.createElement('iframe');
        frame.className = 'crm-side-chat__frame';
        frame.title = 'Чат';
        frame.addEventListener('load', onFrameLoad);
        frame.src = chatUrl(true);
        box.append(frame);
        panel.host.classList.add('keeps-chat');
    }

    function dropFrame() {
        frame?.remove();
        frame = null;
        panel?.host.classList.remove('keeps-chat');
    }

    // ── What the chat page tells the column (js/chat-side-mode.js) ──────────

    function noteChannel(id) {
        channelId = Number(id) || null;
        remember();
    }

    // Pages do not receive chat messages live (js/ws.js counts there on load), the open chat does.
    function noteUnread(state) {
        if (state?.loadState !== 'ready') return; // the chat is counting
        const known = global.ChatState;
        if (known?.loadState === 'ready' && known.totalUnread === state.totalUnread && known.directUnread === state.directUnread) return;
        if (typeof ParkWS !== 'undefined') {
            global.dispatchEvent(new CustomEvent('chat:unread-refresh'));
            return;
        }
        global.ChatState = state;
        global.dispatchEvent(new CustomEvent('chat:unread-changed', { detail: state }));
    }

    function noteSignedOut() {
        dropFrame();
        setMessage('Чат не відкрився: потрібно ще раз увійти в CRM. Спершу збережіть зміни на сторінці.',
            '<button type="button" class="crm-day-panel__primary" data-crm-side-retry>Спробувати ще</button>');
    }

    // The browser asks about an unsaved form where the page asks it to; open windows are asked here.
    async function openPage(href) {
        const guard = global.UnsafeDismissGuard;
        const dirty = guard && Array.from(doc.querySelectorAll('.modal:not(.hidden), dialog[open]')).find(surface => guard.isDirtySurface(surface));
        if (dirty && !await guard.confirmDiscardIfDirty(dirty, { message: 'На сторінці є незбережені зміни. Перейти без збереження?', okText: 'Перейти' })) return;
        const url = new URL(href, global.location.href);
        const samePage = url.pathname === global.location.pathname && url.search === global.location.search;
        global.location.assign(url.href);
        if (samePage && !url.hash) global.location.reload();
    }

    // ── What the page asks about the chat (js/ws.js) ────────────────────────

    function isShown() {
        return Boolean(frame && panel?.isOpen() && panel.tab() === 'chat');
    }

    function isOpenHere(id) {
        return isShown() && channelId != null && String(channelId) === String(id);
    }

    // On screen and the person is in it, not in the page beside it.
    function isViewing(id) {
        try {
            return isOpenHere(id) && doc.visibilityState === 'visible' && frame.contentDocument.hasFocus();
        } catch {
            return false;
        }
    }

    // ── The column ──────────────────────────────────────────────────────────

    function paintUnread() {
        const state = global.ChatState;
        const count = state?.loadState === 'ready' ? Number(state.totalUnread) || 0 : 0;
        panel?.host.querySelectorAll('.crm-side-badge').forEach(badge => {
            badge.hidden = count === 0;
            badge.textContent = count > 99 ? '99+' : String(count);
        });
        const words = count ? `Чат, непрочитаних: ${count}` : 'Чат';
        $('.crm-side-tab')?.setAttribute('aria-label', words);
        $('[data-crm-side-tab="chat"]')?.setAttribute('aria-label', words);
    }

    function buildShell() {
        const { host, drawer, hasWidgets } = panel;
        const tab = doc.createElement('button');
        tab.type = 'button';
        tab.className = 'crm-side-tab';
        tab.dataset.crmSideOpen = '';
        tab.setAttribute('aria-expanded', 'false');
        tab.setAttribute('aria-controls', drawer.id);
        tab.innerHTML = '<span class="crm-side-tab__label">Чат</span><span class="crm-side-badge" aria-hidden="true" hidden></span>';
        host.append(tab);

        const bar = doc.createElement('div');
        bar.className = 'crm-side-switch';
        bar.innerHTML = `
            <div class="crm-side-switch__tabs" role="group" aria-label="Що показати збоку">
                <button type="button" data-crm-side-tab="chat"><span>Чат</span><span class="crm-side-badge" aria-hidden="true" hidden></span></button>
                ${hasWidgets ? '<button type="button" data-crm-side-tab="widgets"><span>Мої віджети</span></button>' : ''}
            </div>
            <button type="button" class="crm-side-switch__icon" data-crm-side-expand aria-label="Відкрити чат на весь екран" title="Відкрити чат на весь екран">${icon('expand')}</button>
            <button type="button" class="crm-side-switch__icon" data-crm-day-panel-close aria-label="Закрити бокову колонку" title="Закрити">${icon('close')}</button>`;
        drawer.prepend(bar);
        const chat = doc.createElement('div');
        chat.className = 'crm-side-chat';
        chat.innerHTML = '<div class="crm-side-chat__state" role="status" hidden></div>';
        drawer.append(chat);
        host.addEventListener('click', onClick);
    }

    function onClick(event) {
        const target = event.target.closest?.('button');
        if (!target) return;
        if (target.matches('[data-crm-side-open]')) show(target);
        else if (target.matches('[data-crm-side-tab="chat"]')) show();
        else if (target.matches('[data-crm-side-tab]')) panel.setTab('widgets');
        else if (target.matches('[data-crm-side-expand]')) openPage(chatUrl(false));
        else if (target.matches('[data-crm-side-retry]')) ensureFrame();
    }

    function show(returnFocus) {
        if (!allowed || !panel) return;
        panel.setTab('chat');
        panel.open({ returnFocus });
        focusWish = true;
        const input = frame?.contentDocument?.getElementById('chatInput');
        if (input && !input.disabled && !global.matchMedia('(pointer: coarse)').matches) input.focus();
    }

    function takeFocusWish() {
        const wish = focusWish && isShown();
        focusWish = false;
        return wish;
    }

    function setMenuFolded(folded) {
        const root = doc.documentElement;
        if (folded === foldedMenu) return;
        if (folded && root.dataset.crmSidebar === 'rail') return; // folded by the person
        foldedMenu = folded;
        if (folded) root.dataset.crmSidebar = 'rail';
        else delete root.dataset.crmSidebar;
        global.dispatchEvent(new CustomEvent('crm:menu-folded'));
    }

    // Called by the column after every change of its state and on resize.
    function sync() {
        if (!panel) return;
        const { host, drawer } = panel;
        const open = panel.isOpen();
        const chat = open && panel.tab() === 'chat';
        const docked = open && canDock();
        const root = doc.documentElement;
        const changed = root.classList.contains('crm-side-docked') !== docked;
        host.classList.toggle('has-chat', allowed);
        host.classList.toggle('is-chat', allowed && panel.tab() === 'chat');
        root.classList.toggle('crm-side-docked', docked);
        root.classList.toggle('crm-side-open', open && allowed);
        drawer.setAttribute('role', docked || chat ? 'complementary' : 'dialog');
        $('.crm-side-tab')?.setAttribute('aria-expanded', String(chat));
        host.querySelectorAll('[data-crm-side-tab]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.crmSideTab === panel.tab()));
        });
        setMenuFolded(docked && global.innerWidth < FULL_MENU_MIN_WIDTH);
        if (chat && allowed) ensureFrame();
        paintUnread();
        remember();
        // The timeline and the tables measure their place on resize.
        if (changed) global.dispatchEvent(new Event('resize'));
    }

    // Is there a place for the booking panel between the menu and the column?
    function fitsBeside(bookingPanel) {
        if (!canDock() || global.innerWidth <= DOCK_MIN_WIDTH) return false; // up to 1024 px that panel covers the page itself
        const menu = global.innerWidth < FULL_MENU_MIN_WIDTH ? 64 : doc.getElementById('sidebarNav')?.offsetWidth || 0;
        const column = parseFloat(getComputedStyle(panel.host).getPropertyValue('--cdp-width')) || 0;
        return global.innerWidth - menu - column >= bookingPanel.offsetWidth;
    }

    function checkAccess() {
        const now = isPossibleHere() && hasAccess();
        if (now) {
            clearTimeout(accessTimer);
            accessTimer = 0;
            if (!allowed) allow(true);
            return;
        }
        if (!allowed) return;
        if (!isPossibleHere()) { allow(false); return; }
        // The access is asked again after a short loss of the network: wait before taking the chat away.
        accessTimer ||= setTimeout(() => {
            accessTimer = 0;
            if (!(isPossibleHere() && hasAccess())) { dropFrame(); allow(false); }
        }, ACCESS_WAIT_MS);
    }

    function allow(value) {
        allowed = value;
        if (value) {
            restore();
            return;
        }
        if (panel.tab() === 'chat') {
            // Not closed by the person: the next page, or a wider window, shows it again.
            const saved = JSON.stringify({ ...readStore() });
            panel.close();
            panel.setTab('widgets');
            try { global.sessionStorage.setItem(STORE_KEY, saved); } catch { /* storage blocked */ }
        }
        panel.sync();
    }

    function restore() {
        const saved = readStore();
        channelId = channelId || Number(saved.channelId) || null;
        if (!panel.hasWidgets) panel.setTab('chat');
        // The widgets come back only where they do not cover the page.
        const reopen = saved.open && !panel.isOpen() && (saved.tab === 'chat' || (panel.hasWidgets && canDock()));
        if (reopen) {
            panel.setTab(saved.tab === 'chat' ? 'chat' : 'widgets');
            panel.open({ focus: false });
        } else {
            panel.sync();
        }
    }

    function onResize() {
        checkAccess();
        panel?.sync();
    }

    function attach(owner) {
        panel = owner;
        buildShell();
        ACCESS_EVENTS.forEach(name => global.addEventListener(name, checkAccess));
        global.addEventListener('chat:unread-changed', paintUnread);
        global.addEventListener('resize', onResize);
        // On the page of the last opening the column stands at once, without a jump after the access check.
        const saved = readStore();
        if (saved.open && saved.tab === 'chat' && isPossibleHere()) {
            allow(true);
            checkAccess();
        } else {
            checkAccess();
        }
    }

    function detach() {
        ACCESS_EVENTS.forEach(name => global.removeEventListener(name, checkAccess));
        global.removeEventListener('chat:unread-changed', paintUnread);
        global.removeEventListener('resize', onResize);
        clearTimeout(accessTimer);
        accessTimer = 0;
        dropFrame();
        allowed = false;
        channelId = null;
        doc.documentElement.classList.remove('crm-side-docked', 'crm-side-open');
        setMenuFolded(false);
        panel = null;
        try { global.sessionStorage.removeItem(STORE_KEY); } catch { /* storage blocked */ }
    }

    global.CrmSideChat = Object.freeze({
        attach, detach, sync, show: () => show(), canDock, fitsBeside, isAllowed: () => allowed,
        takeFocusWish, isShown, isOpenHere, isViewing, noteChannel, noteUnread, noteSignedOut, openPage, STORE_KEY
    });
}(window));
