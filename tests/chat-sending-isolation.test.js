// What the composer sends must stay with the chat, the file and the quote it was started with,
// whatever the person does while the microphone, the file reader or the queue is still working.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { parseMultipart } = require('./helpers/multipart-form');

const ROOT = path.join(__dirname, '..');
const SOURCES = ['js/ui.js', 'js/chat-outbox.js', 'js/chat-composer.js', 'js/chat-ui-helpers.js', 'js/chat-album.js', 'js/chat-page.js']
    .map((file) => ({ file, code: fs.readFileSync(path.join(ROOT, file), 'utf8') }));
const chatHtml = fs.readFileSync(path.join(ROOT, 'chat.html'), 'utf8');

const A = { id: 7, name: 'Аніматори', type: 'public' };
const B = { id: 8, name: 'Бухгалтерія', type: 'public' };

// The real composer markup, so a test also fails when chat.html loses an element.
const composerHtml = new JSDOM(chatHtml).window.document.querySelector('.chat-input-area').outerHTML;

function loadChat({ storage = {}, deferUploads = false } = {}) {
    const dom = new JSDOM(
        '<!doctype html><html><body><div id="mainApp"></div><div id="chatChannelsList"></div><div id="chatMessages"></div>' + composerHtml + '</body></html>',
        { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true }
    );
    const { window } = dom;
    Object.entries(storage).forEach(([key, value]) => window.localStorage.setItem(key, value));
    const state = { uploads: [], posts: [], notices: [], readers: [], intervals: [], timerErrors: [], tracksStopped: 0, recorders: [], micGrant: null, storageGate: null };
    const uploadReplies = [];
    const postReplies = [];

    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.console.error = () => {};
    window.console.warn = () => {};
    window.TextEncoder = TextEncoder;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; } };
    window.Audio = function AudioStub() {
        return { volume: 0, load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} };
    };
    window.Element.prototype.scrollIntoView = () => {};
    window.fetch = async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        const isSend = opts && opts.method === 'POST' && /\/messages$/.test(url);
        if (isSend) state.posts.push({ url, body });
        const reply = isSend && postReplies.shift();
        if (!isSend && state.history && /\/channels\/7\/messages$/.test(url)) {
            return new Response(JSON.stringify(state.history), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        const [status, payload] = reply ? reply(body) : [200, /\/(messages|pins|pinned|reads?|receipts)(\?|$)/.test(url) ? [] : {}];
        return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    };
    window.setTimeout = (fn, ms) => {
        if (ms >= 1000) return 1;
        // A macrotask, so a page timer that re-arms itself cannot starve the test.
        setImmediate(() => { try { fn(); } catch (err) { state.timerErrors.push(err); } });
        return 0;
    };
    window.clearTimeout = () => {};
    window.setInterval = (fn) => { state.intervals.push(fn); return state.intervals.length; };
    window.clearInterval = (id) => { if (id) state.intervals[id - 1] = null; };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    const stream = { getTracks: () => [{ stop() { state.tracksStopped += 1; } }] };
    window.navigator.mediaDevices = {
        getUserMedia: () => (state.micGrant ? state.micGrant.then(() => stream) : Promise.resolve(stream))
    };
    window.MediaRecorder = class {
        static isTypeSupported() { return true; }
        constructor(source, options) { Object.assign(this, { stream: source, mimeType: options.mimeType, state: 'inactive' }); state.recorders.push(this); }
        start() { this.state = 'recording'; }
        // The browser delivers the sound and the stop event later, not inside stop().
        stop() {
            this.state = 'inactive';
            this.finish = () => {
                this.ondataavailable({ data: new window.Blob(['sound'], { type: this.mimeType }) });
                if (this.onstop) return this.onstop();
                return undefined;
            };
            if (!state.holdStop) setImmediate(this.finish);
        }
    };
    // Reading finishes when the test says so: a slow photo is the whole point.
    window.FileReader = class {
        readAsDataURL(file) { this.file = file; state.readers.push(this); }
        finish() { this.result = 'data:image/png;base64,' + this.file.name; if (this.onload) this.onload({ target: this }); }
    };
    window.URL.createObjectURL = () => 'blob:test';
    window.URL.revokeObjectURL = () => {};
    window.XMLHttpRequest = class {
        constructor() { this.upload = {}; this.headers = {}; }
        open(method, url) { this.url = url; }
        setRequestHeader(name, value) { this.headers[name] = value; }
        send(body) {
            const form = parseMultipart(body, this.headers['Content-Type']);
            state.uploads.push({ url: this.url, form, finish: () => this.onload() });
            const reply = uploadReplies.shift();
            const [status, payload] = reply ? reply(form) : [503, {}];
            this.status = status;
            this.responseText = JSON.stringify(payload);
            if (!deferUploads) Promise.resolve().then(() => this.onload());
        }
    };

    const context = dom.getInternalVMContext();
    SOURCES.forEach(({ file, code }) => vm.runInContext(code, context, { filename: file }));
    window.showNotification = (message) => state.notices.push(message);
    window.ResizeObserver = class { observe() {} disconnect() {} };

    const hooks = window.__chatRenderSafetyHooks;
    const $ = (id) => window.document.getElementById(id);
    const chat = {
        window, state, $, hooks,
        async flush(rounds = 12) { for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve)); },
        async open(channel) { hooks.receive.selectChannel(channel).catch(() => {}); await chat.flush(); },
        async click(id) { $(id).click(); await chat.flush(); },
        async pick(name, { type = 'application/pdf', size = 5 } = {}) {
            const file = new window.File(['x'.repeat(size)], name, { type });
            Object.defineProperty($('chatFileInput'), 'files', { value: [file], configurable: true });
            $('chatFileInput').dispatchEvent(new window.Event('change'));
            await chat.flush();
            return file;
        },
        // Presses the real "reply" button of a received message.
        reply(id, content) {
            hooks.reliableSend.appendMessage({
                id, seq: id, channelId: hooks.receive.currentChannel().id, userId: 9, content,
                displayName: 'Олена', username: 'olena', createdAt: new Date().toISOString()
            });
            const buttons = window.document.querySelectorAll('#chatMessages [data-action="reply"]');
            buttons[buttons.length - 1].click();
        },
        uploadReply(fn) { uploadReplies.push(fn); },
        postReply(fn) { postReplies.push(fn); },
        history(messages) { state.history = messages; },
        entries: () => Array.from(hooks.reliableSend.entries()),
        shown: (id) => $(id) && $(id).style.display !== 'none' && !$(id).hidden
    };
    return chat;
}

