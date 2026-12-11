'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { buildStickerPackList } = require('../services/chatStickerPacks');

const ROOT = path.join(__dirname, '..');
const chatRouteSource = fs.readFileSync(path.join(ROOT, 'routes/chat.js'), 'utf8');

describe('chat sticker packs', () => {
    it('returns only packs that contain stickers', () => {
        const packs = [
            { id: 1, name: 'Парк Закревського', description: 'seeded', cover_url: null, is_default: true },
            { id: 2, name: 'Свята', description: null, cover_url: '/c.png', is_default: false }
        ];
        const stickers = [
            { id: 10, pack_id: 2, emoji: '🎉', url: '/s/10.png', alt_text: 'Свято' },
            { id: 11, pack_id: 2, emoji: '🎂', url: '/s/11.png', alt_text: 'Торт' }
        ];
        assert.deepEqual(buildStickerPackList(packs, stickers), [{
            id: 2,
            name: 'Свята',
            description: null,
            coverUrl: '/c.png',
            isDefault: false,
            stickers: [
                { id: 10, emoji: '🎉', url: '/s/10.png', altText: 'Свято' },
                { id: 11, emoji: '🎂', url: '/s/11.png', altText: 'Торт' }
            ]
        }]);
    });

    it('returns an empty list instead of a fallback pack when no pack has stickers', () => {
        assert.deepEqual(buildStickerPackList([{ id: 1, name: 'Порожній', is_default: true }], []), []);
        assert.deepEqual(buildStickerPackList([], []), []);
        assert.deepEqual(buildStickerPackList(undefined, undefined), []);
    });

    it('route uses the filtered list and has no dino fallback pack', () => {
        const start = chatRouteSource.indexOf("router.get('/stickers'");
        const end = chatRouteSource.indexOf('// GIF SEARCH', start);
        const handler = chatRouteSource.slice(start, end);
        assert.ok(start > 0 && end > start);
        assert.match(handler, /buildStickerPackList\(packs\.rows, stickers\.rows\)/);
        assert.doesNotMatch(handler, /id: 0|Дино|🦕/);
    });
});

describe('chat status rendering', () => {
    function loadHooks() {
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
        const context = dom.getInternalVMContext();
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ui.js'), 'utf8'), context, { filename: 'js/ui.js' });
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chat-page.js'), 'utf8'), context, { filename: 'js/chat-page.js' });
        return { hooks: window.__chatRenderSafetyHooks, close: () => window.close() };
    }

    it('strips leading decorative emoji from saved statuses', () => {
        const { hooks, close } = loadHooks();
        try {
            const plain = hooks.plainStatusText;
            assert.equal(plain('🎉 На святі'), 'На святі');
            assert.equal(plain('☕️Перерва'), 'Перерва');
            assert.equal(plain('👩🏽‍💻 Працюю'), 'Працюю');
            assert.equal(plain('🇺🇦 Вдома'), 'Вдома');
            assert.equal(plain('На дзвінку'), 'На дзвінку');
            assert.equal(plain('2 години на виїзді 🚗'), '2 години на виїзді 🚗');
            assert.equal(plain('🎉'), '');
            assert.equal(plain(null), '');
        } finally {
            close();
        }
    });
});
