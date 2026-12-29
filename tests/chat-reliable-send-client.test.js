const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { parseMultipart } = require('./helpers/multipart-form');

const ROOT = path.join(__dirname, '..');
const uiSource = fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8');
const outboxSource = fs.readFileSync(path.join(ROOT, 'js/chat-outbox.js'), 'utf8');
const composerSource = fs.readFileSync(path.join(ROOT, 'js/chat-composer.js'), 'utf8');
const voiceSource = fs.readFileSync(path.join(ROOT, 'js/chat-voice-player.js'), 'utf8');
const chatSource = fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8');

const CHANNEL = { id: 7, name: 'Загальний', type: 'public' };
const { validateChatUploadFile } = require('../services/chatUploadStorage');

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
function loadChat(extraHtml = '', { templates = [] } = {}) {
    const dom = new JSDOM(
        '<!doctype html><html><body><div id="mainApp"></div>' +
            '<div id="chatMessages"></div><textarea id="chatInput"></textarea>' + extraHtml +
        '</body></html>',
        { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const { window } = dom;
    const requests = [];
    const responders = [];
    const timers = [];

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.TextEncoder = TextEncoder;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; } };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.fetch = async (url, opts) => {
        const request = { url, method: opts && opts.method, body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const responder = responders.shift();
        if (!responder) return jsonResponse(200, /\/templates$/.test(url) ? templates : {});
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
    vm.runInContext(composerSource, context, { filename: 'js/chat-composer.js' });
    vm.runInContext(voiceSource, context, { filename: 'js/chat-voice-player.js' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/chat-ui-helpers.js'), 'utf8'), context, { filename: 'js/chat-ui-helpers.js' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/chat-album.js'), 'utf8'), context, { filename: 'js/chat-album.js' });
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

    async function startEdit(chat) {
        await chat.hooks.setSession(5, CHANNEL);
        chat.hooks.appendMessage(serverMessage({ content: 'Було' }, 41));
        chat.input.value = 'Моя чернетка';
        chat.hooks.startEdit({ id: 41, el: chat.bubbles()[0], isOwn: true });
        assert.equal(chat.input.value, 'Було');
    }

    it('keeps edit mode after a failed edit, so the next try saves the edit and posts nothing new', async () => {
        const chat = loadChat('<div id="chatEditPreview"></div><div id="chatEditContent"></div>');
        await startEdit(chat);
        const before = chat.requests.length;
        chat.respond(() => jsonResponse(503, { error: 'Сервер недоступний' }));
        await type(chat, 'Стало');

        assert.equal(chat.input.value, 'Стало');
        assert.equal(chat.window.document.getElementById('chatEditPreview').style.display, 'flex');

        chat.respond((request) => jsonResponse(200, { ...serverMessage(request.body, 41) }));
        await chat.hooks.sendMessage();
        await flush(chat);

        const writes = chat.requests.slice(before).filter((request) => request.method !== 'GET');
        assert.deepEqual(writes.map((request) => [request.method, /\/messages\/41$/.test(request.url)]), [['PUT', true], ['PUT', true]]);
        assert.match(chat.bubbles()[0].textContent, /Стало/);
        assert.equal(chat.bubbles().length, 1);
        assert.equal(chat.input.value, 'Моя чернетка');
    });

    it('cancelling a failed edit gives the draft from before it back', async () => {
        const chat = loadChat();
        await startEdit(chat);
        chat.respond(() => jsonResponse(503, { error: 'Сервер недоступний' }));
        await type(chat, 'Стало');
        chat.hooks.cancelEdit();
        assert.equal(chat.input.value, 'Моя чернетка');
    });

    it('a failed edit waits in its own chat when another chat is open by then', async () => {
        const chat = loadChat('<div id="chatEditPreview"></div>');
        const other = { id: 8, name: 'Інший', type: 'public' };
        chat.window.__chatRenderSafetyHooks.receive.setChannels([CHANNEL, other]);
        await startEdit(chat);
        let fail;
        chat.respond(() => new Promise((resolve) => { fail = () => resolve(jsonResponse(503, { error: 'Сервер недоступний' })); }));
        chat.input.value = 'Стало';
        const saving = chat.hooks.sendMessage();
        await flush(chat);
        await chat.window.__chatRenderSafetyHooks.receive.selectChannel(other);
        await flush(chat);
        fail();
        await saving;
        assert.equal(chat.input.value, '', 'the open chat is not touched');

        await chat.window.__chatRenderSafetyHooks.receive.selectChannel(CHANNEL);
        await flush(chat);
        assert.equal(chat.input.value, 'Стало');
        assert.equal(chat.window.document.getElementById('chatEditPreview').style.display, 'flex');
        chat.hooks.cancelEdit();
        assert.equal(chat.input.value, 'Моя чернетка');
    });

    it('leaves edit mode when the message can no longer be edited, and keeps the text', async () => {
        const chat = loadChat('<div id="chatEditPreview"></div>');
        await startEdit(chat);
        chat.respond(() => jsonResponse(403, { error: 'Cannot edit this message' }));
        await type(chat, 'Стало');
        assert.match(chat.input.value, /Стало/);
        assert.match(chat.input.value, /Моя чернетка/);
        assert.equal(chat.window.document.getElementById('chatEditPreview').style.display, 'none');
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
        chat.window.XMLHttpRequest.prototype.send = function (body) {
            sent.push(parseMultipart(body, this.headers['Content-Type']));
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
        assert.notEqual(entry.file, file, 'the queue keeps its own copy of the bytes');
        assert.deepEqual([entry.file.name, entry.file.type, entry.file.size], ['voice-1.webm', 'audio/webm', 5]);
        assert.equal(sent[0].get('file').bytes.toString(), 'voice');
        assert.match(chat.bubbles()[0].textContent, /Не надіслано/);
    });
});

describe('chat sending without a connection', () => {
    const posts = (chat) => chat.requests.filter((request) => request.method === 'POST');
    const lost = () => { throw new TypeError('Failed to fetch'); };
    // Reads (the catch-up after a reconnect) get an empty list; the scripted answers are for writes.
    function loadChatAnsweringPosts(extraHtml) {
        const chat = loadChat(extraHtml);
        const scripted = chat.window.fetch;
        chat.window.fetch = (url, opts) => (opts && opts.method === 'POST' ? scripted(url, opts) : Promise.resolve(jsonResponse(200, [])));
        return chat;
    }
    function setOnline(chat, online) {
        Object.defineProperty(chat.window.navigator, 'onLine', { value: online, configurable: true });
        if (online) chat.window.dispatchEvent(new chat.window.Event('online'));
    }
    const accept = (id) => (request) => jsonResponse(201, serverMessage(request.body, id));

    it('sends two messages written offline by themselves, once each and in order', async () => {
        const chat = loadChatAnsweringPosts();
        await chat.hooks.setSession(5, CHANNEL, PILOT);
        setOnline(chat, false);
        await type(chat, 'Перше');
        await new Promise((resolve) => setTimeout(resolve, 5));
        await type(chat, 'Друге');
        assert.equal(posts(chat).length, 0);
        assert.deepEqual(Array.from(chat.hooks.entries(), (entry) => entry.state), ['queued', 'queued']);
        chat.bubbles().forEach((bubble) => assert.equal(bubble.querySelector('.chat-read-check').textContent, '🕓'));

        chat.respond(accept(501));
        chat.respond(accept(502));
        setOnline(chat, true);
        await flush(chat, 12);
        assert.deepEqual(posts(chat).map((request) => request.body.content), ['Перше', 'Друге']);
        assert.equal(chat.hooks.entries().length, 0);
        chat.hooks.drain();
        await flush(chat, 12);
        assert.equal(posts(chat).length, 2);
    });

    it('keeps the clock when the connection drops during a send, and sends it after the reconnect', async () => {
        const chat = loadChatAnsweringPosts();
        await chat.hooks.setSession(5, CHANNEL, PILOT);
        chat.respond(() => { setOnline(chat, false); return lost(); });
        await type(chat, 'У ліфті');

        assert.equal(chat.hooks.entries()[0].state, 'queued');
        assert.match(chat.bubbles()[0].textContent, /Очікує/);
        assert.doesNotMatch(chat.bubbles()[0].textContent, /Не надіслано/);

        chat.respond(accept(503));
        setOnline(chat, true);
        await flush(chat, 12);
        assert.equal(posts(chat).length, 2);
        assert.equal(posts(chat)[1].body.clientMessageId, posts(chat)[0].body.clientMessageId);
        assert.equal(chat.bubbles()[0].dataset.messageId, '503');
    });

    it('sends a message the server failed to answer by itself later, also after a restart', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(502, { error: 'Bad gateway' }));
        await type(chat, 'Сам піде');
        assert.equal(chat.hooks.entries()[0].state, 'failed');
        assert.match(chat.bubbles()[0].textContent, /Повторити/);
        assert.ok(chat.timers.some((timer) => timer.ms === 60000), 'a later try is planned');

        chat.respond(accept(504));
        await chat.hooks.drain();
        await flush(chat);
        assert.equal(posts(chat)[1].body.clientMessageId, posts(chat)[0].body.clientMessageId);
        assert.equal(chat.hooks.entries().length, 0);
    });

    it('never repeats by itself what the server refused', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL);
        chat.respond(() => jsonResponse(409, { error: 'Цитату видалено', code: 'reply_unavailable' }));
        await type(chat, 'З цитатою');
        chat.respond(() => jsonResponse(403, { error: 'Вас тимчасово заблоковано', code: 'chat_muted' }));
        await type(chat, 'Під блоком');
        await chat.hooks.drain();
        await flush(chat);
        assert.equal(posts(chat).length, 2);
        assert.equal(chat.hooks.entries().length, 2);
    });

    it('a request that never answers ends as a lost connection instead of a clock forever', async () => {
        const chat = loadChat();
        await chat.hooks.setSession(5, CHANNEL, PILOT);
        chat.respond(() => new Promise(() => {}));
        await type(chat, 'Зависло');
        assert.equal(chat.hooks.entries()[0].state, 'sending');
        const timeout = chat.timers.find((timer) => timer.ms === 30000);
        assert.ok(timeout, 'the send has a time limit');
        timeout.fn();
        await flush(chat);
        assert.equal(chat.hooks.entries()[0].state, 'checking');
    });

    it('an upload that stops moving is ended and stays in the queue', async () => {
        const chat = loadChat();
        let aborted = 0;
        chat.window.XMLHttpRequest = class {
            constructor() { this.upload = {}; }
            open() {}
            setRequestHeader() {}
            send() {}
            abort() { aborted += 1; }
        };
        await chat.hooks.setSession(5, CHANNEL);
        const file = new chat.window.File(['photo'], 'a.png', { type: 'image/png' });
        const sending = chat.hooks.uploadFile({ file, caption: '' });
        await flush(chat);
        const stall = chat.timers.find((timer) => timer.ms === 90000);
        assert.ok(stall, 'the upload is watched for silence');
        stall.fn();
        await sending;
        await flush(chat);
        assert.equal(aborted, 1);
        assert.equal(chat.hooks.entries()[0].state, 'failed');
        assert.equal(chat.hooks.entries()[0].resend, true);
    });

    it('a forward repeated after a lost answer carries the same key', async () => {
        const chat = loadChat('<div id="chatForwardOverlay"><div id="chatForwardPreview"></div><div id="chatForwardChannelList"></div><input id="chatForwardSearch"><button id="chatForwardCancel"></button><button id="chatForwardSend"></button></div>');
        await chat.hooks.setSession(5, CHANNEL);
        chat.hooks.appendMessage(serverMessage({ content: 'Перешли мене' }, 61));
        const forwarded = () => jsonResponse(201, { sent: [{ messageId: 61, message: {} }], failed: [] });
        const forward = async (answer) => {
            chat.respond(() => jsonResponse(200, [CHANNEL, { id: 8, name: 'Інший', type: 'public' }]));
            await chat.hooks.forward({ id: 61, el: chat.bubbles()[0], isOwn: true });
            chat.respond(answer);
            chat.window.document.querySelector('.chat-forward-item').click();
            chat.window.document.getElementById('chatForwardSend').click();
            await flush(chat);
        };
        await forward(lost);
        await forward(forwarded);
        await forward(forwarded);
        const keys = posts(chat).map((request) => request.body.clientMessageId);
        assert.match(keys[0], /^fwd-/);
        assert.equal(keys[1], keys[0]);
        assert.notEqual(keys[2], keys[1], 'forwarding again on purpose is a new message');
    });

    it('a chat opened without a connection opens by itself once the session answers', async () => {
        const chat = loadChat();
        let verified = null;
        let reopened = 0;
        chat.window.apiVerifyToken = async () => verified;
        setOnline(chat, false);
        chat.hooks.reopenWhenSessionAnswers(() => { reopened += 1; });
        setOnline(chat, true);
        await flush(chat);
        assert.equal(reopened, 0);
        verified = { id: 5 };
        chat.timers.at(-1).fn();
        await flush(chat);
        assert.equal(reopened, 1);
    });
});

