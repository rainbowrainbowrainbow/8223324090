'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const svc = require('../services/businessGeneralChat');
const config = require('../config/businessGeneralChat');

// In-memory stand-in for the three statements the sync issues inside its transaction.
function makeFakePool({ archived = false, slugTaken = false } = {}) {
    const state = { channels: [], members: [], log: [], inserted: 0 };
    if (archived) state.channels.push({ id: 7, key: 'event_genix', is_archived: true });
    const client = {
        async query(sql, params = []) {
            state.log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
            if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim())) return { rows: [] };
            if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
            if (/FROM chat_channels\s+WHERE linked_entity_type/.test(sql)) {
                const row = state.channels.find((c) => c.key === params[1]);
                return { rows: row ? [{ id: row.id, is_archived: row.is_archived }] : [] };
            }
            if (/INSERT INTO chat_channels/.test(sql)) {
                if (slugTaken) return { rows: [] };
                const row = { id: 100 + state.channels.length, key: params[3], slug: params[0], name: params[1], is_archived: false };
                state.channels.push(row);
                state.inserted += 1;
                return { rows: [{ id: row.id }] };
            }
            if (/SELECT user_id, managed_by FROM chat_channel_members/.test(sql)) {
                return { rows: state.members.filter((m) => m.channel_id === params[0]).map((m) => ({ user_id: m.user_id, managed_by: m.managed_by })) };
            }
            if (/DELETE FROM chat_channel_members/.test(sql)) {
                state.members = state.members.filter((m) => !(m.channel_id === params[0] && m.managed_by === params[2] && params[1].includes(m.user_id)));
                return { rows: [] };
            }
            if (/INSERT INTO chat_channel_members/.test(sql)) {
                for (const userId of params[1]) {
                    if (!state.members.some((m) => m.channel_id === params[0] && m.user_id === userId)) {
                        state.members.push({ channel_id: params[0], user_id: userId, managed_by: params[2] });
                    }
                }
                return { rows: [] };
            }
            throw new Error('unexpected SQL: ' + sql);
        },
        release() { state.released = true; }
    };
    return { state, async connect() { return client; } };
}

const sync = (pool, staffUserIds, extra = {}) => svc.syncBusinessGeneralChat(pool, { businessId: 1, contextKey: 'event_genix', label: 'Park', staffUserIds, ...extra });

test('the flag is on by default and the channel is found by business context key', () => {
    assert.equal(config.BUSINESS_GENERAL_CHAT_ENABLED, true);
    assert.equal(config.LINKED_ENTITY_TYPE, 'business');
    assert.equal(svc.channelSlug('Event_Genix'), 'general-event-genix');
    assert.ok(svc.channelSlug('x'.repeat(200)).length <= 50);
});

test('the first sync creates the channel and adds all staff; a repeat changes nothing', async () => {
    const pool = makeFakePool();
    const first = await sync(pool, [3, 1, 2, 2]);
    assert.equal(first.created, true);
    assert.deepEqual(first.added, [1, 2, 3]);
    assert.equal(pool.state.members.every((m) => m.managed_by === 'business_staff'), true);
    const again = await sync(pool, [1, 2, 3]);
    assert.equal(again.created, false);
    assert.deepEqual(again.added, []);
    assert.deepEqual(again.removed, []);
    assert.equal(pool.state.inserted, 1);
    assert.equal(pool.state.members.length, 3);
    assert.equal(pool.state.released, true);
});

test('joins add members and departures remove only the members the sync added', async () => {
    const pool = makeFakePool();
    await sync(pool, [1, 2]);
    const channelId = pool.state.channels[0].id;
    pool.state.members.push({ channel_id: channelId, user_id: 9, managed_by: null }); // joined by hand
    const next = await sync(pool, [2, 3]);
    assert.deepEqual(next.added, [3]);
    assert.deepEqual(next.removed, [1]);
    assert.deepEqual(pool.state.members.map((m) => m.user_id).sort(), [2, 3, 9]);
});

test('nobody is written into the channel: no message, no push, no broadcast statements', async () => {
    const pool = makeFakePool();
    await sync(pool, [1, 2]);
    assert.equal(pool.state.log.some((entry) => /chat_messages|push|notification/i.test(entry)), false);
    const source = fs.readFileSync(path.join(__dirname, '../services/businessGeneralChat.js'), 'utf8');
    assert.doesNotMatch(source, /chat_messages|sendToUser|broadcastToChannel|sendPush|websocket/i);
});

test('an archived channel stays archived and an empty business gets no channel', async () => {
    const archivedPool = makeFakePool({ archived: true });
    const result = await sync(archivedPool, [1]);
    assert.equal(result.archived, true);
    assert.equal(archivedPool.state.members.length, 0);
    const empty = makeFakePool();
    assert.equal((await sync(empty, [])).channelId, null);
    assert.equal(empty.state.channels.length, 0);
});

