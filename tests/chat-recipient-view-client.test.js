// What the recipient sees: quotes of deleted messages, reading only while looking, threads.
// Runs js/chat-page.js against the real chat.html markup.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SCRIPTS = ['js/ui.js', 'js/chat-outbox.js', 'js/chat-history-cache.js', 'js/chat-composer.js', 'js/chat-ui-helpers.js', 'js/chat-album.js', 'js/chat-page.js'];
const BODY = read('chat.html')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '');

const ME = 5;
const OTHER = 9;
const DELETED_TEXT = 'Повідомлення видалено';

function message(id, seq, extra = {}) {
    return {
        id,
        seq,
        channelId: 7,
        userId: OTHER,
        username: 'colleague',
        displayName: 'Colleague',
        content: 'Текст ' + id,
        contentType: 'text',
        createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, seq)).toISOString(),
        ...extra
    };
}

const channel = (id, extra = {}) => ({ id, name: 'Канал ' + id, type: 'public', unreadCount: 0, lastReadSeq: 0, ...extra });

function loadChat({ focused = true } = {}) {
    const dom = new JSDOM(BODY, { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const doc = window.document;
    const requests = [];
    const routes = [];
    const screen = { focused, visible: true };
    doc.hasFocus = () => screen.focused;
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (screen.visible ? 'visible' : 'hidden') });

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = {
        connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; }, joinChannel() {}, leaveChannel() {}
    };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.fetch = async (url, opts) => {
        const request = { url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        const [status, body] = route ? await route.handler(request) : [200, {}];
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    };
    window.setTimeout = (fn, ms) => { if (!(ms >= 1000)) Promise.resolve().then(fn); return 1; };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.requestAnimationFrame = (fn) => { Promise.resolve().then(() => fn(0)); return 0; };
    window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
    window.Element.prototype.scrollIntoView = function scrollIntoView() { screen.scrolledTo = this; };
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}), addEventListener() {} };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };

    const context = dom.getInternalVMContext();
    SCRIPTS.forEach((file) => vm.runInContext(read(file), context, { filename: file }));
    window.showNotification = () => {};
    const hooks = window.__chatRenderSafetyHooks;
    assert.ok(hooks && hooks.receive, 'receive hooks should be exposed in test mode');

    const chat = {
        window, doc, requests, screen,
        session: hooks.reliableSend.setSession,
        hooks: hooks.receive,
        $: (selector) => doc.querySelector(selector),
        bubble: (id) => doc.querySelector('#chatMessages .chat-message[data-message-id="' + id + '"]'),
        route(method, pattern, handler) { routes.unshift({ method, pattern, handler }); },
        event(eventType, payload) { hooks.receive.handleChatEvent({ eventType, payload }); },
        reads: () => requests.filter((r) => r.method === 'PUT' && /\/read$/.test(r.url)).map((r) => r.body.seq),
        async flush() { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); }
    };
    return chat;
}

async function openChannel(chat, ch, messages, changes = {}) {
    chat.route('GET', /\/api\/chat\/channels\/7\/messages$/, () => [200, messages]);
    chat.route('GET', /\/api\/chat\/channels\/7\/changes\?/, () => [200, { messages: [], changed: [], cursor: '2026-12-17 10:00:00.000', hasMore: false, ...changes }]);
    await chat.session(ME, null, { pilot: true, features: { offlineHistory: true } });
    chat.hooks.setChannels(chat.hooks.channels().length ? chat.hooks.channels() : [ch]);
    await chat.hooks.selectChannel(ch);
    await chat.flush();
}

const quoting = (id, seq, replyTo, extra = {}) => message(id, seq, { replyTo, replyContent: 'Текст ' + replyTo, replyUsername: 'colleague', ...extra });

