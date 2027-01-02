'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function loadChat({ reducedMotion = false } = {}) {
    const dom = new JSDOM('<!doctype html><html><body><div id="mainApp"></div></body></html>', {
        url: 'https://event-genix.test/chat.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    const { window } = dom;
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {} };
    window.Audio = function AudioStub() { return { load() {}, cloneNode() { return this; }, play() { return Promise.resolve(); }, pause() {} }; };
    window.fetch = async () => new window.Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    window.setTimeout = () => 0;
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.matchMedia = (query) => ({
        matches: reducedMotion && /prefers-reduced-motion/.test(query),
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {}
    });
    const context = dom.getInternalVMContext();
    for (const file of ['js/ui.js', 'js/chat-media-search.js', 'js/chat-media-picker.js', 'js/chat-ui-helpers.js', 'js/chat-album.js', 'js/chat-page.js']) {
        vm.runInContext(read(file), context, { filename: file });
    }
    return { window, hooks: window.__chatRenderSafetyHooks, close: () => window.close() };
}

function catalogMessage(overrides) {
    return Object.assign({
        id: 501,
        seq: 501,
        userId: 7,
        username: 'user-7',
        channelId: 5,
        content: 'Стікер «Торт»',
        contentType: 'sticker',
        metadata: { catalogMedia: { id: 'eg-s-cake', kind: 'sticker' } },
        createdAt: new Date('2026-12-17T10:00:00Z').toISOString()
    }, overrides || {});
}

describe('chat emoji presentation', () => {
    it('schedules a draft save when the picker replaces a selection', () => {
        const source = read('js/chat-page.js');
        const dom = new JSDOM('<textarea id="chatInput">A!!B</textarea>', { runScripts: 'outside-only' });
        try {
            const field = dom.window.document.getElementById('chatInput');
            const saves = [];
            dom.window._autoGrow = () => {};
            dom.window._composerSaveSoon = () => saves.push(field.value);
            vm.runInContext(source.slice(source.indexOf('function _insertEmojiIntoInput'), source.indexOf('// Reply close')),
                dom.getInternalVMContext());
            field.setSelectionRange(1, 3);
            dom.window._insertEmojiIntoInput('❤️');
            assert.deepEqual(saves, ['A❤️B']);
            assert.equal(dom.window.document.activeElement, field);
            assert.deepEqual([field.selectionStart, field.selectionEnd], [3, 3]);
        } finally { dom.window.close(); }
    });

    it('keeps whole emoji at preview and search highlight boundaries', () => {
        const source = read('js/chat-page.js');
        const functions = source.slice(source.indexOf('function _previewBoundary'), source.indexOf('function _debounce(')) +
            source.slice(source.indexOf('function _searchExcerptHtml'), source.indexOf('function _createSearchHit'));
        const context = { _graphemes: new Intl.Segmenter(), _esc: text => text };
        vm.runInNewContext(functions, context);
        for (const symbol of ['🤣', '🇺🇦', '❤️', '👩🏽‍💻', '1️⃣']) {
            const text = 'a'.repeat(34) + symbol + ' end';
            assert.equal(context._truncate(text, 35), 'a'.repeat(34) + '...');
            assert.equal(context._previewPrefix(text, 34 + symbol.length), 'a'.repeat(34) + symbol);
        }
        assert.equal(context._searchExcerptHtml('A👩🏽‍💻B', '💻'), 'A<mark>👩🏽‍💻</mark>B');
        assert.equal(context._truncate('a'.repeat(35), 35), 'a'.repeat(35));
        const segmenter = context._graphemes;
        // Some WebKit versions report a preceding character via containing() at a valid boundary.
        const iteratorOnly = { segment: text => Array.from(segmenter.segment(text)) };
        for (const engine of [segmenter, null, iteratorOnly]) {
            context._graphemes = engine;
            assert.equal(context._truncate('a'.repeat(34) + 'X🤣!', 35), 'a'.repeat(34) + 'X...');
            for (const [text, query, expected] of [
                ['Тест🤣', '🤣', 'Тест<mark>🤣</mark>'],
                ['A🤣🤣🤣B', '🤣', 'A<mark>🤣</mark>🤣🤣B'],
                ['❤️🤣', '🤣', '❤️<mark>🤣</mark>'],
                ['Привіт🤣!', '🤣', 'Привіт<mark>🤣</mark>!'],
                ['🤣🤣🤣', '🤣', '<mark>🤣</mark>🤣🤣'],
                ['OK👩🏽‍💻!', '👩🏽‍💻', 'OK<mark>👩🏽‍💻</mark>!'],
                ['İstanbul, İzmir 🤣 фото', '🤣', 'İstanbul, İzmir <mark>🤣</mark> фото'],
                ['İX İY!', 'İy', 'İX <mark>İY</mark>!'],
                ['AİB', 'i\u0307', 'A<mark>İ</mark>B'],
                ['س\u200D🤣', '🤣', 'س\u200D<mark>🤣</mark>'],
                ['ن\u200D👩🏽‍💻', '💻', 'ن\u200D<mark>👩🏽‍💻</mark>'],
                ['Привіт World', 'ВІТ wo', 'При<mark>віт Wo</mark>rld']
            ]) assert.equal(context._searchExcerptHtml(text, query), expected);
        }
        context._graphemes = null;
        assert.equal(context._truncate('a🤣b', 2), 'a...');
        for (const symbol of ['👩🏽‍💻', '🇺🇦', '✈️', '🧑🏾', '1️⃣', '🤦🏻‍♀️', '❤️', 'а́', '🤣', '🏳️‍🌈', '👨‍👩‍👧‍👦']) {
            for (let offset = 1; offset < symbol.length; offset++) {
                const prefix = 'a'.repeat(35 - offset);
                assert.equal(context._truncate(prefix + symbol + 'Z', 35), prefix + '...');
                assert.equal(context._previewBoundary(symbol, offset, true), symbol.length);
            }
            assert.equal(context._searchExcerptHtml('A' + symbol + 'Z', Array.from(symbol).at(-1)),
                'A<mark>' + symbol + '</mark>Z');
        }
        for (const sample of ['क्षि', 'क्‍ष', 'क्a', 'a्त', 'မင်္ဂလာပါ', '한글', 'ไทย กำ', 'ກຳ']) {
            assert.deepEqual(Array.from(context._previewSegments(sample), part => part.segment),
                Array.from(segmenter.segment(sample), part => part.segment));
        }
        assert.equal(context._previewPrefix('🇺🇦🇯🇵', 6), '🇺🇦');
        assert.equal(context._searchExcerptHtml('A👩🏽‍💻Z', '🏽'), 'A<mark>👩🏽‍💻</mark>Z');
    });

    it('keeps the original text, grouped sequences and link destinations', () => {
        const { hooks, close } = loadChat();
        try {
            const render = (content) => hooks.createMessageEl(catalogMessage({ contentType: 'text', metadata: null, content }), false);
            const grouped = render('❤️😮‍💨👩🏽‍💻');
            assert.ok(grouped.classList.contains('emoji-only'));
            const content = grouped.querySelector('.chat-bubble-content');
            assert.equal(content.textContent.trim(), '❤️😮‍💨👩🏽‍💻');
            assert.deepEqual(Array.from(content.querySelectorAll('.chat-emoji-art'), node => node.textContent), ['❤️', '😮‍💨']);
            assert.equal(render('😀😀😀😀').classList.contains('emoji-only'), false);
            const link = render('Тут https://example.test/🎉');
            assert.equal(link.querySelector('a').getAttribute('href'), 'https://example.test/🎉');
        } finally { close(); }
    });
});

