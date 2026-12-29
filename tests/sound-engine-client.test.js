'use strict';

// Client-side SoundEngine behaviour that the pure policy tests cannot see:
// preview per theme, per-user ownership of stored prefs, cross-tab claim for the viewing tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ENGINE_PATH = path.join(__dirname, '..', 'js', 'sound-engine.js');

function makeStorage(initial) {
    const map = new Map(Object.entries(initial || {}));
    return {
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: k => { map.delete(k); },
        map
    };
}

// One "browser": shared localStorage, a fetch that records calls, a swappable signed-in user.
function makeBrowser({ storage, user, serverRows }) {
    const calls = [];
    const state = { user, storage: storage || makeStorage() };
    global.localStorage = state.storage;
    global.AppState = { currentUser: user ? { id: user } : null };
    global.getAuthHeaders = () => ({ Authorization: 'Bearer t' });
    global.fetch = async (url, init = {}) => {
        const method = init.method || 'GET';
        calls.push({ url, method, body: init.body, keepalive: !!init.keepalive });
        if (method === 'PUT') return { ok: true, json: async () => ({ success: true }) };
        const uid = global.AppState.currentUser && global.AppState.currentUser.id;
        const row = serverRows && serverRows[uid];
        return { ok: true, json: async () => ({ success: true, userId: uid, settings: row || null }) };
    };
    delete require.cache[ENGINE_PATH];
    const { SoundEngine } = require(ENGINE_PATH);
    return { engine: SoundEngine, calls, storage: state.storage, signIn(id) { global.AppState = { currentUser: id ? { id } : null }; } };
}

test.afterEach(() => {
    for (const k of ['localStorage', 'AppState', 'getAuthHeaders', 'fetch']) delete global[k];
});

test('preview works for every theme with the same kind the chat popover uses', () => {
    const b = makeBrowser({ user: 1 });
    const e = b.engine;
    const played = [];
    e.unlock = () => {};
    e._playWav = k => played.push(['wav', k]);
    e._getCtx = () => ({});
    for (const m of ['_playRock', '_playClassic', '_playSubtle']) e[m] = n => played.push([m, n]);
    for (const theme of ['prism', 'rock', 'classic', 'subtle']) {
        e._applyPrefs(Object.assign(e.getPrefs(), { theme }));
        played.length = 0;
        assert.equal(e.preview('message-dm'), true, theme);
        assert.equal(played.length, 1, `${theme} must make exactly one sound`);
        // legacy name still accepted, unknown names still refused
        played.length = 0;
        assert.equal(e.preview('message-new'), true, theme);
        assert.equal(played.length, 1);
    }
    assert.equal(e.preview('nope'), false);
});

test('shared device: user B without a server row gets defaults and nothing is uploaded', async () => {
    const storage = makeStorage();
    // user A picks settings on this browser
    const a = makeBrowser({ storage, user: 'A', serverRows: {} });
    a.engine._inited = false;
    a.engine._loadPrefs();
    await a.engine.syncFromServer();
    a.engine.setPrefs({ theme: 'rock', volume: 0.9 });
    a.engine._flushSave();
    assert.equal(a.calls.filter(c => c.method === 'PUT').length, 1, 'A uploads their own choice');
    assert.equal(JSON.parse(storage.getItem('eg_sound_prefs')).uid, 'A');

    // logout; user B signs in before auth is known at load time (uid unknown), then the server answers
    const b = makeBrowser({ storage, user: null, serverRows: {} });
    b.engine._loadPrefs(); // tentative: uid unknown
    b.signIn('B');
    await b.engine.syncFromServer();
    assert.equal(b.calls.filter(c => c.method === 'PUT').length, 0, 'no PUT for B');
    assert.equal(b.engine.getPrefs().theme, 'prism');
    assert.equal(b.engine.getPrefs().volume, 1);
    await new Promise(r => setTimeout(r, 700));
    assert.equal(b.calls.filter(c => c.method === 'PUT').length, 0, 'still no PUT after the debounce');
});