describe('quotes of a deleted message', () => {
    it('lose the text as soon as the original is deleted, and the quoting message stays', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), quoting(2, 2, 1), quoting(3, 3, 2)]);
        chat.event('chat:delete', { channelId: 7, messageId: 1, seq: 1, userId: OTHER, preview: {} });
        const quote = chat.bubble(2).querySelector('.chat-reply-block');
        assert.ok(quote, 'the quote block stays');
        assert.match(quote.textContent, new RegExp(DELETED_TEXT));
        assert.doesNotMatch(quote.textContent, /Текст 1/);
        assert.match(chat.bubble(2).querySelector('.chat-bubble-content').textContent, /Текст 2/);
        assert.match(chat.bubble(3).querySelector('.chat-reply-block').textContent, /Текст 2/, 'other quotes are untouched');
    });

    it('of a file message behave the same way', async () => {
        const chat = loadChat();
        const file = { name: 'звіт.txt', size: 10, mimetype: 'text/plain', url: '/api/chat/files/a.txt' };
        await openChannel(chat, channel(7), [message(1, 1), quoting(2, 2, 1, { contentType: 'file', metadata: { file } })]);
        chat.event('chat:delete', { channelId: 7, messageId: 1, seq: 1, userId: OTHER, preview: {} });
        assert.match(chat.bubble(2).querySelector('.chat-reply-block').textContent, new RegExp(DELETED_TEXT));
        assert.match(chat.bubble(2).textContent, /звіт\.txt/);
    });

    it('show the deletion after a reload, from the server flag alone', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(2, 2, { replyTo: 1, replyContent: null, replyUsername: null, replyDeleted: true })]);
        assert.match(chat.bubble(2).querySelector('.chat-reply-block').textContent, new RegExp(DELETED_TEXT));
    });

    it('are corrected by catch-up when the deletion happened while the person was away', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), quoting(2, 2, 1)]);
        chat.route('GET', /\/api\/chat\/channels\/7\/changes\?/, () => [200, {
            messages: [], changed: [{ id: 1, deletedAt: '2026-12-17T10:10:00Z' }], cursor: '2026-12-17 10:10:00.000', hasMore: false
        }]);
        await chat.hooks.catchUp({ channels: false });
        await chat.flush();
        assert.match(chat.bubble(2).querySelector('.chat-reply-block').textContent, new RegExp(DELETED_TEXT));
    });

    it('a message that is itself deleted shows no quote after a reload', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), quoting(2, 2, 1, { deletedAt: '2026-12-17T10:10:00Z' })]);
        assert.equal(chat.bubble(2).querySelector('.chat-reply-block'), null);
    });

    it('the saved offline copy forgets the deleted text', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), quoting(2, 2, 1)]);
        chat.event('chat:delete', { channelId: 7, messageId: 1, seq: 1, userId: OTHER, preview: {} });
        await chat.hooks.saveHistory();
        const saved = await chat.hooks.historyCache().loadMessages(7);
        assert.doesNotMatch(JSON.stringify(saved.messages), /Текст 1/);
        assert.equal(saved.messages.find((m) => m.id === 2).replyDeleted, true);
    });
});

describe('foreground message notices', () => {
    it('notifies for each new message without leaking text, repeating mentions or echoing own sends', async () => {
        const chat = loadChat();
        const notices = [];
        chat.window.showNotification = (text) => notices.push(text);
        chat.hooks.setChannels([channel(7), channel(8), channel(9, { muted: true })]);
        await openChannel(chat, chat.hooks.channels()[0], [message(1, 1)]);
        const send = (id, extra) => chat.event('chat:message', { message: message(id, id, extra) });
        send(2);
        send(2);
        send(3);
        send(4, { channelId: 8 });
        chat.event('chat:mention', { channelId: 8, messageId: 4 });
        send(5, { userId: ME });
        send(6, { channelId: 9 });
        assert.equal(notices.length, 3);
        assert.match(notices[0], /Канал 7/);
        assert.match(notices[2], /Канал 8/);
        assert.doesNotMatch(notices.join(' '), /Текст/);
        chat.event('chat:mention', { channelId: 9, messageId: 6 });
        assert.equal(notices.length, 4);
        chat.screen.visible = false;
        send(7);
        assert.equal(notices.length, 4);
    });

    it('several messages forwarded at once are one notice, an ordinary one after them has its own', async () => {
        const chat = loadChat();
        const notices = [];
        chat.window.showNotification = (text) => notices.push(text);
        chat.hooks.setChannels([channel(7), channel(8)]);
        await openChannel(chat, chat.hooks.channels()[0], [message(1, 1)]);
        const send = (id, extra) => chat.event('chat:message', { message: message(id, id, { channelId: 8, ...extra }) });
        const forwarded = { metadata: { forwarded: { from: 1 } } };
        send(2, forwarded);
        send(3, forwarded);
        send(4, forwarded);
        assert.equal(notices.length, 1);
        send(5);
        assert.equal(notices.length, 2);
    });
});

