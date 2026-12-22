'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'chat-page.js'), 'utf8');
const start = src.indexOf('var CHAT_WALLPAPERS = [');
const end = src.indexOf('function _applyWallpaper()');
assert.ok(start > 0 && end > start, 'wallpaper block markers found');

function load(store) {
    const ctx = {
        localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; }, key: (i) => Object.keys(store)[i], get length() { return Object.keys(store).length; } },
        document: { getElementById: () => null },
        _isAssistantDialogChannel: (c) => c.type === 'assistant',
        _currentChannel: null
    };
    vm.createContext(ctx);
    vm.runInContext(src.slice(start, end), ctx);
    return ctx;
}

test('topic keywords pick a recognisable theme', () => {
    const c = load({});
    assert.equal(c._autoWallpaper({ id: 1, name: 'Аніматори', slug: 'animators' }), 'animators');
    assert.equal(c._autoWallpaper({ id: 2, name: 'Кухня', slug: 'kuhnya' }), 'kitchen');
    assert.equal(c._autoWallpaper({ id: 3, name: 'Графік змін', slug: 'x' }), 'schedule');
    assert.equal(c._autoWallpaper({ id: 4, name: 'Свято 12.12', slug: 'event-2026-12-12-4', type: 'booking' }), 'party');
    assert.equal(c._autoWallpaper({ id: 5, name: 'Клешня', type: 'assistant' }), 'calm');
});

test('unmatched chats get a stable theme from the pool, never dino', () => {
    const c = load({});
    const ch = { id: 77, name: 'Різне', slug: 'rizne' };
    const first = c._autoWallpaper(ch);
    assert.equal(c._autoWallpaper(ch), first);
    assert.ok(c.CHAT_WALLPAPER_POOL.includes(first));
    assert.ok(!c.CHAT_WALLPAPERS.some((w) => w.id === 'dino'));
});

test('manual choice is per chat and auto resets it', () => {
    const store = {};
    const c = load(store);
    c._currentChannel = { id: 10, name: 'Кухня' };
    store.chat_wallpaper_ch_10 = 'tech';
    assert.equal(c._getWallpaper(c._currentChannel), 'tech');
    assert.equal(c._getWallpaper({ id: 11, name: 'Кухня' }), 'kitchen');
    assert.equal(c._normalizeWallpaper('dino'), 'park');
    assert.equal(c._normalizeWallpaper('nonsense'), '');
});