describe('catalog stickers and GIFs in messages', () => {
    it('renders a catalog sticker from its id, without trusting message text', () => {
        const { hooks, close } = loadChat();
        try {
            const html = hooks.renderFileAttachment(catalogMessage());
            assert.match(html, /src="\/assets\/chat-media\/stickers\/cake\.webp\?v=motion1"/);
            assert.match(html, /chat-sticker-image/);
            const el = hooks.createMessageEl(catalogMessage(), false);
            assert.equal(el.dataset.catalogMedia, 'eg-s-cake');
            assert.equal(el.dataset.catalogKind, 'sticker');
            assert.ok(el.querySelector('img.chat-sticker-image'));
        } finally { close(); }
    });

    it('renders a catalog GIF animated when motion is allowed', () => {
        const { hooks, close } = loadChat();
        try {
            const msg = catalogMessage({ contentType: 'gif', content: 'GIF «Торт»', metadata: { catalogMedia: { id: 'eg-g-cake', kind: 'gif' } } });
            const el = hooks.createMessageEl(msg, false);
            const img = el.querySelector('img.chat-attached-gif');
            assert.equal(img.getAttribute('src'), '/assets/chat-media/gifs/cake.webp?v=motion1');
            assert.equal(el.querySelector('[data-chat-media-gif]'), null);
        } finally { close(); }
    });

    it('uses the still preview until tapped when the browser requests less data', () => {
        const { window, hooks, close } = loadChat();
        try {
            Object.defineProperty(window.navigator, 'connection', { value: { saveData: true } });
            const msg = catalogMessage({ contentType: 'gif', metadata: { catalogMedia: { id: 'eg-g-cake', kind: 'gif' } } });
            const el = hooks.createMessageEl(msg, false);
            window.document.body.appendChild(el);
            const button = el.querySelector('button[data-chat-media-gif]');
            const img = button.querySelector('img');
            assert.equal(img.getAttribute('src'), '/assets/chat-media/previews/g-cake.webp?v=motion1');
            button.click();
            assert.equal(img.getAttribute('src'), '/assets/chat-media/gifs/cake.webp?v=motion1');
        } finally { close(); }
    });

    it('shows a still GIF under reduced motion and plays it on tap', () => {
        const { window, hooks, close } = loadChat({ reducedMotion: true });
        try {
            const msg = catalogMessage({ contentType: 'gif', content: 'GIF «Торт»', metadata: { catalogMedia: { id: 'eg-g-cake', kind: 'gif' } } });
            const el = hooks.createMessageEl(msg, false);
            window.document.body.appendChild(el);
            const button = el.querySelector('button[data-chat-media-gif]');
            const img = button.querySelector('img');
            assert.equal(img.getAttribute('src'), '/assets/chat-media/previews/g-cake.webp?v=motion1');
            assert.equal(button.getAttribute('aria-pressed'), 'false');

            button.click();
            assert.equal(img.getAttribute('src'), '/assets/chat-media/gifs/cake.webp?v=motion1');
            assert.equal(button.getAttribute('aria-pressed'), 'true');
            assert.match(button.getAttribute('aria-label'), /^Зупинити:/);

            button.click();
            assert.equal(img.getAttribute('src'), '/assets/chat-media/previews/g-cake.webp?v=motion1');
            assert.match(button.getAttribute('aria-label'), /^Відтворити:/);
        } finally { close(); }
    });

    it('shows a calm placeholder when a stored catalog id has no asset any more', () => {
        const { window, hooks, close } = loadChat();
        try {
            const el = hooks.createMessageEl(catalogMessage({ metadata: { catalogMedia: { id: 'eg-s-removed', kind: 'sticker' } } }), false);
            window.document.body.appendChild(el);
            const img = el.querySelector('img[data-chat-media-img]');
            assert.ok(img);
            img.dispatchEvent(new window.Event('error'));

            assert.equal(el.querySelector('img[data-chat-media-img]'), null);
            const note = el.querySelector('.chat-media-missing');
            assert.ok(note);
            assert.match(note.textContent, /недоступний/);
        } finally { close(); }
    });

    it('ignores a forged catalog id and keeps old URL and emoji messages working', () => {
        const { hooks, close } = loadChat();
        try {
            const forged = hooks.createMessageEl(catalogMessage({ metadata: { catalogMedia: { id: '../../x', kind: 'sticker' } }, content: '👍' }), false);
            assert.equal(forged.dataset.catalogMedia, undefined);

            const oldGif = hooks.createMessageEl(catalogMessage({
                contentType: 'gif', metadata: null, content: 'https://media.giphy.com/media/abc/giphy.gif'
            }), false);
            assert.ok(oldGif.querySelector('img.chat-attached-gif'));
            assert.match(oldGif.querySelector('img.chat-attached-gif').getAttribute('src'), /giphy\.com/);

            const oldSticker = hooks.createMessageEl(catalogMessage({ metadata: null, content: 'https://cdn.example/s/1.png' }), false);
            assert.ok(oldSticker.querySelector('img'));
            assert.equal(oldSticker.dataset.catalogMedia, undefined);
        } finally { close(); }
    });
});