describe('receiving is not reading', () => {
    it('reconciles a partial read from another device without marking the rest read', async () => {
        const chat = loadChat();
        const other = channel(8, { unreadCount: 3 });
        chat.hooks.setChannels([channel(7), other]);
        await openChannel(chat, chat.hooks.channels()[0], [message(1, 1)]);
        const before = chat.reads().length;
        let calls = 0;
        chat.route('GET', /\/api\/chat\/channels$/, () => {
            calls++;
            return [200, [channel(7), channel(8, { lastReadSeq: 2, unreadCount: 1 })]];
        });
        chat.event('chat:read', { channelId: 8, userId: ME, seq: 1 });
        chat.event('chat:read', { channelId: 8, userId: ME, seq: 2 });
        await new Promise(resolve => setTimeout(resolve, 480));
        await chat.flush();
        assert.equal(calls, 1);
        assert.equal(other.unreadCount, 1);
        assert.equal(chat.reads().length, before);
    });

    it('a message in another conversation raises its unread count and is not marked read', async () => {
        const chat = loadChat();
        const other = channel(8);
        chat.hooks.setChannels([channel(7), other]);
        await openChannel(chat, chat.hooks.channels()[0], [message(1, 1)]);
        const before = chat.reads().length;
        chat.event('chat:message', { message: message(20, 4, { channelId: 8, content: 'Новина' }) });
        await chat.flush();
        assert.equal(other.unreadCount, 1);
        assert.equal(other.lastMessageContent, 'Новина');
        assert.equal(chat.reads().length, before);
    });

    for (const [name, away] of [['the tab is hidden', { visible: false, focused: false }], ['another window is in front', { focused: false }]]) {
        it('the open conversation stays unread while ' + name + ', then is read on return', async () => {
            const chat = loadChat();
            const ch = channel(7);
            await openChannel(chat, ch, [message(1, 1)]);
            assert.deepEqual(chat.reads(), [1]);

            Object.assign(chat.screen, away);
            chat.event('chat:message', { message: message(2, 2) });
            chat.event('chat:message', { message: message(3, 3) });
            await chat.flush();
            assert.ok(chat.bubble(3), 'the message itself is on the page');
            assert.deepEqual(chat.reads(), [1], 'nobody has seen messages 2 and 3 yet');
            assert.equal(ch.unreadCount, 2);

            Object.assign(chat.screen, { visible: true, focused: true });
            if (away.visible === false) chat.doc.dispatchEvent(new chat.window.Event('visibilitychange'));
            chat.window.dispatchEvent(new chat.window.Event('focus'));
            await chat.flush();
            assert.deepEqual(chat.reads(), [1, 3], 'read once, up to the newest message');
            assert.equal(ch.unreadCount, 0);
        });
    }

    it('a conversation opened by the page itself in the background is not read', async () => {
        const chat = loadChat({ focused: false });
        const ch = channel(7, { unreadCount: 2 });
        await openChannel(chat, ch, [message(1, 1), message(2, 2)]);
        assert.deepEqual(chat.reads(), []);
        assert.equal(ch.unreadCount, 2);
        chat.screen.focused = true;
        chat.window.dispatchEvent(new chat.window.Event('focus'));
        await chat.flush();
        assert.deepEqual(chat.reads(), [2]);
        assert.equal(ch.unreadCount, 0);
    });

    it('a list refresh in the background keeps the unread count of the open conversation', async () => {
        const chat = loadChat();
        const ch = channel(7);
        await openChannel(chat, ch, [message(1, 1)]);
        chat.screen.focused = false;
        chat.route('GET', /\/api\/chat\/channels$/, () => [200, [channel(7, { unreadCount: 3, lastReadSeq: 1 })]]);
        await chat.hooks.refreshChannelList();
        assert.equal(ch.unreadCount, 3);
        chat.screen.focused = true;
        await chat.hooks.refreshChannelList();
        assert.equal(ch.unreadCount, 0);
    });

    it('a conversation open higher up keeps its count until the person scrolls to the end', async () => {
        const chat = loadChat();
        const ch = channel(7, { unreadCount: 2 });
        const scroller = chat.$('#chatMessages');
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 3000 });
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
        Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => chat.screen.top, set() {} });
        chat.screen.top = 0;
        await openChannel(chat, ch, [message(1, 1), message(2, 2)]);
        assert.deepEqual(chat.reads(), []);
        assert.equal(ch.unreadCount, 2, 'opening alone does not clear the count');
        chat.event('chat:message', { message: message(3, 3) });
        await chat.flush();
        assert.equal(ch.unreadCount, 3);
        chat.screen.top = 2500;
        scroller.dispatchEvent(new chat.window.Event('scroll'));
        await chat.flush();
        assert.equal(chat.reads().pop(), 3);
        assert.equal(ch.unreadCount, 0);
    });

    it('a catch-up that runs while the conversation is opening reads nothing', async () => {
        const chat = loadChat();
        const ch = channel(7, { unreadCount: 2 });
        const scroller = chat.$('#chatMessages');
        Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 3000 });
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 });
        Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => chat.screen.top, set() {} });
        chat.screen.top = 2500; // the list stands at the end until the first unread message is found
        const rows = [message(1, 1), message(2, 2)];
        let openPins;
        chat.route('GET', /\/channels\/7\/messages$/, () => [200, rows]);
        chat.route('GET', /\/pinned/, () => new Promise((resolve) => { openPins = () => resolve([200, []]); }));
        chat.route('GET', /\/channels\/7\/changes\?/, () => [200, { messages: rows, changed: [], cursor: null, hasMore: false }]);
        await chat.session(ME, null, { pilot: true, features: { offlineHistory: true } });
        chat.hooks.setChannels([ch]);
        const opening = chat.hooks.selectChannel(ch);
        chat.window.dispatchEvent(new chat.window.Event('online'));
        await chat.flush();
        assert.ok(openPins, 'the opening waits for the pinned messages');
        chat.screen.top = 0;
        openPins();
        await opening;
        await chat.flush();
        assert.deepEqual(chat.reads(), []);
        assert.equal(ch.unreadCount, 2);
    });

    it('an unread message deleted while the person is away lowers the count again', async () => {
        const chat = loadChat();
        const ch = channel(7, { lastReadSeq: 1 });
        await openChannel(chat, ch, [message(1, 1)]);
        chat.screen.focused = false;
        chat.event('chat:message', { message: message(2, 2) });
        chat.event('chat:delete', { channelId: 7, messageId: 2, seq: 2, userId: OTHER, preview: {} });
        await chat.flush();
        assert.equal(ch.unreadCount, 0);
    });
});

