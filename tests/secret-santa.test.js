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
    assert.deepEqual(eventInput(input), ['Командна гра', '2026-12-19', '2026-12-20', '2026-12-22', true, null, null]);
    assert.equal(eventInput({ ...input, budget: '500' }).at(-2), 500);
    for (const budget of [true, 0, 1.5, 'invalid', 1000001]) assert.throws(() => eventInput({ ...input, budget }), { status: 400 });
    assert.throws(() => eventInput({ ...input, drawDate: '2026-12-19' }), { status: 400 });
    assert.equal(eventInput({ ...input, registrationCloses: '2099-01-05', drawDate: '2099-01-05', giftDate: '2099-01-05', drawTime: '18:30' }).at(-1), '18:30');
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

test('a returning private Telegram participant receives a personal form without another code', async t => {
    const { createHash } = require('node:crypto');
    const { handleStart } = require('../services/secretSantaTelegram');
    const previous = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = 'https://8223324090-production.up.railway.app';
    t.after(() => {
        if (previous === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = previous;
    });
    const invite = 'b'.repeat(32);
    let stored;
    const client = { query: async (sql, params) => {
        assert.match(sql, /INSERT INTO secret_santa_bot_forms/);
        assert.deepEqual(params.slice(1), [invite, 42]);
        stored = params[0];
        return { rowCount: 1 };
    } };
    const message = { text: '/start santa_' + invite, from: { id: 42 }, chat: { id: 42, type: 'private' } };
    assert.equal(await handleStart(client, message, async (_, reply) => {
        const button = reply.reply_markup.inline_keyboard[0][0];
        assert.equal(button.text, 'Моя анкета');
        assert.equal(new URL(button.url).origin, 'https://eventgenix.app');
        const hash = new URLSearchParams(new URL(button.url).hash.slice(1));
        assert.equal(hash.get('join'), invite);
        assert.equal(createHash('sha256').update(hash.get('form')).digest('hex'), stored);
        return { ok: true };
    }), true);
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

test('envelopes display gift details without private delivery information', () => {
    const { envelopeDetails } = require('../services/secretSanta');
    const recipient = { wishes: 'Книга', interests: 'Кераміка', avoid_gifts: 'Парфуми', delivery_contact: 'qa@example.org' };
    const details = envelopeDetails(recipient, { budget: 500, gift_date: '2026-12-24' });
    assert.deepEqual(details.slice(0, 4), [
        ['Побажання до подарунка', 'Книга'], ['Інтереси', 'Кераміка'],
        ['Краще оминути', 'Парфуми'], ['Бюджет на подарунок', '500 грн']
    ]);
    assert.match(details[4][1], /24.*грудня.*2026/);
    assert.equal(details.length, 5);
    assert.deepEqual(envelopeDetails({ delivery_contact: 'private' }, {}), []);
});
test('plain Santa start explains the invitation without selecting a game or issuing a code', async () => {
    const { handleStart } = require('../services/secretSantaTelegram');
    const pool = { query: () => assert.fail('Plain start must not select a game') };
    let replied = false;
    const message = { text: '/start', from: { id: 42 }, chat: { id: 42, type: 'private' } };
    assert.equal(await handleStart(pool, message, async (_, body) => {
        assert.equal(body.chat_id, 42);
        assert.match(body.text, /запрошення від організатора/);
        assert.doesNotMatch(body.text, /[A-F0-9]{12}/);
        replied = true;
        return { ok: true };
    }), true);
    assert.equal(replied, true);
});

test('postal pickup is validated against the directory and shown only for postal gifts', async t => {
    const { shipping } = require('../services/santaPostal');
    const { envelopeDetails } = require('../services/secretSanta');
    const ref = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const input = { shippingName: 'Тест Отримувач', shippingPhone: '(050) 000-00-00', shippingRef: ref };
    let available = true;
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
        const request = JSON.parse(options.body);
        assert.deepEqual(request.methodProperties, { Ref: ref, Limit: '1' });
        return { ok: true, json: async () => ({ success: true, data: [{
            Ref: ref, Description: 'Поштомат №1', CityDescription: 'Київ', WarehouseStatus: available ? 'Working' : 'Closed'
        }] }) };
    });
    assert.equal(await shipping({ postal: false }, input), null);
    const address = await shipping({ postal: true }, input);
    assert.equal(address.phone, '+380500000000');
    assert.ok(envelopeDetails({ shipping: address }, { postal: true }).some(([, value]) => value === 'Київ, Поштомат №1'));
    assert.deepEqual(envelopeDetails({ shipping: address }, {}), []);
    available = false;
    await assert.rejects(shipping({ postal: true }, input), { status: 400 });
    await assert.rejects(shipping({ postal: true }, { ...input, shippingPhone: 'abc' }), { status: 400 });
});

test('new Santa links use the custom domain for both production hosts and preserve the QA origin', () => {
    const { santaPublicOrigin } = require('../services/secretSanta');
    assert.equal(santaPublicOrigin({ RAILWAY_PUBLIC_DOMAIN: '8223324090-production.up.railway.app' }), 'https://eventgenix.app');
    assert.equal(santaPublicOrigin({ PUBLIC_BASE_URL: 'https://eventgenix.app/' }), 'https://eventgenix.app');
    assert.equal(santaPublicOrigin({ RAILWAY_PUBLIC_DOMAIN: 'santa-qa-app-santa-qa.up.railway.app' }), 'https://santa-qa-app-santa-qa.up.railway.app');
    assert.equal(santaPublicOrigin({ PUBLIC_BASE_URL: 'http://127.0.0.1:8080' }), null);
});
