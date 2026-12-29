'use strict';

// Real-PostgreSQL contract for task decisions in chats: migration 517, the switch and the posts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const MIGRATION = fs.readFileSync(path.join(__dirname, '../../db/migrations/517_chat_task_outcomes.sql'), 'utf8');

test('task decisions reach only the chats that switched them on', { skip: !enabled }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString(), options: '-c timezone=UTC' });
    t.after(() => db.end());
    const chat = require('../../services/chatService');
    const { publishTaskOutcome } = require('../../services/taskOutcomeChat');
    const suffix = randomBytes(4).toString('hex');

    const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
    const fixture = await createParkWorkFixture(['waiter', 'instructor']);
    t.after(() => fixture.db.end());
    const [worker, stranger] = fixture.actors;
    const { rows: [task] } = await db.query(
        `INSERT INTO tasks(title, owner_user_id, visibility, business_context, created_by)
         VALUES ('Fixture task', $1, 'team', 'event_genix', 'fixture') RETURNING *`, [worker.id]);
    const channel = async (name, entityKey = null) => {
        const { rows: [row] } = await db.query(
            `INSERT INTO chat_channels (slug, name, linked_entity_type, linked_entity_key)
             VALUES ($1, $2, $3, $4) RETURNING id, task_outcomes_enabled`,
            [`toc-${suffix}-${name}`, name, entityKey ? 'business' : null, entityKey]);
        await db.query('INSERT INTO chat_channel_members(channel_id,user_id) VALUES ($1,$2)', [row.id, worker.id]);
        return row;
    };
    const messages = async id => (await db.query('SELECT content, metadata FROM chat_messages WHERE channel_id = $1 ORDER BY seq', [id])).rows;
    const publish = async (version, extra = {}) => {
        await db.query('UPDATE tasks SET version=$2, business_context=$3 WHERE id=$1',
            [task.id, version, extra.business_context || 'event_genix']);
        return publishTaskOutcome({ event: 'missed', actorId: worker.id, task: { ...task, version, ...extra } },
            { db, broadcast: async () => {} });
    };

    await t.test('off by default, one switch does not touch another chat', async () => {
        const on = await channel('on');
        const off = await channel('off');
        assert.deepEqual([on.task_outcomes_enabled, off.task_outcomes_enabled], [false, false]);
        assert.deepEqual((await publish(1)).filter(id => [on.id, off.id].includes(id)), []);

        assert.equal((await chat.updateChannel(on.id, { taskOutcomesEnabled: true })).taskOutcomesEnabled, true);
        await Promise.all([publish(2), publish(2), publish(2)]);
        assert.equal((await messages(on.id)).length, 1, 'a repeated call posts nothing new');
        await publish(3);
        assert.equal((await messages(on.id)).length, 2);
        assert.equal((await messages(off.id)).length, 0);

        await chat.updateChannel(on.id, { name: 'renamed' });
        assert.equal((await publish(4)).includes(on.id), true, 'renaming keeps the switch');
        await chat.updateChannel(on.id, { taskOutcomesEnabled: false });
        assert.equal((await publish(5)).includes(on.id), false);
    });

    await t.test('another business gets nothing from the park and the park nothing from it', async () => {
        const park = await channel('park');
        const foreign = await channel('foreign', 'dar');
        await db.query(`UPDATE businesses SET modules='["tasks"]'::jsonb WHERE id=$1`, [fixture.dar.id]);
        await db.query(`INSERT INTO business_memberships(organization_id,business_id,user_id,role)
            VALUES ($1,$2,$3,'waiter')`, [fixture.org.id, fixture.dar.id, worker.id]);
        for (const { id } of [park, foreign]) await chat.updateChannel(id, { taskOutcomesEnabled: true });
        await publish(10);
        assert.deepEqual([(await messages(park.id)).length, (await messages(foreign.id)).length], [1, 0]);
        await publish(11, { business_context: 'dar' });
        assert.deepEqual([(await messages(park.id)).length, (await messages(foreign.id)).length], [1, 1]);
        for (const { id } of [park, foreign]) await chat.updateChannel(id, { taskOutcomesEnabled: false });
    });

    await t.test('one inaccessible member blocks the whole message, including stale and private snapshots', async () => {
        const group = await channel('audience');
        await chat.updateChannel(group.id, { taskOutcomesEnabled: true });
        await db.query('INSERT INTO chat_channel_members(channel_id,user_id) VALUES ($1,$2)', [group.id, stranger.id]);
        await publish(20);
        assert.deepEqual(await messages(group.id), []);
        await db.query('DELETE FROM chat_channel_members WHERE channel_id=$1 AND user_id=$2', [group.id, stranger.id]);
        await publish(21);
        assert.equal((await messages(group.id)).length, 1);
        await db.query("UPDATE tasks SET visibility='private' WHERE id=$1", [task.id]);
        await publish(22);
        await db.query("UPDATE tasks SET visibility='team' WHERE id=$1", [task.id]);
        const broadcasts = [];
        await publishTaskOutcome({ event: 'missed', task: { ...task, version: 19 } },
            { db, broadcast: async id => broadcasts.push(id) });
        assert.deepEqual(broadcasts, []);
        await db.query('UPDATE business_memberships SET is_active=false WHERE user_id=$1', [worker.id]);
        await publish(23);
        assert.equal((await messages(group.id)).length, 1);
        await chat.updateChannel(group.id, { taskOutcomesEnabled: false });
    });

    await t.test('the test chat belongs to the owner account only and a repeated run changes nothing', async () => {
        const provision = fs.readFileSync(path.join(__dirname, '../../scripts/provision-task-outcomes-test.sql'), 'utf8');
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const testChat = async () => (await client.query(
                `SELECT c.id, c.is_default, c.created_by, c.task_outcomes_enabled,
                        ARRAY(SELECT user_id FROM chat_channel_members WHERE channel_id = c.id ORDER BY user_id) AS members
                   FROM chat_channels c WHERE slug = 'task-outcomes-test'`)).rows;
            await client.query("DELETE FROM chat_channels WHERE slug = 'task-outcomes-test'");
            await client.query("UPDATE users SET username = 'toc-other-' || id WHERE username = 'Sergey' OR id = 4");
            await client.query(MIGRATION);
            await client.query(provision, [4, 'Sergey']);
            assert.deepEqual(await testChat(), [], 'another account with this number gets no chat');

            await client.query(`INSERT INTO users(id, username, password_hash, name, role) VALUES (4, 'Sergey', 'test-only', 'Fixture owner', 'creator')
                ON CONFLICT (id) DO UPDATE SET username = 'Sergey', is_active = true`);
            await client.query(MIGRATION);
            assert.deepEqual(await testChat(), [], 'migration never creates the owner chat');
            await client.query(provision, [4, 'unconfirmed']);
            assert.deepEqual(await testChat(), []);
            await client.query(provision, [4, 'Sergey']);
            const [created] = await testChat();
            assert.deepEqual([created.is_default, created.created_by, created.task_outcomes_enabled, created.members], [false, 4, true, [4]]);

            await client.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [created.id, worker.id === 4 ? stranger.id : worker.id]);
            await client.query('UPDATE chat_channels SET task_outcomes_enabled = false WHERE id = $1', [created.id]);
            const before = await testChat();
            await client.query(MIGRATION);
            assert.equal((await client.query(provision, [4, 'Sergey'])).rowCount, 0);
            assert.deepEqual(await testChat(), before, 'invited people and a switched-off chat stay as they are');
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });
});