async function openedIn(channel, options) {
    const chat = loadChat(options);
    await chat.hooks.reliableSend.setSession(5, channel);
    chat.hooks.receive.setChannels([A, B]);
    await chat.open(channel);
    return chat;
}

// The chat in the list that says «Голосове не надіслано»; an animation frame redraws the list.
async function markedRow(chat) {
    await new Promise((resolve) => chat.window.requestAnimationFrame(resolve));
    await chat.flush();
    const marks = chat.window.document.querySelectorAll('.chat-channel-preview.is-unsent-voice');
    assert.ok(marks.length < 2);
    if (!marks.length) return '';
    assert.equal(marks[0].textContent, 'Голосове не надіслано');
    return marks[0].closest('.chat-channel-item').dataset.channelId;
}

describe('a voice message belongs to the chat it was started in', () => {
    it('is delivered to chat A when the person presses send and moves to B before the recorder finishes', async () => {
        const chat = await openedIn(A);
        await chat.click('chatVoiceBtn');
        chat.state.holdStop = true;
        await chat.click('chatVoiceSend');
        await chat.open(B);
        chat.$('chatInput').value = 'чернетка Б';
        chat.state.recorders[0].finish();
        await chat.flush();

        assert.equal(chat.state.uploads.length, 1);
        assert.match(chat.state.uploads[0].url, /\/channels\/7\/upload$/);
        assert.equal(chat.entries()[0].channelId, 7);
        assert.equal(chat.$('chatInput').value, 'чернетка Б');
    });

    it('shows no recorder in B, marks that the recording stayed in A, and can be sent from A later', async () => {
        const chat = await openedIn(A);
        await chat.click('chatVoiceBtn');
        assert.equal(chat.shown('chatVoiceRecording'), true);
        await chat.open(B);
        assert.equal(chat.shown('chatVoiceRecording'), false, 'the timer of A is not shown in B');
        assert.equal(chat.shown('chatSendBtn'), true, 'B can send its own text');
        assert.equal(await markedRow(chat), '7', 'the row of A says that the voice is not sent');
        assert.equal(chat.state.tracksStopped, 0, 'moving does not stop the recording');

        await chat.open(A);
        assert.equal(chat.shown('chatVoiceRecording'), true);
        assert.equal(await markedRow(chat), '', 'the mark goes away when the person is back');
        await chat.click('chatVoiceSend');
        assert.match(chat.state.uploads[0].url, /\/channels\/7\/upload$/);
        assert.equal(chat.state.tracksStopped, 1);
    });

    it('keeps the recording for A when the microphone permission arrives after the move to B', async () => {
        const chat = await openedIn(A);
        let grant;
        chat.state.micGrant = new Promise((resolve) => { grant = resolve; });
        chat.$('chatVoiceBtn').click();
        await chat.open(B);
        grant();
        await chat.flush();
        assert.equal(chat.shown('chatVoiceRecording'), false);
        assert.equal(await markedRow(chat), '7');
    });

    it('does not start a second recording over the first one', async () => {
        const chat = await openedIn(A);
        await chat.click('chatVoiceBtn');
        await chat.open(B);
        await chat.click('chatVoiceBtn');
        assert.equal(chat.state.recorders.length, 1);
        assert.match(chat.state.notices.join(' '), /Аніматори/);
    });

    for (const [title, leave] of [
        ['logout', (chat) => chat.window.dispatchEvent(new chat.window.Event('crm:auth-cleared'))]
    ]) {
        it(title + ' stops the microphone and the sound is not sent or restored for the next person', async () => {
            const chat = await openedIn(A);
            await chat.click('chatVoiceBtn');
            leave(chat);
            await chat.flush();
            assert.equal(chat.state.tracksStopped, 1);
            assert.equal(chat.shown('chatVoiceRecording'), false);
            await chat.hooks.reliableSend.setSession(6, A);
            await chat.open(A);
            assert.equal(chat.shown('chatVoiceRecording'), false);
            assert.equal(chat.state.uploads.length, 0);
        });
    }

    it('a recording that was being finished at logout is dropped', async () => {
        const chat = await openedIn(A);
        await chat.click('chatVoiceBtn');
        chat.state.holdStop = true;
        await chat.click('chatVoiceSend');
        chat.window.dispatchEvent(new chat.window.Event('crm:auth-cleared'));
        await chat.hooks.reliableSend.setSession(6, A);
        chat.state.recorders[0].finish();
        await chat.flush();
        assert.equal(chat.state.uploads.length, 0);
        assert.equal(chat.entries().length, 0);
    });

    it('stops a microphone that was granted only after logout', async () => {
        const chat = await openedIn(A);
        let grant;
        chat.state.micGrant = new Promise((resolve) => { grant = resolve; });
        chat.$('chatVoiceBtn').click();
        chat.window.dispatchEvent(new chat.window.Event('crm:auth-cleared'));
        grant();
        await chat.flush();
        assert.equal(chat.state.tracksStopped, 1);
        assert.equal(chat.state.recorders.length, 0);
    });

    it('every recording starts at 0:00', async () => {
        const chat = await openedIn(A);
        await chat.click('chatVoiceBtn');
        const realNow = chat.window.Date.now;
        chat.window.Date.now = () => realNow() + 65000;
        chat.state.intervals.filter(Boolean).forEach((fn) => fn());
        assert.equal(chat.$('chatVoiceTimer').textContent, '1:05');
        await chat.click('chatVoiceCancel');
        await chat.click('chatVoiceBtn');
        assert.equal(chat.$('chatVoiceTimer').textContent, '0:00');
    });
});