describe('threads', () => {
    const withReplies = (count) => message(1, 1, { threadReplyCount: count });

    for (const [count, label] of [[1, '1 відповідь'], [2, '2 відповіді'], [5, '5 відповідей'], [11, '11 відповідей'], [21, '21 відповідь']]) {
        it('the thread button says «' + label + '»', async () => {
            const chat = loadChat();
            await openChannel(chat, channel(7), [withReplies(count)]);
            const badge = chat.bubble(1).querySelector('button.chat-thread-badge');
            assert.equal(badge.textContent.trim(), label);
            assert.equal(badge.type, 'button');
        });
    }

    it('the button that appears with the first live reply opens the thread', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1)]);
        chat.event('chat:thread-reply', { channelId: 7, rootMessageId: 1, message: message(30, 30, { replyTo: 1 }) });
        const badge = chat.bubble(1).querySelector('.chat-thread-badge');
        assert.equal(badge.textContent.trim(), '1 відповідь');
        chat.event('chat:thread-reply', { channelId: 7, rootMessageId: 1, message: message(31, 31, { replyTo: 1 }) });
        assert.equal(badge.textContent.trim(), '2 відповіді');
        chat.route('GET', /\/messages\/1\/thread$/, () => [200, [message(30, 30), message(31, 31)]]);
        badge.click();
        await chat.flush();
        assert.equal(chat.$('#chatThreadPanel').style.display, 'flex');
        assert.equal(chat.doc.querySelectorAll('#chatThreadMessages .chat-thread-msg').length, 2);
    });

    it('the menu item starts a thread, or opens the one that exists', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1), message(2, 2, { threadReplyCount: 3 })]);
        const item = chat.$('#chatContextMenu [data-action="thread"]');
        const openMenu = (id) => chat.bubble(id).querySelector('[data-action="more"]').click();
        openMenu(1);
        assert.match(item.textContent, /Почати тред/);
        openMenu(2);
        assert.match(item.textContent, /Відкрити тред/);
    });

    it('«Назад до чату» closes the thread and returns focus to its message, keeping the draft', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [withReplies(2), message(2, 2)]);
        chat.route('GET', /\/messages\/1\/thread$/, () => [200, []]);
        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        const input = chat.$('#chatThreadInput');
        input.value = 'Недописане';
        input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));

        const back = chat.$('#chatThreadBack');
        assert.ok(back, 'the panel has a labelled way back');
        assert.match(back.textContent, /Назад до чату/);
        back.click();
        await chat.flush();
        assert.equal(chat.$('#chatThreadPanel').style.display, 'none');
        assert.equal(chat.doc.activeElement.closest('.chat-message'), chat.bubble(1));
        assert.equal(chat.screen.scrolledTo, chat.bubble(1));

        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        assert.equal(input.value, 'Недописане');
    });

    it('a slow first thread does not overwrite the one opened after it', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [withReplies(1), message(2, 2, { threadReplyCount: 1 })]);
        let release;
        chat.route('GET', /\/messages\/1\/thread$/, () => new Promise((resolve) => { release = () => resolve([200, [message(40, 40)]]); }));
        chat.route('GET', /\/messages\/2\/thread$/, () => [200, [message(41, 41)]]);
        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        chat.bubble(2).querySelector('.chat-thread-badge').click();
        await chat.flush();
        release();
        await chat.flush();
        assert.match(chat.$('#chatThreadMessages').textContent, /Текст 41/);
        assert.doesNotMatch(chat.$('#chatThreadMessages').textContent, /Текст 40/);
    });

    it('an own reply that comes back over the socket is shown once', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [withReplies(1)]);
        chat.route('GET', /\/messages\/1\/thread$/, () => [200, [message(40, 40)]]);
        chat.route('POST', /\/messages\/1\/thread$/, () => [201, message(41, 41, { userId: ME })]);
        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        chat.$('#chatThreadInput').value = 'Моя відповідь';
        chat.$('#chatThreadSendBtn').click();
        await chat.flush();
        chat.event('chat:thread-reply', { channelId: 7, rootMessageId: 1, message: message(41, 41, { userId: ME }) });
        await chat.flush();
        assert.equal(chat.$('#chatThreadMessages').querySelectorAll('.chat-thread-msg').length, 2);
    });

    it('says so when the replies could not be loaded', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [withReplies(1)]);
        chat.route('GET', /\/messages\/1\/thread$/, () => [500, { error: 'down' }]);
        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        assert.match(chat.$('#chatThreadMessages').textContent, /Не вдалося завантажити/);
    });

    it('a deletion reaches the open thread: its root and its replies', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [withReplies(1)]);
        chat.route('GET', /\/messages\/1\/thread$/, () => [200, [message(40, 40)]]);
        chat.bubble(1).querySelector('.chat-thread-badge').click();
        await chat.flush();
        chat.event('chat:delete', { channelId: 7, messageId: 40, seq: 40, userId: OTHER, preview: {} });
        assert.doesNotMatch(chat.$('#chatThreadMessages').textContent, /Текст 40/);
        assert.match(chat.$('#chatThreadMessages').textContent, new RegExp(DELETED_TEXT));
        chat.event('chat:delete', { channelId: 7, messageId: 1, seq: 1, userId: OTHER, preview: {} });
        assert.match(chat.$('#chatThreadRoot').textContent, new RegExp(DELETED_TEXT));
    });
});