const VOICE_HTML = '<button id="chatVoiceBtn"></button><div id="chatVoiceRecording" style="display:none">' +
    '<button id="chatVoiceCancel"></button><button id="chatVoiceSend"></button></div>' +
    '<div class="chat-voice-player" id="player" data-voice-url="https://event-genix.test/a.webm" data-voice-id="9" data-voice-duration="7">' +
    '<button class="chat-voice-play-btn"></button><span class="chat-voice-duration">0:07</span></div>';

// `supported` lists the types the phone can record; `actual` is what the recorder reports.
async function loadVoiceChat({ supported = [], actual, failConstructor = false, failStart = false, micError = null } = {}) {
    const chat = loadChat(VOICE_HTML);
    const { window } = chat;
    const state = { stopped: 0, notices: [], uploads: [], recorder: null, recorderOptions: null };
    const stream = { getTracks: () => [{ stop() { state.stopped += 1; } }] };
    window.console.error = () => {};
    window.console.warn = () => {};
    window.navigator.mediaDevices.getUserMedia = async () => { if (micError) throw micError; return stream; };
    window.MediaRecorder = class {
        static isTypeSupported(type) { return supported.includes(type); }
        constructor(source, options) {
            const wanted = options && options.mimeType;
            if (failConstructor || (wanted && !supported.includes(wanted))) {
                throw new window.DOMException('mimeType is not supported', 'NotSupportedError');
            }
            Object.assign(this, { stream: source, mimeType: actual === undefined ? (wanted || '') : actual, state: 'inactive' });
            state.recorder = this;
            state.recorderOptions = options;
        }
        start() {
            if (failStart) throw new window.DOMException('busy', 'InvalidStateError');
            this.state = 'recording';
        }
        stop() {
            this.state = 'inactive';
            this.ondataavailable({ data: new window.Blob(['sound'], { type: this.mimeType }) });
            if (this.onstop) this.onstop();
        }
    };
    window.XMLHttpRequest = class {
        constructor() { this.upload = {}; this.headers = {}; }
        open() {}
        setRequestHeader(name, value) { this.headers[name] = value; }
        send(body) {
            state.uploads.push(parseMultipart(body, this.headers['Content-Type']));
            this.status = 503;
            this.responseText = '{}';
            Promise.resolve().then(() => this.onload());
        }
    };
    window.showNotification = (message) => state.notices.push(message);
    await chat.hooks.setSession(5, CHANNEL);
    const click = async (id) => { window.document.getElementById(id).click(); await flush(chat); };
    const recordingShown = () => window.document.getElementById('chatVoiceRecording').style.display !== 'none';
    return { chat, window, state, click, recordingShown };
}