describe('Ctrl+V puts a screenshot into the composer', () => {
    function paste(chat, { files = [], types = ['Files'], items = [], target = chat.$('chatInput') } = {}) {
        const event = new chat.window.Event('paste', { bubbles: true, cancelable: true });
        event.clipboardData = { files, types, items };
        target.dispatchEvent(event);
        return event;
    }
    async function pasteReady() {
        const chat = await openedIn(A);
        // jsdom has no layout, so an input that is on screen has to say so.
        Object.defineProperty(chat.$('chatInput'), 'offsetParent', { value: chat.window.document.body });
        return chat;
    }
    const shot = (chat, name = 'image.png') => new chat.window.File(['PNG!'], name, { type: 'image/png' });

    it('shows it as the attachment, names it by its time and sends it with the typed text', async () => {
        const chat = await pasteReady();
        chat.$('chatInput').value = 'дивись';
        assert.equal(paste(chat, { files: [shot(chat)] }).defaultPrevented, true);
        assert.match(chat.$('chatFilePreview').textContent, /Знімок екрана \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.png/);
        await chat.click('chatSendBtn');
        const { form } = chat.state.uploads[0];
        assert.match(form.get('file').name, /^Знімок екрана .+\.png$/);
        assert.equal(form.get('file').bytes.toString(), 'PNG!');
        assert.equal(form.get('caption'), 'дивись');
    });

    it('works when nothing is focused and when the browser lists the picture only among the items', async () => {
        const chat = await pasteReady();
        const item = { kind: 'file', getAsFile: () => shot(chat) };
        assert.equal(paste(chat, { items: [item], target: chat.window.document.body }).defaultPrevented, true);
        assert.equal(chat.shown('chatFilePreview'), true);
    });

    it('a copied file keeps its own name', async () => {
        const chat = await pasteReady();
        paste(chat, { files: [shot(chat, 'афіша.png')] });
        assert.match(chat.$('chatFilePreview').textContent, /афіша\.png/);
    });

    it('text stays text, and other fields keep their own paste', async () => {
        const chat = await pasteReady();
        const search = chat.window.document.body.appendChild(chat.window.document.createElement('input'));
        assert.equal(paste(chat, { files: [shot(chat)], types: ['text/plain', 'text/html', 'Files'] }).defaultPrevented, false);
        assert.equal(paste(chat, { types: ['text/plain'] }).defaultPrevented, false);
        assert.equal(paste(chat, { files: [shot(chat)], target: search }).defaultPrevented, false);
        assert.equal(chat.shown('chatFilePreview'), false);
    });

    it('a picture over the limit is refused with the reason', async () => {
        const chat = await pasteReady();
        const big = shot(chat);
        Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
        paste(chat, { files: [new Proxy(big, { get: (target, key) => (key === 'name' ? 'big.png' : Reflect.get(target, key, target)) })] });
        assert.match(chat.state.notices[0], /Файл завеликий: 11\.0 МБ/);
        assert.equal(chat.shown('chatFilePreview'), false);
    });
});

