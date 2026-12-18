'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { syncBookingChatMembers, buildNotice, uniquePositiveIds } = require('../services/bookingChatMembership');

/** Fake pool: one shared state, a real per-key mutex for pg_advisory_xact_lock, rollback on failure. */
function makePool({ members = [], manual = [], hasChannel = true, failOn = null } = {}) {
    const state = {
        channel: hasChannel ? { id: 7 } : null,
        members: new Map([...members.map((id) => [id, 'event_staff']), ...manual.map((id) => [id, null])]),
        messages: [],
        committed: 0,
        rolledBack: 0
    };
    const locks = new Map();
    const names = { 1: 'Аніматор Один', 2: 'Аніматор Два', 3: 'Аніматор Три' };
    async function acquire(key) {
        while (locks.get(key)) await locks.get(key).promise;
        let release;
        const promise = new Promise((resolve) => { release = resolve; });
        locks.set(key, { promise, release });
        return () => { locks.delete(key); release(); };
    }
    return {
        state,
        async connect() {
            let snapshot = null;
            const held = [];
            return {
                async query(sql, params = []) {
                    await new Promise((resolve) => setImmediate(resolve));
                    if (sql === 'BEGIN') { snapshot = { channel: state.channel, members: new Map(state.members), messages: [...state.messages] }; return { rows: [] }; }
                    if (sql === 'COMMIT') { held.splice(0).forEach((release) => release()); state.committed += 1; return { rows: [] }; }
                    if (sql === 'ROLLBACK') {
                        Object.assign(state, { channel: snapshot.channel, members: snapshot.members, messages: snapshot.messages });
                        held.splice(0).forEach((release) => release());
                        state.rolledBack += 1;
                        return { rows: [] };
                    }
                    if (/pg_advisory_xact_lock/.test(sql)) { held.push(await acquire(params[0])); return { rows: [] }; }
                    if (/FROM chat_channels\s+WHERE linked_entity_type/.test(sql)) return { rows: state.channel ? [state.channel] : [] };
                    if (/INSERT INTO chat_channels/.test(sql)) { state.channel = { id: 7 }; return { rows: [{ id: 7 }] }; }
                    if (/SELECT user_id, managed_by FROM chat_channel_members/.test(sql)) return { rows: [...state.members].map(([user_id, managed_by]) => ({ user_id, managed_by })) };
                    if (/DELETE FROM chat_channel_members/.test(sql)) {
                        if (failOn === 'delete') throw new Error('boom');
                        params[1].forEach((id) => { if (state.members.get(id) === params[2]) state.members.delete(id); });
                        return { rows: [] };
                    }
                    if (/INSERT INTO chat_channel_members/.test(sql)) { params[1].forEach((id) => { if (!state.members.has(id)) state.members.set(id, params[2]); }); return { rows: [] }; }
                    if (/FROM users\s+WHERE id = ANY/.test(sql)) return { rows: params[0].map((id) => ({ id, display_name: names[id] })) };
                    if (/next_chat_seq/.test(sql)) return { rows: [{ seq: state.messages.length + 1 }] };
                    if (/username = 'openclaw'/.test(sql)) return { rows: [{ id: 99 }] };
                    if (/INSERT INTO chat_messages/.test(sql)) { state.messages.push({ content: params[3], metadata: JSON.parse(params[4]) }); return { rows: [{ id: state.messages.length }] }; }
                    throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
                },
                release() {}
            };
        }
    };
}

const base = { bookingId: 'B1', bookingDate: '2026-12-20' };

test('replacing an animator ends the old membership, adds the new one and notifies once', async () => {
    const pool = makePool({ members: [1, 3] });
    const result = await syncBookingChatMembers(pool, { ...base, staffUserIds: [2, 3] });
    assert.deepEqual(result.added, [2]);
    assert.deepEqual(result.removed, [1]);
    assert.deepEqual([...pool.state.members.keys()].sort(), [2, 3]);
    assert.equal(pool.state.messages.length, 1);
    assert.match(pool.state.messages[0].content, /додано: Аніматор Два; прибрано: Аніматор Один/);
    assert.equal(pool.state.committed, 1);
});

test('the same staff set again changes nothing and sends no notice', async () => {
    const pool = makePool({ members: [2, 3] });
    const result = await syncBookingChatMembers(pool, { ...base, staffUserIds: [3, 2, 2, '3'] });
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);
    assert.equal(pool.state.messages.length, 0);
});

test('a missing channel is created with the staff, without a change notice', async () => {
    const pool = makePool({ hasChannel: false });
    const result = await syncBookingChatMembers(pool, { ...base, staffUserIds: [1, 2] });
    assert.equal(result.created, true);
    assert.deepEqual([...pool.state.members.keys()].sort(), [1, 2]);
    assert.equal(pool.state.messages.length, 0);
});

test('no channel and no staff creates nothing', async () => {
    const pool = makePool({ hasChannel: false });
    const result = await syncBookingChatMembers(pool, { ...base, staffUserIds: [] });
    assert.equal(result.channelId, null);
    assert.equal(pool.state.channel, null);
});

test('two parallel changes are serialized: the final list is exactly the last set, one notice each', async () => {
    const pool = makePool({ members: [1] });
    await Promise.all([
        syncBookingChatMembers(pool, { ...base, staffUserIds: [2] }),
        syncBookingChatMembers(pool, { ...base, staffUserIds: [3] })
    ]);
    const final = [...pool.state.members.keys()];
    assert.equal(final.length, 1, 'never a mixed list');
    assert.ok([2, 3].includes(final[0]));
    assert.equal(pool.state.messages.length, 2);
});

test('a failure rolls the whole change back, including the notice', async () => {
    const pool = makePool({ members: [1, 3], failOn: 'delete' });
    await assert.rejects(() => syncBookingChatMembers(pool, { ...base, staffUserIds: [2, 3] }), /boom/);
    assert.deepEqual([...pool.state.members.keys()].sort(), [1, 3]);
    assert.equal(pool.state.messages.length, 0);
    assert.equal(pool.state.rolledBack, 1);
});

test('invalid input is rejected and helpers behave', async () => {
    await assert.rejects(() => syncBookingChatMembers(makePool(), { bookingId: '', bookingDate: '2026-12-20', staffUserIds: [1] }), /required/);
    await assert.rejects(() => syncBookingChatMembers(makePool(), { bookingId: 'B1', bookingDate: '20.12.2026', staffUserIds: [1] }), /required/);
    assert.deepEqual(uniquePositiveIds([3, '2', 2, 0, -1, 'x', null]), [2, 3]);
    assert.equal(buildNotice({ added: [1], removed: [], names: new Map([[1, 'Оля']]) }), 'Склад події змінено — додано: Оля');
});

test('people who joined by hand are never removed, and a hand-added staff member stays', async () => {
    const pool = makePool({ members: [1], manual: [5, 2] });
    const result = await syncBookingChatMembers(pool, { ...base, staffUserIds: [2, 3] });
    assert.deepEqual(result.removed, [1]);
    assert.deepEqual(result.added, [3]);
    assert.deepEqual([...pool.state.members.keys()].sort(), [2, 3, 5]);
    assert.equal(pool.state.members.get(2), null, 'a hand-added member keeps its own marker');
    assert.equal(pool.state.members.get(3), 'event_staff');
});
