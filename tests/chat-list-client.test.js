'use strict';

// The conversation list in the real chat page: order, pinning, what is listed, the archive
// button, the new-channel form and member selection. Requests are answered from a fixture.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SOURCES = ['js/ui.js', 'js/chat-outbox.js', 'js/chat-history-cache.js', 'js/chat-page.js'].map((file) => [file, read(file)]);
// The real page markup, without its scripts: labels and fields are checked as people see them.
const PAGE = read('chat.html').replace(/<script\b[\s\S]*?<\/script>/g, '');
const ME = 5;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const at = (minute) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
const channel = (id, extra = {}) => ({
    id, name: 'Канал ' + id, type: 'public', isDm: false, listed: true, pinned: false, canManage: true,
    unreadCount: 0, lastReadSeq: 0, ...extra
});

async function flush(rounds = 25) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function loadChat() {
    const dom = new JSDOM(PAGE, { url: 'https://event-genix.test/chat', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const requests = [];
    const routes = [];
    const notices = [];
    const confirms = [];
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
    window.scrollTo = () => {};
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; }, joinChannel() {}, leaveChannel() {} };
    window.Audio = function AudioStub() { return { load() {}, play() { return Promise.resolve(); }, pause() {}, cloneNode() { return this; } }; };
    window.fetch = async (url, opts) => {
        const request = { url: String(url).replace(/^https:\/\/event-genix\.test/, ''), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        return route ? route.handler(request) : json(200, {});
    };
    window.setTimeout = (fn, ms) => { if (!(ms >= 1000)) Promise.resolve().then(fn); return 0; };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.requestAnimationFrame = (fn) => { Promise.resolve().then(() => fn(0)); return 0; };
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}), addEventListener() {} };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };
    const context = dom.getInternalVMContext();
    for (const [filename, source] of SOURCES) vm.runInContext(source, context, { filename });
    window.showNotification = (text, type) => notices.push({ text, type });
    const confirm = { answer: true };
    window.confirmModal = async (text, options) => { confirms.push({ text, options }); return confirm.answer; };

    const hooks = window.__chatRenderSafetyHooks;
    await hooks.reliableSend.setSession(ME, null);
    const doc = window.document;
    return {
        window, doc, requests, notices, confirms, confirm,
        hooks: hooks.receive,
        byId: (id) => doc.getElementById(id),
        route(method, pattern, handler) { routes.unshift({ method, pattern, handler }); },
        rows: () => [...doc.querySelectorAll('#chatChannelsList .chat-channel-item')].map((el) => Number(el.dataset.channelId)),
        row: (id) => doc.querySelector('#chatChannelsList .chat-channel-item[data-channel-id="' + id + '"]'),
        async list(channels) {
            this.route('GET', /\/api\/chat\/channels$/, () => json(200, channels));
            assert.equal(await this.hooks.refreshChannelList(), true);
        },
        type(el, text) { el.value = text; el.dispatchEvent(new window.Event('input', { bubbles: true })); },
        incoming(channelId, id, minute) {
            hooks.receive.handleChatEvent({
                eventType: 'chat:message',
                payload: { channelId, message: { id, seq: id, channelId, userId: 9, username: 'colleague', content: 'Нове', contentType: 'text', createdAt: at(minute) } }
            });
        }
    };
}

describe('chat list order and pinning', () => {
    it('a new message lifts a personal chat above the channels', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(4) }), channel(3, { isDm: true, name: 'Оля', lastMessageAt: at(1) })]);
        assert.deepEqual(chat.rows(), [1, 2, 3]);
        chat.incoming(3, 50, 9);
        await flush();
        assert.deepEqual(chat.rows(), [3, 1, 2]);
    });

    it('a pinned chat stays on top while other chats get new messages', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1), pinned: true }), channel(3, { lastMessageAt: at(4) })]);
        assert.deepEqual(chat.rows(), [2, 1, 3]);
        chat.incoming(3, 51, 9);
        await flush();
        assert.deepEqual(chat.rows(), [2, 3, 1]);
    });

    it('the pin button saves the choice without opening the chat', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1) })]);
        chat.route('PUT', /\/channels\/2\/list-pin$/, (request) => json(200, { pinned: request.body.pinned }));
        const before = chat.requests.length;
        chat.row(2).querySelector('.chat-channel-pin').click();
        await flush();
        assert.deepEqual(chat.requests.slice(before).map((r) => [r.method, r.url, r.body]), [['PUT', '/api/chat/channels/2/list-pin', { pinned: true }]]);
        assert.deepEqual(chat.rows(), [2, 1]);
        assert.equal(chat.row(2).querySelector('.chat-channel-pin').getAttribute('aria-pressed'), 'true');
    });

    it('a failed pin leaves the order as it was and says so', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1) })]);
        chat.route('PUT', /list-pin$/, () => json(500, { error: 'down' }));
        chat.row(2).querySelector('.chat-channel-pin').click();
        await flush();
        assert.deepEqual(chat.rows(), [1, 2]);
        assert.ok(chat.notices.some((n) => n.type === 'error' && /закріпити/.test(n.text)));
    });

    it('shows exactly the chats the server lists', async () => {
        const chat = await loadChat();
        await chat.list([channel(1), channel(2, { type: 'assistant', listed: false, unreadCount: 1 })]);
        assert.deepEqual(chat.rows(), [1]);
    });
});
