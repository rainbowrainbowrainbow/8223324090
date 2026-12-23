'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

test('a foreign message or poll id opens nothing, and server-made metadata cannot be sent by a client', async () => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [a, b], api } = f;
    const prefix = '/api/chat';
    const insertMessage = async (channelId, userId, content) => (await db.query(`INSERT INTO chat_messages
        (channel_id, user_id, seq, content, metadata) VALUES ($1, $2, next_chat_seq($1), $3, '{}'::jsonb) RETURNING id`,
    [channelId, userId, content])).rows[0].id;
    try {
        const created = await api(root, 'POST', prefix + '/channels', { name: 'Synthetic-foreign-' + f.suffix });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const privateChannel = created.data.id;
        const privateMessage = await insertMessage(privateChannel, root.id, 'SYNTHETIC_PRIVATE_MESSAGE');
        assert.equal((await api(root, 'POST', `${prefix}/channels/${privateChannel}/members`, { userId: a.id })).status, 200);
        const pollReply = await api(root, 'POST', `${prefix}/channels/${privateChannel}/poll`, { question: 'Synthetic poll', options: ['One', 'Two'] });
        assert.equal(pollReply.status, 200, JSON.stringify(pollReply.data));
        const storedPoll = pollReply.data.poll;
        const voted = await api(a, 'POST', `${prefix}/polls/${storedPoll.id}/vote`, { optionIndex: 1 });
        assert.deepEqual([voted.status, voted.data.poll.myVotes], [200, [1]], JSON.stringify(voted.data));
        const history = await api(root, 'GET', `${prefix}/channels/${privateChannel}/messages`);
        const pollMessage = (history.data.messages || history.data).find(message => message.contentType === 'poll');
        assert.equal(pollMessage.poll.options[1].voters[0].id, a.id);
        assert.deepEqual(pollMessage.poll.myVotes, []);
        const at = new Date(Date.now() + 3600000).toISOString();
        assert.equal((await api(a, 'PATCH', prefix + '/users/me/status', { status: 'Synthetic', until: at })).status, 200);
        const listed = async () => (await api(root, 'GET', prefix + '/users')).data.find(user => user.id === a.id);
        assert.deepEqual([(await listed()).chatStatus, (await listed()).chatStatusUntil], ['Synthetic', at]);
        assert.equal((await api(a, 'PATCH', prefix + '/users/me/status', { status: 'Late', until: '2020-01-01T00:00:00Z' })).status, 400);
        assert.equal((await api(a, 'PATCH', prefix + '/users/me/status', { status: null })).status, 200);
        assert.deepEqual([(await listed()).chatStatus, (await listed()).chatStatusUntil], [null, null]);
        const foreign = [
            ['GET', `/channels/${privateChannel}/pinned`], ['GET', `/channels/${privateChannel}/members`],
            ['GET', `/channels/${privateChannel}/changes?afterSeq=0`], ['GET', `/channels/${privateChannel}/messages/after/0`],
            ['POST', `/channels/${privateChannel}/messages`, { content: 'Rejected' }],
            ['POST', `/channels/${privateChannel}/ephemeral`, { content: 'Rejected', seconds: 60 }],
            ['POST', `/channels/${privateChannel}/schedule`, { content: 'Rejected', sendAt: at, scheduledAt: at }],
            ['POST', `/channels/${privateChannel}/pinned`, { messageId: privateMessage }],
            ['GET', `/messages/${privateMessage}/thread`], ['POST', `/messages/${privateMessage}/thread`, { content: 'Rejected' }],
            ['POST', `/messages/${privateMessage}/reactions`, { emoji: '👍' }], ['GET', `/messages/${privateMessage}/readers`],
            ['POST', `/messages/${privateMessage}/super-reaction`, { emoji: '🎉' }],
            ['POST', `/messages/${privateMessage}/remind`, { remindAt: at }],
            ['PUT', `/messages/${privateMessage}`, { content: 'Rejected' }], ['DELETE', `/messages/${privateMessage}`],
            ['POST', '/bookmarks', { messageId: privateMessage }],
            ['POST', `/polls/${storedPoll.id}/vote`, { optionIndex: 0, optionIndexes: [0] }], ['GET', `/polls/${storedPoll.id}/results`]
        ];
        const opened = [];
        for (const [method, url, body] of foreign) {
            const reply = await api(b, method, prefix + url, body);
            if (![403, 404].includes(reply.status)) opened.push(`${method} ${url}: ${reply.status} ${JSON.stringify(reply.data)}`);
            assert.equal(JSON.stringify(reply.data).includes('SYNTHETIC_PRIVATE_MESSAGE'), false);
        }
        assert.deepEqual(opened, []);
        const sent = await api(a, 'POST', `${prefix}/channels/${privateChannel}/messages`, {
            content: 'Synthetic metadata',
            metadata: { page: '/chat', actions: [{ label: 'Open' }], forwarded: { from: 'Someone else' }, taskReminder: { id: 1 }, linkPreview: { title: 'x' } }
        });
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        const { rows: [stored] } = await db.query('SELECT metadata FROM chat_messages WHERE id = $1', [sent.data.id]);
        assert.deepEqual(stored.metadata, { page: '/chat' });
        await db.query(`UPDATE chat_messages SET metadata = '{"forwarded": {"fromMessageId": 1}}'::jsonb WHERE id = $1`, [sent.data.id]);
        const edited = await api(a, 'PUT', `${prefix}/messages/${sent.data.id}`, { content: 'Rejected' });
        assert.deepEqual([edited.status, edited.data.code], [403, 'chat_forwarded_readonly']);
        const hidden = await insertMessage(privateChannel, root.id, 'Synthetic removed');
        await db.query('UPDATE chat_messages SET deleted_at = NOW() WHERE id = $1', [hidden]);
        assert.equal((await api(a, 'POST', `${prefix}/messages/${hidden}/reactions`, { emoji: '👍' })).status, 404);
        // Another member answers: one person has to pause for a second between two messages.
        const answer = await api(root, 'POST', `${prefix}/channels/${privateChannel}/messages`, { content: 'Synthetic answer', replyTo: hidden });
        assert.equal(answer.status, 400);
        assert.equal(answer.data.code, 'reply_unavailable');
    } finally {
        await db.end();
    }
});
