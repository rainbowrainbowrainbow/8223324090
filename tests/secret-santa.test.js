'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { circleDraw, eventInput, guestKeyHash, guestProfile, requireGuestInvitation, drawNextEvent } = require('../services/secretSanta');

test('a draw forms one circle without self assignments or reciprocal pairs', () => {
    const ids = Array.from({ length: 200 }, (_, index) => index + 1);
    const pairs = new Map(circleDraw(ids));
    assert.equal(pairs.size, ids.length);
    const visited = new Set();
    let position = ids[0];
    do {
        assert.ok(pairs.has(position));
        assert.ok(!visited.has(position));
        visited.add(position);
        position = pairs.get(position);
    } while (position !== ids[0]);
    assert.equal(visited.size, ids.length);
    assert.throws(() => circleDraw([1, 2]), RangeError);
    assert.throws(() => circleDraw([1, 2, 2]), RangeError);
});

test('dates are valid Kyiv calendar days in registration, draw, gift order', () => {
    const input = {
        title: ' Командна гра ',
        registrationCloses: '2026-12-19',
        drawDate: '2026-12-20',
        giftDate: '2026-12-22',
        guestRegistration: true
    };
    assert.deepEqual(eventInput(input), ['Командна гра', '2026-12-19', '2026-12-20', '2026-12-22', true, null]);
    assert.equal(eventInput({ ...input, budget: '500' }).at(-1), 500);
    for (const budget of [true, 0, 1.5, 'invalid', 1000001]) assert.throws(() => eventInput({ ...input, budget }), { status: 400 });
    assert.throws(() => eventInput({ ...input, drawDate: '2026-12-19' }), { status: 400 });
    assert.throws(() => eventInput({ ...input, giftDate: '2026-02-30' }), { status: 400 });
    assert.throws(() => eventInput({ ...input, drawDate: '2026-12-20T00:00:00Z' }), { status: 400 });
});

test('guest envelope key is stored only as a one-way digest', () => {
    const key = 'ab'.repeat(32);
    assert.match(guestKeyHash(key), /^[a-f0-9]{64}$/);
    assert.notEqual(guestKeyHash(key), key);
    assert.throws(() => guestKeyHash('1234'), { status: 400 });
});

test('a task failure rolls back the draw without announcing completed envelopes', async () => {
    const statements = [];
    const participants = [
        { id: 11, user_id: 21, username: 'test-user', is_active: true },
        { id: 12, user_id: null },
        { id: 13, user_id: null }
    ];
    const client = {
        async query(query) {
            statements.push(query);
            if (query.includes('SELECT e.id')) {
                return { rows: [{ id: 1, business_context: 'event_genix', gift_date: '2026-12-22' }] };
            }
            if (query.includes('SELECT p.id')) return { rows: participants };
            return { rows: [] };
        },
        release() { statements.push('RELEASE'); }
    };
    const pool = { connect: async () => client };
    await assert.rejects(drawNextEvent(pool, async (task, options) => {
        assert.equal(task.owner_user_id, 21);
        assert.equal(task.visibility, 'private');
        assert.equal(task.source_id, '1:11');
        assert.equal(options.pool, client);
        throw new Error('Task write failed');
    }), /Task write failed/);
    assert.equal(statements.filter(query => query.includes('SET recipient_id')).length, 3);
    assert.ok(!statements.some(query => query.includes('SET drawn_at')));
    assert.deepEqual(statements.slice(-2), ['ROLLBACK', 'RELEASE']);
});

test('rotating or closing signup preserves an existing participant but bars new registrations', () => {
    const event = { invite_token: 'current', guest_registration: true };
    assert.doesNotThrow(() => requireGuestInvitation(event, 'current', null));
    assert.throws(() => requireGuestInvitation(event, 'previous', null), { status: 404 });
    assert.doesNotThrow(() => requireGuestInvitation(event, 'previous', { id: 7 }));
    event.guest_registration = false;
    assert.throws(() => requireGuestInvitation(event, 'current', null), { status: 404 });
    assert.doesNotThrow(() => requireGuestInvitation(event, 'previous', { id: 7 }));
});

test('guest questionnaire accepts delivery contacts and preserves legacy registrations', () => {
    assert.deepEqual(guestProfile({}), { contact: null, interests: '', avoid: '' });
    assert.deepEqual(guestProfile({ contact: ' @winter_guest ', interests: ' pottery ', avoid: ' perfume ' }),
        { contact: '@winter_guest', interests: 'pottery', avoid: 'perfume' });
    assert.equal(guestProfile({ contact: 'guest@example.org' }).contact, 'guest@example.org');
    for (const contact of ['', '   ', 'a name', 'https://example.org']) {
        assert.throws(() => guestProfile({ contact }), { status: 400 });
    }
    assert.throws(() => guestProfile({ interests: 'a'.repeat(401) }), { status: 400 });
});

test('bot registration only replies to a private chat started by its owner', async () => {
    const { handleStart } = require('../services/secretSantaTelegram');
    const unused = { query: () => assert.fail('Unexpected database access') };
    const noSend = () => assert.fail('Unexpected Telegram reply');
    const start = { text: '/start santa_' + 'a'.repeat(32), from: { id: 1 } };
    assert.equal(await handleStart(unused, { text: '/help' }, noSend), false);
    assert.equal(await handleStart(unused, { ...start, chat: { type: 'group', id: 1 } }, noSend), true);
    assert.equal(await handleStart(unused, { ...start, chat: { type: 'private', id: 2 } }, noSend), true);
});

test('unavailable Telegram codes cannot create a delivery binding', async () => {
    const { bindCode } = require('../services/secretSantaTelegram');
    const client = { query: async (sql, parameters) => {
        assert.match(sql, /DELETE FROM secret_santa_bot_codes/);
        assert.equal(parameters[0], 2);
        assert.match(parameters[1], /^[a-f0-9]{64}$/);
        return { rows: [] };
    } };
    await assert.rejects(bindCode(client, 2, 7, 'invalid'), { status: 400 });
    await assert.rejects(bindCode(client, 2, 7, 'a'.repeat(12)), { status: 400 });
});

test('Telegram delivery leaves temporary failures retryable and stops after five attempts', async () => {
    const { deliverPending } = require('../services/secretSantaTelegram');
    for (const attempts of [1, 5]) {
        const statements = [];
        const item = { participant_id: 12, chat_id: 345, invite_token: 'a'.repeat(32), attempts };
        const queue = [item];
        const pool = { query: async sql => {
            statements.push(sql);
            return { rows: sql.includes('WITH pending') ? queue.splice(0, 1) : [] };
        } };
        await deliverPending(pool, async () => { throw new Error('Temporary network failure'); }, 'https://example.org');
        assert.equal(statements.some(sql => sql.includes('SET failed_at=now()')), attempts === 5);
        assert.ok(!statements.some(sql => sql.includes('SET sent_at=now()')));
    }
});
