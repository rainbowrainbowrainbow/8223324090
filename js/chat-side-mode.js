/* The chat page inside the right column of another CRM page (js/crm-side-chat.js opens it as /chat?embed=1).
 * Loaded in <head> of chat.html. In an ordinary window it does nothing and window.ChatSideFrame stays undefined.
 * The conversation itself is the same page and the same code: this file only takes the CRM frame away and
 * hands to the page beside it what must happen there (links, the open conversation, unread numbers). */
(function (global) {
    'use strict';

    const doc = global.document;

    function columnPage() {
        try {
            if (global.parent === global || new URLSearchParams(global.location.search).get('embed') !== '1') return null;
            return global.parent.location.origin === global.location.origin ? global.parent : null;
        } catch {
            return null; // a page of another origin
        }
    }

    const page = columnPage();
    if (!page) return;
    const column = () => page.CrmSideChat || null;

    doc.documentElement.classList.add('embed-mode', 'chat-side');
    // The page beside the chat already has these.
    global.CRM_ASSISTANT_RAIL_DISABLED = true;
    global.CrmDayPanel = Object.freeze({ init() {} });

    // The theme is switched on the page beside the chat.
    global.addEventListener('storage', event => {
        if (event.key !== 'pzp_dark_mode') return;
        const dark = event.newValue !== 'false';
        doc.body.classList.toggle('dark-mode', dark);
        doc.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
        doc.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    });

    // Other sections open in the page beside the chat, conversations stay here.
    global.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const link = event.target?.closest?.('a[href]');
        if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
        const url = new URL(link.href, global.location.href);
        if (url.origin !== global.location.origin || url.pathname.startsWith('/uploads/')) return;
        if (url.pathname === global.location.pathname && url.search === global.location.search && url.hash) return;
        event.preventDefault();
        if (/^\/chat(\.html)?\/?$/.test(url.pathname)) {
            url.searchParams.set('embed', '1');
            global.location.assign(url.href);
            return;
        }
        column()?.openPage(url.href);
    });

    global.addEventListener('chat:channel-selected', event => column()?.noteChannel(event.detail.id));
    global.addEventListener('chat:unread-changed', event => column()?.noteUnread(event.detail));
    // A tapped notification can come to this window while the column shows the widgets.
    global.addEventListener('crm:push-open-chat', () => column()?.show());

    /* js/chat-layers.js keeps a spare history entry so that Back closes a panel. Here the history belongs to the
     * whole tab, and Back must stay with the page beside the chat: the spare entry is kept in memory. */
    function layersWindow() {
        let onPop = () => {};
        return {
            location: global.location,
            history: {
                state: null,
                pushState(state) { this.state = state; },
                back() { this.state = null; setTimeout(() => onPop(), 0); }
            },
            addEventListener(name, listener, options) {
                if (name === 'popstate') onPop = listener;
                else global.addEventListener(name, listener, options);
            }
        };
    }

    global.ChatSideFrame = Object.freeze({
        layersWindow,
        isShown: () => Boolean(column()?.isShown()),
        // The person is in the chat already, or has just opened it.
        wantsFocus: () => doc.hasFocus() || Boolean(column()?.takeFocusWish()),
        signedOut: () => column()?.noteSignedOut()
    });
}(window));
