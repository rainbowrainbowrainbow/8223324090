'use strict';

// Loads js/chat-page.js in test mode over the real chat.html markup (page scripts do not run).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SCRIPTS = [
    'js/ui.js', 'js/chat-outbox.js', 'js/chat-composer.js', 'js/chat-history-cache.js',
    'js/chat-ui-helpers.js', 'js/chat-album.js', 'js/chat-mention-marks.js', 'js/chat-page.js'
];

const ME = 5;
const OTHER = 9;

function jsonResponse(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function message(id, seq, extra = {}) {
    return {
        id,
        seq,
        channelId: 7,
        userId: OTHER,
        username: 'colleague',
        displayName: 'Олена Коваленко',
        content: 'Повідомлення ' + id,
        contentType: 'text',
        createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, 0) + seq * 1000).toISOString(),
        ...extra
    };
}

function channel(id, extra = {}) {
    return { id, name: 'Канал ' + id, type: 'public', unreadCount: 0, lastReadSeq: 0, ...extra };
}

/** Requests go to `routes` (the latest match wins); unmatched requests answer 200 {}. Pass `early` for what the page asks while loading. */
function loadChat({ url = 'https://event-genix.test/chat.html', me = ME, early = [] } = {}) {
    const dom = new JSDOM(read('chat.html'), { url, runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const requests = [];
    const routes = [...early];
    const notices = [];
    const timers = [];

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = {
        connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; },
        joinChannel() {}, leaveChannel() {}
    };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.fetch = async (requestUrl, opts) => {
        const request = {
            url: String(requestUrl),
            method: (opts && opts.method) || 'GET',
            body: opts && opts.body ? JSON.parse(opts.body) : null,
            signal: opts && opts.signal
        };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        return route ? route.handler(request) : jsonResponse(200, {});
    };
    window.setTimeout = (fn, ms) => {
        if (ms >= 1000) { timers.push({ fn, ms }); return timers.length; }
        Promise.resolve().then(fn);
        return 0;
    };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.requestAnimationFrame = (fn) => { Promise.resolve().then(() => fn(0)); return 0; };
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };
    window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
    window.Element.prototype.scrollIntoView = function () {};

    const context = dom.getInternalVMContext();
    SCRIPTS.forEach((file) => vm.runInContext(read(file), context, { filename: file }));
    window.showNotification = (text, type) => notices.push({ text, type });

    const hooks = window.__chatRenderSafetyHooks;
    assert.ok(hooks && hooks.feed, 'feed hooks should be exposed in test mode');
    const doc = window.document;
    const chat = {
        window,
        doc,
        all: hooks,
        feed: hooks.feed,
        receive: hooks.receive,
        send: hooks.reliableSend,
        requests,
        notices,
        timers,
        route(method, pattern, handler) {
            routes.unshift({ method, pattern, handler: typeof handler === 'function' ? handler : () => jsonResponse(200, handler) });
        },
        sent: (method, pattern) => requests.filter((r) => r.method === method && pattern.test(r.url)),
        bubble: (id) => doc.querySelector('.chat-message[data-message-id="' + id + '"]'),
        async flush(rounds = 12) {
            for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
        },
        /** Serves one conversation: its history and an empty catch-up. */
        serve(ch, messages = []) {
            chat.route('GET', new RegExp('/channels/' + ch.id + '/messages$'), () => jsonResponse(200, messages));
            chat.route('GET', new RegExp('/channels/' + ch.id + '/changes\\?'), () => jsonResponse(200, {
                messages: [], changed: [], cursor: '2026-12-17 10:00:00.000', hasMore: false
            }));
            chat.route('GET', new RegExp('/channels/' + ch.id + '/(pins|members|read-receipts)'), () => jsonResponse(200, []));
        },
        async open(ch, messages = []) {
            chat.serve(ch, messages);
            if (!chat.receive.channels() || !chat.receive.channels().includes(ch)) chat.receive.setChannels([ch]);
            await chat.receive.selectChannel(ch);
            await chat.flush();
        }
    };
    chat.ready = chat.send.setSession(me, null, { pilot: false, features: {} });
    return chat;
}

module.exports = { loadChat, jsonResponse, message, channel, ME, OTHER };