describe('the preview shows the file that will be sent', () => {
    it('keeps an album and caption when replacement is declined', async () => {
        const chat = await openedIn(A);
        const dialogs = () => chat.window.document.querySelectorAll('.confirm-overlay');
        await chat.pick('one.png', { type: 'image/png' });
        await chat.pick('two.png', { type: 'image/png' });
        assert.equal(dialogs().length, 0);
        chat.$('chatInput').value = 'caption';
        await chat.pick('new.pdf');
        assert.equal(dialogs().length, 1);
        dialogs()[0].querySelector('.confirm-cancel').click();
        await chat.flush();
        assert.equal(dialogs().length, 0);
        assert.equal(chat.$('chatInput').value, 'caption');
        assert.equal(chat.$('chatFilePreview').querySelectorAll('.chat-album-strip-item').length, 2);
    });

    it('does not infer PNG from an extension or enqueue unreadable image data', async () => {
        const chat = await openedIn(A);
        await chat.pick('fake.png', { type: '' });
        await chat.click('chatSendBtn');
        assert.equal(chat.state.uploads.length, 0);
        assert.ok(chat.state.notices.some(text => text.includes('PNG')));
        assert.equal(chat.shown('chatFilePreview'), true);
    });

    it('does not show a delayed attachment refusal in the next conversation', async () => {
        const chat = await openedIn(A, { deferUploads: true });
        chat.uploadReply(() => [400, { error: 'attachment-error-A' }]);
        await chat.pick('document.pdf');
        await chat.click('chatSendBtn');
        await chat.open(B);
        chat.state.uploads[0].finish();
        await chat.flush();
        assert.ok(!chat.state.notices.some(text => text.includes('attachment-error-A')));
        assert.equal(chat.shown('chatFilePreview'), false);
        assert.equal(chat.entries()[0].channelId, A.id);
        assert.equal(chat.entries()[0].state, 'failed');
    });

    it('a slow photo does not replace the document picked after it', async () => {
        const chat = await openedIn(A);
        await chat.pick('photo.gif', { type: 'image/gif' });
        await chat.pick('договір.pdf');
        chat.window.document.querySelector('.confirm-ok').click();
        await chat.flush();
        chat.state.readers.forEach((reader) => reader.finish());
        assert.match(chat.$('chatFilePreview').textContent, /договір\.pdf/);
        assert.equal(chat.$('chatFilePreview').querySelector('img'), null);
        await chat.click('chatSendBtn');
        assert.equal(chat.state.uploads[0].form.get('file').name, 'договір.pdf');
    });

    it('ignores a replacement approved after switching chats', async () => {
        const chat = await openedIn(A);
        await chat.pick('photo.png', { type: 'image/png' });
        await chat.pick('another.pdf');
        const approve = chat.window.document.querySelector('.confirm-ok');
        assert.ok(approve);
        await chat.open(B);
        approve.click();
        await chat.flush();
        assert.equal(chat.shown('chatFilePreview'), false);
        assert.equal(chat.state.uploads.length, 0);
    });

    it('a slow photo does not appear in another chat', async () => {
        const chat = await openedIn(A);
        await chat.pick('photo.png', { type: 'image/png' });
        await chat.open(B);
        chat.state.readers.forEach((reader) => reader.finish());
        assert.equal(chat.shown('chatFilePreview'), false);
        assert.equal(chat.$('chatFilePreview').querySelector('img'), null);
    });

    it('a file picked while the first one is being queued stays in the composer', async () => {
        const chat = await openedIn(A);
        await chat.pick('first.pdf');
        chat.$('chatSendBtn').click();
        const second = new chat.window.File(['yy'], 'second.pdf', { type: 'application/pdf' });
        Object.defineProperty(chat.$('chatFileInput'), 'files', { value: [second], configurable: true });
        chat.$('chatFileInput').dispatchEvent(new chat.window.Event('change'));
        await chat.flush();
        assert.equal(chat.shown('chatFilePreview'), true);
        assert.match(chat.$('chatFilePreview').textContent, /second\.pdf/);
        assert.deepEqual(chat.state.uploads.map((upload) => upload.form.get('file').name), ['first.pdf']);
    });

    it('a file the phone cannot read any more is reported, and the text and the file stay', async () => {
        const chat = await openedIn(A);
        const file = await chat.pick('photo.jpg', { type: 'image/jpeg' });
        chat.$('chatInput').value = 'підпис';
        file.arrayBuffer = async () => { throw new chat.window.DOMException('gone', 'NotReadableError'); };
        await chat.click('chatSendBtn');
        assert.equal(chat.state.uploads.length, 0);
        assert.equal(chat.entries().length, 0);
        assert.deepEqual(chat.state.notices, ['Файл не вдалося прочитати. Додай його ще раз.']);
        assert.equal(chat.$('chatInput').value, 'підпис');
        assert.equal(chat.shown('chatFilePreview'), true);
        delete file.arrayBuffer;
        await chat.click('chatSendBtn');
        const photo = chat.state.uploads[0].form.get('file');
        assert.deepEqual([photo.name, photo.type, photo.bytes.toString()], ['photo.jpg', 'image/jpeg', 'xxxxx']);
        assert.equal(chat.state.uploads[0].form.get('caption'), 'підпис');
    });

    it('a double press sends the file once', async () => {
        const chat = await openedIn(A);
        await chat.pick('first.pdf');
        chat.$('chatSendBtn').click();
        chat.$('chatSendBtn').click();
        await chat.flush();
        assert.equal(chat.state.uploads.length, 1);
    });

    it('the name, the type and the size are separate, the full name opens on tap, the cross is labelled', async () => {
        const chat = await openedIn(A);
        const long = 'Дуже довга назва договору з постачальником декорацій на грудень.final.pdf';
        await chat.pick(long, { size: 49 });
        const name = chat.$('chatFilePreview').querySelector('.chat-file-preview-name');
        assert.equal(name.textContent, long);
        assert.equal(chat.$('chatFilePreview').querySelector('.chat-file-preview-meta').textContent, 'PDF · < 1 КБ');
        assert.equal(name.getAttribute('aria-expanded'), 'false');
        name.click();
        assert.equal(name.getAttribute('aria-expanded'), 'true');
        assert.ok(chat.$('chatFilePreviewClose').getAttribute('aria-label'));
        await chat.click('chatSendBtn');
        assert.equal(chat.state.uploads[0].form.get('file').name, long, 'the file itself is not renamed');
    });

    it('a truly empty file says 0 Б in the message card', async () => {
        const chat = await openedIn(A);
        const card = (size) => chat.hooks.renderFileAttachment({ metadata: { file: { url: '/api/chat/uploads/x/a.pdf', name: 'a.pdf', mimeType: 'application/pdf', type: 'file', size } } });
        assert.match(card(0), /0 Б/);
        assert.match(card(1), /&lt; 1 КБ|< 1 КБ/);
        assert.doesNotMatch(card(undefined), /chat-file-size">[^<]/);
    });
});

describe('a file sent as a reply keeps its quote', () => {
    it('carries the quote in the request, the queue and every retry', async () => {
        const chat = await openedIn(A);
        chat.reply(41, 'Скинь договір');
        await chat.pick('договір.pdf');
        await chat.click('chatSendBtn');
        assert.equal(chat.state.uploads[0].form.get('replyTo'), '41');
        const entry = chat.entries()[0];
        assert.equal(String(entry.fields.replyTo), '41');
        assert.ok(!chat.$('chatReplyPreview').classList.contains('visible'));
        chat.hooks.reliableSend.retry(entry.clientMessageId);
        await chat.flush();
        assert.equal(chat.state.uploads.at(-1).form.get('replyTo'), '41');
        assert.equal(chat.state.uploads.at(-1).form.get('clientMessageId'), entry.clientMessageId);
    });

    it('clears only its own quote', async () => {
        const chat = await openedIn(A);
        chat.reply(41, 'Перше');
        await chat.pick('a.pdf');
        chat.$('chatSendBtn').click();
        chat.reply(42, 'Друге');
        await chat.flush();
        assert.equal(chat.state.uploads[0].form.get('replyTo'), '41');
        assert.ok(chat.$('chatReplyPreview').classList.contains('visible'));
        assert.equal(chat.$('chatReplyContent').textContent, 'Друге');
    });

    it('a text send does not clear the quote chosen after it either', async () => {
        const chat = await openedIn(A);
        chat.reply(41, 'Перше');
        chat.$('chatInput').value = 'Так';
        chat.$('chatSendBtn').click();
        chat.reply(42, 'Друге');
        await chat.flush();
        assert.equal(chat.state.posts[0].body.replyTo, 41);
        assert.equal(chat.$('chatReplyContent').textContent, 'Друге');
        assert.ok(chat.$('chatReplyPreview').classList.contains('visible'));
    });

    const gone = () => [400, { error: 'Повідомлення видалене', code: 'reply_unavailable' }];

    it('offers to send without the quote when the original is gone, as the same operation', async () => {
        const chat = await openedIn(A);
        chat.postReply(gone);
        chat.postReply((body) => [201, { id: 900, channelId: 7, userId: 5, content: body.content, clientMessageId: body.clientMessageId, createdAt: new Date().toISOString() }]);
        chat.reply(41, 'Видалене');
        chat.$('chatInput').value = 'Відповідь';
        await chat.click('chatSendBtn');
        const bar = chat.window.document.querySelector('#chatMessages .chat-failed-bar');
        assert.ok(bar, 'the message stays visible with a choice');
        bar.querySelector('.chat-failed-noquote').click();
        await chat.flush();
        assert.equal(chat.state.posts.length, 2);
        assert.equal(chat.state.posts[1].body.replyTo, null);
        assert.equal(chat.state.posts[1].body.clientMessageId, chat.state.posts[0].body.clientMessageId);
        assert.equal(chat.entries().length, 0);
    });

    const assertNote = (chat) => {
        const bar = chat.$('chatReplyPreview');
        assert.ok(bar.classList.contains('visible') && bar.classList.contains('is-note'));
        assert.match(bar.textContent, /Цитату прибрано\s+Повідомлення видалено, твій текст лишився/);
        assert.doesNotMatch(bar.textContent, /Питання/);
        assert.deepEqual(chat.state.notices, [], 'no pop-up over the text field');
    };

    it('drops the quote when its message is deleted while the answer is being typed, and sends without an error', async () => {
        const chat = await openedIn(A);
        chat.reply(41, 'Питання');
        chat.$('chatInput').value = 'Моя відповідь';
        chat.hooks.receive.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 7, messageId: 40 } });
        assert.ok(chat.$('chatReplyPreview').classList.contains('visible'), 'another message does not touch the quote');
        chat.hooks.receive.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 7, messageId: 41 } });
        await chat.flush();
        assertNote(chat);
        assert.equal(chat.$('chatInput').value, 'Моя відповідь');
        chat.postReply((body) => [201, { id: 900, channelId: 7, userId: 5, content: body.content, clientMessageId: body.clientMessageId, createdAt: new Date().toISOString() }]);
        await chat.click('chatSendBtn');
        assert.equal(chat.state.posts[0].body.replyTo, null);
        assert.equal(chat.state.posts[0].body.content, 'Моя відповідь');
        assert.ok(!chat.$('chatReplyPreview').classList.contains('visible'), 'the note goes with the sent text');
        assert.equal(chat.window.document.querySelector('#chatMessages .chat-failed-bar'), null);
    });

    it('drops the quote of a draft whose message was deleted while the chat was closed', async () => {
        const chat = await openedIn(A);
        chat.reply(41, 'Питання');
        chat.$('chatInput').value = 'Моя відповідь';
        await chat.open(B);
        chat.history([{ id: 41, seq: 41, channelId: 7, userId: 9, content: '', deletedAt: new Date().toISOString(), createdAt: new Date().toISOString(), reactions: [] }]);
        await chat.open(A);
        assertNote(chat);
        assert.equal(chat.$('chatInput').value, 'Моя відповідь');
    });

    it('can go back to the draft, text and file included', async () => {
        const chat = await openedIn(A);
        chat.uploadReply(gone);
        chat.reply(41, 'Видалене');
        await chat.pick('a.pdf');
        chat.$('chatInput').value = 'Підпис';
        await chat.click('chatSendBtn');
        chat.window.document.querySelector('#chatMessages .chat-failed-draft').click();
        await chat.flush();
        assert.equal(chat.$('chatInput').value, 'Підпис');
        assert.match(chat.$('chatFilePreview').textContent, /a\.pdf/);
        assert.equal(chat.entries().length, 0);
        assert.ok(!chat.$('chatReplyPreview').classList.contains('visible'));
    });
});

