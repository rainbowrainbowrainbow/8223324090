'use strict';
// Behaviour of the chat players, the photo gallery and the self-healing of photos and GIFs.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const tick = async (rounds = 5) => { for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve)); };

const VOICE = (id, duration) => `<div class="chat-voice-player" id="v${id}" data-voice-id="${id}" data-voice-url="/uploads/chat/channels/1/${id}.webm" data-voice-duration="${duration || ''}">
    <button type="button" class="chat-voice-play-btn" aria-label="Відтворити голосове"></button><div class="chat-voice-track"><input type="range" class="chat-voice-seek" min="0" max="${duration || 1}" step="0.5" value="0"${duration ? '' : ' disabled'}></div><span class="chat-voice-title"></span><span class="chat-voice-duration"></span></div>`;

function load(files, body) {
    const dom = new JSDOM('<!doctype html><body>' + body + '</body>', { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const page = { window, document: window.document, $: (s) => window.document.querySelector(s), media: [], timers: [], intervals: [], notices: [] };
    window.setTimeout = (fn, ms) => { const timer = { fn, ms, live: true }; page.timers.push(timer); return timer; };
    window.clearTimeout = (timer) => { if (timer) timer.live = false; };
    window.setInterval = (fn) => { page.intervals.push(fn); return page.intervals.length; };
    window.clearInterval = () => {};
    window.console.warn = () => {};
    window.showNotification = (text) => page.notices.push(text);
    // jsdom has no media engine: this is the small part of it that the players rely on.
    const proto = window.HTMLMediaElement.prototype;
    proto.load = function () { if (!page.media.includes(this)) page.media.push(this); };
    proto.play = function () { this.isPlaying = true; this.dispatchEvent(new window.Event('play')); return Promise.resolve(); };
    proto.pause = function () { if (!this.isPlaying) return; this.isPlaying = false; this.dispatchEvent(new window.Event('pause')); };
    Object.defineProperty(proto, 'duration', { configurable: true, get() { return this.fakeDuration || Infinity; } });
    Object.defineProperty(proto, 'currentTime', { configurable: true, get() { return this.fakeTime || 0; }, set(value) { this.fakeTime = value; } });
    page.fire = (timer) => { timer.live = false; timer.fn(); };
    page.waiting = () => page.timers.filter((timer) => timer.live);
    page.playing = () => page.media.filter((media) => media.isPlaying);
    page.event = (target, name) => target.dispatchEvent(new window.Event(name));
    page.key = (key) => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const context = dom.getInternalVMContext();
    for (const file of files) vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', file), 'utf8'), context, { filename: file });
    return page;
}

// Private files whose answers the test controls.
function privateFiles(page, answer) {
    page.window.eval('var ChatPrivateUploads;');
    page.window.ChatPrivateUploads = { apiPath: (url) => url, bindAudio() {}, urlFor: async (card, source, options) => answer(source, options) };
}

describe('voice notes', () => {
    it('A → B → A takes one tap each and A continues from its second', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1, 10) + VOICE(2, 8));
        privateFiles(page, async (source) => 'blob:' + source);
        page.$('#v1 button').click(); await tick();
        const first = page.media[0];
        assert.deepEqual(page.playing(), [first]);
        assert.equal(page.$('#v1 button').getAttribute('aria-label'), 'Поставити на паузу');
        first.fakeTime = 4;

        page.$('#v2 button').click(); await tick();
        assert.deepEqual(page.playing(), [page.media[1]], 'only B sounds');
        assert.equal(page.$('#v1 button').getAttribute('aria-label'), 'Відтворити голосове');
        assert.equal(page.$('#v1 .chat-voice-duration').textContent, '0:04 з 0:10');
        assert.equal(page.$('#v1 .chat-voice-track').style.getPropertyValue('--voice-progress'), '40.00%');

        page.$('#v1 button').click(); await tick();
        assert.deepEqual(page.playing(), [first]);
        assert.equal(first.currentTime, 4);
        assert.equal(page.$('#v2').dataset.voiceState, 'idle');
    });

    it('says it is loading, then failed, and the same button tries again', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1, 10));
        let online = false;
        let release;
        privateFiles(page, () => new Promise((resolve, reject) => {
            release = () => online ? resolve('blob:a') : reject(new TypeError('Failed to fetch'));
        }));
        const button = page.$('#v1 button');
        button.click();
        assert.equal(button.getAttribute('aria-label'), 'Голосове завантажується');
        assert.equal(page.$('.chat-voice-duration').textContent, 'Завантажується…');
        assert.equal(button.getAttribute('aria-busy'), 'true');
        release(); await tick();
        assert.equal(button.getAttribute('aria-label'), 'Повторити завантаження голосового');
        assert.equal(page.$('.chat-voice-title').textContent, 'Не завантажилося');
        assert.equal(page.$('.chat-voice-duration').textContent, 'Натисни, щоб повторити');

        online = true;
        button.click(); release(); await tick();
        assert.equal(page.$('#v1').dataset.voiceState, 'playing');
        assert.equal(button.hasAttribute('aria-busy'), false);
        assert.equal(page.$('.chat-voice-title').textContent, '');
        assert.equal(page.$('.chat-voice-duration').textContent, '0:00 з 0:10');
    });

    it('a slow download does not start over a later tap', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1, 10) + VOICE(2, 8));
        const waiting = {};
        privateFiles(page, (source) => new Promise((resolve) => { waiting[source] = () => resolve('blob:' + source); }));
        page.$('#v1 button').click();
        page.$('#v2 button').click();
        waiting['/uploads/chat/channels/1/2.webm'](); await tick();
        waiting['/uploads/chat/channels/1/1.webm'](); await tick();
        assert.equal(page.$('#v1').dataset.voiceState, 'idle');
        assert.equal(page.$('#v2').dataset.voiceState, 'playing');
        assert.equal(page.playing().length, 1);
    });

    it('an unknown length is «Голосове» and counts up while it plays, never 0:00', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1));
        privateFiles(page, async () => 'blob:a');
        assert.equal(page.window.ChatVoicePlayer.durationLabel(0), 'Голосове');
        assert.equal(page.window.ChatVoicePlayer.durationLabel(0.3), '0:01');
        page.$('#v1 button').click(); await tick();
        page.media[0].fakeTime = 3;
        page.intervals.at(-1)();
        assert.equal(page.$('.chat-voice-duration').textContent, '0:03');
        page.media[0].fakeTime = 5;
        page.event(page.media[0], 'ended');
        assert.equal(page.$('.chat-voice-duration').textContent, '0:05', 'the length is known after the first listening');
    });

    it('the progress line moves the sound, before and during playing, and a tap on it does not start or stop', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1, 10));
        privateFiles(page, async () => 'blob:a');
        const card = page.$('#v1');
        const seek = page.$('.chat-voice-seek');
        const move = (value) => { seek.value = value; seek.dispatchEvent(new page.window.Event('input', { bubbles: true })); seek.click(); };
        move('6'); await tick();
        assert.equal(card.dataset.voiceState, 'paused');
        assert.equal(page.media.length, 0, 'nothing is downloaded for a move alone');
        assert.equal(page.$('.chat-voice-duration').textContent, '0:06 з 0:10');
        assert.equal(seek.getAttribute('aria-valuetext'), '0:06 з 0:10');

        page.$('#v1 button').click(); await tick();
        assert.equal(page.media[0].currentTime, 6, 'it starts from the chosen second');
        move('2'); await tick();
        assert.equal(card.dataset.voiceState, 'playing');
        assert.equal(page.media[0].currentTime, 2);
        assert.equal(page.window.ChatVoicePlayer.durationLabel(10, 1), '0:02 з 0:10', 'a redrawn card shows the same second');
        assert.equal(page.window.ChatVoicePlayer.progress(10, 1), 20);
    });

    it('the line of a voice without a known length cannot be moved', async () => {
        const page = load(['chat-voice-player.js'], VOICE(1));
        privateFiles(page, async () => 'blob:a');
        page.$('#v1 button').click(); await tick();
        assert.equal(page.$('.chat-voice-seek').disabled, true);
    });
});