test('the old unowned chat_sound_settings key shapes behaviour but is never uploaded', async () => {
    const storage = makeStorage({ chat_sound_settings: JSON.stringify({ theme: 'classic', enabled: true, volume: 0.5 }) });
    const b = makeBrowser({ storage, user: 'B', serverRows: {} });
    b.engine._loadPrefs();
    assert.equal(b.engine.getPrefs().theme, 'classic');
    await b.engine.syncFromServer();
    await new Promise(r => setTimeout(r, 700));
    assert.equal(b.calls.filter(c => c.method === 'PUT').length, 0);
    assert.equal(b.engine.getPrefs().theme, 'classic');
});

test('moving the slider to the old default is remembered as a choice; other changes are not', () => {
    const e = makeBrowser({ user: 1 }).engine;
    e.setPrefs({ theme: 'rock' });
    assert.equal(e.getPrefs().volumeSet, undefined);
    e.setPrefs({ volume: 0.6 });
    assert.equal(e.getPrefs().volumeSet, true);
    e.setPrefs({ groups: { chat: false } });
    assert.equal(e.getPrefs().volume, 0.6, 'a chosen 60% survives the next save');
    assert.deepEqual(e.getPrefs().groups, { chat: false, other: true });
});

test('a stored copy stamped with another user is ignored once the signed-in user is known', () => {
    const storage = makeStorage({ eg_sound_prefs: JSON.stringify({ uid: 'A', prefs: { theme: 'rock', volume: 1 } }) });
    const same = makeBrowser({ storage, user: 'A' });
    same.engine._loadPrefs();
    assert.equal(same.engine.getPrefs().theme, 'rock');
    const other = makeBrowser({ storage, user: 'B' });
    other.engine._loadPrefs();
    assert.equal(other.engine.getPrefs().theme, 'prism');
    const nullOwner = makeBrowser({ storage: makeStorage({ eg_sound_prefs: JSON.stringify({ uid: null, prefs: { theme: 'rock' } }) }), user: 'B' });
    nullOwner.engine._loadPrefs();
    assert.equal(nullOwner.engine.getPrefs().theme, 'prism', 'uid:null matches nobody');
});

test('a server row always wins and a deliberate change before auth finishes is uploaded for the signed-in user', async () => {
    const b = makeBrowser({ user: null, serverRows: { B: { theme: 'subtle', volume: 0.3 } } });
    b.engine._loadPrefs();
    b.signIn('B');
    await b.engine.syncFromServer();
    assert.equal(b.engine.getPrefs().theme, 'subtle');
    const c = makeBrowser({ user: null, serverRows: {} });
    c.engine._loadPrefs();
    c.engine.setPrefs({ theme: 'classic' }); // owner unknown yet: must not upload now
    c.engine._flushSave();
    assert.equal(c.calls.filter(x => x.method === 'PUT').length, 0);
    c.signIn('C');
    await c.engine.syncFromServer();
    c.engine._flushSave();
    const puts = c.calls.filter(x => x.method === 'PUT');
    assert.equal(puts.length, 1);
    assert.equal(JSON.parse(puts[0].body).settings.theme, 'classic');
});

test('leaving the page flushes a pending settings save with keepalive', async () => {
    const b = makeBrowser({ user: 'A', serverRows: {} });
    b.engine._loadPrefs();
    await b.engine.syncFromServer();
    b.engine.setPrefs({ volume: 0.2 });
    assert.equal(b.calls.filter(c => c.method === 'PUT').length, 0, 'debounced');
    b.engine._flushSave();
    const puts = b.calls.filter(c => c.method === 'PUT');
    assert.equal(puts.length, 1);
    assert.equal(puts[0].keepalive, true);
    b.engine._flushSave();
    assert.equal(b.calls.filter(c => c.method === 'PUT').length, 1, 'nothing pending: no second PUT');
});