describe('an unsent attachment and quote after a reload', () => {
    const copyStorage = (chat) => Object.fromEntries(Object.keys(chat.window.localStorage).map((key) => [key, chat.window.localStorage.getItem(key)]));

    it('names the file, asks to add it again, and restores the quote with the text', async () => {
        const before = await openedIn(A);
        before.reply(41, 'Питання');
        await before.pick('кошторис.pdf');
        before.$('chatInput').value = 'Ось він';
        before.window.dispatchEvent(new before.window.Event('pagehide'));
        const saved = copyStorage(before);
        assert.doesNotMatch(JSON.stringify(saved), /xxxxx|base64/);

        const after = await openedIn(A, { storage: saved });
        assert.equal(after.$('chatInput').value, 'Ось він');
        assert.equal(after.$('chatReplyContent').textContent, 'Питання');
        assert.equal(after.shown('chatFilePreview'), true);
        assert.match(after.$('chatFilePreview').textContent, /кошторис\.pdf/);
        assert.match(after.$('chatFilePreview').textContent, /Додай файл повторно/);

        await after.click('chatSendBtn');
        assert.equal(after.state.posts.length, 0, 'the text is not sent without its file by accident');
        await after.pick('кошторис.pdf');
        assert.doesNotMatch(after.$('chatFilePreview').textContent, /Додай файл повторно/);
        await after.click('chatSendBtn');
        assert.equal(after.state.uploads.length, 1);
        assert.equal(after.state.uploads[0].form.get('replyTo'), '41');
    });

    it('the cross drops the reminder and the text can go alone', async () => {
        const before = await openedIn(A);
        await before.pick('кошторис.pdf');
        before.$('chatInput').value = 'Ось він';
        before.window.dispatchEvent(new before.window.Event('pagehide'));
        const after = await openedIn(A, { storage: copyStorage(before) });
        await after.click('chatFilePreviewClose');
        await after.click('chatSendBtn');
        assert.equal(after.state.posts[0].body.content, 'Ось він');
    });
});

