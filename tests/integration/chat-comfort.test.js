'use strict';

// Mentions, a quoted part, a silence for a time and «@зміна», on a real database and the real signed-in app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

test('unread mentions and a quoted part', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [a, b], api } = f;
    const chat = '/api/chat';
    // One person has to pause for a second between two messages.
    const pause = () => new Promise(resolve => setTimeout(resolve, 1100));
    const post = async (actor, channelId, body) => {
        await pause();
        const sent = await api(actor, 'POST', `${chat}/channels/${channelId}/messages`, body);
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        return sent.data;
    };
    try {
        const created = await api(root, 'POST', chat + '/channels', { name: 'Synthetic-comfort-' + f.suffix });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const channelId = created.data.id;
        for (const person of [a, b]) assert.equal((await api(root, 'POST', `${chat}/channels/${channelId}/members`, { userId: person.id })).status, 200);
        const mentions = async actor => (await api(actor, 'GET', chat + '/channels')).data.find(row => row.id === channelId).unreadMentions;

        await t.test('a mention is listed for the mentioned person until the chat is read', async () => {
            const first = await post(root, channelId, { content: `Synthetic @${a.username}` });
            const gone = await post(root, channelId, { content: `Synthetic again @${a.username}` });
            assert.deepEqual((await mentions(a)).map(item => item.id), [first.id, gone.id]);
            assert.deepEqual(await mentions(b), []);
            assert.deepEqual(await mentions(root), []);
            assert.equal((await api(root, 'DELETE', `${chat}/messages/${gone.id}`)).status, 200);
            assert.deepEqual((await mentions(a)).map(item => item.id), [first.id], 'a deleted one is gone');
            await db.query('UPDATE chat_channel_members SET last_read_seq = $1 WHERE channel_id = $2 AND user_id = $3', [gone.seq, channelId, a.id]);
            await post(b, channelId, { content: 'Synthetic refresh' });
            assert.deepEqual(await mentions(a), []);
        });

        await t.test('an edit takes a mention out, and only that one', async () => {
            const both = await post(root, channelId, { content: `Synthetic @${a.username} and @${b.username}` });
            const listed = async actor => (await mentions(actor)).some(item => item.id === both.id);
            assert.deepEqual([await listed(a), await listed(b)], [true, true]);
            const edit = content => api(root, 'PUT', `${chat}/messages/${both.id}`, { content });
            assert.equal((await edit(`Synthetic, @${a.username} and @${b.username}!`)).status, 200);
            assert.deepEqual([await listed(a), await listed(b)], [true, true], 'another wording keeps both');
            assert.equal((await edit(`Synthetic @${b.username}`)).status, 200);
            assert.deepEqual([await listed(a), await listed(b)], [false, true]);
            assert.equal((await edit(`Synthetic @${a.username}`)).status, 200);
            assert.deepEqual([await listed(a), await listed(b)], [false, false], 'an edit calls nobody anew');
        });

        await t.test('first presses of «Написати» at once open one dialog for everybody', async () => {
            const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => (
                i % 2 ? api(a, 'POST', chat + '/dm', { targetUserId: b.id }) : api(b, 'POST', chat + '/dm', { targetUserId: a.id }))));
            assert.deepEqual(answers.map(item => item.status), Array(12).fill(200));
            assert.equal(new Set(answers.map(item => item.data.id)).size, 1);
            const { rows } = await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1 ORDER BY user_id', [answers[0].data.id]);
            assert.deepEqual(rows.map(row => Number(row.user_id)), [Number(a.id), Number(b.id)].sort((x, y) => x - y));
        });

        await t.test('a quoted part must be in the original, and leaves with it', async () => {
            const original = await post(root, channelId, { content: 'Synthetic one. Synthetic SECRET two!' });
            const read = async id => (await api(b, 'GET', `${chat}/channels/${channelId}/messages`)).data.find(row => row.id === id);
            const quoted = await post(a, channelId, { content: 'Yes', replyTo: original.id, replyQuote: 'Synthetic SECRET two!' });
            assert.deepEqual(quoted.metadata, { quote: { text: 'Synthetic SECRET two!' } });
            const invented = await post(b, channelId, { content: 'No', replyTo: original.id, replyQuote: 'Never said' });
            assert.equal(invented.metadata, null);
            const loose = await post(a, channelId, { content: 'Loose', replyQuote: 'Synthetic one.', metadata: { quote: { text: 'Forged' } } });
            assert.equal(loose.metadata, null);

            const at = new Date(Date.now() + 3600000).toISOString();
            const planned = await api(a, 'POST', `${chat}/channels/${channelId}/schedule`, {
                content: 'Later', scheduledAt: at, replyTo: original.id, replyQuote: 'Synthetic one.'
            });
            assert.equal(planned.status, 201, JSON.stringify(planned.data));
            const { rows: [stored] } = await db.query('SELECT metadata FROM chat_messages WHERE id = $1', [planned.data.id]);
            assert.deepEqual(stored.metadata, { quote: { text: 'Synthetic one.' } });

            const form = new FormData();
            form.set('replyTo', String(original.id));
            form.set('replyQuote', 'Synthetic one.');
            form.set('file', new Blob(['synthetic'], { type: 'text/plain' }), 'synthetic.txt');
            await pause();
            const upload = await fetch(`${f.origin}${chat}/channels/${channelId}/upload`, { method: 'POST', headers: f.headers(a), body: form });
            const uploaded = await upload.json();
            assert.equal(upload.status, 201, JSON.stringify(uploaded));
            assert.equal(uploaded.metadata.quote.text, 'Synthetic one.');
            assert.equal(uploaded.metadata.file.name, 'synthetic.txt');

            // Every address that returns the reply: the feed, the pinned messages and the search.
            await pause();
            const found = await api(a, 'POST', `${chat}/channels/${channelId}/messages`, { content: `Findme ${f.suffix}`, replyTo: original.id, replyQuote: 'Synthetic SECRET two!' });
            assert.equal(found.status, 201, JSON.stringify(found.data));
            assert.equal((await api(root, 'POST', `${chat}/channels/${channelId}/pinned`, { messageId: found.data.id })).status, 200);
            const everywhere = async () => {
                const lists = [
                    await api(b, 'GET', `${chat}/channels/${channelId}/messages`),
                    await api(b, 'GET', `${chat}/channels/${channelId}/pinned`),
                    await api(b, 'GET', `${chat}/search?q=${encodeURIComponent('Findme ' + f.suffix)}`)
                ].map(answer => { assert.equal(answer.status, 200); return Array.isArray(answer.data) ? answer.data : answer.data.messages || answer.data.results; });
                return lists.map(list => { const row = list.find(item => item.id === found.data.id); return [row.metadata?.quote?.text, row.replyContent, row.replyDeleted]; });
            };
            const whole = ['Synthetic SECRET two!', 'Synthetic one. Synthetic SECRET two!', false];
            assert.deepEqual(await everywhere(), [whole, whole, whole]);

            assert.equal((await api(root, 'PUT', `${chat}/messages/${original.id}`, { content: 'Synthetic one.' })).status, 200);
            const edited = await read(quoted.id);
            assert.deepEqual([edited.replyContent, edited.metadata], ['Synthetic one.', null], 'words edited out leave the quote');
            const shorter = [undefined, 'Synthetic one.', false];
            assert.deepEqual(await everywhere(), [shorter, shorter, shorter]);
            assert.equal((await api(root, 'DELETE', `${chat}/messages/${original.id}`)).status, 200);
            const nothing = [undefined, null, true];
            assert.deepEqual(await everywhere(), [nothing, nothing, nothing]);
            const after = await read(uploaded.id);
            assert.deepEqual([after.replyDeleted, after.replyContent, after.metadata.quote], [true, null, undefined]);
            assert.equal(after.metadata.file.name, 'synthetic.txt');
        });

        const now = Date.now();
        const { kyivClock, addCalendarDays } = require('../../services/dashboardPeople');
        const { today } = kyivClock(new Date(now));
        const shift = (person, date, from, to) => db.query(
            "INSERT INTO staff_schedule(staff_id,date,shift_start,shift_end,status) VALUES($1,$2,$3,$4,'working')", [person.staffId, date, from, to]);
        const listed = async actor => (await api(actor, 'GET', chat + '/channels')).data.find(row => row.id === channelId);
        const mute = (actor, body) => api(actor, 'PUT', `${chat}/channels/${channelId}/mute`, body);

        await t.test('a silence for a time ends by itself, a silence without an end stays', async () => {
            const none = await mute(a, { muted: true, period: 'shift' });
            assert.deepEqual([none.status, none.data.code], [409, 'no_next_shift']);
            assert.equal((await listed(a)).muted, false, 'a refusal changes nothing');
            assert.equal((await mute(a, { muted: true, period: 'year' })).status, 400);
            await shift(a, addCalendarDays(today, 2), '10:00', '18:00');
            const times = (await api(a, 'GET', chat + '/mute-times')).data;
            assert.equal(kyivClock(new Date(times.shift)).today, addCalendarDays(today, 2));
            assert.equal(kyivClock(new Date(times.shift)).nowMinutes, 600);
            const timed = await mute(a, { muted: true, period: 'shift' });
            assert.deepEqual(timed.data, { muted: true, mutedUntil: times.shift });
            const room = await listed(a);
            assert.deepEqual([room.muted, room.mutedUntil], [true, times.shift]);
            assert.equal((await api(a, 'GET', chat + '/unread')).data.nextUnmuteAt, times.shift);
            await db.query("UPDATE chat_channel_members SET muted_until = NOW() - interval '1 second' WHERE channel_id = $1 AND user_id = $2", [channelId, a.id]);
            assert.deepEqual([(await listed(a)).muted, (await listed(a)).mutedUntil], [false, null]);
            assert.deepEqual((await mute(a, { muted: true, period: 'hour' })).data.muted, true);
            assert.deepEqual((await mute(a, { muted: true })).data, { muted: true, mutedUntil: null });
            assert.deepEqual((await mute(a, {})).data, { muted: false, mutedUntil: null }, 'an old page still flips');
        });

        await t.test('«@зміна» reaches the members on shift, nobody else', async () => {
            const { rows: [outside] } = await db.query('SELECT 1 FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [channelId, f.actors[2].id]);
            assert.equal(outside, undefined);
            const mentioned = async id => (await db.query('SELECT user_id FROM chat_mentions WHERE message_id = $1', [id])).rows.map(row => Number(row.user_id));
            const nobody = await post(root, channelId, { content: 'Synthetic @зміна nobody' });
            assert.deepEqual(await mentioned(nobody.id), []);
            // Around the clock in two parts, so the test does not depend on the hour it runs at.
            for (const person of [b, f.actors[2]]) {
                await shift(person, today, '00:00', '23:59');
                await shift(person, addCalendarDays(today, 1), '00:00', '23:59');
            }
            const called = await post(root, channelId, { content: 'Synthetic @зміна', metadata: { silent: true } });
            assert.deepEqual(await mentioned(called.id), [b.id]);
            assert.deepEqual(called.metadata, { silent: true });
            const plain = await post(root, channelId, { content: 'Synthetic змінам' });
            assert.deepEqual(await mentioned(plain.id), []);
            const named = await post(root, channelId, { content: `Synthetic @зміна @${a.username} @${b.username}` });
            assert.deepEqual((await mentioned(named.id)).sort(), [a.id, b.id].map(Number).sort());
            const edit = content => api(root, 'PUT', `${chat}/messages/${named.id}`, { content });
            assert.equal((await edit('Synthetic @зміна')).status, 200);
            assert.deepEqual(await mentioned(named.id), [b.id], 'the shift is still called, a person off it is not');
            assert.equal((await edit('Synthetic')).status, 200);
            assert.deepEqual(await mentioned(named.id), []);
        });
    } finally {
        await db.end();
    }
});