describe('catalog media picker hooks', () => {
    const page = read('js/chat-page.js');

    it('sends a catalog id, not a URL, through the outbox', () => {
        const start = page.indexOf('function _sendCatalogMedia');
        assert.ok(start > 0);
        const body = page.slice(start, page.indexOf('function _rememberCatalogMedia', start));
        assert.match(body, /catalogMediaId:\s*pick\.id/);
        assert.doesNotMatch(body, /https?:\/\//);
    });

    it('opens the old panels unless the mediaCatalog flag is on', () => {
        assert.match(page, /_mediaPickerEnabled\(\)\s*=\s*|function _mediaPickerEnabled/);
        assert.match(page, /_chatFeatureOn\('mediaCatalog'\)/);
        assert.match(page, /if \(_mediaPickerEnabled\(\)\) \{ _toggleMediaPicker\('sticker'\)/);
        assert.match(page, /if \(_mediaPickerEnabled\(\)\) \{ _toggleMediaPicker\('gif'\)/);
    });

    it('keeps the message list preview of a sticker readable', () => {
        assert.match(page, /\^Стікер «/);
    });
});

describe('chat html and server wiring', () => {
    it('loads the picker assets with the shared version tag', () => {
        const html = read('chat.html');
        for (const asset of ['css/chat-media.css', 'js/chat-media-search.js', 'js/chat-media-picker.js']) {
            assert.match(html, new RegExp(asset.replace(/[.]/g, '\\.') + '\\?v='));
        }
        assert.ok(html.indexOf('chat-media-picker.js') < html.indexOf('chat-page.js'));
    });

    it('does not let message edits rewrite sticker or GIF content', () => {
        const service = read('services/chatService.js');
        const start = service.indexOf('async function editMessage');
        const body = service.slice(start, service.indexOf('RETURNING *', start));
        assert.match(body, /NOT IN \('gif', 'sticker', 'poll'\)/);
    });
});

describe('«Мої GIF» history', () => {
    const ownUpload = (name) => ({
        id: 601, userId: 7, channelId: 5, content: '📷 Фото', contentType: 'image',
        metadata: { file: { url: '/uploads/chat/channel-5/' + name, name, mimeType: 'image/gif', type: 'image' } }
    });
    const stored = (window) => JSON.parse(window.localStorage.getItem('pzp_chat_recent_gifs_7') || '[]');

    it('remembers an own upload and a GIPHY link, but never a built-in catalog GIF', () => {
        const { window, hooks, close } = loadChat();
        try {
            hooks.recentGifs.setUser(7);
            hooks.recentGifs.remember(ownUpload('mine.gif'));
            hooks.recentGifs.remember({ id: 602, contentType: 'gif', content: 'https://media.giphy.com/media/x/giphy.gif', metadata: { gifPreview: 'https://media.giphy.com/media/x/200.gif' } });
            hooks.recentGifs.remember(catalogMessage({ contentType: 'gif', content: 'GIF «Привіт»', metadata: { catalogMedia: { id: 'eg-g-hello', kind: 'gif' } } }));
            const list = stored(window);
            assert.equal(list.length, 2, JSON.stringify(list));
            assert.deepEqual(list.map(g => g.src || g.url), ['https://media.giphy.com/media/x/giphy.gif', '/uploads/chat/channel-5/mine.gif']);
            assert.ok(!list.some(g => /GIF «/.test(g.url || g.src)));
        } finally { close(); }
    });

    it('does not store the placeholder text of a GIF as an address', () => {
        const { window, hooks, close } = loadChat();
        try {
            hooks.recentGifs.setUser(7);
            hooks.recentGifs.remember({ id: 603, contentType: 'gif', content: 'GIF «Привіт»', metadata: null });
            hooks.recentGifs.remember({ id: 604, contentType: 'gif', content: '/not/a/gif', metadata: null });
            assert.deepEqual(stored(window), []);
        } finally { close(); }
    });

    it('ignores entries an older build left behind (relative text, foreign paths, non-http schemes)', () => {
        const { window, hooks, close } = loadChat();
        try {
            hooks.recentGifs.setUser(7);
            window.localStorage.setItem('pzp_chat_recent_gifs_7', JSON.stringify([
                { url: 'GIF «Привіт»', preview: 'GIF «Привіт»' },
                { src: 'GIF «Привіт»', name: 'x' },
                { src: '/api/auth/me', name: 'not an upload' },
                { url: 'javascript:alert(1)' },
                { src: '/uploads/chat/channel-5/ok.gif', name: 'ok.gif' },
                { url: 'https://media.giphy.com/media/x/giphy.gif', preview: 'https://media.giphy.com/media/x/200.gif' }
            ]));
            assert.deepEqual(Array.from(hooks.recentGifs.load(), g => g.src || g.url),
                ['/uploads/chat/channel-5/ok.gif', 'https://media.giphy.com/media/x/giphy.gif']);
            // Rewriting the list (a new send) drops the garbage for good.
            hooks.recentGifs.remember(ownUpload('new.gif'));
            assert.equal(stored(window).length, 3);
            assert.ok(!stored(window).some(g => /GIF «/.test(g.url || g.src || '')));
        } finally { close(); }
    });
});

it('draft artwork preserves the native message and clears on plain text', () => {
    const dom = new JSDOM('<div><textarea></textarea></div>', { runScripts: 'outside-only' });
    try {
        const { window } = dom;
        window.ResizeObserver = class { observe() {} };
        const source = read('js/chat-page.js');
        vm.runInContext('var MESSAGE_TEXT_MAX = 4000;' +
            source.slice(source.indexOf('var EMOJI_SHEETS ='), source.indexOf('    function _isOnlyEmoji')),
        dom.getInternalVMContext());
        const field = window.document.querySelector('textarea');
        field.value = '<b> 👍 ❤️';
        window._paintDraft(field);
        const layer = field.nextElementSibling;
        assert.equal(layer.getAttribute('aria-hidden'), 'true');
        assert.equal(layer.querySelector('b'), null);
        assert.equal(layer.querySelectorAll('span').length, 2);
        assert.equal(field.value, '<b> 👍 ❤️');
        field.value = 'plain';
        window._paintDraft(field);
        assert.equal(layer.hidden, true);
        assert.equal(layer.textContent, '');
    } finally {
        dom.window.close();
    }
});