const VIDEO = '<div class="chat-video-attachment" data-video-url="/uploads/chat/channels/1/a.mp4"><button type="button" class="chat-video-play" aria-label="Відтворити відео a.mp4"></button></div>';

describe('video', () => {
    it('shows progress, then the player, and silences a voice note', async () => {
        const page = load(['chat-voice-player.js', 'chat-video.js'], VOICE(1, 10) + VIDEO);
        let finish;
        privateFiles(page, (source, options) => {
            if (!source.endsWith('.mp4')) return 'blob:voice';
            options.onProgress(0.42);
            return new Promise((resolve) => { finish = () => resolve('blob:video'); });
        });
        page.$('#v1 button').click(); await tick();
        const voice = page.media[0];
        assert.equal(voice.isPlaying, true);

        page.$('.chat-video-play').click();
        assert.equal(voice.isPlaying, false);
        assert.equal(page.$('.chat-video-note').textContent, 'Завантаження… 42%');
        finish(); await tick();
        assert.notEqual(page.$('.chat-video-attachment').dataset.state, 'ready', 'no black player before the first frame');
        page.event(page.$('video'), 'loadeddata');
        assert.equal(page.$('.chat-video-attachment').dataset.state, 'ready');
    });

    it('a lost connection leaves the card with an error, and a tap tries again', async () => {
        const page = load(['chat-voice-player.js', 'chat-video.js'], VIDEO);
        let online = false;
        privateFiles(page, async () => { if (!online) throw new TypeError('Failed to fetch'); return 'blob:video'; });
        page.$('.chat-video-play').click(); await tick();
        assert.equal(page.$('.chat-video-note').textContent, 'Відео не завантажилося');
        assert.match(page.$('.chat-video-play').getAttribute('aria-label'), /Спробувати ще раз/);
        assert.equal(page.$('video'), null);

        online = true;
        page.$('.chat-video-play').click(); await tick();
        page.event(page.$('video'), 'loadeddata');
        assert.equal(page.$('.chat-video-attachment').dataset.state, 'ready');
        assert.equal(page.document.querySelectorAll('video').length, 1);
    });

    it('a damaged or unsupported file is named as such', async () => {
        const page = load(['chat-voice-player.js', 'chat-video.js'], VIDEO);
        privateFiles(page, async () => 'blob:video');
        page.$('.chat-video-play').click(); await tick();
        page.event(page.$('video'), 'error');
        assert.equal(page.$('.chat-video-note').textContent, 'Цей пристрій не може відтворити відео');
    });
});