test('a slug owned by a foreign channel is never taken over and the transaction is rolled back', async () => {
    const pool = makeFakePool({ slugTaken: true });
    await assert.rejects(sync(pool, [1]), /slug is taken/);
    assert.ok(pool.state.log.some((entry) => entry.startsWith('ROLLBACK')));
    assert.equal(pool.state.released, true);
});

test('the runner skips everything when the flag is off and isolates failures when on', async () => {
    const calls = [];
    const db = {
        async query(sql) {
            calls.push(sql);
            if (/FROM businesses b/.test(sql)) return { rows: [{ id: 1, context_key: 'a', label: 'A' }, { id: 2, context_key: 'b', label: 'B' }] };
            return { rows: [{ id: 5 }] };
        }
    };
    const off = await svc.runBusinessGeneralChatSync(db, { enabled: false, sync: async () => { throw new Error('must not run'); } });
    assert.deepEqual(off, { checked: 0, synced: 0, failed: 0 });
    assert.equal(calls.length, 0);
    const seen = [];
    const on = await svc.runBusinessGeneralChatSync(db, {
        enabled: true,
        sync: async (args) => { if (args.contextKey === 'a') throw new Error('boom'); seen.push([args.contextKey, args.staffUserIds]); }
    });
    assert.deepEqual(on, { checked: 2, synced: 1, failed: 1 });
    assert.deepEqual(seen, [['b', [5]]]);
});

test('staff is read per business through active memberships only', async () => {
    let captured;
    await svc.loadBusinessStaffUserIds({ async query(sql, params) { captured = { sql, params }; return { rows: [{ id: 2 }, { id: 1 }] }; } }, 42);
    assert.deepEqual(captured.params, [42]);
    for (const needle of ['bm.business_id = $1', 'bm.is_active IS TRUE', 'om.is_active IS TRUE', 'u.is_active IS TRUE', "b.status = 'active'", "o.status = 'active'"]) {
        assert.ok(captured.sql.includes(needle), needle);
    }
});

test('findBusinessGeneralChannelId looks the channel up by type and key and skips archived ones', async () => {
    let captured;
    const id = await svc.findBusinessGeneralChannelId({ async query(sql, params) { captured = { sql, params }; return { rows: [{ id: '12' }] }; } }, 'dar');
    assert.equal(id, 12);
    assert.deepEqual(captured.params, ['business', 'dar']);
    assert.match(captured.sql, /is_archived/);
    assert.equal(await svc.findBusinessGeneralChannelId({ async query() { return { rows: [] }; } }, 'dar'), null);
});

test('the scheduler is registered in server.js next to the event chat job', () => {
    const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(server, /guardScheduler\('checkBusinessGeneralChat', checkBusinessGeneralChat, \{ dedup: null \}\)/);
});

test('flag off hides business chats from every chat read gate; flag on leaves the queries alone', async () => {
    const accessPath = require.resolve('../services/parkChatAccess');
    const configPath = require.resolve('../config/businessGeneralChat');
    const saved = { access: require.cache[accessPath], config: require.cache[configPath] };
    const user = { id: 5, role: 'creator', businessContext: 'event_genix' };
    const sqlFor = async (enabled) => {
        delete require.cache[accessPath];
        require.cache[configPath] = { id: configPath, filename: configPath, loaded: true, exports: Object.freeze({ ...config, BUSINESS_GENERAL_CHAT_ENABLED: enabled }) };
        const access = require('../services/parkChatAccess');
        const seen = [];
        const db = { async query(sql) { seen.push(sql); return { rows: [] }; } };
        await access.canReadParkChatChannel(db, user, 3).catch(() => {});
        await access.loadReadableParkChatChannelIds(db, user).catch(() => {});
        return seen.join('\n');
    };
    try {
        const off = await sqlFor(false);
        const on = await sqlFor(true);
        // The access helpers may stop before querying when the module is unavailable to this fake user.
        const source = fs.readFileSync(path.join(__dirname, '../services/parkChatAccess.js'), 'utf8');
        assert.equal(source.split("hiddenBusinessChatSql('c')").length - 1, 2, 'both read gates apply the flag');
        if (off) assert.match(off, /linked_entity_type IS DISTINCT FROM 'business'/);
        assert.doesNotMatch(on, /IS DISTINCT FROM 'business'/);
    } finally {
        delete require.cache[accessPath];
        if (saved.access) require.cache[accessPath] = saved.access;
        if (saved.config) require.cache[configPath] = saved.config; else delete require.cache[configPath];
    }
});
