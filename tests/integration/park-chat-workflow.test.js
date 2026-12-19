'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

test('actual authenticated Park Chat enforces channels, recipients, files and booking boundaries', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [a, b, manager], api, origin, headers, park, dar, org } = f;
    const legacyName = `synthetic-chat-legacy-${f.suffix}.txt`;
    const legacyPath = path.resolve(__dirname, '../../uploads/chat', legacyName);
    const prefix = '/api/chat';
    let privateChannel; let privateMessage; let fileUrl;
    const insertMessage = async (channelId, userId, content, metadata = {}) => (await db.query(`INSERT INTO chat_messages
        (channel_id, user_id, seq, content, metadata) VALUES ($1, $2, next_chat_seq($1), $3, $4::jsonb) RETURNING id`,
    [channelId, userId, content, JSON.stringify(metadata)])).rows[0].id;
    try {
        await t.test('private channel IDs cannot grant membership or bypass a removed channel ACL', async () => {
            const created = await api(root, 'POST', prefix + '/channels', { name: 'Synthetic-private-' + f.suffix });
            assert.equal(created.status, 201, JSON.stringify(created.data));
            privateChannel = created.data.id;
            privateMessage = await insertMessage(privateChannel, root.id, 'SYNTHETIC_PRIVATE_MESSAGE');
            assert.equal((await api(root, 'POST', `${prefix}/channels/${privateChannel}/members`, { userId: a.id })).status, 200);
            assert.equal((await api(a, 'GET', `${prefix}/channels/${privateChannel}/messages`)).status, 200);
            assert.equal((await api(b, 'GET', `${prefix}/channels/${privateChannel}/messages`)).status, 403);
            assert.equal((await api(b, 'POST', `${prefix}/channels/${privateChannel}/join`, {})).status, 403);
            const before = await api(a, 'GET', prefix + '/channels');
            assert.equal(before.status, 200);
            assert.equal(before.data.some(row => row.id === privateChannel), true);
            const ownMessage = await insertMessage(privateChannel, a.id, 'Synthetic own message');
            await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [privateChannel, a.id]);
            assert.equal((await api(a, 'GET', prefix + '/channels')).data.some(row => row.id === privateChannel), false);
            assert.equal((await api(a, 'GET', `${prefix}/channels/${privateChannel}/messages`)).status, 403);
            assert.equal((await api(a, 'PUT', `${prefix}/messages/${ownMessage}`, { content: 'Rejected edit' })).status, 403);
            assert.equal((await api(a, 'DELETE', `${prefix}/messages/${ownMessage}`)).status, 403);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [privateChannel, a.id]);
        });

        await t.test('a foreign message or poll id opens nothing, and server-made metadata cannot be sent by a client', async () => {
            const poll = await api(root, 'POST', `${prefix}/channels/${privateChannel}/poll`, { question: 'Synthetic poll', options: ['One', 'Two'] });
            assert.ok([200, 201].includes(poll.status), JSON.stringify(poll.data));
            const { rows: [storedPoll] } = await db.query('SELECT id FROM chat_polls ORDER BY id DESC LIMIT 1');
            const at = new Date(Date.now() + 3600000).toISOString();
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
            for (const [method, url, body] of foreign) {
                const reply = await api(b, method, prefix + url, body);
                assert.ok([403, 404].includes(reply.status), `${method} ${url}: ${reply.status} ${JSON.stringify(reply.data)}`);
                assert.equal(JSON.stringify(reply.data).includes('SYNTHETIC_PRIVATE_MESSAGE'), false);
            }
            const sent = await api(a, 'POST', `${prefix}/channels/${privateChannel}/messages`, {
                content: 'Synthetic metadata',
                metadata: { page: '/chat', actions: [{ label: 'Open' }], forwarded: { from: 'Someone else' }, taskReminder: { id: 1 }, linkPreview: { title: 'x' } }
            });
            assert.equal(sent.status, 201, JSON.stringify(sent.data));
            const { rows: [stored] } = await db.query('SELECT metadata FROM chat_messages WHERE id = $1', [sent.data.id]);
            assert.deepEqual(stored.metadata, { page: '/chat' });
            const hidden = await insertMessage(privateChannel, root.id, 'Synthetic removed');
            await db.query('UPDATE chat_messages SET deleted_at = NOW() WHERE id = $1', [hidden]);
            assert.equal((await api(a, 'POST', `${prefix}/messages/${hidden}/reactions`, { emoji: '👍' })).status, 404);
            const answer = await api(a, 'POST', `${prefix}/channels/${privateChannel}/messages`, { content: 'Synthetic answer', replyTo: hidden });
            assert.equal(answer.status, 400);
            assert.equal(answer.data.code, 'reply_unavailable');
        });

        await t.test('DMs and target lists require current Park access and keep third parties out', async () => {
            await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role)
                VALUES ($1, $2, $3, 'hr')`, [org.id, dar.id, manager.id]);
            await db.query('UPDATE business_memberships SET is_active = false WHERE business_id = $1 AND user_id = $2', [park.id, manager.id]);
            assert.equal((await api(a, 'POST', prefix + '/dm', { targetUserId: manager.id })).status, 403);
            assert.equal((await api(a, 'GET', prefix + '/users')).data.some(row => row.id === manager.id), false);
            assert.equal((await api(a, 'GET', `${prefix}/users/${manager.id}/profile`)).status, 404);
            assert.equal((await api(manager, 'GET', prefix + '/channels', undefined, 'dar')).status, 403);
            const dm = await api(a, 'POST', prefix + '/dm', { targetUserId: b.id });
            assert.equal(dm.status, 200, JSON.stringify(dm.data));
            assert.equal((await api(root, 'POST', `${prefix}/channels/${dm.data.id}/join`, {})).status, 403);
            assert.equal((await api(a, 'POST', `${prefix}/channels/${dm.data.id}/members`, { userId: root.id })).status, 403);
            assert.equal((await api(a, 'DELETE', `${prefix}/channels/${dm.data.id}/members/${b.id}`)).status, 403);
            assert.equal((await api(b, 'GET', `${prefix}/channels/${dm.data.id}/messages`)).status, 200);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [dm.data.id, root.id]);
            assert.equal((await api(root, 'GET', `${prefix}/channels/${dm.data.id}/messages`)).status, 403, 'rogue historical membership cannot change a DM pair');
            assert.equal((await api(root, 'GET', prefix + '/channels')).data.some(row => row.id === dm.data.id), false);
            await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [dm.data.id, root.id]);
            const { rows: [assistant] } = await db.query(`INSERT INTO chat_channels
                (slug, name, type, linked_entity_type, linked_entity_id, created_by)
                VALUES ($1, 'Synthetic private assistant', 'assistant', 'assistant_dialog', $2, $2) RETURNING id`, ['assistant-' + f.suffix, a.id]);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2), ($1, $3)', [assistant.id, a.id, root.id]);
            assert.equal((await api(a, 'GET', `${prefix}/channels/${assistant.id}/messages`)).status, 200);
            assert.equal((await api(root, 'GET', `${prefix}/channels/${assistant.id}/messages`)).status, 403);
            assert.equal((await api(root, 'GET', prefix + '/channels')).data.some(row => row.id === assistant.id), false);
        });

        await t.test('scheduled content stays private until an authorized atomic publication with a new sequence', async () => {
            const now = new Date().toISOString();
            const insertQueued = async actor => (await db.query(`INSERT INTO chat_messages
                (channel_id, user_id, seq, content, is_scheduled, scheduled_at)
                VALUES ($1, $2, next_chat_seq($1), 'SYNTHETIC_QUEUED_CANARY', true, NOW() - INTERVAL '1 minute') RETURNING id, seq`,
            [privateChannel, actor.id])).rows[0];
            const allowed = await insertQueued(a);
            const secondAllowed = await insertQueued(a);
            const blocked = await insertQueued(b);
            for (const endpoint of [`/channels/${privateChannel}/messages`, `/channels/${privateChannel}/messages/after/0`, '/search?q=SYNTHETIC_QUEUED']) {
                const before = await api(a, 'GET', prefix + endpoint);
                assert.equal(before.status, 200);
                assert.equal(JSON.stringify(before.data).includes('SYNTHETIC_QUEUED_CANARY'), false);
            }
            const { claimDueScheduledChatMessages } = require('../../services/chatScheduledAccess');
            const claimed = await claimDueScheduledChatMessages(db, now, 20);
            assert.deepEqual(claimed.map(row => row.id).sort((x, y) => x - y), [allowed.id, secondAllowed.id]);
            assert.equal(claimed.every(row => row.seq > blocked.seq), true, 'publication gets unread sequences after newer messages');
            assert.equal(new Set(claimed.map(row => row.seq)).size, 2);
            assert.equal((await db.query('SELECT is_scheduled FROM chat_messages WHERE id = $1', [blocked.id])).rows[0].is_scheduled, true);
            const stale = await insertQueued(a);
            await db.query("UPDATE chat_messages SET scheduled_at = NOW() - INTERVAL '25 hours' WHERE id = $1", [stale.id]);
            assert.deepEqual(await claimDueScheduledChatMessages(db, new Date().toISOString(), 20), [], 'a message a day late is not posted');
            assert.ok((await api(a, 'GET', prefix + '/scheduled')).data.some(row => row.id === stale.id), 'its author still sees it');
            await db.query('DELETE FROM chat_messages WHERE id = $1', [stale.id]);
            const deniedAfterQueue = await insertQueued(a);
            await db.query("UPDATE business_memberships SET page_denylist = ARRAY['/chat'] WHERE business_id = $1 AND user_id = $2", [park.id, a.id]);
            assert.deepEqual(await claimDueScheduledChatMessages(db, new Date().toISOString(), 20), []);
            assert.equal((await db.query('SELECT is_scheduled FROM chat_messages WHERE id = $1', [deniedAfterQueue.id])).rows[0].is_scheduled, true);
            await db.query("UPDATE business_memberships SET page_denylist = '{}' WHERE business_id = $1 AND user_id = $2", [park.id, a.id]);
            const concurrent = await insertQueued(a);
            const batches = await Promise.all([claimDueScheduledChatMessages(db, new Date().toISOString(), 1),
                claimDueScheduledChatMessages(db, new Date().toISOString(), 1)]);
            assert.deepEqual(batches.flat().map(row => row.id).sort((x, y) => x - y), [deniedAfterQueue.id, concurrent.id]);
            assert.equal(new Set(batches.flat().map(row => row.seq)).size, 2);
        });

        await t.test('the author lists, moves and cancels a scheduled message; a retry stores one copy', async () => {
            const at = minutes => new Date(Date.now() + minutes * 60000).toISOString();
            const schedule = (actor, body) => api(actor, 'POST', `${prefix}/channels/${privateChannel}/schedule`, body);
            const listed = async actor => (await api(actor, 'GET', `${prefix}/scheduled?channelId=${privateChannel}`)).data;
            for (const [body, code] of [
                [{ content: '  ', scheduledAt: at(5) }, 'content_invalid'],
                [{ content: 'x'.repeat(4001), scheduledAt: at(5) }, 'content_too_long'],
                [{ content: 'Synthetic', scheduledAt: 'tomorrow' }, 'schedule_time_invalid'],
                [{ content: 'Synthetic', scheduledAt: '2099-02-30T10:00:00Z' }, 'schedule_time_invalid'],
                [{ content: 'Synthetic', scheduledAt: at(-1) }, 'schedule_time_past']
            ]) {
                const refused = await schedule(a, body);
                assert.equal(refused.status, 400, JSON.stringify(refused.data));
                assert.equal(refused.data.code, code);
            }
            assert.equal((await schedule(b, { content: 'Synthetic', scheduledAt: at(5) })).status, 403, 'a non-member cannot schedule');

            const body = { content: 'SYNTHETIC_SCHEDULED_RETRY', scheduledAt: at(30), clientMessageId: 'sched-race-' + f.suffix };
            const tries = await Promise.all([schedule(a, body), schedule(a, body), schedule(a, body)]);
            assert.deepEqual(tries.map(r => r.status).sort(), [200, 200, 201], JSON.stringify(tries.map(r => r.data)));
            assert.equal(new Set(tries.map(r => r.data.id)).size, 1);
            const id = tries[0].data.id;

            assert.deepEqual((await listed(a)).map(row => [row.id, row.content]), [[id, body.content]]);
            assert.deepEqual(await listed(root), [], 'nobody else sees a waiting message, not even the channel owner');
            assert.equal((await api(root, 'PATCH', `${prefix}/scheduled/${id}`, { scheduledAt: at(5) })).status, 404);
            assert.equal((await api(root, 'DELETE', `${prefix}/scheduled/${id}`)).status, 404);

            const moved = at(90);
            const patched = await api(a, 'PATCH', `${prefix}/scheduled/${id}`, { scheduledAt: moved });
            assert.equal(patched.status, 200, JSON.stringify(patched.data));
            assert.equal(new Date((await listed(a))[0].scheduledAt).toISOString(), moved);
            assert.equal((await api(a, 'PATCH', `${prefix}/scheduled/${id}`, { scheduledAt: at(-1) })).data.code, 'schedule_time_past');

            assert.equal((await api(a, 'DELETE', `${prefix}/scheduled/${id}`)).status, 200);
            assert.deepEqual(await listed(a), []);
            assert.equal((await api(a, 'DELETE', `${prefix}/scheduled/${id}`)).data.code, 'scheduled_not_found');
            const { claimDueScheduledChatMessages } = require('../../services/chatScheduledAccess');
            assert.deepEqual(await claimDueScheduledChatMessages(db, at(600), 20), [], 'a cancelled message is never sent');
            assert.equal((await schedule(a, body)).data.state, 'cancelled', 'a late retry does not bring it back');
        });

        await t.test('cancel or move against publication has exactly one winner, and a sent message is new and unread', async () => {
            const { claimDueScheduledChatMessages, cancelScheduledChatMessage, rescheduleScheduledChatMessage } = require('../../services/chatScheduledAccess');
            const queueDue = async () => (await db.query(`INSERT INTO chat_messages
                (channel_id, user_id, seq, content, is_scheduled, scheduled_at, created_at)
                VALUES ($1, $2, next_chat_seq($1), 'SYNTHETIC_RACE', true, NOW() - INTERVAL '1 minute', NOW() - INTERVAL '2 days') RETURNING id`,
            [privateChannel, a.id])).rows[0].id;
            const now = () => new Date().toISOString();
            const later = new Date(Date.now() + 3600000).toISOString();
            const changes = [
                id => cancelScheduledChatMessage(db, { messageId: id, userId: a.id }),
                id => rescheduleScheduledChatMessage(db, { messageId: id, userId: a.id, scheduledAt: later })
            ];
            for (let round = 0; round < 12; round++) {
                const id = await queueDue();
                const change = () => changes[round % 2](id).then(() => 'changed', err => err.scheduledCode || Promise.reject(err));
                // Every third round gives the author a late start, so both orders can happen.
                const [outcome, sent] = await Promise.all([
                    round % 3 ? change() : new Promise(resolve => setTimeout(resolve, 15)).then(change),
                    claimDueScheduledChatMessages(db, now(), 20).then(rows => rows.some(row => row.id === id))
                ]);
                const { rows: [row] } = await db.query('SELECT is_scheduled, deleted_at FROM chat_messages WHERE id = $1', [id]);
                assert.equal(outcome, sent ? 'already_sent' : 'changed', `round ${round}`);
                assert.equal(row.is_scheduled, !sent);
                assert.equal(Boolean(row.deleted_at), !sent && round % 2 === 0);
            }

            // Deterministic loss: the publication holds the row while the author presses «Скасувати».
            const heldId = await queueDue();
            const holder = await db.connect();
            try {
                await holder.query('BEGIN');
                await holder.query('UPDATE chat_messages SET is_scheduled = false WHERE id = $1', [heldId]);
                const pending = cancelScheduledChatMessage(db, { messageId: heldId, userId: a.id }).catch(err => err.scheduledCode);
                await new Promise(resolve => setTimeout(resolve, 100));
                await holder.query('COMMIT');
                assert.equal(await pending, 'already_sent');
            } finally { holder.release(); }
            const tooLate = await api(a, 'DELETE', `${prefix}/scheduled/${heldId}`);
            assert.deepEqual([tooLate.status, tooLate.data.code], [409, 'already_sent']);
            assert.equal((await db.query('SELECT deleted_at FROM chat_messages WHERE id = $1', [heldId])).rows[0].deleted_at, null);

            const unread = async () => Number((await api(root, 'GET', prefix + '/channels')).data.find(row => row.id === privateChannel).unreadCount);
            const waiting = await queueDue();
            const newer = await insertMessage(privateChannel, a.id, 'Synthetic newer message');
            const { rows: [top] } = await db.query('SELECT seq FROM chat_messages WHERE id = $1', [newer]);
            await db.query('UPDATE chat_channel_members SET last_read_seq = $3 WHERE channel_id = $1 AND user_id = $2', [privateChannel, root.id, top.seq]);
            assert.equal(await unread(), 0, 'a waiting message is not unread');
            const [published] = (await claimDueScheduledChatMessages(db, now(), 20)).filter(row => row.id === waiting);
            assert.ok(Number(published.seq) > Number(top.seq));
            assert.equal(await unread(), 1, 'the recipient who had read everything sees it as unread');
            const { rows: [age] } = await db.query("SELECT created_at > NOW() - INTERVAL '1 minute' AS fresh FROM chat_messages WHERE id = $1", [waiting]);
            assert.equal(age.fresh, true, 'it shows the time it was sent, not the time it was written');
            // Later subtests expect no scheduled leftovers from the move rounds above.
            await db.query('DELETE FROM chat_messages WHERE channel_id = $1 AND user_id = $2 AND is_scheduled IS TRUE', [privateChannel, a.id]);
        });

        await t.test('a scheduled message keeps a live quote only, and a deleted thread reply lowers the counter once', async () => {
            const { claimDueScheduledChatMessages } = require('../../services/chatScheduledAccess');
            const schedule = replyTo => api(a, 'POST', `${prefix}/channels/${privateChannel}/schedule`, {
                content: 'SYNTHETIC_QUOTING', replyTo, scheduledAt: new Date(Date.now() + 3600000).toISOString()
            });
            const [kept, removed] = [await insertMessage(privateChannel, root.id, 'Synthetic quoted'), await insertMessage(privateChannel, a.id, 'Synthetic removed')];
            const queued = [];
            for (const quoted of [kept, removed]) {
                const created = await schedule(quoted);
                assert.equal(created.status, 201);
                queued.push(created.data.id);
            }
            assert.equal((await api(a, 'DELETE', `${prefix}/messages/${removed}`)).status, 200);
            const refused = await schedule(removed);
            assert.deepEqual([refused.status, refused.data.code], [400, 'reply_unavailable']);
            await db.query("UPDATE chat_messages SET scheduled_at = NOW() - INTERVAL '1 minute' WHERE id = ANY($1)", [queued]);
            const sent = await claimDueScheduledChatMessages(db, new Date().toISOString(), 20);
            assert.deepEqual(queued.map(id => sent.find(row => row.id === id)).map(row => [row.reply_to, row.actor.id]),
                [[kept, a.id], [null, a.id]]);

            const replies = [];
            for (const content of ['Synthetic reply one', 'Synthetic reply two']) {
                replies.push((await api(a, 'POST', `${prefix}/messages/${kept}/thread`, { content })).data.id);
            }
            const counter = async () => Number((await db.query('SELECT thread_reply_count FROM chat_messages WHERE id = $1', [kept])).rows[0].thread_reply_count);
            assert.equal(await counter(), 2);
            const twice = await Promise.all([0, 1].map(() => api(a, 'DELETE', `${prefix}/messages/${replies[0]}`)));
            assert.equal(twice.filter(res => res.status === 200).length, 1);
            assert.equal(await counter(), 1, 'deleting one reply twice counts once');
            assert.equal((await api(a, 'DELETE', `${prefix}/messages/${replies[1]}`)).status, 200);
            assert.equal(await counter(), 0);
        });
        await t.test('a retried text or file reaches the recipient exactly once, also when retries run at the same time', async () => {
            const parent = await insertMessage(privateChannel, root.id, 'Synthetic question');
            const copies = async key => (await db.query('SELECT id, reply_to FROM chat_messages WHERE client_message_id = $1', [key])).rows;
            const seenByRecipient = async id => {
                const list = await api(root, 'GET', `${prefix}/channels/${privateChannel}/messages`);
                assert.equal(list.status, 200);
                return list.data.filter(row => row.id === id).length;
            };
            const sendText = (key, extra = {}) => api(a, 'POST', `${prefix}/channels/${privateChannel}/messages`, {
                content: 'Synthetic retried text', clientMessageId: key, replyTo: parent, ...extra
            });
            const sendFile = async (key, extra = {}) => {
                const body = new FormData();
                body.append('file', new Blob([Buffer.from('Synthetic retried file')], { type: 'application/pdf' }), 'synthetic-retry.pdf');
                for (const [name, value] of Object.entries({ clientMessageId: key, replyTo: String(parent), ...extra })) body.append(name, value);
                const res = await fetch(`${origin}${prefix}/channels/${privateChannel}/upload`, { method: 'POST', headers: headers(a), body });
                return { status: res.status, data: await res.json() };
            };
            // The text route lets one user write once per 500 ms, so simultaneous text writes are raced on the
            // service function the route calls, over this fixture's own connections to the same database.
            const dbModule = require('../../db');
            const servicePool = dbModule.pool;
            dbModule.pool = db;
            const chat = require('../../services/chatService');
            dbModule.pool = servicePool;
            const throttlePause = () => new Promise(resolve => setTimeout(resolve, 600));
            const raceText = async key => {
                const { message, duplicate } = await chat.sendMessage(privateChannel, a.id, {
                    content: 'Synthetic retried text', clientMessageId: key, replyTo: parent
                });
                return { status: duplicate ? 200 : 201, data: message };
            };
            for (const [kind, send, race] of [['text', sendText, raceText], ['file', sendFile, sendFile]]) {
                // The server saved the message and its answer was lost: the client repeats the same operation.
                const lostKey = `msg-lost-${kind}-${f.suffix}`;
                const first = await send(lostKey);
                assert.equal(first.status, 201, JSON.stringify(first.data));
                assert.equal(Number(first.data.replyTo), Number(parent), `${kind}: the quote is stored`);
                const repeated = await send(lostKey);
                assert.equal(repeated.status, 200);
                assert.equal(repeated.data.id, first.data.id);

                // No earlier write: several retries race for the first one.
                const raceKey = `msg-race-${kind}-${f.suffix}`;
                const raced = await Promise.all(Array.from({ length: 6 }, () => race(raceKey)));
                assert.deepEqual(raced.map(res => res.status).sort(), [200, 200, 200, 200, 200, 201], JSON.stringify(raced.map(res => res.data)));
                assert.equal(new Set(raced.map(res => res.data.id)).size, 1);
                const late = await Promise.all(Array.from({ length: 6 }, () => send(raceKey)));
                assert.deepEqual(late.map(res => [res.status, res.data.id]), late.map(() => [200, raced[0].data.id]),
                    'later retries get the stored message, not the throttle');

                for (const key of [lostKey, raceKey]) {
                    const rows = await copies(key);
                    assert.equal(rows.length, 1, `${kind}: one row for ${key}`);
                    assert.equal(Number(rows[0].reply_to), Number(parent));
                    assert.equal(await seenByRecipient(rows[0].id), 1);
                    if (kind === 'file') {
                        const blobs = await db.query('SELECT id FROM chat_upload_blobs WHERE message_id = $1', [rows[0].id]);
                        assert.equal(blobs.rows.length, 1, 'the bytes are stored once');
                    }
                }
            }
            const blobCount = async () => Number((await db.query('SELECT COUNT(*) FROM chat_upload_blobs WHERE channel_id = $1', [privateChannel])).rows[0].count);
            const blobsBefore = await blobCount();
            assert.equal(blobsBefore, 2, 'two file operations, two stored files');

            // The quote was deleted meanwhile: nothing is stored until the person chooses to send without it.
            await db.query('UPDATE chat_messages SET deleted_at = NOW() WHERE id = $1', [parent]);
            for (const [kind, send] of [['text', sendText], ['file', sendFile]]) {
                const key = `msg-noquote-${kind}-${f.suffix}`;
                await throttlePause();
                const refused = await send(key);
                assert.equal(refused.status, 400);
                assert.equal(refused.data.code, 'reply_unavailable');
                assert.equal((await copies(key)).length, 0);
                await throttlePause();
                assert.equal((await send(key, { replyTo: kind === 'file' ? '' : null })).status, 201);
                const rows = await copies(key);
                assert.equal(rows.length, 1);
                assert.equal(rows[0].reply_to, null);
            }
            assert.equal(await blobCount(), blobsBefore + 1);
            await throttlePause();
        });

        await t.test('durable file bytes require the same live message/channel ACL on API and historical URLs', async () => {
            const body = new FormData();
            body.append('file', new Blob([Buffer.from('Synthetic durable file')], { type: 'image/png' }), 'synthetic.png');
            const uploaded = await fetch(`${origin}${prefix}/channels/${privateChannel}/upload`, { method: 'POST', headers: headers(a), body });
            assert.equal(uploaded.status, 201);
            const message = await uploaded.json();
            fileUrl = message.metadata?.file?.url || message.message?.metadata?.file?.url;
            assert.ok(fileUrl?.startsWith('/uploads/chat/'));
            for (const url of [fileUrl, fileUrl.replace('/uploads/chat/', prefix + '/uploads/')]) {
                const allowed = await fetch(origin + url, { headers: headers(a) });
                assert.equal(allowed.status, 200);
                assert.match(allowed.headers.get('cache-control'), /private.*no-store/);
                assert.equal(await allowed.text(), 'Synthetic durable file');
                const anonymous = await fetch(origin + url);
                assert.equal(anonymous.status, 401);
                assert.match(anonymous.headers.get('cache-control'), /no-store/);
                const denied = await fetch(origin + url, { headers: headers(b) });
                assert.ok([403, 404].includes(denied.status));
            }
            assert.equal((await api(a, 'POST', `${prefix}/channels/${privateChannel}/messages`, {
                content: 'Forged attachment', metadata: { file: { url: fileUrl } }
            })).status, 400);
        });

        await t.test('historical local files retain the first message owner and reject encoded static aliases', async () => {
            fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
            fs.writeFileSync(legacyPath, 'Synthetic historical file');
            const url = '/uploads/chat/' + legacyName;
            await insertMessage(privateChannel, root.id, 'Synthetic original upload', { file: { url, name: legacyName, type: 'file' } });
            assert.equal((await api(b, 'POST', prefix + '/channels', { name: 'Synthetic-denied-' + f.suffix })).status, 403, 'only management creates channels');
            const other = await api(root, 'POST', prefix + '/channels', { name: 'Synthetic-copy-' + f.suffix });
            assert.equal(other.status, 201);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [other.data.id, b.id]);
            await insertMessage(other.data.id, b.id, 'Synthetic historical copied metadata', { file: { url, name: legacyName, type: 'file' } });
            assert.equal((await fetch(origin + url, { headers: headers(a) })).status, 200);
            assert.equal((await fetch(origin + url, { headers: headers(b) })).status, 404);
            assert.equal((await fetch(origin + url.replace('/uploads/chat/', '/uploads/%63hat/'), { headers: headers(a) })).status, 404);
            assert.equal((await fetch(origin + url.replace('/uploads/chat/', '/%75ploads/chat/'), { headers: headers(a) })).status, 404);
        });

        await t.test('foreign booking links/previews cannot bypass Chat ownership or expose finance/contact fields', async () => {
            const parkBooking = 'qa-chat-park-' + f.suffix;
            const foreignBooking = 'qa-chat-foreign-' + f.suffix;
            await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, metadata)
                VALUES ('event_genix', $1, 'room', 'Synthetic Chat room', '{"workArea":"game_zone"}')`, ['room-chat-' + f.suffix]);
            await db.query(`INSERT INTO bookings (id, date, time, line_id, business_context, label, program_name, price, created_by, room_resource_id, room)
                VALUES ($1, '2026-11-18', '12:00', 'qa-line', 'event_genix', 'Synthetic Park booking', 'Synthetic', 900, $3, $4, 'Synthetic Chat room'),
                       ($2, '2026-11-18', '13:00', 'qa-line', 'dar', 'PRIVATE_FOREIGN_BOOKING', 'Synthetic foreign', 950, $3, NULL, 'Synthetic foreign room')`,
            [parkBooking, foreignBooking, root.user.username, 'room-chat-' + f.suffix]);
            const zoneChannel = await api(root, 'POST', prefix + '/booking-channel', { bookingId: parkBooking });
            assert.equal(zoneChannel.status, 200);
            assert.equal((await api(root, 'POST', `${prefix}/channels/${zoneChannel.data.channel.id}/members`, { userId: b.id })).status, 200);
            assert.equal((await api(b, 'GET', `${prefix}/channels/${zoneChannel.data.channel.id}/messages`)).status, 200, 'instructor reads a classified zone with channel membership');
            await db.query("UPDATE business_memberships SET action_denylist = ARRAY['timeline.game_zones.view'] WHERE business_id = $1 AND user_id = $2", [park.id, b.id]);
            assert.equal((await api(b, 'GET', `${prefix}/channels/${zoneChannel.data.channel.id}/messages`)).status, 403);
            await db.query("UPDATE business_memberships SET action_denylist = '{}' WHERE business_id = $1 AND user_id = $2", [park.id, b.id]);
            assert.equal((await api(root, 'POST', prefix + '/booking-channel', { bookingId: foreignBooking })).status, 404);
            const { rows: [foreignChannel] } = await db.query(`INSERT INTO chat_channels (slug, name, type, linked_booking_id, created_by)
                VALUES ($1, 'Synthetic foreign linked channel', 'booking', $2, $3) RETURNING id`, ['foreign-' + f.suffix, foreignBooking, root.id]);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [foreignChannel.id, root.id]);
            assert.equal((await api(root, 'GET', `${prefix}/channels/${foreignChannel.id}/messages`)).status, 403);
            assert.equal((await api(root, 'GET', prefix + '/channels')).data.some(row => row.id === foreignChannel.id), false);
            await insertMessage(privateChannel, root.id, 'Synthetic preview', { bookingPreview: {
                id: parkBooking, date: '2026-11-18', time: '12:00', label: 'Synthetic event', price: 'PRIVATE_FINANCE', phone: 'PRIVATE_CONTACT'
            } });
            await insertMessage(privateChannel, root.id, 'Synthetic foreign preview', { bookingPreview: { id: foreignBooking, label: 'PRIVATE_FOREIGN_PREVIEW' } });
            const messages = await api(root, 'GET', `${prefix}/channels/${privateChannel}/messages`);
            assert.equal(messages.status, 200);
            assert.equal(messages.data.some(row => row.metadata?.bookingPreview?.id === parkBooking), true);
            assert.equal(JSON.stringify(messages.data).includes('PRIVATE_FINANCE'), false);
            assert.equal(JSON.stringify(messages.data).includes('PRIVATE_CONTACT'), false);
            assert.equal(JSON.stringify(messages.data).includes('PRIVATE_FOREIGN_PREVIEW'), false);
            assert.ok(privateMessage);
        });

        await t.test('page denial, revoked membership, disabled module and aggregate scope fail closed for files and APIs', async () => {
            assert.equal((await api(a, 'GET', prefix + '/channels?businessScope=all')).status, 403);
            for (const [column, value, restore] of [['page_denylist', ['/chat'], []], ['is_active', false, true]]) {
                await db.query(`UPDATE business_memberships SET ${column} = $3 WHERE business_id = $1 AND user_id = $2`, [park.id, a.id, value]);
                assert.equal((await api(a, 'GET', prefix + '/channels')).status, 403);
                assert.equal((await fetch(origin + fileUrl, { headers: headers(a) })).status, 403);
                await db.query(`UPDATE business_memberships SET ${column} = $3 WHERE business_id = $1 AND user_id = $2`, [park.id, a.id, restore]);
            }
            await db.query("UPDATE businesses SET modules = '[\"training\"]' WHERE id = $1", [park.id]);
            assert.equal((await api(a, 'GET', prefix + '/channels')).status, 403);
            assert.equal((await fetch(origin + fileUrl, { headers: headers(a) })).status, 403);
        });
    } finally {
        if (fs.existsSync(legacyPath)) fs.unlinkSync(legacyPath);
        await db.end();
    }
});
