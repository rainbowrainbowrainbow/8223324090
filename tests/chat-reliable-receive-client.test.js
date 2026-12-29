const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const uiSource = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
const outboxSource = fs.readFileSync(path.join(ROOT, 'js/chat-outbox.js'), 'utf8');
const historySource = fs.readFileSync(path.join(ROOT, 'js/chat-history-cache.js'), 'utf8');
const chatSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');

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
        displayName: 'Colleague',
        content: 'Повідомлення ' + id,
        contentType: 'text',
        createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, seq)).toISOString(),
        ...extra
    };
}

function channel(id, extra = {}) {
    return { id, name: 'Канал ' + id, type: 'public', unreadCount: 0, lastReadSeq: 0, ...extra };
}

// Loads the chat page in test mode. Requests go to `routes` (first match wins);
// unmatched requests answer 200 {}.
function loadChat() {
    const dom = new JSDOM(
        '<!doctype html><html><body><div id="mainApp"></div>' +
            '<div id="chatHeaderName"></div><div id="chatHeaderDesc"></div>' +
            '<div class="chat-messages-wrap"><div id="chatMessages"></div>' +
            '<button type="button" id="chatScrollBottom"></button></div>' +
            '<textarea id="chatInput"></textarea><button id="chatSendBtn"></button>' +
        '</body></html>',
        { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const { window } = dom;
    const requests = [];
    const routes = [];
    const timers = [];
    const ws = { joined: [], left: [] };
    const unreadRefreshes = [];

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = {
        connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; },
        joinChannel(id) { ws.joined.push(id); },
        leaveChannel(id) { ws.left.push(id); }
    };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.fetch = async (url, opts) => {
        const request = { url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        if (!route) return jsonResponse(200, {});
        return route.handler(request);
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
    window.showNotification = () => {};
    window.addEventListener('chat:unread-refresh', () => unreadRefreshes.push(Date.now()));

    const context = dom.getInternalVMContext();
    vm.runInContext(uiSource, context, { filename: 'js/ui.js' });
    vm.runInContext(outboxSource, context, { filename: 'js/chat-outbox.js' });
    vm.runInContext(historySource, context, { filename: 'js/chat-history-cache.js' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/chat-ui-helpers.js'), 'utf8'), context, { filename: 'js/chat-ui-helpers.js' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/chat-album.js'), 'utf8'), context, { filename: 'js/chat-album.js' });
    vm.runInContext(chatSource, context, { filename: 'js/chat-page.js' });
    window.showNotification = () => {};

    const hooks = window.__chatRenderSafetyHooks;
    assert.ok(hooks && hooks.receive, 'receive hooks should be exposed in test mode');
    const doc = window.document;
    const container = doc.getElementById('chatMessages');
    return {
        window,
        send: hooks.reliableSend,
        hooks: hooks.receive,
        requests,
        timers,
        ws,
        unreadRefreshes,
        container,
        route(method, pattern, handler) { routes.unshift({ method, pattern, handler }); },
        bubble: (id) => doc.querySelector('.chat-message[data-message-id="' + id + '"]'),
        bubbles: () => Array.from(doc.querySelectorAll('#chatMessages .chat-message')),
        pill: () => doc.querySelector('.chat-new-messages-pill'),
        // jsdom has no layout: give the message list a size and a scroll position.
        layout({ scrollHeight, clientHeight, scrollTop }) {
            Object.defineProperty(container, 'scrollHeight', { configurable: true, get: () => scrollHeight });
            Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => clientHeight });
            let top = scrollTop;
            Object.defineProperty(container, 'scrollTop', { configurable: true, get: () => top, set: () => {} });
            return { scrollTo(value) { top = value; } };
        },
        settle: () => new Promise((resolve) => setImmediate(resolve))
    };
}

async function flush(chat, rounds = 10) {
    for (let i = 0; i < rounds; i++) await chat.settle();
}

function features(names) {
    const map = {};
    names.forEach((name) => { map[name] = true; });
    return { pilot: true, features: map };
}

// Opens channel 7 with the given messages; the follow-up catch-up returns nothing new.
async function openChannel(chat, ch, messages, flags = []) {
    chat.route('GET', /\/api\/chat\/channels\/7\/messages$/, () => jsonResponse(200, messages));
    chat.route('GET', /\/api\/chat\/channels\/7\/changes\?/, () => jsonResponse(200, { messages: [], changed: [], cursor: '2026-12-17 10:00:00.000', hasMore: false }));
    await chat.send.setSession(ME, null, features(flags));
    chat.hooks.setChannels([ch]);
    await chat.hooks.selectChannel(ch);
    await flush(chat);
}

