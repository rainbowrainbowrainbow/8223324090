'use strict';

// Rules of a chat album without a server: what the composer holds, what the grid shows and how the photos travel.
// The running app: tests/integration/chat-albums.integration.test.js and tests/browser/chat-albums-actual-app.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ChatAlbum = require('../js/chat-album');
const ChatMediaPanel = require('../js/chat-media-panel');
const filters = require('../js/chat-search-filters');
const albums = require('../services/chatAlbums');
const { linksOf } = require('../services/chatMediaList');

const file = (name, type = 'image/jpeg', size = 100) => ({ name, type, size });
const photos = (count, from = 1) => Array.from({ length: count }, (_, i) => file(`photo-${from + i}.jpg`));
const small = () => '';
const names = pending => ChatAlbum.filesOf(pending).map(one => one.name);

describe('what the composer holds', () => {
    it('one photo is a file, several are an album in the order of choice', () => {
        const one = photos(1);
        assert.equal(ChatAlbum.pick(null, one, small).pending, one[0]);
        const many = ChatAlbum.pick(null, photos(5), small);
        assert.equal(many.pending.name, '5 фото');
        assert.deepEqual(names(many.pending), ['photo-1.jpg', 'photo-2.jpg', 'photo-3.jpg', 'photo-4.jpg', 'photo-5.jpg']);
        assert.deepEqual(many.notes, []);
    });

    it('photos join the photos that are there, up to ten, and says what was left out', () => {
        const first = ChatAlbum.pick(null, photos(8), small).pending;
        const more = ChatAlbum.pick(first, photos(4, 9), small);
        assert.equal(names(more.pending).length, 10);
        assert.match(more.notes.join(' '), /до 10 фото\. Не додано: 2/);
    });

    it('a document takes the place of the photos and is never lost without a word', () => {
        const pdf = file('План.pdf', 'application/pdf');
        assert.equal(ChatAlbum.pick(photos(1)[0], [pdf], small).pending, pdf);
        const mixed = ChatAlbum.pick(null, [...photos(2), pdf], small);
        assert.equal(mixed.pending.name, '2 фото');
        assert.match(mixed.notes[0], /Не додано: «План\.pdf»/);
        const documents = ChatAlbum.pick(null, [pdf, file('Меню.docx', '')], small);
        assert.equal(documents.pending, pdf);
        assert.match(documents.notes[0], /лише «План\.pdf»/);
        assert.equal(ChatAlbum.pick(pdf, photos(1), small).pending.name, 'photo-1.jpg');
    });

    it('a photo over the limit is named and the rest stays', () => {
        const picked = ChatAlbum.pick(null, photos(3), one => (one.name === 'photo-2.jpg' ? 'Файл завеликий.' : ''));
        assert.deepEqual(names(picked.pending), ['photo-1.jpg', 'photo-3.jpg']);
        assert.match(picked.notes[0], /«photo-2\.jpg»: Файл завеликий/);
        const current = photos(1)[0];
        assert.equal(ChatAlbum.pick(current, photos(1, 5), () => 'Файл завеликий.').pending, current);
    });

    it('a format the server does not keep as a picture is not put into an album', () => {
        assert.equal(ChatAlbum.isPhoto(file('IMG_1.HEIC', 'image/heic')), false);
        assert.equal(ChatAlbum.isPhoto(file('logo.svg', 'image/svg+xml')), false);
        assert.equal(ChatAlbum.isPhoto(file('a.webp', 'image/webp')), true);
    });
});

