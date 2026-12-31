'use strict';

// Texts and photos of a chat kept in a booking, against the running app and real PostgreSQL.
// Spec: docs/specs/booking-chat-notes.md. Who does what: docs/access-decisions/ACCESS-2026-12-31-booking-chat-notes.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEventCardFixture, SECRET, future, pause } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['manager', 'admin', 'reception', 'animator', 'cook', 'waiter', 'security', 'senior_manager'];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const BASE = '/api/booking-chat-notes';

test('chat notes in a booking', { skip: !enabled }, async t => {
    const f = await createEventCardFixture(ROLES);
    const { db, root, api, origin, headers, general, addBooking, addEventChat } = f;
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    await db.query("UPDATE businesses SET modules = modules || '[\"customers\"]'::jsonb WHERE context_key = 'event_genix'");
    t.after(async () => { await db.end(); await require('../../db').pool.end(); });

    const say = async (person, channelId, content, extra = {}) => {
        await pause(520);
        const sent = await api(person, 'POST', `/api/chat/channels/${channelId}/messages`, { content, ...extra });
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        return sent.data.id;
    };
    const upload = async (person, channelId, caption, name = 'cake.png', type = 'image/png', bytes = PNG) => {
        const form = new FormData();
        form.append('file', new Blob([bytes], { type }), name);
        if (caption) form.append('caption', caption);
        const response = await fetch(`${origin}/api/chat/channels/${channelId}/upload`, { method: 'POST', headers: headers(person), body: form });
        const data = await response.json();
        assert.ok(response.ok, JSON.stringify(data));
        return data.id;
    };
    const add = (person, messageId, bookingId, context) => api(person, 'POST', BASE, { messageId, bookingId }, context);
    const read = (person, bookingId, context) => api(person, 'GET', `${BASE}?booking=${encodeURIComponent(bookingId)}`, undefined, context);
    const notesOf = async (person, bookingId) => { const got = await read(person, bookingId); assert.equal(got.status, 200, person.role + ' ' + JSON.stringify(got.data)); return got.data.notes; };
    const photo = (person, id, context) => fetch(`${origin}${BASE}/photos/${id}`, { headers: headers(person, context) });

    const booking = await addBooking();
    const customerId = (await db.query('SELECT customer_id FROM bookings WHERE id = $1', [booking])).rows[0].customer_id;

    await t.test('a text is copied once, by anybody who reads it, and outlives the message', async () => {
        const messageId = await say(people.manager, general.id, 'Торт привезе бабуся <b>о 15:00</b>');
        const first = await add(people.manager, messageId, booking);
        assert.equal(first.status, 201, JSON.stringify(first.data));
        assert.equal((await add(people.manager, messageId, booking)).data.added, false);
        assert.equal((await add(people.admin, messageId, booking)).data.added, false, 'a colleague does not add it twice');
        const raceMessage = await say(people.manager, general.id, 'Одночасно');
        const race = await Promise.all([1, 2, 3, 4].map(() => add(people.manager, raceMessage, booking)));
        assert.deepEqual(race.map(item => item.status).sort(), [200, 200, 200, 201]);
        assert.equal((await api(people.manager, 'DELETE', '/api/chat/messages/' + messageId)).status, 200);
        const [note, ...rest] = await notesOf(people.admin, booking);
        assert.deepEqual([note.text, note.addedBy, note.photos.length, rest.length], ['Торт привезе бабуся <b>о 15:00</b>', 'Synthetic work manager', 0, 1]);
        assert.equal((await add(people.manager, messageId, await addBooking())).status, 404, 'a deleted message cannot be added any more');
    });

    let photoId;
    await t.test('a photo keeps its bytes, its text and its own access', async () => {
        const messageId = await upload(people.manager, general.id, 'Такий торт');
        const bare = await upload(people.manager, general.id, '');
        assert.equal((await add(people.manager, messageId, booking)).status, 201);
        assert.equal((await add(people.manager, bare, booking)).status, 201);
        const notes = await notesOf(people.manager, booking);
        assert.deepEqual(notes.slice(-2).map(note => [note.text, note.photos.length]), [['Такий торт', 1], ['', 1]], 'the placeholder of the chat is not a text');
        photoId = notes.at(-2).photos[0];
        const got = await photo(people.admin, photoId);
        assert.equal(got.status, 200);
        assert.equal(got.headers.get('content-type'), 'image/png');
        assert.equal(got.headers.get('cache-control'), 'private, no-store');
        assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
        assert.equal((await fetch(`${origin}${BASE}/photos/${photoId}`)).status, 401);
    });

    await t.test('ACCESS-2026-12-31-booking-chat-notes: notes follow the comment of the booking', async () => {
        for (const role of ROLES) {
            const detail = await api(people[role], 'GET', '/api/bookings/detail/' + booking);
            const list = await read(people[role], booking);
            const free = detail.status === 200 && Object.hasOwn(detail.data.booking, 'notes');
            assert.equal(list.status, detail.status === 200 ? 200 : 404, `${role}: opens the notes exactly when the card opens (${detail.status})`);
            if (list.status === 200) assert.equal(list.data.notes.length > 0, free, `${role}: sees the notes exactly when they see the comment`);
            assert.equal((await photo(people[role], photoId)).status, free ? 200 : 404, role + ': photo');
        }
        assert.ok((await notesOf(people.manager, booking)).length, 'the check above has compared something');
        assert.equal((await read(people.security, 'BK-NONE')).status, 404);
    });

    await t.test('a person without the free text sees and takes back only what they have added', async () => {
        const mine = await addBooking({ line: String(people.animator.staffId) });
        const messageId = await say(people.animator, general.id, 'Костюм у синій коробці');
        assert.equal((await add(people.animator, messageId, mine)).status, 201);
        const foreign = await say(people.manager, general.id, 'Мама просить дзвонити ' + SECRET.phone);
        assert.equal((await add(people.manager, foreign, mine)).status, 201);
        const seen = await notesOf(people.animator, mine);
        const detail = await api(people.animator, 'GET', '/api/bookings/detail/' + mine);
        if (!Object.hasOwn(detail.data.booking, 'notes')) assert.deepEqual(seen.map(note => note.text), ['Костюм у синій коробці']);
        const all = await notesOf(people.manager, mine);
        const own = all.find(note => note.text.startsWith('Костюм'));
        const other = all.find(note => note.text.startsWith('Мама'));
        assert.ok([403, 404].includes((await api(people.animator, 'DELETE', `${BASE}/${other.id}`)).status), 'not theirs');
        assert.equal((await api(people.animator, 'DELETE', `${BASE}/${own.id}`)).status, 200);
        assert.equal((await api(people.animator, 'DELETE', `${BASE}/${own.id}`)).status, 404, 'gone already');
        assert.deepEqual((await notesOf(people.manager, mine)).map(note => note.id), [other.id]);
        assert.equal((await add(people.manager, messageId, mine)).status, 201, 'a removed message can be added again');
    });

    await t.test('removing: the author or people who may delete a booking', async () => {
        const id = await addBooking();
        const messageId = await say(people.manager, general.id, 'Прибрати мене');
        const { data } = await add(people.manager, messageId, id);
        const reception = await read(people.reception, id);
        if (reception.data.notes?.length) {
            assert.equal(reception.data.notes[0].canRemove, false);
            assert.equal((await api(people.reception, 'DELETE', `${BASE}/${data.noteId}`)).status, 403);
        }
        assert.equal((await notesOf(people.admin, id))[0].canRemove, true);
        assert.equal((await api(people.admin, 'DELETE', `${BASE}/${data.noteId}`)).status, 200);
        assert.deepEqual(await notesOf(people.manager, id), []);
        const { rows: [row] } = await db.query('SELECT removed_by_user_id, body FROM booking_chat_notes WHERE id = $1', [data.noteId]);
        assert.deepEqual([row.removed_by_user_id, row.body], [people.admin.id, 'Прибрати мене'], 'it stays in the database');
    });

    await t.test('limited cards, CRM messages, vanishing ones, files and foreign chats stay out', async () => {
        const id = await addBooking();
        const refused = async (messageId, code, person = people.manager) => {
            const got = await add(person, messageId, id);
            assert.deepEqual([got.status, got.data.code], [code === 'message_not_found' ? 404 : 409, code], JSON.stringify(got.data));
        };
        const limited = await say(people.manager, general.id, 'Сума 12 500');
        await db.query("INSERT INTO chat_record_cards (message_id, kind, record_id, limited) VALUES ($1, 'cleaning', $2, true)", [limited, 'x' + f.suffix]);
        await db.query('INSERT INTO chat_record_card_people (message_id, user_id) VALUES ($1, $2)', [limited, people.manager.id]);
        await refused(limited, 'message_limited');
        await refused(limited, 'message_not_found', people.admin);
        const reply = await say(people.manager, general.id, 'Відповідь під карткою');
        await db.query('UPDATE chat_messages SET thread_root_id = $1 WHERE id = $2', [limited, reply]);
        await refused(reply, 'message_limited');
        const bot = await say(people.manager, general.id, 'Дохід за день');
        await db.query('UPDATE chat_messages SET is_bot = true WHERE id = $1', [bot]);
        await refused(bot, 'message_automatic');
        await pause(520);
        const card = await api(people.manager, 'POST', `/api/chat/channels/${general.id}/messages`, { recordCard: { kind: 'booking', id } });
        await refused(card.data.id, 'message_automatic');
        const vanishing = await say(people.manager, general.id, 'Зникне');
        await db.query("UPDATE chat_messages SET expires_at = NOW() + interval '1 hour' WHERE id = $1", [vanishing]);
        await refused(vanishing, 'message_disappears');
        await refused(await upload(people.manager, general.id, '', 'list.txt', 'text/plain', Buffer.from('menu')), 'message_kind');
        const { rows: [closed] } = await db.query("INSERT INTO chat_channels (slug, name, type) VALUES ($1, 'Synthetic closed', 'general') RETURNING id", ['notes-' + f.suffix]);
        await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [closed.id, people.admin.id]);
        const secret = await say(people.admin, closed.id, 'Чужа розмова');
        await refused(secret, 'message_not_found');
        for (const bad of [null, 'x', -1, { a: 1 }, 99999999999]) assert.equal((await add(people.manager, bad, id)).status, 404, String(bad));
        const fine = await say(people.manager, general.id, 'Добре');
        for (const bad of [null, '', "1' OR 1=1", { a: 1 }, 'x'.repeat(60)]) assert.equal((await add(people.manager, fine, bad)).status, 404, String(bad));
        assert.deepEqual(await notesOf(people.manager, id), []);
        // A photo whose address points at a file of another message.
        const own = await upload(people.manager, general.id, 'Моє');
        const theirs = await upload(people.admin, closed.id, 'Чуже');
        await db.query("UPDATE chat_messages SET metadata = (SELECT metadata FROM chat_messages WHERE id = $1) WHERE id = $2", [theirs, own]);
        await refused(own, 'photo_unavailable');
        assert.deepEqual(await notesOf(people.manager, id), [], 'no half of a note is left');
    });

    await t.test('another business sees nothing and adds nothing', async () => {
        const messageId = await say(people.manager, general.id, 'Лише Парк');
        for (const got of [await read(people.manager, booking, 'dar'), await add(people.manager, messageId, booking, 'dar'), await read(root, booking, 'dar')]) assert.ok([403, 404].includes(got.status), String(got.status));
        assert.ok([403, 404].includes((await photo(people.manager, photoId, 'dar')).status));
        await db.query("INSERT INTO bookings (id, business_context, date, time, duration, line_id, status) VALUES ($1, 'dar', $2, '12:00', 60, 'x', 'confirmed')", ['DAR-' + f.suffix, future]);
        assert.equal((await add(root, messageId, 'DAR-' + f.suffix)).status, 404, 'a booking of another business by its number');
        const targets = await api(root, 'GET', `${BASE}/targets?message=${messageId}&q=DAR-`);
        assert.deepEqual([targets.status, targets.data.bookings], [200, []]);
    });

    await t.test('one event: the kitchen, the programme and the copy of the second host', async () => {
        const program = await addBooking();
        const kitchen = await addBooking({ program: 'SYNTHETIC_KITCHEN' });
        const copy = await addBooking();
        await db.query('UPDATE bookings SET linked_to = $1 WHERE id = $2', [program, copy]);
        const group = 'G-' + f.suffix;
        // One statement: the database checks a banquet together with its parts.
        await db.query(`WITH banquet AS (
                INSERT INTO banquet_groups (id, primary_booking_id, date, guest_arrival_time, room, room_resource_id)
                SELECT $1::text, id, date, '14:00', room, room_resource_id FROM bookings WHERE id = $2 RETURNING id)
            INSERT INTO banquet_group_bookings (group_id, booking_id, role)
            SELECT banquet.id, part.id, part.role FROM banquet, (VALUES ($2::text, 'primary'), ($3::text, 'activity')) AS part(id, role)`, [group, program, kitchen]);
        const messageId = await say(people.manager, general.id, 'Алергія на горіхи');
        const added = await add(people.manager, messageId, copy);
        assert.deepEqual([added.status, added.data.bookingId], [201, program], 'a linked copy leads to its main booking');
        assert.equal((await add(people.manager, messageId, kitchen)).data.added, false);
        for (const id of [program, kitchen, copy]) assert.deepEqual((await notesOf(people.manager, id)).map(note => note.text), ['Алергія на горіхи'], id);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [kitchen]);
        assert.equal((await read(people.manager, kitchen)).status, 404, 'a cancelled booking does not open');
        assert.equal((await notesOf(people.manager, program)).length, 1);
    });

    await t.test('a programme taken out of a banquet leaves its notes with the banquet', async () => {
        const makeBanquet = async (group, main, part) => db.query(`WITH banquet AS (
                INSERT INTO banquet_groups (id, primary_booking_id, date, guest_arrival_time, room, room_resource_id)
                SELECT $1::text, id, date, '14:00', room, room_resource_id FROM bookings WHERE id = $2 RETURNING id)
            INSERT INTO banquet_group_bookings (group_id, booking_id, role)
            SELECT banquet.id, part.id, part.role FROM banquet, (VALUES ($2::text, 'primary'), ($3::text, 'activity')) AS part(id, role)`, [group, main, part]);
        const texts = async id => (await notesOf(people.manager, id)).map(note => note.text);
        await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ('event_genix', 'synthetic-room', 'room', 'ROOM_A', TRUE) ON CONFLICT DO NOTHING");
        for (const [name, remove] of [
            ['banquet', (group, part) => api(people.admin, 'DELETE', `/api/banquets/${group}/activities/${part}`, { idempotencyKey: `notes-${part}` })],
            // The form of the banquet, saved with the programme taken out of it.
            ['form', async (group, part, main) => {
                const { rows: [state] } = await db.query('SELECT updated_at FROM banquet_groups WHERE id = $1', [group]);
                return api(people.admin, 'PUT', `/api/banquets/${group}/booking-set`, {
                    primaryBookingId: main, primaryPatch: {}, activities: [], removedActivityIds: [part],
                    shownParts: { programme: true, kitchen: false, comment: 'activity' }, expectedGroupUpdatedAt: state.updated_at
                });
            }]
        ]) {
            const day = name === 'form' ? '2031-06-02' : '2031-06-01';
            const main = await addBooking({ program: 'SYNTHETIC_MAIN', date: day, line: 'main-' + name });
            const part = await addBooking({ program: 'SYNTHETIC_SHOW', date: day, time: '16:30', line: 'other-' + name, extra: {} });
            // Added while the programme was still on its own; the banquet came later.
            const messageId = await say(people.manager, general.id, 'Лежить на програмі ' + name);
            const { noteId } = (await add(people.manager, messageId, part)).data;
            const group = `L-${name}-${f.suffix}`;
            await makeBanquet(group, main, part);
            assert.deepEqual(await texts(main), ['Лежить на програмі ' + name]);
            const removed = await remove(group, part, main);
            assert.equal(removed.status, 200, JSON.stringify(removed.data));
            assert.equal((await db.query('SELECT 1 FROM banquet_group_bookings WHERE booking_id = $1', [part])).rowCount, 0, 'the programme has left the banquet');
            assert.equal((await read(people.manager, part)).status, 404);
            assert.deepEqual(await texts(main), ['Лежить на програмі ' + name], name);
            assert.equal((await add(people.manager, messageId, main)).data.added, false, 'and is not added twice');
            const events = (await api(people.manager, 'GET', `${BASE}?customer=${customerId}`)).data.events.filter(event => event.notes.some(note => note.id === noteId));
            assert.deepEqual(events.map(event => event.id), [main], 'in the card of the customer it stands under the banquet, once');
            assert.equal((await api(people.waiter, 'DELETE', `${BASE}/${noteId}`)).status, 404);
            // Brought back, the programme is an event of its own again and takes its notes along.
            await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [part]);
            assert.deepEqual([await texts(main), await texts(part)], [[], ['Лежить на програмі ' + name]]);
            await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [part]);
            assert.equal((await api(people.manager, 'DELETE', `${BASE}/${noteId}`)).status, 200, 'it can still be removed');
            assert.deepEqual(await texts(main), []);
        }
        // The same message pressed at once for both parts.
        const main = await addBooking();
        const part = await addBooking({ line: 'other-twice' });
        await makeBanquet('L-twice-' + f.suffix, main, part);
        const messageId = await say(people.manager, general.id, 'Двічі');
        const answers = await Promise.all([main, part, main, part].map(id => add(people.manager, messageId, id)));
        assert.deepEqual(answers.map(got => got.data.added).sort(), [false, false, false, true]);
        assert.deepEqual(await texts(main), ['Двічі']);
    });

    await t.test('where to: the event of the chat first, the search, no money and no names without the right', async () => {
        const id = await addBooking({ program: 'SYNTHETIC_UNIQUE' });
        const channelId = await addEventChat(id, [people.manager, people.admin]);
        const messageId = await say(people.manager, channelId, 'Сюди');
        const targets = async (person, q = '', message = messageId) => (await api(person, 'GET', `${BASE}/targets?${new URLSearchParams({ message, q })}`));
        const near = await targets(people.manager);
        assert.equal(near.data.event.id, id);
        assert.ok(near.data.bookings.length && near.data.bookings.every(item => item.id !== id));
        assert.equal(near.data.event.customer, SECRET.customer);
        const found = (await targets(people.manager, SECRET.customer.toLowerCase())).data;
        assert.equal(found.bookings[0].customer, SECRET.customer);
        assert.deepEqual([found.event, found.bookings.some(item => item.id === id)], [null, true], 'a search also finds the event of this chat');
        assert.ok((await targets(people.manager, '10.05')).data.bookings.length, 'by day and month');
        assert.deepEqual((await targets(people.manager, '%')).data.bookings, [], 'a wildcard is an ordinary character');
        const inGeneral = await say(people.manager, general.id, 'Звідси');
        for (const role of ROLES) {
            const got = await targets(people[role], '', inGeneral);
            assert.equal(got.status, 200, role);
            assert.equal(got.data.event, null);
            assert.doesNotMatch(JSON.stringify(got.data), /12.?500|price|\+380/, role);
            const page = (await api(people[role], 'GET', '/api/customers?limit=1')).status === 200;
            if (!page) {
                assert.ok(!JSON.stringify(got.data).includes(SECRET.customer), role);
                assert.deepEqual((await targets(people[role], SECRET.customer, inGeneral)).data.bookings, [], role + ': a name cannot be guessed');
            }
        }
        assert.equal((await targets(people.waiter)).status, 404, 'the message of a chat they are not in');
    });

    await t.test('the card of a customer', async () => {
        const got = await api(people.manager, 'GET', `${BASE}?customer=${customerId}`);
        assert.equal(got.status, 200);
        assert.ok(got.data.events.length >= 2);
        assert.ok(got.data.events.every(event => event.notes.length && event.date && event.title));
        assert.ok(got.data.events.some(event => event.id === booking));
        const without = await api(people.waiter, 'GET', `${BASE}?customer=${customerId}`);
        assert.deepEqual(without.data.events || [], []);
        for (const bad of ['', '?booking=a&customer=1']) assert.equal((await api(people.manager, 'GET', BASE + bad)).status, 400);
        assert.deepEqual((await api(people.manager, 'GET', `${BASE}?customer=abc`)).data.events, []);
    });
});
