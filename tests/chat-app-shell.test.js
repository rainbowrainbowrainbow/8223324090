'use strict';

// "Genix Чат" shell: tabs by role and no CRM menu (js/chat-app-mode.js, the chat-app branches of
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
function openPage(t, file, url, { standalone = true, worker = null, before = () => {} } = {}) {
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
            before(window);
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
    test(`${file}: the chat app gets its own tabs and no CRM menu`, async (t) => {
        const window = openPage(t, file, url);
        await ready(window);
        const { document } = window;
        assert.equal(document.querySelectorAll('#sidebarNav, #sidebarOverlay, #sidebarToggle').length, 0);
        const links = [...document.querySelectorAll('#chatAppTabs a')];
        assert.deepEqual(links.map((a) => [a.textContent, a.getAttribute('href')]), [['Чати', '/chat'], ['Мій день', '/profile?tab=myday']],
            'until the person is known: the sections everybody has');
        assert.deepEqual(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.getAttribute('href')), [current]);
        assert.equal(document.querySelector('.header > .chat-app-tabs').previousElementSibling.className, 'header-content');
        assert.equal(document.querySelector('#chatAppNav a').getAttribute('href'), '/profile?tab=settings');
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
        document.querySelector('#chatAppTabs a').dispatchEvent(event);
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

test('the alert bell follows CRM mode of the chat app', (t) => {
    const runtime = sidebarRuntime(t, true);
    const { window } = runtime;
    window.CrmChatApp = { active: true, crmMode: false };
    const setMode = (crmMode) => {
        window.CrmChatApp.crmMode = crmMode;
        window.dispatchEvent(new window.CustomEvent('crm:chat-app-mode', { detail: { crmMode } }));
    };
    const loads = () => runtime.requests.filter((url) => url === '/api/dashboard/alerts').length;
    runtime.run('js/alerts.js');
    runtime.eval('startAlertRuntime()');
    assert.equal(loads(), 0);
    setMode(true);
    assert.equal(loads(), 1, 'the bell loads as soon as CRM mode is on');
    assert.equal(runtime.intervals.length, 1);
    runtime.eval('_openAlertsPanel()');
    setMode(false);
    assert.equal(window.document.getElementById('alertsPanel').classList.contains('open'), false);
    const before = loads();
    window.dispatchEvent(new window.Event('online'));
    window.dispatchEvent(new window.CustomEvent('ws:alert', { detail: {} }));
    assert.equal(loads(), before, 'no requests for a hidden bell');
    setMode(true);
    assert.equal(runtime.intervals.length, 1, 'switching back does not add a second timer');
});

test('"Налаштування чату" follows CRM mode and keeps the page access rule', (t) => {
    for (const [app, allowed, shown] of [
        [undefined, true, true], [undefined, false, false],
        [{ active: true, crmMode: false }, true, false],
        [{ active: true, crmMode: true }, true, true], [{ active: true, crmMode: true }, false, false]
    ]) {
        const runtime = sidebarRuntime(t, false);
        const { window } = runtime;
        window.CrmChatApp = app;
        window.canAccessPage = (page) => page === '/chat-settings' && allowed;
        window.SoundEngine = { getPrefs: () => ({ groups: {}, volumes: {}, kinds: {} }) };
        runtime.run('js/sound-settings-ui.js');
        const host = window.document.body.appendChild(window.document.createElement('div'));
        window.SoundSettingsUI.mount(host);
        assert.ok(host.children.length, 'the settings are drawn');
        assert.equal(Boolean(host.querySelector('a[href="/chat-settings"]')), shown, JSON.stringify([app, allowed]));
    }
});

/** Stand-in for js/mobile-navigation.js: the button appears only after the server allows CRM mode. */
function addCrmButton(window) {
    const button = window.document.createElement('button');
    button.className = 'mobile-launch';
    button.addEventListener('click', () => window.CrmChatApp.setMenuEnabled(!window.CrmChatApp.menuEnabled));
    window.document.getElementById('chatAppNav').append(button);
    return button;
}

const settled = () => new Promise(setImmediate);

test('CRM mode is remembered from the button and returns after a reload once the server allows it', async (t) => {
    const first = openPage(t, 'profile.html', '/profile?source=chat-app');
    await ready(first);
    const changes = [];
    first.addEventListener('crm:chat-app-mode', (event) => changes.push(event.detail.crmMode));
    const button = addCrmButton(first);
    await settled();
    assert.equal(first.CrmChatApp.crmMode, false, 'nobody asked for CRM mode yet');
    button.click();
    assert.equal(first.CrmChatApp.crmMode, true);
    assert.equal(first.sessionStorage.getItem('crm:chat-app-menu'), '1');
    assert.equal(first.localStorage.getItem('crm:chat-app-menu'), null, 'outside iOS localStorage is shared with the CRM app');

    // An access re-check closes the menu and draws the button again.
    button.remove();
    first.CrmChatApp.setMenuEnabled(false);
    assert.equal(first.CrmChatApp.crmMode, true, 'a re-check is not the person leaving CRM mode');
    const redrawn = addCrmButton(first);
    await settled();
    assert.equal(first.CrmChatApp.menuEnabled, true);
    assert.deepEqual(changes, [true], 'the page is not redrawn by a re-check');

    const second = openPage(t, 'profile.html', '/profile?tab=salary', {
        before: (window) => { window.sessionStorage.setItem('crm:chat-app', '1'); window.sessionStorage.setItem('crm:chat-app-menu', '1'); }
    });
    await ready(second);
    await settled();
    assert.equal(second.CrmChatApp.crmMode, false, 'no button from the server, no CRM mode');
    assert.equal(second.CrmChatApp.crmModePending, true);
    addCrmButton(second);
    await settled();
    assert.equal(second.CrmChatApp.crmMode, true);
    assert.equal(second.CrmChatApp.crmModePending, false);

    redrawn.click();
    assert.equal(first.CrmChatApp.crmMode, false);
    assert.equal(first.sessionStorage.getItem('crm:chat-app-menu'), null);
    assert.deepEqual(changes, [true, false]);
});

test('on iOS CRM mode also survives a cold start of the app', async (t) => {
    const ios = (window) => Object.defineProperty(window.navigator, 'standalone', { value: true });
    const first = openPage(t, 'profile.html', '/profile?source=chat-app', { before: ios });
    await ready(first);
    const button = addCrmButton(first);
    button.click();
    assert.equal(first.localStorage.getItem('crm:chat-app-menu'), '1');
    button.click();
    assert.equal(first.localStorage.getItem('crm:chat-app-menu'), null);

    const cold = openPage(t, 'profile.html', '/profile', {
        before: (window) => { ios(window); window.localStorage.setItem('crm:chat-app', '1'); window.localStorage.setItem('crm:chat-app-menu', '1'); }
    });
    await ready(cold);
    addCrmButton(cold);
    await settled();
    assert.equal(cold.CrmChatApp.crmMode, true);
});

test('the simplified app shows My Day, the salary and the settings; its CRM mode shows the same sections as the full CRM', () => {
    const source = read('js/profile-page.js');
    const cut = (name) => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
    const visible = (active, crmMode, tab, staffProfile = { id: 1 }) => vm.runInNewContext(
        `${cut('isChatAppWindow')}\n${cut('profileVisibleOwnTab')}\nprofileVisibleOwnTab(tab)`,
        { CrmChatApp: { active, crmMode }, profileData: { staffProfile }, PROFILE_EMPLOYEE_TABS: { salary: 1 }, tab }
    );
    for (const tab of ['myday', 'control', 'salary', 'workbase', 'settings']) {
        assert.equal(visible(true, false, tab), ['salary', 'settings'].includes(tab) ? tab : 'myday', tab);
        assert.equal(visible(true, true, tab), tab, `CRM mode shows ${tab}`);
        assert.equal(visible(false, undefined, tab), tab, `full CRM keeps ${tab}`);
    }
    assert.equal(visible(true, false, 'salary', null), 'myday', 'no salary without an employee record');
    for (const tab of ['salary']) {
        assert.equal(visible(true, true, tab, null), 'myday', `CRM mode gives no ${tab} without an employee record`);
        assert.equal(visible(false, undefined, tab, null), 'myday');
    }
});

test('My Day without the profile summary keeps the sections in the CRM and a way to try again', () => {
    const source = read('js/profile-page.js');
    const cut = (name) => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
    const draw = (active, crmMode) => {
        const main = { innerHTML: '' };
        vm.runInNewContext(`${cut('isChatAppWindow')}\n${cut('renderProfile')}\nrenderProfile()`, {
            window: {}, CrmChatApp: { active, crmMode }, AppState: { currentUser: { id: 1 } }, currentUserId: 1,
            isOwnProfile: true, activeTab: 'myday', profileData: null, document: { getElementById: () => main },
            renderTabContent: () => 'MYDAY', renderProfileSecondaryTabs: () => 'SECTIONS', attachProfileListeners() {}
        });
        return main.innerHTML;
    };
    for (const html of [draw(false, undefined), draw(true, true)]) {
        assert.match(html, /Профіль не завантажився[\s\S]*Спробувати знову[\s\S]*SECTIONS[\s\S]*MYDAY/);
        assert.doesNotMatch(html, /profile-chat-app-sounds/);
    }
    assert.doesNotMatch(draw(true, false), /SECTIONS|не завантажився/, 'the simplified app stays as it was');
});

test('chat settings that did not load are never saved over the real ones', async (t) => {
    const dom = new JSDOM(read('chat-settings.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, ''), {
        url: 'https://eventgenix.test/chat-settings', runScripts: 'outside-only'
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const doc = window.document;
    const sent = [];
    let healthy = false;
    window.console.error = () => {};
    window.AppState = { currentUser: { id: 1 } };
    window.resolveCapability = () => ({ allowed: true });
    window.localStorage.setItem('pzp_token', 'test');
    window.fetch = async (url, init = {}) => {
        sent.push(`${init.method || 'GET'} ${url}`);
        const ok = healthy;
        return { ok, status: ok ? 200 : 500, json: async () => ({}), text: async () => '{}' };
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
    window.eval(read('js/chat-settings-page.js'));
    await settle();
    const controls = () => [...doc.querySelectorAll('.chat-settings-grid input, .chat-settings-grid select, .chat-settings-grid button')];
    assert.ok(controls().length > 3);
    assert.ok(controls().every((control) => control.disabled));
    assert.match(doc.getElementById('chatSettingsAlert').textContent, /Не вдалося завантажити/);

    // Even an event that reaches a locked control saves nothing.
    controls().forEach((control) => {
        control.disabled = false;
        control.dispatchEvent(new window.Event('change', { bubbles: true }));
        control.click();
    });
    doc.querySelectorAll('form').forEach((form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
    await settle();
    assert.deepEqual(sent.filter((line) => !line.startsWith('GET')), []);

    healthy = true;
    doc.getElementById('chatSettingsAlert').querySelector('button')?.click();
    await settle();
    assert.ok(controls().some((control) => !control.disabled), 'a good answer unlocks the form');
});

test('coming back to the app looks for a new release, at most once in five minutes', async (t) => {
    let updates = 0;
    const registration = { active: { postMessage() {} }, update: async () => { updates += 1; } };
    const worker = { ready: Promise.resolve(registration), addEventListener() {} };
    const window = openPage(t, 'chat.html', '/chat?source=chat-app', { worker });
    await ready(window);
    let now = Date.now();
    window.Date.now = () => now;
    let visibility = 'visible';
    Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => visibility });
    const change = async (state, minutes) => {
        visibility = state;
        now += minutes * 60000;
        window.document.dispatchEvent(new window.Event('visibilitychange'));
        await new Promise((resolve) => setImmediate(resolve));
        return updates;
    };
    assert.equal(await change('visible', 1), 0, 'just opened');
    assert.equal(await change('hidden', 10), 0, 'not while hidden');
    assert.equal(await change('visible', 0), 1);
    assert.equal(await change('visible', 1), 1, 'not again right away');
    assert.equal(await change('visible', 6), 2);
});

test('on a phone the open chat list starts at the top, with the app bar under it', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'css', file), 'utf8').replace(/\r\n/g, '\n');
    const phoneBlocks = (css) => css.split('@media (max-width:768px), (max-width:1100px) and (max-height:500px) {').slice(1).map((part) => part.split('\n}\n')[0]);
    // A transform left by the page animation would count the top of the fixed list from .main-content.
    assert.ok(phoneBlocks(read('chat.css')).some((css) => /\.main-content:has\(\.chat-layout\) \{\s*animation: none;/.test(css)), 'no lasting transform around the list');
    const [app = ''] = phoneBlocks(read('pwa-hints.css'));
    assert.match(app, /html\.chat-app #chatSidebar\.open \{\s*top: 0;\s*padding-top: env\(safe-area-inset-top, 0px\);/);
    assert.match(app, /html\.chat-app:has\(#chatSidebar\.open\) body \.header \{\s*position: fixed;\s*inset: auto 0 /);
});