describe('the right-hand panels', () => {
    const people = (count) => Array.from({ length: count }, (_, i) => ({ id: 100 + i, username: 'member' + i, displayName: 'Учасник ' + i, role: 'user' }));
    const threadOpen = (chat) => chat.$('#chatThreadPanel').style.display === 'flex';
    const infoOpen = (chat) => chat.$('#chatInfoPanel').classList.contains('open');

    async function openWithMembers(extra = {}) {
        const chat = loadChat();
        const state = { members: people(3) };
        chat.route('GET', /\/channels\/7\/members$/, () => [200, state.members]);
        chat.route('GET', /\/messages\/1\/thread$/, () => [200, [message(30, 30, { replyTo: 1 })]]);
        await openChannel(chat, channel(7, extra), [message(1, 1, { threadReplyCount: 1 }), message(2, 2)]);
        return { chat, state };
    }
    const openThread = async (chat) => { chat.bubble(1).querySelector('.chat-thread-badge').click(); await chat.flush(); };

    it('opening the members closes the thread and keeps its unfinished reply', async () => {
        const { chat } = await openWithMembers();
        await openThread(chat);
        assert.equal(threadOpen(chat), true);
        const input = chat.$('#chatThreadInput');
        input.value = 'Недописане';
        input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
        chat.$('#chatInfoBtn').click();
        await chat.flush();
        assert.deepEqual([threadOpen(chat), infoOpen(chat)], [false, true]);
        await openThread(chat);
        assert.deepEqual([threadOpen(chat), infoOpen(chat)], [true, false]);
        assert.equal(input.value, 'Недописане');
    });

    it('a slow panel does not open over a thread opened after it', async () => {
        const { chat } = await openWithMembers();
        let release;
        chat.route('GET', /\/messages\/2\/readers$/, () => new Promise((resolve) => { release = () => resolve([200, { readBy: [], unreadBy: [] }]); }));
        chat.route('GET', /\/channels\/7\/messages$/, () => [200, [message(1, 1, { threadReplyCount: 1 }), message(2, 2, { userId: ME })]]);
        await chat.hooks.selectChannel(chat.hooks.channels()[0]);
        await chat.flush();
        chat.bubble(2).querySelector('.chat-read-check').click();
        await chat.flush();
        assert.ok(release, 'the readers were requested');
        await openThread(chat);
        release();
        await chat.flush();
        assert.deepEqual([threadOpen(chat), infoOpen(chat)], [true, false]);
    });

    it('removing a member updates the header at once and keeps the old list until the new one is ready', async () => {
        const { chat, state } = await openWithMembers({ canManage: true });
        chat.$('#chatInfoBtn').click();
        await chat.flush();
        assert.match(chat.$('.chat-header').textContent, /3 учасники/);
        chat.window.confirmModal = async () => true;
        chat.route('DELETE', /\/channels\/7\/members\/102$/, () => { state.members = people(2); return [200, {}]; });
        let release;
        chat.route('GET', /\/channels\/7\/members$/, () => new Promise((resolve) => { release = () => resolve([200, state.members]); }));
        chat.$('[data-remove-uid="102"]').click();
        await chat.flush();
        assert.ok(release, 'the list is requested again');
        assert.equal(chat.doc.querySelectorAll('#chatInfoPanelBody .chat-info-member').length, 3, 'an emptied panel would scroll to the top');
        release();
        await chat.flush();
        assert.equal(chat.doc.querySelectorAll('#chatInfoPanelBody .chat-info-member').length, 2);
        assert.match(chat.$('.chat-header').textContent, /2 учасники/);
    });

    it('pinned messages show the Kyiv date of the feed on a device in another time zone', async () => {
        const zone = process.env.TZ;
        process.env.TZ = 'America/New_York';
        try {
            const chat = loadChat();
            const late = message(1, 1, { createdAt: '2026-12-09T22:30:00.000Z', pinned: true });
            chat.route('GET', /\/pinned/, () => [200, [late]]);
            await openChannel(chat, channel(7), [late]);
            chat.$('#chatPinBtn').click();
            await chat.flush();
            assert.match(chat.$('#chatMessages .chat-date-divider').textContent, /10 грудня/);
            assert.match(chat.$('.chat-pinned-item').textContent, /10 груд/);
            assert.match(chat.bubble(1).textContent, /00:30/);
        } finally {
            if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
        }
    });
});

