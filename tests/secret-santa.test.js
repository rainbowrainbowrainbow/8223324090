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
    assert.deepEqual(eventInput(input), ['Командна гра', '2026-12-19', '2026-12-20', '2026-12-22', true]);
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
