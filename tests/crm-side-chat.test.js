'use strict';

// The chat beside a working page (docs/specs/chat-side.md): who gets it, what is remembered, the numbers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8');
const SOURCE = read('crm-side-chat.js');
const MODE = read('chat-side-mode.js');

function openPage(url = '/', { width = 1280, shortSide = 800, access = true, user = 5, store = null } = {}) {
    const dom = new JSDOM('<body><nav id="sidebarNav"></nav><div id="host"><div id="drawer"></div></div></body>', {
        url: 'https://crm.test' + url, runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(window, 'screen', { value: { width: Math.max(width, shortSide), height: shortSide } });
    window.matchMedia = () => ({ matches: false });
    if (store) window.sessionStorage.setItem('eg_crm_side_chat_v1', JSON.stringify(store));
    window.eval(`var AppState = { currentUser: { id: ${user} } };
        var Sidebar = { NAV_ITEMS: [{ href: '/chat' }], canOpenItem: () => ${access} };`);
    window.eval(SOURCE);
    const state = { open: false, tab: 'widgets', options: null };
    const chat = window.CrmSideChat;
    const host = window.document.getElementById('host');
    host.style.setProperty('--cdp-width', '370px');
    chat.attach({
        host, drawer: window.document.getElementById('drawer'), hasWidgets: true,
        tab: () => state.tab,
        setTab(tab) { state.tab = tab; chat.sync(); },
        open(options) { state.open = true; state.options = options; chat.sync(); },
        close() { state.open = false; chat.sync(); },
        isOpen: () => state.open, isWanted: () => state.open, sync: () => chat.sync()
    });
    return {
        window, chat, state, host,
        frames: () => window.document.querySelectorAll('.crm-side-chat__frame'),
        saved: () => JSON.parse(window.sessionStorage.getItem('eg_crm_side_chat_v1'))
    };
}

test('only a person who may open the chat gets it, and never on a phone or on the chat page', () => {
    assert.equal(openPage('/').chat.isAllowed(), true);
    assert.equal(openPage('/', { access: false }).chat.isAllowed(), false);
    assert.equal(openPage('/', { width: 390, shortSide: 390 }).chat.isAllowed(), false);
    assert.equal(openPage('/', { width: 844, shortSide: 390 }).chat.isAllowed(), false, 'a phone on its side');
    for (const url of ['/chat', '/chat.html', '/omni', '/guest-chat', '/chat-settings']) {
        assert.equal(openPage(url).chat.isAllowed(), false, url);
    }
});

test('nothing is loaded before the first opening, and closing keeps the same chat page', () => {
    const page = openPage('/staff');
    assert.equal(page.frames().length, 0);
    page.chat.show();
    assert.equal(page.frames().length, 1);
    const frame = page.frames()[0];
    assert.equal(frame.getAttribute('src'), '/chat?embed=1');
    page.state.open = false;
    page.chat.sync();
    assert.equal(page.frames()[0], frame);
    assert.equal(page.chat.isShown(), false);
});

test('the next section opens the same conversation again without taking the keyboard', () => {
    const first = openPage('/staff');
    first.chat.show();
    assert.equal(first.chat.takeFocusWish(), true, 'the person opened it');
    first.chat.noteChannel(42);
    const store = first.saved();
    assert.deepEqual(store, { user: '5', open: true, tab: 'chat', channelId: 42 });

    const next = openPage('/customers', { store });
    assert.equal(next.state.open, true);
    assert.equal(next.state.options.focus, false);
    assert.equal(next.chat.takeFocusWish(), false);
    assert.equal(next.frames()[0].getAttribute('src'), '/chat?embed=1&channelId=42');

    const other = openPage('/customers', { store, user: 6 });
    assert.equal(other.state.open, false, 'another person on the same computer starts closed');
});

test('the page makes room only on the timeline, the schedule and the tasks; the booking panel must fit', () => {
    const panel = { offsetWidth: 563 };
    const cases = [['/', 1280, true, true], ['/staff', 1100, true, true], ['/tasks', 1024, true, false], ['/', 1000, false, false], ['/customers', 1440, false, false]];
    for (const [url, width, docks, fits] of cases) {
        const page = openPage(url, { width });
        page.chat.show();
        assert.equal(page.chat.canDock(), docks, `${url} ${width}`);
        assert.equal(page.window.document.documentElement.classList.contains('crm-side-docked'), docks);
        assert.equal(page.chat.fitsBeside(panel), fits, `${url} ${width}: booking panel`);
        assert.equal(page.window.document.documentElement.dataset.crmSidebar === 'rail', docks && width < 1200);
    }
});

test('the page takes the unread numbers of the open chat once per change', () => {
    const page = openPage('/staff');
    page.chat.show();
    const seen = [];
    for (const name of ['chat:unread-changed', 'chat:unread-refresh']) page.window.addEventListener(name, () => seen.push(name));
    const state = (totalUnread, loadState = 'ready') => ({ loadState, totalUnread, directUnread: 0, groupUnread: totalUnread });
    page.chat.noteUnread(state(0, 'unavailable'));
    page.chat.noteUnread(state(3));
    page.chat.noteUnread(state(3));
    assert.deepEqual(seen, ['chat:unread-changed']);
    assert.equal(page.host.querySelector('.crm-side-tab .crm-side-badge').textContent, '3');
    assert.equal(page.host.querySelector('.crm-side-tab').getAttribute('aria-label'), 'Чат, непрочитаних: 3');

    page.window.eval('var ParkWS = {};'); // js/ws.js owns the number on this page
    page.chat.noteUnread(state(4));
    assert.deepEqual(seen, ['chat:unread-changed', 'chat:unread-refresh']);
    assert.equal(page.window.ChatState.totalUnread, 3);
});

test('an ordinary chat window is not changed by the side mode', () => {
    for (const url of ['https://crm.test/chat', 'https://crm.test/chat?embed=1']) {
        const { window } = new JSDOM('<body></body>', { url, runScripts: 'outside-only' });
        window.eval(MODE);
        assert.equal(window.ChatSideFrame, undefined);
        assert.equal(window.document.documentElement.className, '');
    }
});