describe('message menu and reactions window', () => {
    it('a deleted message has neither buttons nor a menu', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1, { deletedAt: '2026-12-17T10:10:00Z' }), message(2, 2)]);
        const rightClick = (id) => chat.bubble(id).querySelector('.chat-bubble-content').dispatchEvent(new chat.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const menu = chat.$('#chatContextMenu');
        rightClick(2);
        assert.notEqual(menu.style.display, 'none');
        rightClick(1);
        assert.equal(menu.style.display, 'none');
        assert.equal(chat.bubble(1).querySelector('.chat-msg-actions'), null);
        chat.event('chat:delete', { channelId: 7, messageId: 2, seq: 2, userId: OTHER, preview: {} });
        assert.equal(chat.bubble(2).querySelector('.chat-msg-actions'), null, 'also right after a live deletion');
    });

    const menuOf = (chat, id) => {
        chat.bubble(id).querySelector('.chat-bubble-content').dispatchEvent(new chat.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        return [...chat.doc.querySelectorAll('#chatContextMenu [data-action]')].filter((item) => item.style.display !== 'none').map((item) => item.dataset.action);
    };
    const canUnpin = (chat) => [...chat.doc.querySelectorAll('.chat-pinned-item')].map((item) => [item.dataset.messageId, !!item.querySelector('[data-pinned-unpin]')]);

    for (const [name, extra, moderates, others] of [
        ['a channel: only the author', {}, false, false],
        ['a channel, moderator: any message', {}, true, true],
        ['a direct chat: both people', { isDm: true, type: 'direct' }, false, true]
    ]) {
        it('pinning and unpinning in ' + name, async () => {
            const chat = loadChat();
            chat.window.canAccess = (action) => moderates && action === 'chat.messages.moderate';
            const list = [message(1, 1), message(2, 2, { userId: ME })];
            chat.route('GET', /\/pinned/, () => [200, list]);
            await openChannel(chat, channel(7, extra), list);
            assert.equal(menuOf(chat, 1).includes('pin'), others);
            assert.equal(menuOf(chat, 2).includes('pin'), true);
            chat.$('#chatPinBtn').click();
            await chat.flush();
            assert.deepEqual(canUnpin(chat), [['1', others], ['2', true]]);
        });
    }

    it('a forwarded message cannot be edited, an ordinary own one can', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [
            message(1, 1, { userId: ME }),
            message(2, 2, { userId: ME, metadata: { forwarded: { fromChannelName: 'Канал', fromUsername: 'Colleague' } } })
        ]);
        assert.equal(menuOf(chat, 1).includes('edit'), true);
        assert.equal(menuOf(chat, 2).includes('edit'), false);
        assert.equal(menuOf(chat, 2).includes('delete'), true);
    });

    it('a person blocked in this chat cannot edit; a block elsewhere or of someone else does not count', async () => {
        const inAnHour = new Date(Date.now() + 3600000).toISOString();
        const editable = async (mutes) => {
            const chat = loadChat();
            chat.route('GET', /\/api\/guardian\/mutes\/active/, () => [200, mutes]);
            await openChannel(chat, channel(7), [message(1, 1, { userId: ME })]);
            const actions = menuOf(chat, 1);
            assert.ok(actions.includes('delete'));
            return actions.includes('edit');
        };
        assert.equal(await editable([{ userId: ME, channelId: 7, mutedUntil: inAnHour }]), false);
        assert.equal(await editable([{ userId: ME, channelId: 8, mutedUntil: inAnHour }, { userId: OTHER, channelId: 7, mutedUntil: inAnHour }]), true);
    });

    it('the reactions window starts no closing timer and closes on a click outside', async () => {
        const chat = loadChat();
        await openChannel(chat, channel(7), [message(1, 1)]);
        const delays = [];
        const timer = chat.window.setTimeout;
        chat.window.setTimeout = (fn, ms) => { delays.push(ms || 0); return timer(fn, ms); };
        const react = async () => { chat.bubble(1).querySelector('[data-action="react"]').click(); await chat.flush(); };
        await react();
        assert.ok(chat.$('.chat-emoji-picker'));
        assert.deepEqual(delays.filter((ms) => ms >= 1000), [], 'nothing will close it later');
        chat.$('#chatHeaderName').click();
        assert.equal(chat.$('.chat-emoji-picker'), null);
    });
});