describe('the same draft in two tabs', () => {
    const KEY = 'chatComposerDrafts:v1:5';
    function otherTab(chat, text) {
        const bucket = JSON.parse(chat.window.localStorage.getItem(KEY) || '{}');
        if (text === null) delete bucket['c:7'];
        else bucket['c:7'] = { text, at: Date.now() + 1000 };
        chat.window.localStorage.setItem(KEY, JSON.stringify(bucket));
        chat.window.dispatchEvent(new chat.window.StorageEvent('storage', { key: KEY }));
    }
    const typeDraft = async (chat, text) => {
        chat.$('chatInput').value = text;
        chat.$('chatInput').dispatchEvent(new chat.window.Event('input'));
        await chat.flush();
    };

    it('an unedited tab takes the newer draft and never writes the old one back', async () => {
        const chat = await openedIn(A);
        await typeDraft(chat, 'Стара');
        otherTab(chat, 'Стара і нова');
        await chat.flush();
        assert.equal(chat.$('chatInput').value, 'Стара і нова');
        await chat.open(B);
        assert.equal(JSON.parse(chat.window.localStorage.getItem(KEY))['c:7'].text, 'Стара і нова');
    });

    it('a draft sent from the other tab disappears here too', async () => {
        const chat = await openedIn(A);
        await typeDraft(chat, 'Готово');
        otherTab(chat, null);
        await chat.flush();
        assert.equal(chat.$('chatInput').value, '');
    });

    for (const [button, kept] of [['.chat-draft-keep-mine', 'Моя'], ['.chat-draft-take-other', 'Інша']]) {
        it('both tabs edited: the person chooses (' + kept + ')', async () => {
            const chat = await openedIn(A);
            await typeDraft(chat, 'Спільна');
            chat.$('chatInput').value = 'Моя';
            otherTab(chat, 'Інша');
            await chat.flush();
            const bar = chat.window.document.querySelector('.chat-draft-conflict');
            assert.ok(bar, 'the conflict is shown');
            assert.match(bar.textContent, /Інша/);
            assert.equal(chat.$('chatInput').value, 'Моя', 'nothing is replaced silently');
            bar.querySelector(button).click();
            await chat.flush();
            assert.equal(chat.$('chatInput').value, kept);
            assert.equal(JSON.parse(chat.window.localStorage.getItem(KEY))['c:7'].text, kept);
            assert.equal(chat.window.document.querySelector('.chat-draft-conflict'), null);
        });
    }
});