test('the tab that is viewing the chat claims the message so another tab stays silent', async () => {
    const storage = makeStorage();
    const chatTab = makeBrowser({ storage, user: 'A' });
    chatTab.engine._applyPrefs(chatTab.engine.getPrefs());
    const chat = chatTab.engine;
    const other = makeBrowser({ storage, user: 'A' }).engine;
    const played = { chat: [], other: [] };
    chat._output = k => played.chat.push(k); other._output = k => played.other.push(k);
    chat._tabId = 'chat-tab'; other._tabId = 'other-tab';

    // plain message
    chat.incomingMessage({ id: 1, channelId: 5, isDm: true, isOwn: false, viewing: true, channelMuted: false });
    other.incomingMessage({ id: 1, channelId: 5, isDm: true, isOwn: false, viewing: false, channelMuted: false });
    // mention (server event) arrives at both tabs in the same tick, background tab first
    other.mentionEvent({ id: 2, channelId: 5, viewing: false });
    chat.mentionEvent({ id: 2, channelId: 5, viewing: true });
    await new Promise(r => setTimeout(r, 400));
    assert.deepEqual(played.other, [], 'background tab must not ring for a message the open chat shows');
    assert.deepEqual(played.chat, ['mention', 'message-dm'], 'the viewing tab rings once for each event');

    // a message in a chat nobody is viewing still rings exactly once across tabs
    other.incomingMessage({ id: 3, channelId: 6, isDm: true, isOwn: false, viewing: false, channelMuted: false });
    await new Promise(r => setTimeout(r, 400));
    assert.deepEqual(played.other, ['message-dm']);
});

// ── Profile panel and chat page around the engine (package 4: items 3, 4, 12, 26, 45, 46) ──

