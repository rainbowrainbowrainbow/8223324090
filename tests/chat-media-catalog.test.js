'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    MEDIA_ROOT, getCatalogItem, catalogPlaceholderText, resolveCatalogMessage, listCatalogAssets
} = require('../services/chatMediaCatalog');
const { resolveClientMessageContentType } = require('../services/chatMessageContentType');
const { CHAT_PILOT_FEATURES, getChatFeatures } = require('../config/chatPilot');
const vm = require('node:vm');

// The picker is a browser script; load it into a bare sandbox to reach pathsFor().
const sandbox = { window: {}, document: { addEventListener() {} }, addEventListener() {}, console };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'chat-media-picker.js'), 'utf8'), sandbox);
const picker = sandbox.ChatMediaPicker;

describe('built-in chat media catalog', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(MEDIA_ROOT, 'catalog.json'), 'utf8'));

    it('ships 24 stickers and 12 GIFs with unique ids', () => {
        assert.equal(catalog.stickers.length, 24);
        assert.equal(catalog.gifs.length, 12);
        const all = [...catalog.stickers, ...catalog.gifs].map((item) => item.id);
        assert.equal(new Set(all).size, 36);
    });

    it('has every file and preview on disk and no absolute paths', () => {
        for (const rel of listCatalogAssets()) {
            assert.ok(!/^([a-z]:|[\\/])/i.test(rel), `absolute path: ${rel}`);
            assert.ok(fs.existsSync(path.join(MEDIA_ROOT, rel)), `missing asset: ${rel}`);
        }
        const text = fs.readFileSync(path.join(MEDIA_ROOT, 'catalog.json'), 'utf8');
        assert.doesNotMatch(text, /[A-Za-z]:\\|file:\/\//);
    });

    it('maps ids to the catalog paths deterministically', () => {
        for (const item of [...catalog.stickers, ...catalog.gifs]) {
            const paths = picker.pathsFor(item.id);
            assert.equal(paths.kind, item.id.startsWith('eg-s-') ? 'sticker' : 'gif');
            assert.ok(paths.file.endsWith('/' + item.file), `${item.id}: ${paths.file}`);
            assert.ok(paths.preview.endsWith('/' + item.preview), `${item.id}: ${paths.preview}`);
        }
    });

    it('resolves a known id to a stored message shape', () => {
        const res = resolveCatalogMessage('sticker', 'eg-s-cake');
        assert.equal(res.ok, true);
        assert.equal(res.contentType, 'sticker');
        assert.deepEqual(res.catalogMedia, { id: 'eg-s-cake', kind: 'sticker' });
        assert.equal(res.content, catalogPlaceholderText(getCatalogItem('eg-s-cake')));
        assert.match(res.content, /^Стікер «/);
        assert.match(resolveCatalogMessage('gif', 'eg-g-cake').content, /^GIF «/);
    });

    it('rejects unknown ids, urls and a wrong kind', () => {
        for (const bad of ['eg-s-nope', 'https://evil.example/x.gif', '../../etc/passwd', 'eg-x-cake', '', null, undefined, 5, {}]) {
            assert.equal(resolveCatalogMessage('sticker', bad).ok, false, String(bad));
        }
        assert.equal(resolveCatalogMessage('gif', 'eg-s-cake').ok, false);
        assert.equal(resolveCatalogMessage('sticker', 'eg-g-cake').ok, false);
        assert.equal(resolveCatalogMessage('text', 'eg-s-cake').ok, false);
    });
});

describe('external sticker links', () => {
    it('are allowed by the helper default and rejected when the route turns them off', () => {
        assert.equal(resolveClientMessageContentType('sticker', 'https://cdn.example/s/1.png'), 'sticker');
        assert.equal(resolveClientMessageContentType('sticker', 'https://cdn.example/s/1.png', { allowExternalSticker: true }), 'sticker');
        assert.equal(resolveClientMessageContentType('sticker', 'https://cdn.example/s/1.png', { allowExternalSticker: false }), null);
        assert.equal(resolveClientMessageContentType('sticker', '👍', { allowExternalSticker: false }), 'sticker');
        assert.equal(resolveClientMessageContentType('gif', 'https://media.giphy.com/media/a/giphy.gif', { allowExternalSticker: false }), 'gif');
    });
});

describe('mediaCatalog feature switch', () => {
    it('is a chat feature switch that pilot logins always have', () => {
        assert.ok(CHAT_PILOT_FEATURES.includes('mediaCatalog'));
        assert.equal(getChatFeatures({ username: 'test.manager' }).features.mediaCatalog, true);
    });
});
