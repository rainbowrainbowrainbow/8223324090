'use strict';

// "Genix Чат" shell: two sections and no CRM menu (js/chat-app-mode.js, the chat-app branches of
// js/components/sidebar.js, js/alerts.js and js/profile-page.js). The full CRM must stay as it was.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const MODE = read('js/chat-app-mode.js');

/** The real page markup without its scripts; the mode script runs in <head> during parsing, as in the browser. */
function openPage(t, file, url, { standalone = true, worker = null } = {}) {
    const html = read(file)
        .replace(/<script\b[^>]*src="js\/chat-app-mode\.js[^>]*><\/script>/, '<script>window.__mode()</script>')
        .replace(/<script\b(?!>window\.__mode)[^>]*>[\s\S]*?<\/script>/g, '')
        .replace(/<link\b[^>]*>/g, '');
    const dom = new JSDOM(html, {
        url: `https://eventgenix.test${url}`,
        runScripts: 'dangerously',
        beforeParse(window) {
            window.matchMedia = () => ({ matches: standalone });
            if (worker) Object.defineProperty(window.navigator, 'serviceWorker', { value: worker, configurable: true });
            window.__mode = () => window.eval(MODE);
        }
    });
    t.after(() => dom.window.close());
    return dom.window;
}

const ready = (window) => new Promise((resolve) => {
    if (window.document.readyState !== 'loading') resolve();
    else window.document.addEventListener('DOMContentLoaded', () => resolve());
});

for (const [file, url, current] of [['chat.html', '/chat?source=chat-app', '/chat'], ['profile.html', '/profile?source=chat-app', '/profile?tab=myday']]) {
    test(`${file}: the chat app gets two sections and no CRM menu`, async (t) => {
        const window = openPage(t, file, url);
        await ready(window);
        const { document } = window;
        assert.equal(document.querySelectorAll('#sidebarNav, #sidebarOverlay, #sidebarToggle').length, 0);
        const links = [...document.querySelectorAll('#chatAppNav a')];
        assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute('href')]), [['Чати', '/chat'], ['Мої задачі', '/profile?tab=myday']]);
        assert.deepEqual(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.getAttribute('href')), [current]);
        assert.ok(document.getElementById('logoutBtn'), 'sign out stays');
        assert.equal(window.CRM_ASSISTANT_RAIL_DISABLED, true);
    });

    test(`${file}: the full CRM keeps its menu`, async (t) => {
        for (const options of [{ standalone: false }, { standalone: true }]) {
            const window = openPage(t, file, options.standalone ? url.split('?')[0] : url, options);
            await ready(window);
            assert.ok(window.document.getElementById('sidebarNav'));
            assert.ok(window.document.getElementById('sidebarToggle'));
            assert.equal(window.document.getElementById('chatAppNav'), null);
            assert.equal(window.CRM_ASSISTANT_RAIL_DISABLED, undefined);
        }
    });
}

test('the narrow conversation has a named way back to the list, not a second ☰', (t) => {
    const { document } = openPage(t, 'chat.html', '/chat', { standalone: false });
    const back = document.getElementById('chatToggleSidebar');
    assert.equal(back.textContent.replace(/\s+/g, ' ').trim(), '‹ Чати');
    assert.match(back.getAttribute('aria-label'), /^Чати/, 'the spoken name starts with the visible one');
});

test('"Чати" inside the chat opens the list in place and leaves the page alone', async (t) => {
    const window = openPage(t, 'chat.html', '/chat?source=chat-app');
    await ready(window);
    const { document } = window;
    const back = document.getElementById('chatToggleSidebar');
    let opened = 0;
    back.addEventListener('click', () => { opened += 1; document.getElementById('chatSidebar').classList.add('open'); });
    const tap = () => {
        const event = new window.MouseEvent('click', { bubbles: true, cancelable: true });
        document.querySelector('#chatAppNav a').dispatchEvent(event);
        return event.defaultPrevented;
    };
    Object.defineProperty(back, 'offsetParent', { value: document.body, configurable: true });
    assert.equal(tap(), true);
    assert.equal(opened, 1);
    assert.equal(tap(), true, 'an open list stays open');
    assert.equal(opened, 1);
});