describe('chat voice recording format', () => {
    const cases = [
        ['webm with opus, as before', { supported: ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'] }, 'audio/webm;codecs=opus', 'webm', 'audio/webm'],
        ['plain webm', { supported: ['audio/webm', 'audio/mp4'] }, 'audio/webm', 'webm', 'audio/webm'],
        ['an iPhone without webm', { supported: ['audio/mp4'], actual: 'audio/mp4; codecs=mp4a.40.2' }, 'audio/mp4', 'm4a', 'audio/mp4'],
        ['the format the browser chose itself', { supported: [], actual: 'audio/ogg; codecs=opus' }, undefined, 'ogg', 'audio/ogg']
    ];
    for (const [name, setup, asked, ext, type] of cases) {
        it(`names and types the file by what was recorded: ${name}`, async () => {
            const voice = await loadVoiceChat(setup);
            await voice.click('chatVoiceBtn');
            assert.ok(voice.recordingShown());
            assert.equal(voice.state.recorderOptions?.mimeType, asked);
            await voice.click('chatVoiceSend');

            const file = voice.state.uploads[0].get('file');
            assert.match(file.name, new RegExp(`^voice-\\d+\\.${ext}$`));
            assert.equal(file.type, type);
            assert.match(voice.state.uploads[0].get('caption'), /^Голосове повідомлення \(\d+ с\)$/);
            assert.equal(voice.state.stopped, 1, 'the microphone is released');
            assert.deepEqual(validateChatUploadFile({ originalname: file.name, mimetype: file.type }), { ext, kind: 'voice', contentType: type });

            // The retry sends the same file again.
            const [entry] = voice.chat.hooks.entries();
            assert.equal(entry.state, 'failed');
            assert.equal(entry.fileName, file.name);
            assert.equal(entry.fileType, type);
        });
    }

    for (const failure of ['failConstructor', 'failStart']) {
        it(`releases the microphone when the recorder does not work: ${failure}`, async () => {
            const voice = await loadVoiceChat({ supported: ['audio/webm'], [failure]: true });
            await voice.click('chatVoiceBtn');
            assert.equal(voice.state.stopped, 1);
            assert.ok(!voice.recordingShown());
            assert.deepEqual(voice.state.notices, ['Не вдалося записати голос на цьому пристрої.']);
            await voice.click('chatVoiceSend');
            assert.equal(voice.state.uploads.length, 0);
        });
    }

    it('releases the microphone when the recorder breaks during recording', async () => {
        const voice = await loadVoiceChat({ supported: ['audio/webm'] });
        await voice.click('chatVoiceBtn');
        voice.state.recorder.state = 'inactive';
        voice.state.recorder.onerror({ error: new voice.window.DOMException('lost', 'UnknownError') });
        assert.equal(voice.state.stopped, 1);
        assert.ok(!voice.recordingShown());
        assert.deepEqual(voice.state.notices, ['Не вдалося записати голос на цьому пристрої.']);
    });

    it('says separately that the microphone is not allowed', async () => {
        const voice = await loadVoiceChat({ micError: Object.assign(new Error('denied'), { name: 'NotAllowedError' }) });
        await voice.click('chatVoiceBtn');
        assert.deepEqual(voice.state.notices, ['Немає доступу до мікрофону. Дозвольте його в налаштуваннях браузера.']);
    });
});

describe('chat voice player', () => {
    async function play(error) {
        const voice = await loadVoiceChat();
        let tick = null;
        voice.window.setInterval = (fn) => { tick = fn; return 1; };
        voice.window.Audio = function () {
            return { src: 'https://event-genix.test/a.webm', currentTime: 2, duration: Infinity, addEventListener() {}, pause() {},
                play: () => error ? Promise.reject(Object.assign(new Error('x'), { name: error })) : Promise.resolve() };
        };
        const player = voice.window.document.getElementById('player');
        await voice.window._handleVoiceClick(player);
        tick();
        const label = player.querySelector('.chat-voice-duration').textContent;
        await flush(voice.chat);
        return { label, notices: voice.state.notices, playing: player.querySelector('button').classList.contains('playing') };
    }

    it('shows the second and the stored duration when the file has no length', async () => {
        assert.deepEqual(await play(null), { label: '0:02 з 0:07', notices: [], playing: true });
    });

    it('says that the device cannot play the recording instead of staying silent', async () => {
        const result = await play('NotSupportedError');
        assert.deepEqual(result.notices, ['Цей пристрій не може відтворити запис. Прослухайте його на іншому.']);
        assert.equal(result.playing, false);
    });

    it('asks for one more tap when the browser blocks playback, and is quiet about a pause', async () => {
        const blocked = await play('NotAllowedError');
        assert.deepEqual(blocked.notices, ['Торкніться ще раз, щоб прослухати.']);
        assert.equal(blocked.playing, false);
        assert.deepEqual((await play('AbortError')).notices, []);
    });
});

describe('chat slash templates', () => {
    const TEMPLATES = [{ id: 1, shortcut: 'броня', content: 'Ваше бронювання підтверджено' }];

    for (const command of ['/вільно', '/броні сьогодні', '/задачі', '/склад кулі']) {
        it(`does not run the removed CRM command ${command}`, async () => {
            const chat = loadChat();
            await chat.hooks.setSession(5, CHANNEL);
            chat.respond((request) => jsonResponse(201, serverMessage(request.body, 101)));

            await type(chat, command);

            assert.equal(chat.requests.filter((request) => /\/slash$/.test(request.url)).length, 0);
            const posts = chat.requests.filter((request) => request.method === 'POST');
            assert.deepEqual(posts.map((request) => request.body.content), [command]);
        });
    }

    it('offers only saved templates and the template creator after "/"', async () => {
        const chat = loadChat('<div class="chat-input-area"></div>', { templates: TEMPLATES });
        await flush(chat);
        chat.input.value = '/';
        chat.input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
        const commands = Array.from(chat.window.document.querySelectorAll('.chat-slash-cmd'), (node) => node.textContent);
        assert.deepEqual(commands, ['/броня', '/шаблон']);
    });

    it('has no CRM command route on the server', () => {
        const routes = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');
        assert.doesNotMatch(routes, /router\.post\('\/slash'/);
    });
});

describe('long chat messages', () => {
    const LIMIT_ERROR = 'Повідомлення задовге: не більше 4000 символів';
    const COMPOSER = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8').match(/<div class="chat-long-row"[\s\S]*?<\/div>/)?.[0] || '';
    const LONG = 'слово '.repeat(400).trim();
    const typeOnly = (chat, text) => {
        chat.input.value = text;
        chat.input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
    };
    const byId = (chat, id) => chat.window.document.getElementById(id);

    it('counts the characters of a long text and marks one over the limit', () => {
        const chat = loadChat(COMPOSER);
        typeOnly(chat, 'Привіт');
        assert.equal(byId(chat, 'chatLongRow').hidden, true);
        typeOnly(chat, 'а'.repeat(4000));
        assert.equal(byId(chat, 'chatLongRow').hidden, false);
        assert.equal(byId(chat, 'chatLongCounter').textContent, '4000 / 4000');
        assert.equal(byId(chat, 'chatLongError').textContent, '');
        typeOnly(chat, 'а'.repeat(4100));
        assert.equal(byId(chat, 'chatLongCounter').textContent, '4100 / 4000');
        assert.equal(byId(chat, 'chatLongError').textContent, LIMIT_ERROR);
        assert.ok(byId(chat, 'chatLongRow').classList.contains('is-over'));
        assert.equal(chat.input.getAttribute('aria-invalid'), 'true');
    });

    it('does not send 4100 characters and keeps the text in the field', async () => {
        const chat = loadChat(COMPOSER);
        await chat.hooks.setSession(5, CHANNEL);
        const errors = [];
        chat.window.showNotification = (text) => errors.push(text);
        await type(chat, 'а'.repeat(4100));
        assert.equal(chat.requests.filter((request) => request.method === 'POST').length, 0);
        assert.equal(chat.input.value.length, 4100);
        assert.deepEqual(errors, [LIMIT_ERROR]);
    });

    it('collapses a long message and opens it with a button', async () => {
        const chat = loadChat(COMPOSER);
        await chat.hooks.setSession(5, CHANNEL);
        chat.hooks.appendMessage(serverMessage({ content: LONG }, 301));
        chat.hooks.appendMessage(serverMessage({ content: 'Коротке' }, 302));
        const [long, short] = chat.bubbles();
        const toggle = long.querySelector('.chat-long-toggle');
        const content = long.querySelector('.chat-bubble-content');
        assert.ok(toggle, 'a long message has the button');
        assert.ok(content.classList.contains('chat-long-collapsed'));
        assert.equal(toggle.textContent, 'Показати повністю');
        toggle.click();
        assert.equal(content.classList.contains('chat-long-collapsed'), false);
        assert.equal(toggle.textContent, 'Згорнути');
        assert.equal(toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(short.querySelector('.chat-long-toggle'), null);
    });

    it('sends the choice «Не згортати» and shows such a message in full', async () => {
        const chat = loadChat(COMPOSER);
        await chat.hooks.setSession(5, CHANNEL);
        typeOnly(chat, LONG);
        assert.equal(byId(chat, 'chatKeepExpandedLabel').hidden, false);
        byId(chat, 'chatKeepExpanded').checked = true;
        chat.respond((request) => jsonResponse(201, Object.assign(serverMessage(request.body, 303), { metadata: request.body.metadata })));
        await type(chat, LONG);
        const post = chat.requests.find((request) => request.method === 'POST');
        assert.deepEqual(post.body.metadata, { keepExpanded: true });
        assert.equal(chat.bubbles()[0].querySelector('.chat-long-toggle'), null);
        assert.equal(byId(chat, 'chatKeepExpanded').checked, false, 'the next message starts without it');
        chat.hooks.appendMessage(Object.assign(serverMessage({ content: LONG }, 304), { metadata: { keepExpanded: true } }));
        assert.equal(chat.bubbles()[1].querySelector('.chat-long-toggle'), null);
    });

    it('offers «Терміново» only to those who may use it, for a mention of a colleague, once per message', async () => {
        const row = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8').match(/<div class="chat-long-row" id="chatUrgentRow"[\s\S]*?<\/div>/)[0];
        const chat = loadChat(COMPOSER + row);
        await chat.hooks.setSession(5, CHANNEL);
        let allowed = false;
        chat.window.ChatUiHelpers = require('../js/chat-ui-helpers');
        chat.window.canAccess = (key) => key === 'chat.mentions.urgent' && allowed;
        chat.window.__chatRenderSafetyHooks.receive.setUsers([{ id: 8, username: 'olena.k' }]);
        const shown = (text) => { typeOnly(chat, text); return !byId(chat, 'chatUrgentRow').hidden; };
        assert.equal(shown('@olena.k глянь'), false, 'no right, no choice');
        allowed = true;
        assert.equal(shown('Привіт'), false);
        assert.equal(shown('@nobody глянь'), false);
        assert.equal(shown('@olena.k глянь'), true);
        byId(chat, 'chatUrgentMention').checked = true;
        chat.respond((request) => jsonResponse(201, Object.assign(serverMessage(request.body, 305), { metadata: request.body.metadata })));
        await type(chat, '@olena.k глянь');
        assert.deepEqual(chat.requests.find((request) => request.method === 'POST').body.metadata, { urgentMention: true });
        assert.match(chat.bubbles()[0].textContent, /Терміново/);
        assert.equal(byId(chat, 'chatUrgentMention').checked, false, 'the next message starts without it');
    });

    it('lets the choice through on the server and answers in Ukrainian', () => {
        const { pickClientMetadata } = require('../services/chatMessageMetadata');
        assert.deepEqual(pickClientMetadata({ keepExpanded: true }), { keepExpanded: true });
        assert.equal(pickClientMetadata({ keepExpanded: 'yes' }), null);
        const routes = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');
        assert.doesNotMatch(routes, /Message too long/);
        assert.equal(routes.match(/error: MESSAGE_TOO_LONG/g).length, 4);
    });
});
