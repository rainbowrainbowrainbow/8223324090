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

    it('ships 38 current stickers, 3 historical variants and 20 animations with unique ids', () => {
        assert.equal(catalog.stickers.length, 41);
        assert.equal(catalog.gifs.length, 20);
        const all = [...catalog.stickers, ...catalog.gifs].map((item) => item.id);
        assert.equal(new Set(all).size, 61);
    });

    it('keeps historical sticker IDs, labels and asset paths separate from the new stars', () => {
        const replacements = catalog.stickers.filter(item => item.replaces);
        assert.equal(replacements.length, 3);
        for (const key of ['thanks', 'done', 'rush']) {
            const oldId = 'eg-s-' + key;
            const currentId = 'eg-s-gloss-' + key;
            const old = resolveCatalogMessage('sticker', oldId);
            const current = resolveCatalogMessage('sticker', currentId);
            assert.equal(current.item.replaces, oldId);
            assert.equal(old.content, current.content);
            assert.equal(old.item.file, 'stickers/' + key + '.webp');
            assert.equal(current.item.file, 'stickers/gloss-' + key + '.webp');
            assert.equal(old.catalogMedia.id, oldId);
            assert.equal(current.catalogMedia.id, currentId);
        }
    });

    it('has every file and preview on disk and no absolute paths', () => {
        for (const rel of listCatalogAssets()) {
            assert.ok(!/^([a-z]:|[\\/])/i.test(rel), `absolute path: ${rel}`);
            assert.ok(fs.existsSync(path.join(MEDIA_ROOT, rel)), `missing asset: ${rel}`);
        }
        const text = fs.readFileSync(path.join(MEDIA_ROOT, 'catalog.json'), 'utf8');
        assert.doesNotMatch(text, /[A-Za-z]:\\|file:\/\//);
    });

    it('ships animated WebP only for full GIF entries, with still previews', () => {
        for (const item of [...catalog.stickers, ...catalog.gifs]) {
            for (const rel of [item.file, item.preview]) {
                const bytes = fs.readFileSync(path.join(MEDIA_ROOT, rel));
                assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', rel);
                const animated = bytes.toString('ascii', 12, 16) === 'VP8X' && Boolean(bytes[20] & 2);
                assert.equal(animated, rel.startsWith('gifs/'), rel);
                if (animated) assert.ok(bytes[20] & 0x10, rel + ' must have alpha');
            }
        }
    });

    it('has one sprite cell per picker emoji and no missing sheets', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'chat-page.js'), 'utf8');
        const data = vm.runInNewContext(source.slice(source.indexOf('var EMOJI_DATA ='), source.indexOf('var _emojiCells =')) +
            '({ categories: EMOJI_DATA, sheets: EMOJI_SHEETS, labels: REACTION_LABELS, quick: ROW_REACTIONS, featuredEmoji: FEATURED_EMOJI, reactions: QUICK_REACTIONS })');
        const groups = data.sheets.map(([, symbols]) => symbols.split(' '));
        const featured = groups.slice(0, 6).flat();
        assert.deepEqual(groups.slice(0, 4).flat().slice(0, 22), data.reactions);
        assert.equal(Object.keys(data.featuredEmoji).length, 32);
        assert.equal(new Set(data.reactions).size, 22);
        assert.equal(data.quick.join(' '), '👍 👎 ❤️ 😂 🙂 🙏');
        for (const symbol of '👍 ❤️ 😂 🔥 👀 ✅ 👎 😏 😒 😬 👏 🎉 🫡 🚀 🪄 🏆 ☕ 🙏 🙂 😮 😢 🤝'.split(' ')) assert.ok(data.reactions.includes(symbol), symbol);
        assert.equal(data.featuredEmoji['👎'], 'Не подобається');
        for (const symbol of Object.keys(data.featuredEmoji)) assert.ok(featured.includes(symbol), symbol);
        for (const symbol of data.reactions) assert.ok(data.labels[symbol], symbol);
        const cells = new Set();
        data.sheets.forEach(([hash], i) => {
            const row = groups[i];
            assert.ok(row.length > 0 && row.length <= 6);
            const bytes = fs.readFileSync(path.join(MEDIA_ROOT, 'emoji', hash + '.webp'));
            assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0, 12), hash);
            assert.ok(bytes.length < 30000, 'Keep each emoji strip under 30 KB');
            assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
            for (const emoji of row) {
                assert.ok(!cells.has(emoji), emoji);
                cells.add(emoji);
            }
        });
        assert.deepEqual(cells, new Set(Object.values(data.categories).flat()));
    });

    it('keeps mapped emoji inside their six-column sprite cells', async () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'chat-page.js'), 'utf8');
        const { sheets, cells } = vm.runInNewContext(source.slice(source.indexOf('var EMOJI_SHEETS ='),
            source.indexOf('function _loadEmojiSheet')) + '({ sheets: EMOJI_SHEETS, cells: _emojiCells })');
        const sharp = require('sharp');
        for (const [sheet, [hash, symbols]] of sheets.entries()) {
            const { data, info } = await sharp(path.join(MEDIA_ROOT, 'emoji', hash + '.webp'))
                .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
            const size = info.height;
            assert.equal(info.width, size * 6, hash);
            const used = new Set();
            for (const symbol of symbols.split(' ')) {
                const cell = cells.get(symbol.replace(/\uFE0F/g, ''));
                assert.equal(cell.sheet, sheet, symbol);
                assert.ok(Number.isInteger(cell.x) && cell.x >= 0 && cell.x < 6 && !used.has(cell.x), symbol);
                used.add(cell.x);
                const alpha = (x, y) => data[(y * info.width + cell.x * size + x) * 4 + 3];
                for (let i = 0; i < size; i++) {
                    // Ignore faint compression noise. A clipped neighbour or opaque bar must fail.
                    assert.ok(Math.max(alpha(0, i), alpha(size - 1, i), alpha(i, 0), alpha(i, size - 1)) < 128,
                        hash + ' ' + symbol + ' touches the cell edge');
                }
            }
        }
    });

    it('maps ids to the catalog paths deterministically', () => {
        for (const item of [...catalog.stickers, ...catalog.gifs]) {
            const paths = picker.pathsFor(item.id);
            assert.equal(paths.kind, item.id.startsWith('eg-s-') ? 'sticker' : 'gif');
            const version = '?v=motion1';
            assert.equal(paths.file, '/assets/chat-media/' + item.file + version);
            assert.equal(paths.preview, '/assets/chat-media/' + item.preview + version);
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