test('the chat app tells the service worker about its window on load and after a worker update', async (t) => {
    const messages = [];
    const listeners = {};
    const worker = {
        ready: Promise.resolve({ active: { postMessage: (message) => messages.push(message.type) } }),
        addEventListener: (type, listener) => { listeners[type] = listener; }
    };
    const window = openPage(t, 'chat.html', '/chat?source=chat-app', { worker });
    await ready(window);
    await new Promise(setImmediate);
    assert.deepEqual(messages, ['crm:chat-app-window']);
    listeners.controllerchange();
    await new Promise(setImmediate);
    assert.equal(messages.length, 2);

    messages.length = 0;
    await ready(openPage(t, 'chat.html', '/chat', { worker }));
    await new Promise(setImmediate);
    assert.deepEqual(messages, [], 'a CRM window never registers');
});

function sidebarRuntime(t, chatApp) {
    const requests = [];
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://eventgenix.test/chat', runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const { window } = dom;
    if (chatApp) window.CrmChatApp = { active: true };
    window.AppState = { currentUser: { id: 5, username: 'fixture', role: 'admin', roles: ['admin'] } };
    window.localStorage.setItem('pzp_token', 'fixture');
    window.isAuthenticatedRuntimeReady = () => true;
    window.requestAnimationFrame = () => 0;
    const intervals = [];
    window.setInterval = (...args) => { intervals.push(args[1]); return intervals.length; };
    window.fetch = async (url) => { requests.push(String(url)); return { ok: false, status: 500, json: async () => ({}) }; };
    const context = dom.getInternalVMContext();
    return { window, requests, intervals, run: (file) => vm.runInContext(read(file), context, { filename: file }), eval: (code) => vm.runInContext(code, context) };
}

test('the sidebar script in the chat app draws nothing, polls nothing and keeps its public parts', async (t) => {
    const runtime = sidebarRuntime(t, true);
    runtime.run('js/components/sidebar.js');
    runtime.eval("Sidebar.init('#sidebarLinks'); Sidebar.initUserCard(); Sidebar.markShellReady?.();");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(runtime.intervals, []);
    assert.deepEqual(runtime.requests.filter((url) => /dashboard|live-counters|tasks|bookings|hr\//.test(url)), []);
    assert.equal(runtime.window.document.querySelectorAll('a, button').length, 0);
    assert.ok(runtime.window.document.body.classList.contains('shell-ready'), 'the page is revealed');
    assert.ok(runtime.window.CrmTaskEntry, 'task links of other scripts still resolve');
});

test('the alert bell polls in the CRM and stays silent in the chat app', (t) => {
    for (const chatApp of [true, false]) {
        const runtime = sidebarRuntime(t, chatApp);
        runtime.run('js/alerts.js');
        runtime.eval('startAlertRuntime()');
        assert.equal(runtime.requests.includes('/api/dashboard/alerts'), !chatApp);
        assert.equal(runtime.intervals.length, chatApp ? 0 : 1);
    }
});

test('the profile shows only My Day in the chat app, whatever the link asks for', () => {
    const source = read('js/profile-page.js');
    const cut = (name) => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
    const visible = (active, tab) => vm.runInNewContext(
        `${cut('isChatAppWindow')}\n${cut('profileVisibleOwnTab')}\nprofileVisibleOwnTab(tab)`,
        { CrmChatApp: { active }, profileData: { staffProfile: { id: 1 } }, PROFILE_EMPLOYEE_TABS: { results: 1, salary: 1 }, tab }
    );
    for (const tab of ['settings', 'results', 'salary', 'control']) {
        assert.equal(visible(true, tab), 'myday', tab);
        assert.equal(visible(false, tab), tab, `full CRM keeps ${tab}`);
    }
});