const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function mountPanel({ channels = [], hash = '' } = {}) {
    const dom = new JSDOM('<!doctype html><body><details id="box"><section id="panel"></section></details></body>', {
        url: `https://crm.test/profile${hash}`, runScripts: 'outside-only'
    });
    const { window } = dom;
    window.AppState = { currentUser: { id: 1 } };
    window.getAuthHeaders = () => ({});
    window.Element.prototype.scrollIntoView = () => {};
    window.fetch = async url => ({ ok: true, json: async () => (/channels/.test(url) ? channels : { success: true, userId: 1, settings: null }) });
    window.eval(source('js/sound-engine.js'));
    window.eval(source('js/sound-settings-ui.js'));
    const panel = window.document.getElementById('panel');
    window.SoundSettingsUI.mount(panel);
    const set = (selector, checked) => {
        const input = panel.querySelector(selector);
        input.checked = checked;
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    return { window, panel, set, engine: window.SoundEngine, disabled: selector => panel.querySelector(selector).disabled };
}

test('the profile has separate chat and CRM switches: chat off leaves task sounds on', () => {
    const p = mountPanel();
    p.set('[data-snd-group="chat"]', false);
    const prefs = p.engine.getPrefs();
    assert.equal(prefs.enabled, true);
    assert.equal(prefs.groups.chat, false);
    assert.equal(prefs.groups.other, true);
    assert.equal(p.disabled('[data-snd-volume="chat"]'), true);
    assert.equal(p.disabled('[data-snd-volume="tasks"]'), false);
    p.window.close();
});

test('the text of notifications is switched on the server, and a failed save puts the switch back', async () => {
    const p = mountPanel();
    const calls = [];
    let ok = true;
    p.window.fetch = async (url, init = {}) => {
        calls.push([url, init.method, init.body]);
        return { ok, status: ok ? 200 : 500, json: async () => ({ success: true, preferences: { push_hide_text: true } }) };
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    delete p.panel.dataset.sndMounted;
    p.window.SoundSettingsUI.mount(p.panel);
    const box = p.panel.querySelector('[data-push-text]');
    assert.equal(box.disabled, true, 'locked until the saved choice is known');
    await settle();
    assert.deepEqual([box.disabled, box.checked], [false, false]);
    p.set('[data-push-text]', true);
    await settle();
    assert.deepEqual(calls.at(-1), ['/api/chat/preferences', 'PATCH', '{"pushHideText":false}']);
    ok = false;
    p.set('[data-push-text]', false);
    await settle();
    assert.equal(box.checked, true);
    assert.match(p.panel.querySelector('[data-push-text-note]').textContent, /Не вдалося зберегти/);
    p.window.close();
});

test('sounds off: volume, theme and preview are dimmed, locked and explained; on restores them', () => {
    const p = mountPanel();
    const controls = ['[data-snd-volume="master"]', '[data-snd-theme]', '.snd-actions [data-snd-preview]'];
    const state = p.panel.querySelector('[data-snd-state]');
    assert.equal(state.hidden, true);
    p.set('[data-snd-master]', false);
    for (const selector of controls) {
        assert.equal(p.disabled(selector), true, selector);
        assert.ok(p.panel.querySelector(selector).closest('.snd-off'), `${selector} is dimmed`);
    }
    assert.equal(state.hidden, false);
    assert.match(state.textContent, /Звуки вимкнено/);
    p.set('[data-snd-master]', true);
    for (const selector of controls) assert.equal(p.disabled(selector), false, selector);
    assert.equal(state.hidden, true);
    p.window.close();
});

test('the profile opens the notification check once per tap, even when the page mounts the panel again', () => {
    const p = mountPanel({ hash: '#sound-settings' });
    assert.equal(p.window.document.getElementById('box').open, true, 'the sound link opens the folded section');
    let opened = 0;
    p.window.CrmPushCheck = { open() { opened += 1; } };
    p.window.SoundSettingsUI.mount(p.panel);
    p.panel.querySelector('[data-snd-push-check]').click();
    assert.equal(opened, 1);
    assert.match(p.panel.textContent, /звук і вигляд сповіщення задає сам телефон/);
    p.window.close();
});

test('a chat muted on the server locks its local sound mode', async () => {
    const p = mountPanel({ channels: [{ id: 5, name: 'a', muted: true }, { id: 6, name: 'b', muted: false }] });
    p.panel.querySelector('[data-snd-channels]').open = true;
    for (let i = 0; i < 50 && !p.panel.querySelector('[data-snd-channel]'); i += 1) await new Promise(r => setTimeout(r, 10));
    assert.equal(p.disabled('[data-snd-channel="5"]'), true);
    assert.equal(p.disabled('[data-snd-channel="6"]'), false);
    p.window.close();
});

test('the chat «Ще» menu keeps one notification entry that names its state', () => {
    const doc = new JSDOM(source('chat.html')).window.document;
    const entries = [...doc.querySelectorAll('#chatMoreMenu [role="menuitem"]')].map(el => el.textContent.trim());
    assert.deepEqual(entries.filter(text => /сповіщення|звук|налаштування/i.test(text)), ['Вимкнути сповіщення для цього чату']);

    const chat = source('js/chat-page.js');
    const paint = chat.slice(chat.indexOf('function _paintMuteState('), chat.indexOf("if (_muteBtn) {\n        _muteBtn.addEventListener".replace(/\n/g, chat.includes('\r\n') ? '\r\n' : '\n')));
    const button = doc.getElementById('chatMuteBtn');
    const run = muted => new Function('document', '_muteBtn', '_currentChannel', `${paint}; _paintMuteState();`)(doc, button, { muted });
    run(true);
    assert.equal(button.classList.contains('muted-bell'), true);
    assert.equal(doc.getElementById('chatMoreMute').textContent, 'Увімкнути сповіщення для цього чату');
    run(false);
    assert.equal(button.classList.contains('muted-bell'), false);
    // The panel switch reads «notifications on», so it displays the inverse of muted.
    const toggle = doc.createElement('input');
    toggle.type = 'checkbox';
    toggle.id = '_infoPanelMute';
    doc.body.append(toggle);
    run(false);
    assert.equal(toggle.checked, true);
    run(true);
    assert.equal(toggle.checked, false);
});

test('phone chat has no «Вийти», toasts stay off the message field, sound links lead to the settings tab', () => {
    const css = source('css/chat.css').replace(/\r\n/g, '\n');
    assert.match(css, /@media \(max-width: 768px\) \{\n    \.header #logoutBtn \{\n        display: none !important;/);
    assert.match(css, /body \.toast-container \{\n    top: var\(--update-prompt-top\);\n    bottom: auto;/);
    const profile = source('js/profile-page.js');
    assert.match(profile, /hash === '#sound-settings' \? 'settings'/);
    assert.match(source('profile.html'), /js\/push-check\.js/);
});