describe('chat reliable receive (client)', () => {
    it('keeps every listed conversation on the live feed and leaves the ones that disappear', async () => {
        const chat = loadChat();
        await chat.send.setSession(ME, null);
        chat.route('GET', /\/api\/chat\/channels$/, () => jsonResponse(200, [channel(1), channel(2)]));
        assert.equal(await chat.hooks.refreshChannelList(), true);
        assert.deepEqual(chat.ws.joined, [1, 2]);

        chat.route('GET', /\/api\/chat\/channels$/, () => jsonResponse(200, [channel(2)]));
        await chat.hooks.refreshChannelList();
        assert.deepEqual(chat.ws.left, [1]);
        assert.deepEqual(chat.ws.joined, [1, 2], 'already joined conversations are not joined twice');
    });

    it('a quiet list refresh keeps the screen when the server is unreachable', async () => {
        const chat = loadChat();
        await chat.send.setSession(ME, null);
        const ch = channel(3, { unreadCount: 4 });
        chat.hooks.setChannels([ch]);
        chat.route('GET', /\/api\/chat\/channels$/, () => jsonResponse(500, { error: 'down' }));
        assert.equal(await chat.hooks.refreshChannelList(), false);
        assert.equal(chat.hooks.channels()[0], ch);
        assert.equal(ch.unreadCount, 4);
    });

    it('a deletion in another conversation updates its preview and unread badge together', async () => {
        const chat = loadChat();
        await chat.send.setSession(ME, null);
        const ch = channel(3, { unreadCount: 2, lastReadSeq: 10, lastMessageContent: 'Стара' });
        chat.hooks.setChannels([ch]);

        chat.hooks.handleChatEvent({
            eventType: 'chat:delete',
            payload: { channelId: 3, messageId: 40, seq: 12, userId: OTHER, preview: { lastMessageContent: 'Попереднє', lastMessageAt: '2026-12-17T10:00:00Z' } }
        });
        await flush(chat);
        assert.equal(ch.lastMessageContent, 'Попереднє');
        assert.equal(ch.unreadCount, 1);
        assert.ok(chat.unreadRefreshes.length >= 1, 'the sidebar badge is asked to refresh');

        // A message the person had already read does not change the badge.
        chat.hooks.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 3, messageId: 41, seq: 9, userId: OTHER, preview: null } });
        await flush(chat);
        assert.equal(ch.unreadCount, 1);
    });

    it('a deletion in the open conversation empties the bubble', async () => {
        const chat = loadChat();
        const ch = channel(7);
        await openChannel(chat, ch, [message(1, 1), message(2, 2)]);
        chat.hooks.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 7, messageId: 1, seq: 1, userId: OTHER, preview: null } });
        await flush(chat);
        assert.ok(chat.bubble(1).classList.contains('is-deleted'));
        assert.doesNotMatch(chat.bubble(1).textContent, /Повідомлення 1/);
    });

    it('both edit events update the same bubble and mark it once', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), message(2, 2)]);

        chat.hooks.handleChatEvent({ eventType: 'chat:edit', payload: { channelId: 7, message: { ...message(1, 1), content: 'Виправлено', editedAt: '2026-12-17T10:05:00Z' } } });
        chat.hooks.handleChatEvent({ eventType: 'chat:message-edited', payload: { channelId: 7, messageId: 1, content: 'Ще раз' } });
        await flush(chat);
        const bubble = chat.bubble(1);
        assert.match(bubble.querySelector('.chat-bubble-content').textContent, /Ще раз/);
        assert.equal(bubble.querySelectorAll('.chat-bubble-edited').length, 1);
    });

    it('catch-up brings new, edited and deleted messages from where the screen stopped', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), message(2, 2)]);
        assert.equal(chat.hooks.changesCursor(), '2026-12-17 10:00:00.000');

        chat.route('GET', /\/api\/chat\/channels$/, () => jsonResponse(200, [channel(7)]));
        chat.route('GET', /\/api\/chat\/channels\/7\/changes\?/, () => jsonResponse(200, {
            messages: [message(3, 3)],
            changed: [
                { id: 1, channelId: 7, seq: 1, userId: OTHER, deletedAt: '2026-12-17T10:06:00Z' },
                { ...message(2, 2), content: 'Змінено офлайн', editedAt: '2026-12-17T10:06:00Z' }
            ],
            cursor: '2026-12-17 10:07:00.000',
            hasMore: false
        }));
        await chat.hooks.catchUp();
        await flush(chat);

        const changes = chat.requests.filter((r) => /\/changes\?/.test(r.url)).pop();
        assert.match(changes.url, /afterSeq=2/);
        assert.match(changes.url, /since=2026-12-17%2010%3A00%3A00.000/);
        assert.ok(chat.bubble(1).classList.contains('is-deleted'));
        assert.match(chat.bubble(2).textContent, /Змінено офлайн/);
        assert.ok(chat.bubble(3), 'the missed message is shown');
        assert.equal(chat.hooks.changesCursor(), '2026-12-17 10:07:00.000');
        assert.ok(chat.requests.some((r) => r.method === 'PUT' && /\/channels\/7\/read$/.test(r.url) && r.body.seq === 3));
    });

    it('a message in a conversation not listed yet refreshes the list', async () => {
        const chat = loadChat();
        await chat.send.setSession(ME, null);
        chat.hooks.setChannels([channel(1)]);
        chat.route('GET', /\/api\/chat\/channels$/, () => jsonResponse(200, [channel(1), channel(8, { unreadCount: 1 })]));
        chat.hooks.handleChatEvent({ eventType: 'chat:message', payload: { message: { ...message(50, 1), channelId: 8 } } });
        await flush(chat);
        chat.timers.splice(0).forEach((t) => t.fn());
        await flush(chat);
        assert.ok(chat.hooks.channels().some((c) => c.id === 8));
        assert.ok(chat.ws.joined.includes(8));
    });

    it('newMessagesPill: reading above is not moved, the pill counts, reaching the bottom reads', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), message(2, 2)], ['newMessagesPill']);
        const view = chat.layout({ scrollHeight: 2000, clientHeight: 500, scrollTop: 200 });
        chat.requests.length = 0;

        chat.hooks.handleChatEvent({ eventType: 'chat:message', payload: { message: message(3, 3) } });
        chat.hooks.handleChatEvent({ eventType: 'chat:message', payload: { message: message(4, 4) } });
        await flush(chat);
        assert.equal(chat.container.scrollTop, 200, 'the view stays where the person reads');
        assert.equal(chat.pill().hidden, false);
        assert.match(chat.pill().textContent, /Нові \(2\)/);
        assert.equal(chat.requests.filter((r) => r.method === 'PUT').length, 0, 'not read yet');
        assert.equal(chat.hooks.pendingReadSeq(), 4);

        view.scrollTo(1500);
        chat.container.dispatchEvent(new chat.window.Event('scroll'));
        await flush(chat);
        assert.equal(chat.pill().hidden, true);
        const read = chat.requests.find((r) => r.method === 'PUT' && /\/read$/.test(r.url));
        assert.equal(read.body.seq, 4);
    });

    it('without newMessagesPill the old behaviour stays: new messages are read at once', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1)]);
        chat.requests.length = 0;
        chat.hooks.handleChatEvent({ eventType: 'chat:message', payload: { message: message(2, 2) } });
        await flush(chat);
        assert.equal(chat.pill(), null);
        assert.ok(chat.requests.some((r) => r.method === 'PUT' && r.body.seq === 2));
    });

    it('openAtFirstUnread: the divider stands before the first unread message', async () => {
        const chat = loadChat();
        const ch = channel(7, { lastReadSeq: 1, unreadCount: 2 });
        await openChannel(chat, ch, [message(1, 1), message(2, 2), message(3, 3)], ['openAtFirstUnread']);
        const divider = chat.container.querySelector('.chat-unread-divider');
        assert.ok(divider, 'divider shown');
        assert.match(divider.textContent, /Непрочитані повідомлення/);
        assert.equal(divider.nextElementSibling.dataset.messageId, '2');
    });

    it('openAtFirstUnread: nothing unread, no divider', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7, { lastReadSeq: 3, unreadCount: 0 }), [message(1, 1), message(3, 3)], ['openAtFirstUnread']);
        assert.equal(chat.container.querySelector('.chat-unread-divider'), null);
    });

    it('offlineHistory: a saved conversation opens without a network', async () => {
        const chat = loadChat();
        const ch = channel(7);
        await openChannel(chat, ch, [message(1, 1), message(2, 2, { deletedAt: '2026-12-17T10:00:00Z', content: 'секрет' })], ['offlineHistory']);
        await chat.hooks.saveHistory();

        const saved = await chat.hooks.historyCache().loadMessages(7);
        assert.equal(saved.messages.length, 2);
        assert.equal(saved.messages[1].content, '', 'a deleted message keeps no text');

        chat.route('GET', /\/api\/chat\/channels\/7\/messages$/, () => { throw new TypeError('Failed to fetch'); });
        await chat.hooks.selectChannel(ch);
        await flush(chat);
        assert.ok(chat.bubble(1), 'the saved message is shown');
        assert.match(chat.container.textContent, /Офлайн: показано збережену історію/);
    });

    it('offlineHistory off: nothing is saved', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1)]);
        await chat.hooks.saveHistory();
        assert.equal(await chat.hooks.historyCache().loadMessages(7), null);
    });
});
