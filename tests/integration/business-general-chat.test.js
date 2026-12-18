'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { runBusinessGeneralChatSync, findBusinessGeneralChannelId } = require('../../services/businessGeneralChat');

test('actual PostgreSQL: general business chats, management-only channels, read privacy, manual delete and block', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [a, b, hr], api, park, dar, org } = f;
    const prefix = '/api/chat';
    const memberIds = async channelId => (await db.query(
        'SELECT user_id FROM chat_channel_members WHERE channel_id = $1 ORDER BY user_id', [channelId])).rows.map(row => Number(row.user_id));
    const sorted = ids => [...ids].sort((x, y) => x - y);
    const insertMessage = async (channelId, userId, content) => (await db.query(`INSERT INTO chat_messages
        (channel_id, user_id, seq, content) VALUES ($1, $2, next_chat_seq($1), $3) RETURNING id, seq`,
    [channelId, userId, content])).rows[0];
    try {
        for (const actor of [root, a, b, hr]) {
            await db.query(`INSERT INTO organization_memberships (organization_id, user_id) VALUES ($1, $2)
                ON CONFLICT DO NOTHING`, [org.id, actor.id]);
        }
        let parkChat; let darChat;

        await t.test('one chat per business, with that business staff only, created silently and idempotently', async () => {
            // hr works in both businesses; a and b only in Park; root only in Park.
            await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role)
                VALUES ($1, $2, $3, 'hr')`, [org.id, dar.id, hr.id]);
            const first = await runBusinessGeneralChatSync(db);
            assert.equal(first.failed, 0);
            parkChat = await findBusinessGeneralChannelId(db, 'event_genix');
            darChat = await findBusinessGeneralChannelId(db, 'dar');
            assert.ok(parkChat && darChat && parkChat !== darChat);
            assert.deepEqual(await memberIds(parkChat), sorted([root.id, a.id, b.id, hr.id]));
            assert.deepEqual(await memberIds(darChat), [hr.id], 'a person of one business never gets the other business chat');
            for (const actor of [a, b]) assert.equal((await memberIds(darChat)).includes(actor.id), false);
            const { rows: [silent] } = await db.query(`SELECT
                (SELECT count(*) FROM chat_messages WHERE channel_id = ANY($1::int[]))::int AS messages,
                (SELECT count(*) FROM chat_channels WHERE linked_entity_type = 'business')::int AS channels`, [[parkChat, darChat]]);
            assert.equal(silent.messages, 0, 'creation and sync write no messages');
            assert.equal(silent.channels, 2);
            const { rows: [channel] } = await db.query('SELECT is_default, type, linked_entity_key FROM chat_channels WHERE id = $1', [parkChat]);
            assert.deepEqual({ ...channel }, { is_default: false, type: 'general', linked_entity_key: 'event_genix' });
            await runBusinessGeneralChatSync(db);
            await runBusinessGeneralChatSync(db);
            assert.equal((await db.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_type = 'business'")).rows[0].n, 2);
            assert.deepEqual(await memberIds(parkChat), sorted([root.id, a.id, b.id, hr.id]));
        });

        await t.test('members see the chat; non-members and foreign-business staff do not', async () => {
            const list = await api(a, 'GET', prefix + '/channels');
            assert.equal(list.status, 200);
            assert.equal(list.data.some(row => row.id === parkChat), true);
            assert.equal(list.data.some(row => row.id === darChat), false);
            assert.equal((await api(a, 'GET', `${prefix}/channels/${darChat}/messages`)).status, 403);
            assert.equal((await api(a, 'POST', `${prefix}/channels/${darChat}/join`, {})).status, 403, 'no self-join into another business chat');
        });

        await t.test('a joiner is added, a leaver is removed, hand-added members stay', async () => {
            await db.query('UPDATE business_memberships SET is_active = false WHERE business_id = $1 AND user_id = $2', [park.id, b.id]);
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [darChat, a.id]);
            await runBusinessGeneralChatSync(db);
            assert.deepEqual(await memberIds(parkChat), sorted([root.id, a.id, hr.id]));
            assert.deepEqual(await memberIds(darChat), sorted([hr.id, a.id]), 'only synced members are managed');
            await db.query('UPDATE business_memberships SET is_active = true WHERE business_id = $1 AND user_id = $2', [park.id, b.id]);
            await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [darChat, a.id]);
            await runBusinessGeneralChatSync(db);
            assert.deepEqual(await memberIds(parkChat), sorted([root.id, a.id, b.id, hr.id]));
            await db.query('UPDATE users SET is_active = false WHERE id = $1', [hr.id]);
            await runBusinessGeneralChatSync(db);
            assert.equal((await memberIds(parkChat)).includes(hr.id), false);
            assert.deepEqual(await memberIds(darChat), []);
            await db.query('UPDATE users SET is_active = true WHERE id = $1', [hr.id]);
            await runBusinessGeneralChatSync(db);
            assert.equal((await memberIds(darChat)).includes(hr.id), true);
        });

        await t.test('only management creates an ordinary channel; DMs keep working', async () => {
            for (const actor of [a, b, hr]) {
                const denied = await api(actor, 'POST', prefix + '/channels', { name: 'Synthetic-denied-' + f.suffix });
                assert.equal(denied.status, 403);
                assert.equal(denied.data.error, 'channel_manage_required');
            }
            const created = await api(root, 'POST', prefix + '/channels', { name: 'Synthetic-managed-' + f.suffix });
            assert.equal(created.status, 201, JSON.stringify(created.data));
            assert.equal((await api(a, 'POST', prefix + '/dm', { targetUserId: b.id })).status, 200);
        });

        await t.test('read receipts stay private to the author and management; DMs keep their checks', async () => {
            const message = await insertMessage(parkChat, a.id, 'Synthetic author message');
            await insertMessage(parkChat, b.id, 'Synthetic other message');
            assert.equal((await api(b, 'PUT', `${prefix}/channels/${parkChat}/read`, { seq: message.seq })).status, 200);
            const asBystander = await api(hr, 'GET', `${prefix}/channels/${parkChat}/read-receipts`);
            assert.equal(asBystander.status, 200);
            assert.deepEqual(asBystander.data, [], 'a plain member without messages of their own sees nobody');
            const asAuthor = await api(a, 'GET', `${prefix}/channels/${parkChat}/read-receipts`);
            assert.equal(asAuthor.status, 200);
            assert.equal(asAuthor.data.find(row => Number(row.userId) === b.id)?.lastReadSeq, message.seq, 'the author sees that b read the message');
            const asManagement = await api(root, 'GET', `${prefix}/channels/${parkChat}/read-receipts`);
            assert.equal(asManagement.status, 200);
            assert.ok(asManagement.data.some(row => Number(row.userId) === b.id));
            const dm = await api(a, 'POST', prefix + '/dm', { targetUserId: b.id });
            const dmMessage = await insertMessage(dm.data.id, a.id, 'Synthetic DM');
            await api(b, 'PUT', `${prefix}/channels/${dm.data.id}/read`, { seq: dmMessage.seq });
            const dmReceipts = await api(a, 'GET', `${prefix}/channels/${dm.data.id}/read-receipts`);
            assert.equal(dmReceipts.status, 200);
            assert.ok(dmReceipts.data.some(row => Number(row.userId) === b.id), 'DM participants still see each other checkmarks');
        });

        await t.test('manual delete and manual block keep working', async () => {
            const own = await insertMessage(parkChat, b.id, 'Synthetic own message');
            const foreign = await insertMessage(parkChat, a.id, 'Synthetic foreign message');
            assert.equal((await api(b, 'DELETE', `${prefix}/messages/${foreign.id}`)).status, 403, 'a member cannot delete another message');
            assert.equal((await api(b, 'DELETE', `${prefix}/messages/${own.id}`)).status, 200, 'the author deletes their own message');
            assert.equal((await api(root, 'DELETE', `${prefix}/messages/${foreign.id}`)).status, 200, 'management moderates');
            await db.query(`INSERT INTO chat_mutes (channel_id, user_id, muted_by, reason, muted_until)
                VALUES ($1, $2, 'manual', 'Synthetic manual block', NOW() + interval '1 hour')`, [parkChat, b.id]);
            const blocked = await api(b, 'POST', `${prefix}/channels/${parkChat}/messages`, { content: 'Synthetic blocked send' });
            assert.equal(blocked.status, 403);
            assert.equal(blocked.data.code, 'chat_muted');
            assert.equal((await api(a, 'POST', `${prefix}/channels/${parkChat}/messages`, { content: 'Synthetic allowed send' })).status, 201);
        });
    } finally {
        await db.end();
    }
});