const PHOTOS = '<div id="chatMessages">' + ['a.png', 'b.png', 'a.png'].map((name, i) =>
    `<img class="chat-attached-image" tabindex="0" id="p${i}" alt="Фото ${i}" src="https://event-genix.test/${name}">`).join('') + '</div>';

describe('photo gallery', () => {
    const counter = (page) => page.$('.chat-lightbox-counter').textContent;

    it('opens the tapped photo even when another message has the same address', () => {
        const page = load(['chat-lightbox.js'], PHOTOS);
        page.$('#p2').click();
        assert.equal(counter(page), '3 / 3');
        assert.equal(page.$('.chat-lightbox-img').alt, 'Фото 2');
    });

    it('one key press is one step, also after it was opened many times', () => {
        const page = load(['chat-lightbox.js'], PHOTOS);
        for (let i = 0; i < 4; i++) { page.$('#p0').click(); page.$('.chat-lightbox-close').click(); }
        page.$('#p0').click();
        page.key('ArrowRight');
        assert.equal(counter(page), '2 / 3');
        page.key('ArrowLeft'); page.key('ArrowLeft');
        assert.equal(counter(page), '3 / 3');
    });

    it('is a named dialog that keeps the focus and gives it back to the photo', () => {
        const page = load(['chat-lightbox.js'], PHOTOS);
        page.$('#p1').click();
        const dialog = page.$('[role="dialog"][aria-modal="true"]');
        assert.equal(dialog.getAttribute('aria-label'), 'Перегляд фото');
        const seen = [];
        for (let i = 0; i < 4; i++) { seen.push(page.document.activeElement.getAttribute('aria-label')); page.key('Tab'); }
        assert.deepEqual(seen, ['Закрити', 'Попереднє', 'Наступне', 'Закрити']);
        page.key('Escape');
        assert.equal(page.$('.chat-lightbox-overlay'), null);
        assert.equal(page.document.activeElement.id, 'p1');
    });

    it('a horizontal swipe turns the page, a vertical one does not', () => {
        const page = load(['chat-lightbox.js'], PHOTOS);
        page.$('#p0').click();
        const swipe = (dx, dy) => {
            for (const [name, key, x, y] of [['touchstart', 'touches', 200, 200], ['touchend', 'changedTouches', 200 + dx, 200 + dy]]) {
                const event = new page.window.Event(name, { bubbles: true });
                event[key] = [{ clientX: x, clientY: y }];
                page.$('.chat-lightbox-img').dispatchEvent(event);
            }
        };
        swipe(-120, 10);
        assert.equal(counter(page), '2 / 3');
        swipe(60, 150); swipe(10, 0);
        assert.equal(counter(page), '2 / 3');
        swipe(120, 0);
        assert.equal(counter(page), '1 / 3');
    });

    it('stops the sound and does not start it again when it closes', async () => {
        const page = load(['chat-voice-player.js', 'chat-lightbox.js'], VOICE(1, 10) + PHOTOS);
        privateFiles(page, async () => 'blob:a');
        page.$('#v1 button').click(); await tick();
        page.$('#p0').click();
        assert.equal(page.playing().length, 0);
        page.key('Escape'); await tick();
        assert.equal(page.playing().length, 0);
    });
});