describe('an album in the feed', () => {
    const helpers = {
        esc: value => String(value).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`),
        safeUrl: url => (/^(\/|https?:)/.test(url) ? url : ''), isPrivate: url => url.startsWith('/uploads/chat/')
    };

    it('older messages with one photo are not albums', () => {
        assert.deepEqual(ChatAlbum.photosOf(null), []);
        assert.deepEqual(ChatAlbum.photosOf({ file: { url: '/uploads/chat/a.jpg' } }), []);
    });

    it('draws every photo through the private loader and escapes names', () => {
        const html = ChatAlbum.gridHtml([{ url: '/uploads/chat/channels/5/album-x-0.jpg', name: '"><script>' }, { url: 'javascript:alert(1)', name: 'b.jpg' }], helpers);
        assert.match(html, /data-count="2"/);
        assert.match(html, /data-chat-private-src="\/uploads\/chat\/channels\/5\/album-x-0\.jpg"[^>]*data-album-photo="album-x-0\.jpg"/);
        assert.doesNotMatch(html, /<script>|javascript:/);
    });

    it('tells the stand-in text from a caption', () => {
        for (const text of ['📷 Фото', '📷 5 фото', '📷 10 фото']) assert.equal(ChatAlbum.isPlaceholder(text), true, text);
        for (const text of ['5 фото', '📷 5 фото зі свята', 'Фото']) assert.equal(ChatAlbum.isPlaceholder(text), false, text);
        assert.equal(albums.albumPlaceholder(5), '📷 5 фото');
        assert.equal(albums.albumPlaceholder(1), '📷 Фото');
    });
});

describe('the way of an album to the server', () => {
    const missing = parts => Object.assign(new Error('parts'), { status: 409, code: 'album_parts_missing', payload: { missing: parts } });
    function server({ failOn = null, arrived = new Set(), loseAnswer = false } = {}) {
        const log = [];
        const state = { sent: null };
        return {
            log, state, arrived,
            upload: async index => {
                log.push(index);
                if (index === failOn) { failOn = null; throw new Error('Upload network error'); }
                arrived.add(index);
            },
            commit: async count => {
                log.push('commit');
                if (state.sent) return state.sent;
                const lost = Array.from({ length: count }, (_, i) => i).filter(i => !arrived.has(i));
                if (lost.length) throw missing(lost);
                state.sent = { id: 77 };
                if (loseAnswer) { loseAnswer = false; return null; }
                return state.sent;
            }
        };
    }
    const deliver = (to, count, resumed) => ChatAlbum.deliver({ count, resumed, upload: to.upload, commit: () => to.commit(count) });

    it('sends every photo once and then the message', async () => {
        const to = server();
        assert.deepEqual(await deliver(to, 3, false), { id: 77 });
        assert.deepEqual(to.log, [0, 1, 2, 'commit']);
    });

    it('after a break on the third photo sends only what is missing', async () => {
        const to = server({ failOn: 2 });
        await assert.rejects(deliver(to, 5, false), /network/);
        assert.equal(to.state.sent, null, 'nobody sees half an album');
        to.log.length = 0;
        assert.deepEqual(await deliver(to, 5, true), { id: 77 });
        assert.deepEqual(to.log, ['commit', 2, 3, 4, 'commit']);
    });

    it('a lost answer never makes a second message', async () => {
        const to = server({ loseAnswer: true });
        await assert.rejects(deliver(to, 2, false), /Немає відповіді/);
        to.log.length = 0;
        assert.deepEqual(await deliver(to, 2, true), { id: 77 });
        assert.deepEqual(to.log, ['commit']);
    });

    it('a refusal goes to the person as it is, and endless loss stays a retry', async () => {
        const refused = Object.assign(new Error('Повідомлення видалене'), { status: 400, code: 'reply_unavailable' });
        await assert.rejects(ChatAlbum.deliver({ count: 2, upload: async () => {}, commit: async () => { throw refused; } }), error => error === refused);
        await assert.rejects(ChatAlbum.deliver({ count: 2, upload: async () => {}, commit: async () => { throw missing([1]); } }),
            error => error.status === undefined);
    });
});

describe('album keys on the server', () => {
    it('are the same for a retry and differ by person, album and place', () => {
        const key = albums.albumPhotoKey(5, 7, 'album-1', 0, 'Фото зі свята.JPG');
        assert.match(key, /^channels\/5\/album-[0-9a-f]{40}-0\.jpg$/);
        assert.equal(albums.albumPhotoKey(5, 7, 'album-1', 0, 'other.jpg'), key);
        for (const other of [[5, 8, 'album-1', 0], [5, 7, 'album-2', 0], [5, 7, 'album-1', 1]]) {
            assert.notEqual(albums.albumPhotoKey(...other, 'a.jpg'), key);
        }
        assert.throws(() => albums.albumPhotoKey(5, 7, 'album-1', 0, 'plan.pdf'), { code: 'album_photos_only' });
    });

    it('accept two to ten named photos and places from 0 to 9', () => {
        assert.deepEqual(albums.readAlbumNames([{ name: ' a.jpg ' }, { name: 'b.jpg' }]), ['a.jpg', 'b.jpg']);
        for (const bad of [null, [], [{ name: 'a.jpg' }], Array(11).fill({ name: 'a.jpg' }), [{ name: 'a.jpg' }, {}]]) {
            assert.throws(() => albums.readAlbumNames(bad), { statusCode: 400 });
        }
        assert.deepEqual(['0', '9', '10', '-1', '', 'x', undefined].map(albums.readAlbumIndex), [0, 9, null, null, null, null, null]);
    });
});

describe('«Медіа» and the search filters', () => {
    it('takes addresses out of a text without the punctuation after them', () => {
        assert.deepEqual(linksOf('Меню: https://a.example/menu, і (https://b.example/x). Ще https://a.example/menu'),
            ['https://a.example/menu', 'https://b.example/x']);
        assert.deepEqual(linksOf('https://uk.example/Свято_(Київ)'), ['https://uk.example/Свято_(Київ)']);
        assert.deepEqual(linksOf(null), []);
    });

    it('never makes an address out of something else and escapes names', () => {
        const helpers = { safeUrl: url => (/^(\/|https?:)/.test(url) ? url : ''), fileSize: size => size + ' Б' };
        const item = { messageId: 1, authorName: '<b>', createdAt: '2026-12-29T10:00:00Z' };
        assert.equal(ChatMediaPanel.linksHtml({ ...item, links: ['javascript:alert(1)'] }, helpers), '');
        const html = ChatMediaPanel.fileHtml({ ...item, files: [{ url: '/uploads/chat/a.pdf', name: '<img src=x>', size: 5 }] }, helpers);
        assert.match(html, /data-chat-private-url="\/uploads\/chat\/a\.pdf"/);
        assert.doesNotMatch(html, /<img|<b>/);
    });

    it('counts days by the Kyiv calendar', () => {
        const lateEvening = new Date('2026-12-28T22:30:00Z'); // 00:30 on the 29th in Kyiv
        assert.equal(filters.toQuery({ person: '', period: 'today' }, lateEvening), '&date_from=2026-12-29');
        assert.equal(filters.toQuery({ person: 'o.k', period: 'week' }, lateEvening), '&from_user=o.k&date_from=2026-12-23');
        assert.equal(filters.toQuery({ period: 'custom', from: '2026-12-20', to: '2026-12-10' }, lateEvening), '&date_from=2026-12-10&date_to=2026-12-20');
        assert.equal(filters.toQuery({ person: '', period: '' }, lateEvening), '');
    });
});
