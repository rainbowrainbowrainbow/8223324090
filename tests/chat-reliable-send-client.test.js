const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const uiSource = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
const outboxSource = fs.readFileSync(path.join(ROOT, 'js/chat-outbox.js'), 'utf8');
const chatSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');

const CHANNEL = { id: 7, name: 'Загальний', type: 'public' };
const PILOT = { pilot: true, features: { reliableSendUi: true } };

function jsonResponse(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function serverMessage(body, id) {
    return {
        id,
        channelId: CHANNEL.id,
        userId: 5,
        username: 'tester',
        displayName: 'Tester',
        content: body.content,
        contentType: body.contentType || 'text',
        clientMessageId: body.clientMessageId,
        createdAt: new Date().toISOString()
    };
}

// Loads the chat page in test mode with a scripted fetch and manual long timers.
function loadChat() {
    const dom = new JSDOM(
        '<!doctype html><html><body><div id="mainApp"></div>' +
            '<div id="chatMessages"></div><textarea id="chatInput"></textarea>' +
        '</body></html>',
        { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const { window } = dom;
    const requests = [];
    const responders = [];
    const timers = [];

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; } };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.fetch = async (url, opts) => {
        const request = { url, method: opts && opts.method, body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const responder = responders.shift();
        if (!responder) return jsonResponse(200, {});
        return responder(request);
    };
    // Short delays run at once; long ones (auto retry, rate-limit pause) wait for the test.
    window.setTimeout = (fn, ms) => {
        if (ms >= 1000) { timers.push({ fn, ms }); return timers.length; }
        Promise.resolve().then(fn);
        return 0;
    };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };
    window.showNotification = () => {};

    const context = dom.getInternalVMContext();
    vm.runInContext(uiSource, context, { filename: 'js/ui.js' });
    vm.runInContext(outboxSource, context, { filename: 'js/chat-outbox.js' });
    vm.runInContext(chatSource, context, { filename: 'js/chat-page.js' });
    window.showNotification = () => {};

    const hooks = window.__chatRenderSafetyHooks.reliableSend;
    assert.ok(hooks, 'reliable send hooks should be exposed in test mode');
    const doc = window.document;
    return {
        window,
        hooks,
        requests,
        timers,
        respond(fn) { responders.push(fn); },
        input: doc.getElementById('chatInput'),
        bubbles: () => Array.from(doc.querySelectorAll('#chatMessages .chat-message')),
        settle: () => new Promise((resolve) => setImmediate(resolve))
    };
}

async function flush(chat, rounds = 6) {
    for (let i = 0; i < rounds; i++) await chat.settle();
}

async function type(chat, text) {
    chat.input.value = text;
    await chat.hooks.sendMessage();
    await flush(chat);
}

describe('chat reliable send (client)', () => {
    it('saves the text in the outbox before the composer is cleared and sends one key', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        let seenInOutbox = null;
        chat.respond((request) => {
            seenInOutbox = Array.from(chat.hooks.entries(), (entry) => entry.clientMessageId);
            return jsonResponse(201, serverMessage(request.body, 101));
        });

        await type(chat, 'Привіт');

        const post = chat.requests.find((request) => request.method === 'POST');
        assert.ok(post.body.clientMessageId, 'the send carries a clientMessageId');
        assert.deepEqual(seenInOutbox, [post.body.clientMessageId]);
        assert.equal(chat.input.value, '');
        assert.equal(chat.hooks.entries().length, 0);
        const bubbles = chat.bubbles();
        assert.equal(bubbles.length, 1);
        assert.equal(bubbles[0].dataset.messageId, '101');
    });

    it('keeps a failed send with a retry that reuses the same key', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(502, { error: 'Bad gateway' }));

        await type(chat, 'Важливий текст');

        const [entry] = chat.hooks.entries();
        assert.equal(entry.state, 'failed');
        assert.equal(entry.body.content, 'Важливий текст');
        const bubble = chat.bubbles()[0];
        assert.match(bubble.textContent, /Не надіслано/);
        assert.match(bubble.textContent, /Важливий текст/);

        chat.respond((request) => jsonResponse(201, serverMessage(request.body, 202)));
        chat.hooks.retry(entry.clientMessageId);
        await flush(chat);

        const posts = chat.requests.filter((request) => request.method === 'POST');
        assert.equal(posts.length, 2);
        assert.equal(posts[1].body.clientMessageId, posts[0].body.clientMessageId);
        assert.equal(chat.hooks.entries().length, 0);
        assert.equal(chat.bubbles().length, 1);
        assert.equal(chat.bubbles()[0].dataset.messageId, '202');
    });

    it('retries once by itself after a network failure for pilot users', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL, PILOT);
        chat.respond(() => { throw new TypeError('Failed to fetch'); });

        await type(chat, 'Через 15 секунд');

        assert.equal(chat.hooks.entries()[0].state, 'checking');
        assert.match(chat.bubbles()[0].textContent, /Перевіряємо доставку/);
        const retryTimer = chat.timers.find((timer) => timer.ms === 15000);
        assert.ok(retryTimer, 'an automatic retry is scheduled in about 15 s');

        chat.respond(() => { throw new TypeError('Failed to fetch'); });
        retryTimer.fn();
        await flush(chat);

        const posts = chat.requests.filter((request) => request.method === 'POST');
        assert.equal(posts.length, 2);
        assert.equal(posts[1].body.clientMessageId, posts[0].body.clientMessageId);
        assert.equal(chat.hooks.entries()[0].state, 'failed');
        assert.match(chat.bubbles()[0].textContent, /Повторити/);
        assert.match(chat.bubbles()[0].textContent, /Скопіювати/);
    });

    it('gives a rejected message back to the composer instead of dropping it', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(400, { error: 'Повідомлення задовге' }));

        await type(chat, 'Задовгий текст');

        assert.equal(chat.input.value, 'Задовгий текст');
        assert.equal(chat.hooks.entries().length, 0);
        assert.equal(chat.bubbles().length, 0);
    });

    it('keeps the message when the sender is blocked', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(403, { error: 'Вас тимчасово заблоковано', code: 'chat_muted' }));

        await type(chat, 'Текст під блоком');

        const [entry] = chat.hooks.entries();
        assert.equal(entry.state, 'blocked');
        assert.match(chat.bubbles()[0].textContent, /Не надіслано/);
    });

    it('replaces the outbox bubble with the socket echo of the same key', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(502, { error: 'Bad gateway' }));
        await type(chat, 'Луна');
        const [entry] = chat.hooks.entries();

        chat.hooks.appendMessage(serverMessage(entry.body, 303));
        await flush(chat);

        assert.equal(chat.hooks.entries().length, 0);
        assert.equal(chat.bubbles().length, 1);
        assert.equal(chat.bubbles()[0].dataset.messageId, '303');
    });

    it('drops the legacy queue and forgets unsent messages on sign-out', async () => {
        const chat = loadChat();
        chat.window.localStorage.setItem('pzp_chat_queue', JSON.stringify([{ channelId: 7, data: { content: 'чужий' } }]));
        await chat.hooks.setSession(5, CHANNEL);
        assert.equal(chat.window.localStorage.getItem('pzp_chat_queue'), null);

        chat.respond(() => jsonResponse(502, { error: 'Bad gateway' }));
        await type(chat, 'Ненадіслане');
        assert.equal(chat.hooks.entries().length, 1);
        assert.equal(JSON.parse(chat.window.localStorage.getItem('eg_chat_outbox_pending')).count, 1);

        chat.hooks.forgetUser();
        await flush(chat);
        await chat.hooks.setSession(6, CHANNEL);
        assert.equal(chat.hooks.entries().length, 0);
        chat.hooks.drain();
        await flush(chat);
        assert.equal(chat.requests.filter((request) => request.method === 'POST').length, 1);
    });

    it('keeps a voice or file upload in the outbox when the upload fails', async () => {
        const chat = loadChat();
        const sent = [];
        chat.window.XMLHttpRequest = function FakeXhr() {
            this.upload = {};
            this.headers = {};
        };
        chat.window.XMLHttpRequest.prototype.open = function (method, url) { this.url = url; };
        chat.window.XMLHttpRequest.prototype.setRequestHeader = function (name, value) { this.headers[name] = value; };
        chat.window.XMLHttpRequest.prototype.send = function (form) {
            sent.push(form);
            this.status = 503;
            this.responseText = JSON.stringify({ error: 'Service unavailable' });
            Promise.resolve().then(() => this.onload());
        };
        await chat.hooks.setSession(5, CHANNEL);
        const file = new chat.window.File(['voice'], 'voice-1.webm', { type: 'audio/webm' });

        await chat.hooks.uploadFile({ file, caption: 'Голосове повідомлення (3 с)', duration: 3, prefix: 'voice', previewText: '🎤 3 с' });
        await flush(chat);

        assert.equal(sent.length, 1);
        assert.match(sent[0].get('clientMessageId'), /^voice-/);
        const [entry] = chat.hooks.entries();
        assert.equal(entry.state, 'failed');
        assert.equal(entry.kind, 'upload');
        assert.equal(entry.file, file);
        assert.match(chat.bubbles()[0].textContent, /Не надіслано/);
    });
});