describe('automatic messages of a shared chat are quiet', () => {
    const auto = (id, seq, extra = {}) => message(id, seq, { isBot: true, automatic: true, username: 'system', ...extra });

    it('no count, banner or sound; a person after them counts as always', async () => {
        const chat = loadChat();
        const told = [];
        chat.window.showNotification = (text) => told.push(text);
        chat.window.SoundEngine.incomingMessage = (event) => told.push('sound ' + event.id);
        const other = channel(8);
        const personal = channel(9, { isDm: true });
        chat.hooks.setChannels([channel(7), other, personal]);
        await openChannel(chat, chat.hooks.channels()[0], [message(1, 1)]);
        chat.event('chat:message', { message: auto(20, 4, { channelId: 8, content: 'Нове бронювання' }) });
        assert.deepEqual([other.unreadCount, other.lastMessageContent, told], [0, 'Нове бронювання', []]);
        chat.event('chat:message', { message: message(21, 5, { channelId: 8 }) });
        assert.equal(other.unreadCount, 1);
        assert.equal(told.length, 2, 'a sound and a banner');
        chat.event('chat:delete', { channelId: 8, messageId: 20, seq: 4, userId: OTHER, automatic: true, preview: {} });
        assert.equal(other.unreadCount, 1, 'it was never counted');
        chat.event('chat:message', { message: auto(22, 1, { channelId: 9 }) });
        assert.equal(personal.unreadCount, 1, 'a personal chat counts everything');
    });

    it('the open chat of a person who is away does not count them either', async () => {
        const chat = loadChat();
        const ch = channel(7);
        await openChannel(chat, ch, [message(1, 1)]);
        chat.screen.focused = false;
        chat.event('chat:message', { message: auto(2, 2) });
        assert.ok(chat.bubble(2));
        assert.equal(ch.unreadCount, 0);
    });

    it('opening leads to what a person wrote, also far above the automatic ones', async () => {
        const chat = loadChat();
        const recent = Array.from({ length: 50 }, (_, index) => auto(100 + index, 100 + index));
        chat.route('GET', /\/messages\?limit=100&before=100$/, () => [200, [message(48, 48), auto(49, 49), message(50, 50), auto(51, 51)]]);
        await chat.session(ME, null, { pilot: true, features: { offlineHistory: true, openAtFirstUnread: true } });
        chat.route('GET', /\/api\/chat\/channels\/7\/messages$/, () => [200, recent]);
        const ch = channel(7, { lastReadSeq: 48, unreadCount: 1 });
        chat.hooks.setChannels([ch]);
        await chat.hooks.selectChannel(ch);
        await chat.flush();
        const divider = chat.$('.chat-unread-divider');
        assert.equal(divider && divider.nextElementSibling.dataset.messageId, '50');
    });
});