describe('a GIF that did not load', () => {
    const GIF = '<div class="chat-gif-message"><img class="chat-attached-gif" src="https://media.giphy.com/x.gif"></div>';

    it('keeps its message and comes back with the network', () => {
        const page = load(['chat-media-picker.js'], GIF);
        const img = page.$('img');
        page.event(img, 'error');
        assert.equal(page.$('.chat-media-missing').textContent, 'GIF не завантажився');
        assert.equal(page.$('img'), img);

        // Spaced attempts, and not for ever.
        const delays = [];
        for (let timer; (timer = page.waiting()[0]);) { delays.push(timer.ms); page.fire(timer); page.event(img, 'error'); }
        assert.deepEqual(delays, [2000, 5000, 15000, 30000, 60000]);
        assert.equal(page.document.querySelectorAll('.chat-media-missing').length, 1);

        let asked = 0;
        Object.defineProperty(img, 'src', { set() { asked++; } });
        page.event(page.window, 'online');
        assert.equal(asked, 1);
        page.event(img, 'load');
        assert.equal(page.$('.chat-media-missing'), null);
        assert.equal(img.classList.contains('is-failed'), false);
        page.event(page.window, 'online');
        assert.equal(asked, 1, 'a loaded GIF is not asked for again');
    });

    it('cannot be sent from the picker until its preview has loaded', () => {
        const page = load(['chat-media-picker.js'], '<div class="chat-media-panel"><span class="chat-media-live"></span><button><img src="/p.webp"></button></div>');
        const button = page.$('button');
        const img = page.$('img');
        let sent = 0;
        page.window.ChatMediaPicker.guardTile(button, img, '/p.webp', () => { sent++; });
        button.click();
        page.event(img, 'error');
        button.click();
        assert.equal(sent, 0);
        assert.ok(page.$('.chat-media-placeholder.is-failed'));
        assert.match(page.$('.chat-media-live').textContent, /ще не завантажилося/);

        page.fire(page.waiting()[0]);
        page.event(img, 'load');
        button.click();
        assert.equal(sent, 1);
        assert.equal(page.$('.chat-media-placeholder'), null);
    });
});

describe('private photos', () => {
    function privatePhoto(name, answer) {
        const page = load([], `<div><img class="chat-attached-image" alt="${name}" data-chat-private-src="/uploads/chat/channels/1/${name}"></div>`);
        const { window } = page;
        page.requests = 0;
        Object.assign(window, {
            Blob, AbortController, safeFetch: async () => { page.requests++; return answer(); },
            captureApiAuthSessionSnapshot: () => ({}), isApiAuthSessionSnapshotCurrent: () => true
        });
        window.URL.createObjectURL = () => 'blob:photo';
        window.URL.revokeObjectURL = () => {};
        window.eval(fs.readFileSync(path.join(ROOT, 'js/chat-private-uploads.js'), 'utf8'));
        return page;
    }

    it('a lost connection is retried by itself and the note goes away', async () => {
        let online = false;
        const page = privatePhoto('own.gif', () => {
            if (!online) throw new TypeError('Failed to fetch');
            return new Response('gif', { headers: { 'content-type': 'image/gif' } });
        });
        page.event(page.document, 'DOMContentLoaded'); await tick();
        assert.equal(page.$('.chat-media-missing').textContent, 'GIF не завантажився');
        const delays = [];
        for (let timer; (timer = page.waiting()[0]);) { delays.push(timer.ms); page.fire(timer); await tick(); }
        assert.deepEqual(delays, [3000, 10000, 30000]);

        online = true;
        page.event(page.window, 'online'); await tick();
        page.$('img').onload();
        assert.equal(page.$('.chat-media-missing'), null);
        assert.equal(page.$('img').dataset.privateState, 'ready');
    });

    it('a forbidden or deleted file is not asked for again', async () => {
        const page = privatePhoto('photo.png', () => { throw Object.assign(new Error('no'), { status: 403 }); });
        page.event(page.document, 'DOMContentLoaded'); await tick();
        assert.equal(page.$('.chat-media-missing').textContent, 'Фото недоступне');
        page.event(page.window, 'online'); await tick();
        assert.equal(page.requests, 1);
        assert.equal(page.waiting().length, 0);
    });
});
