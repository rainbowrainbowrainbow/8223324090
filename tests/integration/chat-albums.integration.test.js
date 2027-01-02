'use strict';

// Albums, «Медіа» and the search filters against the running app and a disposable database. All people are invented.
// Run: npm run test:integration:chat-albums (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { createEventCardFixture, pause } = require('../helpers/chat-event-cards-fixture');

const paint = (n, format = 'jpeg') => sharp({ create: { width: 60, height: 40, channels: 3, background: { r: (n * 47) % 255, g: (n * 91) % 255, b: 120 } } })
    .toFormat(format).toBuffer();

test('chat albums', async t => {
    const f = await createEventCardFixture(['manager', 'waiter', 'cook', 'security']);
    const { db, api, general, headers, origin } = f;
    t.after(() => db.end());
    const people = Object.fromEntries(f.actors.map(actor => [actor.role, actor]));
    const { manager, waiter, cook, security } = people;
    let serial = 0;
    const newKey = () => `album-test-${++serial}-${f.suffix}`;
    const newChannel = async (members, extra = '') => {
        const { rows: [row] } = await db.query(`INSERT INTO chat_channels (slug, name, is_default, type${extra ? ', is_announce' : ''})
            VALUES ($1, 'Synthetic album chat', false, 'general'${extra ? ', true' : ''}) RETURNING id`, [`albums-${++serial}-${f.suffix}`]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [row.id, person.id]);
        return row.id;
    };
    const form = async (person, url, fields, name, bytes, type = 'image/jpeg') => {
        const body = new FormData();
        for (const [key, value] of Object.entries(fields)) body.append(key, String(value));
        body.append('file', new Blob([bytes], { type }), name);
        const response = await fetch(origin + url, { method: 'POST', headers: headers(person), body });
        return { status: response.status, data: await response.json().catch(() => null) };
    };
    const part = async (person, channelId, key, index, { name = `Фото ${index + 1}.jpg`, bytes, type } = {}) =>
        form(person, `/api/chat/channels/${channelId}/album-photos`, { clientMessageId: key, index }, name, bytes || await paint(index), type);
    const commit = (person, channelId, key, count, extra = {}) => api(person, 'POST', `/api/chat/channels/${channelId}/albums`,
        { clientMessageId: key, files: Array.from({ length: count }, (_, i) => ({ name: `Фото ${i + 1}.jpg` })), ...extra });
    const album = async (person, channelId, count, extra, key = newKey()) => {
        for (let i = 0; i < count; i += 1) assert.equal((await part(person, channelId, key, i)).status, 200);
        const sent = await commit(person, channelId, key, count, extra);
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        return sent.data;
    };
    const open = async (person, url) => (await fetch(origin + url.replace('/uploads/chat/', '/api/chat/uploads/'), { headers: headers(person) })).status;
    const blobs = async channelId => (await db.query('SELECT storage_key, message_id FROM chat_upload_blobs WHERE channel_id = $1 ORDER BY id', [channelId])).rows;
    const say = async (person, channelId, content, extra = {}) => {
        await pause(1100); // the server takes one text per person per moment
        const answer = await api(person, 'POST', `/api/chat/channels/${channelId}/messages`, { content, ...extra });
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        return answer.data;
    };
    const count = async channelId => (await db.query('SELECT count(*)::int AS n FROM chat_messages WHERE channel_id = $1', [channelId])).rows[0].n;
    const media = async (person, channelId, kind, before) => api(person, 'GET', `/api/chat/channels/${channelId}/media?kind=${kind}${before ? '&before=' + before : ''}`);

    await t.test('two, five and ten photos are one message, one unread and one search result', async () => {
        const channel = await newChannel([manager, waiter]);
        for (const size of [2, 5, 10]) {
            const sent = await album(manager, channel, size, { caption: `SYNTHETIC_ALBUM_${size}` });
            assert.equal(sent.contentType, 'image');
            assert.equal(sent.metadata.album.length, size);
            assert.deepEqual(sent.metadata.album.map(photo => photo.name), Array.from({ length: size }, (_, i) => `Фото ${i + 1}.jpg`));
            assert.deepEqual(sent.metadata.file, sent.metadata.album[0], 'an older page still shows the first photo');
            for (const photo of sent.metadata.album) assert.equal(await open(waiter, photo.url), 200);
            assert.equal(await open(cook, sent.metadata.album[1].url), 404, 'another person cannot open it');
            const found = (await api(waiter, 'GET', `/api/chat/search?q=SYNTHETIC_ALBUM_${size}&channel_id=${channel}`)).data;
            assert.deepEqual(found.map(item => item.id), [sent.id]);
        }
        assert.equal(await count(channel), 3);
        const row = (await api(waiter, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === channel);
        assert.equal(row.unreadCount, 3);
        const plain = await album(manager, channel, 2);
        assert.equal(plain.content, '📷 2 фото');
    });

    await t.test('a break on the third photo: nobody sees half an album, the retry sends the rest, twice is once', async () => {
        const channel = await newChannel([manager, waiter]);
        const key = newKey();
        await part(manager, channel, key, 0);
        await part(manager, channel, key, 1);
        assert.equal(await count(channel), 0);
        const staged = await blobs(channel);
        assert.equal(staged.length, 2);
        assert.equal(await open(manager, '/uploads/chat/' + staged[0].storage_key), 404, 'a waiting photo has no address for anyone');
        const early = await commit(manager, channel, key, 5);
        assert.equal(early.status, 409);
        assert.equal(early.data.code, 'album_parts_missing');
        assert.deepEqual(early.data.missing, [2, 3, 4]);
        assert.equal(await count(channel), 0);
        assert.deepEqual((await blobs(channel)).map(row => row.message_id), [null, null], 'a refused message keeps nothing for itself');
        await part(manager, channel, key, 1); // the answer about the second photo was lost: it comes again
        for (const index of [2, 3, 4]) await part(manager, channel, key, index);
        const answers = await Promise.all([1, 2, 3, 4].map(() => commit(manager, channel, key, 5)));
        assert.deepEqual(answers.map(one => one.status).sort(), [200, 200, 200, 201]);
        assert.equal(new Set(answers.map(one => one.data.id)).size, 1);
        assert.equal(await count(channel), 1);
        // A late copy of a photo must not take it away from the message.
        const late = await part(manager, channel, key, 0, { bytes: await paint(99) });
        assert.deepEqual(late.data, { index: 0, sent: true });
        assert.equal((await blobs(channel)).length, 5);
        assert.ok((await blobs(channel)).every(row => row.message_id === answers[0].data.id));
        assert.equal(await open(waiter, answers[0].data.metadata.album[0].url), 200);
    });

    await t.test('photos of one person never get into the album of another', async () => {
        const channel = await newChannel([manager, waiter]);
        const key = newKey();
        await part(manager, channel, key, 0);
        await part(manager, channel, key, 1);
        assert.deepEqual((await commit(waiter, channel, key, 2)).data.missing, [0, 1]);
    });

    await t.test('refuses what is not a photo, strangers, a closed channel and a dead quote', async () => {
        const channel = await newChannel([manager, waiter]);
        const key = newKey();
        assert.equal((await part(cook, channel, key, 0)).status, 403);
        assert.equal((await commit(cook, channel, key, 2)).status, 403);
        const pdf = await part(manager, channel, key, 0, { name: 'plan.pdf', bytes: Buffer.from('%PDF-1.4'), type: 'application/pdf' });
        assert.equal(pdf.data.code, 'album_photos_only');
        const broken = await part(manager, channel, key, 0, { bytes: Buffer.from('not a picture') });
        assert.equal(broken.status, 400);
        assert.equal((await part(manager, channel, key, 10)).status, 400);
        assert.equal((await part(manager, channel, '', 0)).status, 400);
        assert.equal((await commit(manager, channel, key, 1)).data.code, 'album_size');
        assert.equal((await commit(manager, channel, key, 11)).data.code, 'album_size');
        const announce = await newChannel([waiter], 'announce');
        assert.equal((await part(waiter, announce, key, 0)).status, 403);
        assert.equal((await commit(waiter, announce, key, 2)).status, 403);
        const quoted = await say(manager, channel, 'SYNTHETIC quoted');
        await part(waiter, channel, key, 0);
        await part(waiter, channel, key, 1);
        await api(manager, 'DELETE', '/api/chat/messages/' + quoted.id);
        assert.equal((await commit(waiter, channel, key, 2, { replyTo: quoted.id })).data.code, 'reply_unavailable');
        assert.equal((await commit(waiter, channel, key, 2)).status, 201, 'the same photos go without the quote');
    });

    await t.test('reply, reaction and pin take the album as one message', async () => {
        const channel = await newChannel([manager, waiter]);
        const first = await say(manager, channel, 'SYNTHETIC question');
        const sent = await album(manager, channel, 3, { caption: 'SYNTHETIC caption', replyTo: first.id });
        assert.equal(sent.replyTo, first.id);
        const answer = await say(waiter, channel, 'SYNTHETIC answer', { replyTo: sent.id });
        assert.equal(answer.replyContent, 'SYNTHETIC caption');
        assert.equal((await api(waiter, 'POST', `/api/chat/messages/${sent.id}/reactions`, { emoji: '👍' })).status, 200);
        assert.equal((await api(manager, 'POST', `/api/chat/channels/${channel}/pinned`, { messageId: sent.id })).status, 200);
        assert.deepEqual((await api(waiter, 'GET', `/api/chat/channels/${channel}/pinned`)).data.map(item => item.id), [sent.id]);
        const edited = await api(manager, 'PUT', '/api/chat/messages/' + sent.id, { content: 'SYNTHETIC new caption' });
        assert.equal(edited.data.metadata.album.length, 3, 'a new caption keeps the photos');
    });

    await t.test('one photo goes, the message stays; the last one is an ordinary photo', async () => {
        const channel = await newChannel([manager, waiter]);
        const sent = await album(waiter, channel, 3);
        const name = photo => encodeURIComponent(photo.storageKey.split('/').pop());
        const remove = (person, photo) => api(person, 'DELETE', `/api/chat/messages/${sent.id}/photos/${name(photo)}`);
        const [a, b, c] = sent.metadata.album;
        assert.equal((await remove(cook, a)).status, 403);
        const { rows: [cursor] } = await db.query('SELECT LOCALTIMESTAMP::text AS now');
        const two = await remove(waiter, a);
        assert.equal(two.status, 200);
        assert.equal(two.data.content, '📷 2 фото');
        assert.deepEqual(two.data.metadata.album.map(photo => photo.url), [b.url, c.url]);
        assert.equal(two.data.metadata.file.url, b.url);
        assert.equal(await open(manager, a.url), 404);
        assert.equal(await open(manager, b.url), 200);
        const changes = await api(manager, 'GET', `/api/chat/channels/${channel}/changes?afterSeq=${sent.seq}&since=${encodeURIComponent(cursor.now)}`);
        assert.equal(changes.data.changed.find(item => item.id === sent.id)?.metadata.album.length, 2, 'whoever was offline learns about it');
        assert.equal((await remove(waiter, a)).status, 403, 'it is already gone');
        const both = await Promise.all([remove(waiter, b), remove(waiter, c)]);
        assert.deepEqual(both.map(one => one.status).sort(), [200, 403], 'two devices cannot leave an empty message');
        const last = both.find(one => one.status === 200).data;
        assert.equal(last.metadata.album, undefined);
        assert.equal(last.content, '📷 Фото');
        assert.equal(await open(manager, last.metadata.file.url), 200);
    });

    await t.test('a colleague cannot take a photo out, a moderator can', async () => {
        const channel = await newChannel([manager, waiter, f.root]);
        const sent = await album(manager, channel, 3, { caption: 'SYNTHETIC keep' });
        const path = `/api/chat/messages/${sent.id}/photos/` + encodeURIComponent(sent.metadata.album[1].storageKey.split('/').pop());
        assert.equal((await api(waiter, 'DELETE', path)).status, 403);
        const removed = await api(f.root, 'DELETE', path);
        assert.equal(removed.status, 200);
        assert.equal(removed.data.content, 'SYNTHETIC keep');
    });

    await t.test('deleting the message deletes every photo', async () => {
        const channel = await newChannel([manager, waiter]);
        const sent = await album(manager, channel, 4);
        assert.equal((await api(manager, 'DELETE', '/api/chat/messages/' + sent.id)).status, 200);
        assert.deepEqual(await blobs(channel), []);
        for (const photo of sent.metadata.album) assert.equal(await open(manager, photo.url), 404);
    });

    await t.test('forwarding copies the whole album for people who are not in the first chat', async () => {
        const from = await newChannel([manager, waiter]);
        const to = await newChannel([waiter, cook]);
        const sent = await album(manager, from, 4, { caption: 'SYNTHETIC forwarded' });
        const key = newKey();
        const forward = () => api(waiter, 'POST', `/api/chat/messages/${sent.id}/forward`, { channelId: to, clientMessageId: key });
        const copy = await forward();
        assert.equal(copy.status, 201, JSON.stringify(copy.data));
        assert.equal((await forward()).data.id, copy.data.id);
        assert.equal(await count(to), 1);
        assert.equal(copy.data.content, 'SYNTHETIC forwarded');
        assert.ok(copy.data.metadata.forwarded);
        assert.deepEqual(copy.data.metadata.album.map(photo => photo.name), sent.metadata.album.map(photo => photo.name));
        await api(manager, 'DELETE', '/api/chat/messages/' + sent.id);
        for (const photo of copy.data.metadata.album) {
            assert.equal(await open(cook, photo.url), 200, 'the copy lives on its own');
            assert.equal(await open(manager, photo.url), 404);
        }
        assert.equal((await api(waiter, 'POST', `/api/chat/messages/${sent.id}/forward`, { channelId: to })).status, 404);
    });

    await t.test('«Медіа» shows photos, files and links of this conversation only, page by page', async () => {
        const channel = await newChannel([manager, waiter]);
        const upload = (name, bytes, type) => form(manager, `/api/chat/channels/${channel}/upload`, {}, name, bytes, type);
        const sent = await album(manager, channel, 3);
        assert.equal((await upload('Одне фото.png', await paint(5, 'png'), 'image/png')).status, 201);
        assert.equal((await upload('Список гостей.txt', Buffer.from('synthetic'), 'text/plain')).status, 201);
        assert.equal((await upload('voice-1.webm', Buffer.from('synthetic'), 'audio/webm')).status, 201);
        assert.equal((await upload('Мінус.mp3', Buffer.from('synthetic'), 'audio/mpeg')).status, 201);
        await say(manager, channel, 'SYNTHETIC https://example.com/menu, глянь');
        await say(manager, channel, 'SYNTHETIC no address');
        const photos = (await media(waiter, channel, 'photos')).data;
        assert.deepEqual(photos.items.map(item => item.files.length), [1, 3], 'newest first, an album is whole');
        assert.equal(photos.nextBefore, null);
        assert.deepEqual((await media(waiter, channel, 'files')).data.items.flatMap(item => item.files.map(file => file.name)), ['Мінус.mp3', 'Список гостей.txt']);
        const links = (await media(waiter, channel, 'links')).data;
        assert.deepEqual(links.items.map(item => item.links), [['https://example.com/menu']]);
        assert.deepEqual(Object.keys(photos.items[0].files[0]).sort(), ['mimeType', 'name', 'size', 'url'], 'no storage details');
        assert.equal((await media(cook, channel, 'photos')).status, 403);
        assert.equal((await media(waiter, channel, 'secrets')).status, 400);
        assert.equal((await media(waiter, channel, 'photos', '1;drop')).status, 400);

        // Deleted, planned and vanished messages are not a way around.
        await api(manager, 'DELETE', '/api/chat/messages/' + sent.id);
        await db.query("UPDATE chat_messages SET expires_at = NOW() - INTERVAL '1 minute' WHERE channel_id = $1 AND content LIKE '%Список%'", [channel]);
        await db.query("UPDATE chat_messages SET is_scheduled = true WHERE channel_id = $1 AND content LIKE '%example.com%'", [channel]);
        assert.equal((await media(waiter, channel, 'photos')).data.items.length, 1);
        assert.deepEqual((await media(waiter, channel, 'files')).data.items.map(item => item.files[0].name), ['Мінус.mp3']);
        assert.deepEqual((await media(waiter, channel, 'links')).data.items, []);

        const long = await newChannel([manager]);
        await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content) SELECT $1, $2, n, 'https://example.com/' || n FROM generate_series(1, 65) n`, [long, manager.id]);
        const seen = [];
        let before = null;
        for (let page = 0; page < 3; page += 1) {
            const { data } = await media(manager, long, 'links', before);
            seen.push(...data.items.map(item => item.seq));
            before = data.nextBefore;
        }
        assert.equal(before, null);
        assert.deepEqual(seen, Array.from({ length: 65 }, (_, i) => 65 - i));
    });

    await t.test('what a limited card hides stays out of «Медіа» and of the search by filters', async () => {
        const { rows: [root] } = await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata)
            VALUES ($1, $2, next_chat_seq($1), 'SYNTHETIC card https://example.com/card', '{"card":{"id":1}}') RETURNING id`, [general.id, manager.id]);
        const { rows: [card] } = await db.query("INSERT INTO chat_event_cards (booking_id, kind, closed_at) VALUES ($1, 'booking_change', NOW()) RETURNING id", ['BK-ALBUM-' + f.suffix]);
        await db.query('INSERT INTO chat_event_card_messages (message_id, card_id, channel_id, limited) VALUES ($1, $2, $3, true)', [root.id, card.id, general.id]);
        await db.query('INSERT INTO chat_event_card_people (card_id, user_id, in_general) VALUES ($1, $2, true)', [card.id, cook.id]);
        const reply = await api(cook, 'POST', `/api/chat/messages/${root.id}/thread`, { content: 'SYNTHETIC secret https://example.com/reply' });
        assert.equal(reply.status, 201);
        for (const [person, allowed] of [[cook, true], [security, false]]) {
            const links = JSON.stringify((await media(person, general.id, 'links')).data);
            assert.equal(links.includes('example.com/card'), allowed);
            assert.equal(links.includes('example.com/reply'), allowed);
            const found = (await api(person, 'GET', `/api/chat/search?q=&from_user=${encodeURIComponent(cook.username)}&channel_id=${general.id}`)).data;
            assert.equal(found.some(item => item.id === reply.data.id), allowed);
        }
    });

    await t.test('a file opens only for whoever sees its message, and a refusal does not tell that it exists', async () => {
        const upload = async (channel, name, bytes, type) => {
            const sent = await form(manager, `/api/chat/channels/${channel}/upload`, {}, name, bytes, type);
            assert.equal(sent.status, 201, JSON.stringify(sent.data));
            return sent.data;
        };
        const answers = async (person, url) => Promise.all([url, url.replace('/uploads/chat/', '/api/chat/uploads/')].map(async address => {
            const response = await fetch(origin + address, { headers: headers(person) });
            return [response.status, response.status === 200 ? '' : await response.text()];
        }));
        const missing = await answers(cook, `/uploads/chat/channels/${general.id}/no-such-file.png`);
        assert.deepEqual(missing.map(([status]) => status), [404, 404]);
        const opens = async (person, url) => {
            const got = await answers(person, url);
            if (got.every(([status]) => status === 200)) return true;
            assert.deepEqual(got, missing, 'exactly like a file that never was');
            return false;
        };
        const seenBy = async (url, people) => Object.fromEntries(await Promise.all(Object.entries(people).map(async ([name, person]) => [name, await opens(person, url)])));

        // Every way a card can be limited, and replies under one.
        const photo = await paint(1);
        const eventCard = await upload(general.id, 'card.jpg', photo, 'image/jpeg');
        const { rows: [card] } = await db.query("INSERT INTO chat_event_cards (booking_id, kind, closed_at) VALUES ($1, 'booking_change', NOW()) RETURNING id", ['BK-FILE-' + f.suffix]);
        await db.query('INSERT INTO chat_event_card_messages (message_id, card_id, channel_id, limited) VALUES ($1, $2, $3, true)', [eventCard.id, card.id, general.id]);
        await db.query('INSERT INTO chat_event_card_people (card_id, user_id, in_general) VALUES ($1, $2, true)', [card.id, cook.id]);
        const recordCard = await upload(general.id, 'voice-card.webm', Buffer.from('synthetic'), 'audio/webm');
        await db.query("INSERT INTO chat_record_cards (message_id, kind, record_id, limited) VALUES ($1, 'cleaning', '1', true)", [recordCard.id]);
        await db.query('INSERT INTO chat_record_card_people (message_id, user_id) VALUES ($1, $2)', [recordCard.id, cook.id]);
        const reply = await upload(general.id, 'reply.txt', Buffer.from('synthetic'), 'text/plain');
        await db.query('UPDATE chat_messages SET thread_root_id = $2 WHERE id = $1', [reply.id, eventCard.id]);
        const limitedAlbum = await album(manager, general.id, 2);
        await db.query('UPDATE chat_messages SET thread_root_id = $2 WHERE id = $1', [limitedAlbum.id, recordCard.id]);
        for (const url of [eventCard, recordCard, reply].map(message => message.metadata.file.url).concat(limitedAlbum.metadata.album.map(item => item.url))) {
            assert.deepEqual(await seenBy(url, { cook, security, waiter }), { cook: true, security: false, waiter: false }, url);
        }
        // An old file on the disk is found by its first message: a later copy of the address opens nothing.
        const old = `/uploads/chat/synthetic-old-${f.suffix}.txt`;
        const onDisk = path.join(__dirname, '../..', old);
        fs.mkdirSync(path.dirname(onDisk), { recursive: true });
        fs.writeFileSync(onDisk, 'synthetic');
        t.after(() => fs.rmSync(onDisk, { force: true }));
        const insert = async (channel, extra = {}) => (await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata, thread_root_id)
            VALUES ($1, $2, next_chat_seq($1), 'SYNTHETIC old file', $3, $4) RETURNING id`, [channel, manager.id, { file: { url: old } }, extra.root || null])).rows[0].id;
        await insert(general.id, { root: eventCard.id });
        await insert(general.id);
        assert.deepEqual(await seenBy(old, { cook, security }), { cook: true, security: false }, 'an old file');

        // An ordinary message: members only, until they leave; planned, vanished and deleted ones open for nobody.
        const channel = await newChannel([manager, waiter]);
        for (const [name, bytes, type] of [['photo.jpg', photo, 'image/jpeg'], ['voice-1.webm', Buffer.from('synthetic'), 'audio/webm'], ['list.txt', Buffer.from('synthetic'), 'text/plain']]) {
            const { id, metadata: { file: { url } } } = await upload(channel, name, bytes, type);
            assert.deepEqual(await seenBy(url, { manager, waiter, cook }), { manager: true, waiter: true, cook: false }, name);
            await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [channel, waiter.id]);
            assert.equal(await opens(waiter, url), false, 'taken out of the chat');
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel, waiter.id]);
            await db.query('UPDATE chat_messages SET is_scheduled = true WHERE id = $1', [id]);
            assert.deepEqual(await seenBy(url, { manager, waiter }), { manager: true, waiter: false }, 'planned: its author only');
            await db.query("UPDATE chat_messages SET is_scheduled = false, expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [id]);
            assert.equal(await opens(manager, url), false, 'vanished');
            await db.query('UPDATE chat_messages SET expires_at = NULL WHERE id = $1', [id]);
            assert.equal(await opens(waiter, url), true);
            assert.equal((await api(manager, 'DELETE', '/api/chat/messages/' + id)).status, 200);
            assert.deepEqual(await seenBy(url, { manager, waiter }), { manager: false, waiter: false }, 'deleted');
        }

        // An account that was switched off, and another business.
        const { metadata: { file: { url } } } = await upload(channel, 'last.jpg', photo, 'image/jpeg');
        assert.equal(await opens(waiter, url), true);
        const elsewhere = await fetch(origin + url, { headers: { ...headers(waiter), 'X-Business-Context': 'dar' } });
        assert.ok([403, 404].includes(elsewhere.status), 'another business: ' + elsewhere.status);
        await db.query('UPDATE users SET is_active = false WHERE id = $1', [waiter.id]);
        assert.ok((await answers(waiter, url)).every(([status]) => [401, 403].includes(status)), 'a blocked account');
        await db.query('UPDATE users SET is_active = true WHERE id = $1', [waiter.id]);
        assert.equal(await opens(waiter, url), true);
    });

    await t.test('search by author and by Kyiv days, with and without words', async () => {
        const channel = await newChannel([manager, waiter]);
        const write = async (person, content, at) => {
            const data = await say(person, channel, content);
            if (at) await db.query("UPDATE chat_messages SET created_at = $2::timestamptz AT TIME ZONE current_setting('TimeZone') WHERE id = $1", [data.id, at]);
            return data.id;
        };
        const late = await write(manager, 'SYNTHETIC late', '2026-11-10T23:30:00+02:00');
        const night = await write(manager, 'SYNTHETIC night', '2026-11-11T00:30:00+02:00');
        const other = await write(waiter, 'SYNTHETIC other', '2026-11-11T12:00:00+02:00');
        const search = async query => (await api(waiter, 'GET', `/api/chat/search?channel_id=${channel}&${query}`));
        const ids = async query => (await search(query)).data.map(item => item.id).sort((a, b) => a - b);
        assert.deepEqual(await ids('date_from=2026-11-10&date_to=2026-11-10'), [late], 'the last day is included, by Kyiv time');
        assert.deepEqual(await ids('date_from=2026-11-11'), [night, other]);
        assert.deepEqual(await ids(`q=SYNTHETIC&from_user=${encodeURIComponent(manager.username)}`), [late, night]);
        assert.deepEqual(await ids(`from_user=${encodeURIComponent(waiter.username)}&date_to=2026-11-10`), []);
        assert.equal((await search('q=')).status, 400);
        assert.equal((await search('q=S&date_from=2026-11-11')).status, 400);
        assert.equal((await search('date_from=2026-02-31')).status, 400);
        assert.equal((await search("date_from=2026-11-11'")).status, 400);
    });

    await t.test('photos of an album nobody finished are cleaned up, everything else stays', async () => {
        const channel = await newChannel([manager]);
        const sent = await album(manager, channel, 2);
        const key = newKey();
        await part(manager, channel, key, 0);
        await part(manager, channel, key, 1);
        const waiting = (await blobs(channel)).filter(row => !row.message_id).map(row => row.storage_key);
        await db.query("UPDATE chat_upload_blobs SET updated_at = NOW() - INTERVAL '2 days' WHERE channel_id = $1 AND storage_key <> $2", [channel, waiting[1]]);
        const { sweepStagedPhotos } = require('../../services/chatAlbums');
        await sweepStagedPhotos(db, Date.now() + 86_400_000 * 2);
        const left = await blobs(channel);
        assert.deepEqual(left.filter(row => !row.message_id).map(row => row.storage_key), [waiting[1]]);
        assert.equal(left.filter(row => row.message_id === sent.id).length, 2);
        assert.equal(await sweepStagedPhotos(db, Date.now() + 86_400_000 * 2), 0, 'not on every photo');
    });
});
