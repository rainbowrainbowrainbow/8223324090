'use strict';

// Package 4, items 14 and 19 on a real database and the real signed-in app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const CHAT = '/api/chat/channels';

test('thread replies stay out of the feed and are read with it; saved messages are private', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [member], api } = f;
    const ok = (response) => { assert.ok(response.status < 300, JSON.stringify(response)); return response.data; };
    const id = {};
    const say = async (actor, content) => ok(await api(actor, 'POST', `${CHAT}/${id.channel}/messages`, { content }));
    const lastRead = async (user) => (await db.query(
        'SELECT last_read_seq FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [id.channel, user.id])).rows[0].last_read_seq;
    try {
        id.channel = ok(await api(root, 'POST', CHAT, { name: 'Synthetic-thread-' + f.suffix })).id;
        await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id.channel, member.id]);
        const first = await say(root, 'ROOT');
        const reply = ok(await api(member, 'POST', `/api/chat/messages/${first.id}/thread`, { content: 'REPLY-ONE' }));
        ok(await api(member, 'POST', `/api/chat/messages/${first.id}/thread`, { content: 'REPLY-TWO' }));
        const next = await say(member, 'NEXT');

        await t.test('the feed has the counter, the catch-up has the replies and the counter', async () => {
            const feed = ok(await api(root, 'GET', `${CHAT}/${id.channel}/messages`));
            assert.deepEqual(feed.map(m => m.id).filter(x => x >= first.id), [first.id, next.id]);
            assert.equal(feed.find(m => m.id === first.id).threadReplyCount, 2);
            const changes = ok(await api(root, 'GET', `${CHAT}/${id.channel}/changes?afterSeq=${first.seq}`));
            assert.deepEqual(changes.threads, [{ rootId: first.id, count: 2 }]);
            assert.equal(changes.messages.length, 3);
        });

        await t.test('reading a feed message reads the thread replies right after it, not the next message', async () => {
            await db.query('UPDATE chat_channel_members SET last_read_seq = 0 WHERE channel_id = $1 AND user_id = $2', [id.channel, root.id]);
            ok(await api(root, 'PUT', `${CHAT}/${id.channel}/read`, { seq: first.seq }));
            assert.equal(await lastRead(root), next.seq - 1);
            ok(await api(root, 'PUT', `${CHAT}/${id.channel}/read`, { seq: next.seq }));
            assert.equal(await lastRead(root), next.seq);
        });

        await t.test('a saved message is listed for its owner only, with what opening it needs', async () => {
            ok(await api(root, 'POST', '/api/chat/bookmarks', { messageId: reply.id }));
            const [saved] = ok(await api(root, 'GET', '/api/chat/bookmarks'));
            assert.equal(saved.messageId, reply.id);
            assert.equal(saved.seq, reply.seq);
            assert.equal(saved.threadRootId, first.id);
            assert.deepEqual(ok(await api(member, 'GET', '/api/chat/bookmarks')), []);
            ok(await api(member, 'DELETE', `/api/chat/bookmarks/${saved.id}`));
            assert.equal(ok(await api(root, 'GET', '/api/chat/bookmarks')).length, 1);
            ok(await api(root, 'DELETE', `/api/chat/bookmarks/${saved.id}`));
            assert.deepEqual(ok(await api(root, 'GET', '/api/chat/bookmarks')), []);
        });

        await t.test('a quote and the list of people carry the name and the job title of the staff card', async () => {
            await db.query("UPDATE staff SET name = 'Коваль Сергій', family_name = 'Коваль', given_name = 'Сергій', position = 'Синтетична посада' WHERE id = $1", [member.staffId]);
            // The chat refuses a second message from one person within 500 ms; root wrote ROOT just before.
            await new Promise(resolve => setTimeout(resolve, 550));
            const answer = ok(await api(root, 'POST', `${CHAT}/${id.channel}/messages`, { content: 'ANSWER', replyTo: next.id }));
            const inFeed = ok(await api(root, 'GET', `${CHAT}/${id.channel}/messages`)).find(m => m.id === answer.id);
            for (const quoted of [answer, inFeed]) {
                assert.equal(quoted.replyUserId, member.id);
                assert.equal(quoted.replyUsername, member.username);
                assert.equal(quoted.replyPosition, 'Синтетична посада');
                assert.equal(quoted.replyShortName, 'Сергій К.');
            }
            const person = ok(await api(root, 'GET', '/api/chat/users')).find(u => u.id === member.id);
            assert.equal(person.shortName, 'Сергій К.');
            assert.equal(person.position, 'Синтетична посада');
            const inChannel = ok(await api(root, 'GET', `${CHAT}/${id.channel}/members`)).find(u => u.id === member.id);
            assert.equal(inChannel.position, 'Синтетична посада');
            ok(await api(member, 'DELETE', `/api/chat/messages/${next.id}`));
            const after = ok(await api(root, 'GET', `${CHAT}/${id.channel}/messages`)).find(m => m.id === answer.id);
            assert.deepEqual([after.replyUserId, after.replyShortName, after.replyPosition, after.replyAvatarUrl], [null, null, null, null]);
        });
    } finally {
        await db.end();
    }
});
