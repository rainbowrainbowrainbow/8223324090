'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocket } = require('ws');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const COOKIE = /^(eg_guest_[0-9]+)=([A-Za-z0-9_-]{43}); Path=\/api\/guest-chat; Expires=[^;]+; HttpOnly; SameSite=Strict$/;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await check()) return;
        await pause(50);
    }
    assert.fail('Timed out: ' + label);
}

test('a guest sees only the guest chat of the own event, and only while the access lasts', async t => {
    const f = await createParkWorkFixture(['waiter', 'manager', 'admin']);
    const { db, root, api, origin } = f;
    const [waiter, manager, admin] = f.actors;
    const streams = [];

    const addEvent = async tag => {
        const id = `BK-GUEST-${tag}-${f.suffix}`;
        await db.query(`INSERT INTO bookings (id, date, time, line_id, status, room, room_resource_id, notes, created_at, updated_at)
            VALUES ($1, '2031-05-10', '12:00', 'guest-line', 'confirmed', 'SYNTHETIC_ROOM', 'guest-room', 'SYNTHETIC_BOOKING_NOTE', now(), now())`, [id]);
        const { rows: [channel] } = await db.query(`INSERT INTO chat_channels
            (slug, name, description, is_default, type, linked_booking_id, is_archived, created_by)
            VALUES ($1, $1, '', false, 'booking', $2, false, $3) RETURNING id`, [`event-${tag}-${f.suffix}`, id, waiter.id]);
        for (const user of [root, waiter, manager]) {
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [channel.id, user.id]);
        }
        await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata)
            VALUES ($1, $2, next_chat_seq($1), 'SYNTHETIC_INTERNAL_MESSAGE', '{}'::jsonb)`, [channel.id, root.id]);
        return channel.id;
    };

    // A browser without any CRM session.
    const guestCall = async (guest, method, url, body, headers = {}) => {
        const response = await fetch(origin + url, {
            method, redirect: 'manual',
            headers: { ...(guest?.cookie ? { cookie: guest.cookie } : {}),
                ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-guest-chat': '1' }), ...headers },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await response.text();
        let data = null;
        try { data = JSON.parse(text); } catch { /* not JSON */ }
        return { status: response.status, data, text, setCookie: response.headers.get('set-cookie') };
    };
    const manage = (channelId, tail) => `/api/event-guest-chat/${channelId}${tail}`;
    const createLink = async (channelId, termDays = 1) => {
        const reply = await api(root, 'POST', manage(channelId, '/invites'), { termDays });
        assert.equal(reply.status, 201, JSON.stringify(reply.data));
        return reply.data;
    };
    const join = async (channelId, name, { confirm = true } = {}) => {
        const { token, invite } = await createLink(channelId);
        const reply = await guestCall(null, 'POST', '/api/guest-chat/join', { token, name });
        assert.equal(reply.status, 201, reply.text);
        const [, cookieName, session] = COOKIE.exec(reply.setCookie);
        const guest = { id: reply.data.id, token, session, cookie: `${cookieName}=${session}`, base: `/api/guest-chat/${reply.data.id}` };
        assert.equal(guest.id, invite.id);
        if (confirm) assert.equal((await api(root, 'POST', manage(channelId, `/invites/${guest.id}/confirm`), {})).status, 200);
        return guest;
    };
    const live = async guest => {
        const controller = new AbortController();
        const response = await fetch(origin + guest.base + '/stream', { headers: { cookie: guest.cookie }, signal: controller.signal });
        const stream = { status: response.status, text: '', closed: false, closedAt: 0, stop: () => controller.abort() };
        streams.push(stream);
        (async () => {
            const decoder = new TextDecoder();
            try { for await (const chunk of response.body) stream.text += decoder.decode(chunk, { stream: true }); } catch { /* cut */ }
            stream.closed = true;
            stream.closedAt = Date.now();
        })();
        if (response.status === 200) await until(() => stream.text.includes('event: ready'), 'stream ready');
        return stream;
    };
    const refusedEverywhere = async (guest, label) => {
        for (const [method, tail, body] of [['GET', '/me'], ['GET', '/messages'], ['GET', '/stream'], ['POST', '/messages', { text: 'Rejected' }]]) {
            const reply = await guestCall(guest, method, guest.base + tail, body);
            assert.deepEqual([reply.status, reply.data?.code], [401, 'guest_access_ended'], `${label}: ${method} ${tail}`);
        }
        const again = await guestCall(guest, 'POST', '/api/guest-chat/join', { token: guest.token, name: 'Another' });
        assert.deepEqual([again.status, again.data.code], [404, 'guest_link_invalid'], label);
    };

    try {
        const event = await addEvent('a');
        const other = await addEvent('b');

        await t.test('only a holder of chat.channels.manage works with links', async () => {
            // docs/access-decisions/ACCESS-2026-12-26-chat-guests.md: creating the channel gives nothing.
            for (const [method, tail, body] of [['GET', '/invites'], ['POST', '/invites', { termDays: 1 }], ['GET', '/messages'], ['POST', '/messages', { text: 'x' }]]) {
                assert.equal((await api(waiter, method, manage(event, tail), body)).status, 403, `${method} ${tail}`);
            }
            assert.equal((await fetch(origin + manage(event, '/invites'))).status, 401);
            assert.equal((await api(admin, 'GET', manage(event, '/invites'))).status, 404, 'the right alone does not open a chat one is not in');
            await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [event, admin.id]);
            assert.equal((await api(admin, 'GET', manage(event, '/invites'))).status, 200);
            const plain = await api(root, 'POST', '/api/chat/channels', { name: 'Synthetic-plain-' + f.suffix });
            assert.equal(plain.status, 201);
            assert.equal((await api(root, 'POST', manage(plain.data.id, '/invites'), { termDays: 1 })).status, 404, 'events only');
            for (const termDays of [0, 2, 31, '7 ', null]) {
                assert.equal((await api(root, 'POST', manage(event, '/invites'), { termDays })).status, 400, String(termDays));
            }
        });

        await t.test('the link term is exact and no raw secret is stored', async () => {
            for (const termDays of [1, 7, 30]) {
                const { invite, token } = await createLink(event, termDays);
                assert.equal(new Date(invite.expiresAt) - new Date(invite.createdAt), termDays * 86_400_000);
                const { rows: [row] } = await db.query('SELECT * FROM event_guest_invites WHERE id = $1', [invite.id]);
                assert.equal(row.token_hash, crypto.createHash('sha256').update(token).digest('hex'));
                assert.ok(!JSON.stringify(row).includes(token));
                assert.equal((await api(root, 'POST', manage(event, `/invites/${invite.id}/confirm`), {})).status, 409, 'nobody joined yet');
                assert.equal((await api(root, 'POST', manage(event, `/invites/${invite.id}/revoke`), {})).status, 200);
                assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token, name: 'Late guest' })).status, 404, 'revoked link');
            }
        });

        await t.test('one link admits one guest, even when two people open it at once', async () => {
            const { token } = await createLink(event);
            assert.deepEqual((await guestCall(null, 'POST', '/api/guest-chat/join', { token })).data, { state: 'name_required' });
            assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token, name: 'x' })).status, 400);
            const both = await Promise.all(['First', 'Second'].map(name => guestCall(null, 'POST', '/api/guest-chat/join', { token, name })));
            assert.deepEqual(both.map(reply => reply.status).sort(), [201, 404]);
            assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token })).status, 404);
            for (const bad of [undefined, null, '', 'short', 'A'.repeat(43), { $ne: 1 }, ['A'.repeat(43)]]) {
                assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token: bad, name: 'Guest' })).status, 404);
            }
            const crossSite = await fetch(origin + '/api/guest-chat/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
            assert.equal(crossSite.status, 403);
        });

        await t.test('an unconfirmed guest sees nothing', async () => {
            const waiting = await join(event, 'Synthetic waiting', { confirm: false });
            assert.deepEqual((await guestCall(waiting, 'GET', waiting.base + '/me')).data, { state: 'pending', name: 'Synthetic waiting' });
            assert.equal((await guestCall(waiting, 'GET', waiting.base + '/messages')).data.code, 'guest_not_confirmed');
            assert.equal((await guestCall(waiting, 'POST', waiting.base + '/messages', { text: 'Rejected' })).data.code, 'guest_not_confirmed');
            const stream = await live(waiting);
            assert.equal((await api(root, 'POST', manage(event, '/messages'), { text: 'SYNTHETIC_BEFORE_CONFIRMATION' })).status, 201);
            await pause(300);
            assert.ok(!stream.text.includes('event: message'));
            // Confirming needs the invite's own event chat.
            assert.equal((await api(root, 'POST', manage(other, `/invites/${waiting.id}/confirm`), {})).status, 409);
            assert.equal((await api(root, 'POST', manage(event, `/invites/${waiting.id}/confirm`), {})).status, 200);
            await until(() => stream.text.includes('event: confirmed'), 'confirmation signal');
            assert.deepEqual((await guestCall(waiting, 'GET', waiting.base + '/messages')).data, { messages: [] }, 'history starts at the confirmation');
            stream.stop();
        });

        await t.test('guests read and write only their own guest chat', async () => {
            const anna = await join(event, 'Synthetic Anna');
            const boris = await join(event, 'Synthetic Boris');
            const foreign = await join(other, 'Synthetic foreign');
            const [annaLive, foreignLive] = [await live(anna), await live(foreign)];
            const sent = await guestCall(boris, 'POST', boris.base + '/messages', { text: 'SYNTHETIC_GUEST_TEXT', channelId: other, inviteId: foreign.id });
            assert.equal(sent.status, 201, sent.text);
            assert.equal((await api(root, 'POST', manage(event, '/messages'), { text: 'SYNTHETIC_STAFF_TEXT' })).status, 201);
            await until(() => annaLive.text.includes('SYNTHETIC_STAFF_TEXT') && annaLive.text.includes('SYNTHETIC_GUEST_TEXT'), 'live messages');
            await pause(200);
            assert.ok(!foreignLive.text.includes('event: message'), 'another event receives nothing');

            const history = (await guestCall(anna, 'GET', anna.base + '/messages')).data.messages;
            assert.deepEqual(history.map(item => [item.text, item.kind, item.own]), [['SYNTHETIC_GUEST_TEXT', 'guest', false], ['SYNTHETIC_STAFF_TEXT', 'staff', false]]);
            for (const item of history) assert.deepEqual(Object.keys(item).sort(), ['at', 'id', 'kind', 'name', 'own', 'text']);
            assert.deepEqual((await guestCall(foreign, 'GET', foreign.base + '/messages')).data.messages, []);
            const me = (await guestCall(anna, 'GET', anna.base + '/me')).data;
            assert.deepEqual(Object.keys(me).sort(), ['eventDate', 'expiresAt', 'name', 'state']);

            // Somebody else's invitation id with the own cookie, under both cookie names.
            for (const cookie of [anna.cookie, `eg_guest_${foreign.id}=${anna.session}`, `${anna.cookie}; eg_guest_${foreign.id}=${anna.session}`, `eg_guest_${foreign.id}=${foreign.token}`]) {
                for (const tail of ['/me', '/messages', '/stream']) {
                    assert.equal((await guestCall({ cookie }, 'GET', foreign.base + tail)).status, 401, tail);
                }
            }
            // The internal chat is untouched and never mixes with the guest chat.
            const { rows: internal } = await db.query('SELECT content FROM chat_messages WHERE channel_id = $1', [event]);
            assert.deepEqual(internal.map(row => row.content), ['SYNTHETIC_INTERNAL_MESSAGE']);
            const seen = annaLive.text + JSON.stringify(history) + JSON.stringify(me);
            assert.doesNotMatch(seen, /SYNTHETIC_INTERNAL_MESSAGE|SYNTHETIC_BOOKING_NOTE|SYNTHETIC_ROOM/);
            annaLive.stop();
            foreignLive.stop();
        });

        await t.test('every internal chat route and other staff routes refuse a guest', async () => {
            const guest = await join(event, 'Synthetic outsider');
            const source = fs.readFileSync(path.join(__dirname, '../../routes/chat.js'), 'utf8');
            const { rows: [message] } = await db.query('SELECT id FROM chat_messages WHERE channel_id = $1', [event]);
            const routes = [...source.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)].map(([, method, route]) => [method.toUpperCase(),
                '/api/chat' + route.replace(':seq', '0').replace(/:userId/, root.id).replace(/:id/, route.startsWith('/channels') ? event : route.startsWith('/users') ? root.id : message.id).replace(/:[A-Za-z]+/g, '1')]);
            assert.ok(routes.length > 70, `found ${routes.length} chat routes`);
            routes.push(['GET', `/api/chat/channels/${event}/messages?token=${guest.session}`], ['GET', '/api/bookings/2031-05-10'], ['GET', '/api/customers'],
                ['GET', '/api/users'], ['GET', '/api/staff'], ['GET', '/api/auth/verify'], ['GET', '/api/notifications'],
                ['GET', manage(event, '/invites')], ['POST', manage(event, '/invites')], ['GET', manage(event, '/messages')],
                ['POST', manage(event, `/invites/${guest.id}/confirm`)]);
            for (const [method, url] of routes) {
                for (const headers of [{}, { authorization: `Bearer ${guest.session}` }, { authorization: `Bearer ${guest.token}` }]) {
                    const reply = await guestCall(guest, method, url, method === 'GET' ? undefined : {}, { 'x-business-context': 'event_genix', ...headers });
                    assert.ok([401, 403].includes(reply.status), `${method} ${url} answered ${reply.status}`);
                    assert.doesNotMatch(reply.text, /SYNTHETIC_/);
                }
            }
            for (const secret of [guest.session, guest.token]) {
                const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws', { headers: { cookie: guest.cookie } });
                const received = [];
                socket.on('message', data => received.push(JSON.parse(String(data)).type));
                await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
                const closed = new Promise(resolve => socket.once('close', resolve));
                socket.send(JSON.stringify({ type: 'auth', token: secret }));
                assert.equal(await closed, 4001);
                assert.ok(!received.includes('auth:success'));
            }
            // Users and roles did not grow because of a guest.
            const { rows: [count] } = await db.query("SELECT count(*)::int AS n FROM users WHERE name ILIKE 'Synthetic outsider%'");
            assert.equal(count.n, 0);
        });

        await t.test('expiry closes an open connection on time and refuses every request', async () => {
            const guest = await join(event, 'Synthetic expiring');
            const { rows: [row] } = await db.query("UPDATE event_guest_invites SET expires_at = now() + interval '2 seconds' WHERE id = $1 RETURNING expires_at", [guest.id]);
            const stream = await live(guest);
            assert.equal((await guestCall(guest, 'GET', guest.base + '/me')).status, 200);
            await until(() => stream.closed, 'the stream to close at expiry', 6000);
            const late = stream.closedAt - row.expires_at.getTime();
            assert.ok(late > -250 && late < 1500, `closed ${late} ms after expiry`);
            assert.match(stream.text, /event: end\ndata: {"reason":"ended"}/);
            await refusedEverywhere(guest, 'expired');
            const unused = await createLink(event);
            await db.query("UPDATE event_guest_invites SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = $1", [unused.invite.id]);
            assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token: unused.token, name: 'Too late' })).status, 404);
        });

        await t.test('revoking closes the connection and every request', async () => {
            const guest = await join(event, 'Synthetic revoked');
            const stream = await live(guest);
            assert.equal((await api(root, 'POST', manage(event, `/invites/${guest.id}/revoke`), {})).status, 200);
            await until(() => stream.closed, 'the stream to close after revoking', 2500);
            await refusedEverywhere(guest, 'revoked');
            assert.equal((await api(root, 'POST', manage(event, `/invites/${guest.id}/confirm`), {})).status, 409);
        });

        await t.test('archiving ends access for good, whichever way the chat is archived', async () => {
            const guest = await join(event, 'Synthetic archived');
            const waiting = await join(event, 'Synthetic archived too', { confirm: false });
            const unused = await createLink(event);
            const stream = await live(guest);
            assert.equal((await api(root, 'DELETE', `/api/chat/channels/${event}`)).status, 200);
            await until(() => stream.closed, 'the stream to close after archiving', 2500);
            await refusedEverywhere(guest, 'archived');
            await refusedEverywhere(waiting, 'archived, waiting');
            assert.equal((await guestCall(null, 'POST', '/api/guest-chat/join', { token: unused.token, name: 'Too late' })).status, 404);
            const restored = await api(root, 'POST', `/api/chat/channels/${event}/restore`, {});
            assert.equal(restored.status, 200, JSON.stringify(restored.data));
            await refusedEverywhere(guest, 'restored');

            // A direct SQL archive (scheduler, another process) is caught by the sweep.
            const swept = await join(other, 'Synthetic swept');
            const sweptLive = await live(swept);
            await db.query('UPDATE chat_channels SET is_archived = true WHERE id = $1', [other]);
            await refusedEverywhere(swept, 'archived in SQL');
            await until(() => sweptLive.closed, 'the sweep', 15_000);
        });

        await t.test('a chat created from the event card admits guests, its archive never does', async () => {
            const bookingId = `BK-GUEST-card-${f.suffix}`;
            await db.query(`INSERT INTO bookings (id, date, time, line_id, status, room, room_resource_id, notes, created_at, updated_at)
                VALUES ($1, '2031-05-10', '12:00', 'guest-line', 'confirmed', 'SYNTHETIC_ROOM', 'guest-room', '', now(), now())`, [bookingId]);
            const created = await api(root, 'POST', '/api/chat/booking-channel', { bookingId, participantIds: [] });
            assert.equal(created.status, 200, JSON.stringify(created.data));
            assert.equal(created.data.isNew, true);
            const card = created.data.channel.id;
            const { rows: [row] } = await db.query('SELECT linked_booking_id FROM chat_channels WHERE id = $1', [card]);
            assert.equal(row.linked_booking_id, bookingId);

            const guest = await join(card, 'Synthetic card');
            assert.equal((await guestCall(guest, 'POST', guest.base + '/messages', { text: 'Hello' })).status, 201);
            assert.equal((await guestCall(guest, 'GET', guest.base + '/messages')).status, 200);
            const waiting = await join(card, 'Synthetic card waiting', { confirm: false });

            assert.equal((await api(root, 'DELETE', `/api/chat/channels/${card}`)).status, 200);
            await refusedEverywhere(guest, 'card chat archived');
            // Neither a manager nor the guest can open an archived chat again.
            for (const [tail, body] of [['/invites', { termDays: 1 }], [`/invites/${waiting.id}/confirm`, {}], ['/messages', { text: 'Rejected' }]]) {
                const reply = await api(root, 'POST', manage(card, tail), body);
                assert.ok([403, 404, 409].includes(reply.status), `${tail}: ${reply.status}`);
            }
            const again = await api(root, 'POST', '/api/chat/booking-channel', { bookingId, participantIds: [] });
            assert.deepEqual([again.status, again.data.code], [409, 'event_chat_archived']);
            await refusedEverywhere(guest, 'card chat still archived');
            await refusedEverywhere(waiting, 'card chat archived, waiting');
        });

        await t.test('the page is served alone, with a strict policy', async () => {
            for (const url of ['/guest-chat', '/guest-chat.html']) {
                const page = await fetch(origin + url);
                assert.equal(page.status, 200);
                assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
                assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
                assert.doesNotMatch(await page.text(), /<script(?![^>]*src=)|\son[a-z]+=|style=/);
            }
        });

        await t.test('sending is limited per guest', async () => {
            const event3 = await addEvent('c');
            const guest = await join(event3, 'Synthetic chatty');
            const statuses = [];
            for (let i = 0; i < 21; i += 1) statuses.push((await guestCall(guest, 'POST', guest.base + '/messages', { text: `n${i}` })).status);
            assert.deepEqual([statuses.filter(status => status === 201).length, statuses[20]], [20, 429]);
            for (const text of ['', '   ', 'x'.repeat(2001), 5, null]) {
                assert.ok([400, 429].includes((await guestCall(guest, 'POST', guest.base + '/messages', { text })).status));
            }
        });
    } finally {
        streams.forEach(stream => stream.stop());
        await db.end();
    }
});
