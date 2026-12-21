'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIndex, normalize } = require('../js/chat-media-search');

const MEDIA = path.join(__dirname, '..', 'assets', 'chat-media');
const catalog = JSON.parse(fs.readFileSync(path.join(MEDIA, 'catalog.json'), 'utf8'));
const emoji = JSON.parse(fs.readFileSync(path.join(MEDIA, 'emoji-uk.json'), 'utf8'));
const index = createIndex({ catalog, emoji });

const ids = (query, kind) => index.searchMedia(query, kind ? { kind } : {}).map((item) => item.id);

describe('chat media Ukrainian search', () => {
    it('finds results for торт', () => {
        assert.ok(ids('торт').includes('eg-s-cake'));
        assert.ok(ids('торт').includes('eg-g-cake'));
        assert.ok(index.searchEmoji('торт').includes('🎂'));
    });

    it('finds results for дякую and its synonym спасибі', () => {
        assert.ok(ids('дякую').includes('eg-s-thanks'));
        assert.ok(ids('спасибі').includes('eg-s-thanks'));
        assert.ok(ids('спасибі').includes('eg-g-thanks'));
        assert.ok(index.searchEmoji('спасибі').includes('🙏'));
        assert.ok(index.searchEmoji('дякую').includes('🙏'));
    });

    it('finds results for кулька', () => {
        assert.ok(ids('кулька').includes('eg-s-birthday'));
        assert.ok(index.searchEmoji('кулька').includes('🎈'));
    });

    it('finds results for музика', () => {
        assert.ok(ids('музика').includes('eg-s-music'));
        assert.ok(ids('музика').includes('eg-g-music'));
        assert.ok(index.searchEmoji('музика').includes('🎵'));
    });

    it('finds results for готово', () => {
        assert.ok(ids('готово').includes('eg-s-done'));
        assert.ok(ids('готово').includes('eg-g-done'));
        assert.ok(index.searchEmoji('готово').includes('✅'));
    });

    it('finds the GIF for the two-word query де всі', () => {
        assert.ok(ids('де всі').includes('eg-g-where'));
    });

    it('can limit results to one kind', () => {
        assert.ok(ids('торт', 'gif').every((id) => id.startsWith('eg-g-')));
        assert.ok(ids('торт', 'sticker').every((id) => id.startsWith('eg-s-')));
    });

    it('ignores case, apostrophes and ґ/г differences', () => {
        assert.equal(normalize("П'ЯТЬ"), normalize('пять'));
        assert.deepEqual(ids("п'ять"), ids('пять'));
        assert.ok(ids("п'ять").includes('eg-s-five'));
        assert.deepEqual(ids('ТОРТ'), ids('торт'));
    });

    it('returns nothing for an unknown word and everything for an empty query', () => {
        assert.deepEqual(ids('зззззз'), []);
        assert.equal(ids('').length, catalog.stickers.length + catalog.gifs.length);
    });

    it('looks items up by id', () => {
        assert.equal(index.findById('eg-s-cake').file, 'stickers/cake.webp');
        assert.equal(index.findById('eg-g-cake').file, 'gifs/cake.webp');
        assert.equal(index.findById('nope'), null);
    });
});
