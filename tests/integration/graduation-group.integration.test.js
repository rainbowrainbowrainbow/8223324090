'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { findLostParts, loadParties } = require('../../scripts/audit-banquet-lost-parts');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// A graduation of 25 125, 37 minutes, 27 children, 31 guests, 4 adults, 5 tables, segments of 17 and 20 minutes,
// cash and a kitchen text written by hand. Its neighbours in the banquet are edited, moved and confirmed.
test('an agreed graduation inside a banquet', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager', 'animator']);
    const { db, suffix } = app;
    t.after(() => db.end());
    await db.query("UPDATE businesses SET modules = modules || '[\"graduation\"]'::jsonb WHERE id = $1", [app.park.id]);
    const [manager, worker] = app.actors;
    const context = 'event_genix';
    const api = (method, path, body, actor = manager, business = context) => app.api(actor, method, path, body, business);
    const { rows: [customer] } = await db.query(
        "INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', '+380000000001') RETURNING id", [context]);
    const { rows: [program] } = await db.query(
        "SELECT id, name, price, duration, category FROM products WHERE is_active AND category = 'animation' AND id <> 'anim_extra' ORDER BY id LIMIT 1");

    let day = 0;
    async function freshDay() {
        day += 1;
        const date = `2099-06-${String(day).padStart(2, '0')}`;
        const line = `qa-host-${suffix}-${day}`;
        for (const id of [line, `${line}-b`]) {
            await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, $3, '#008060', false)", [context, date, id]);
        }
        const rooms = [];
        for (const letter of ['A', 'B']) {
            const room = { id: `qa-room-${suffix}-${day}-${letter}`, name: `Зала ${letter}${day} ${suffix}` };
            await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ($1, $2, 'room', $3, true)", [context, room.id, room.name]);
            rooms.push(room);
        }
        return { date, line, room: rooms[0], otherRoom: rooms[1] };
    }

    let number = 0;
    async function graduation({ date, line, room }, { guests = false, menu = null, status = 'confirmed' } = {}) {
        number += 1;
        const id = `QA-GRAD-${suffix}-${number}`.slice(0, 40);
        const extra = {
            kidsCount: 27, eventDate: date, eventStartTime: '12:07', eventEndTime: '12:44', eventTimeMode: 'manual', quotePrice: 25125,
            kitchen: { mode: 'manual', guests: 31, adults: 4, text: 'Нагетси, компот; без горіхів' },
            graduationSegments: [
                { title: 'Перша частина', startOffsetMin: 0, durationMin: 17, startTime: '12:07', endTime: '12:24', roomResourceId: room.id, room: room.name },
                { title: 'Друга частина', startOffsetMin: 17, durationMin: 20, startTime: '12:24', endTime: '12:44', roomResourceId: room.id, room: room.name }]
        };
        await db.query(`INSERT INTO bookings (id, business_context, date, time, line_id, room, room_resource_id, program_name, label, category, duration, price,
                kids_count, banquet_guests, banquet_adults, banquet_tables, banquet_menu, payment_method, status, notes, customer_id, extra_data, created_by)
            VALUES ($1, $2, $3, '12:07', $4, $5, $6, 'Випускний: Погоджена подія', 'Випускний: Погоджена подія', 'graduation', 37, 25125,
                27, $7, $8, $9, $10, 'cash', $11, 'Перша примітка', $12, $13, $14)`,
        [id, context, date, line, room.name, room.id, guests ? 31 : null, guests ? 4 : null, guests ? 5 : null, menu, status, customer.id, JSON.stringify(extra), manager.username]);
        return id;
    }
    async function neighbour(path, body) {
        const { status, data } = await api('POST', '/api/bookings', body);
        assert.equal(status, 200, JSON.stringify(data));
        return data.booking.id;
    }
    const kitchen = ({ date, room }, fields = {}) => neighbour('kitchen', {
        date, time: '13:00', lineId: 'banquet-service', room: room.name, roomResourceId: room.id, label: 'Кухня', programName: 'Кухонне замовлення',
        programCode: 'KITCHEN', category: 'custom', duration: 60, price: 0, status: 'confirmed', customerId: customer.id, banquetGuests: 12, banquetMenu: 'Піца 4 шт', ...fields
    });
    const animation = ({ date, room, line }, fields = {}) => neighbour('animation', {
        date, time: '14:00', lineId: line, room: room.name, roomResourceId: room.id, label: program.name, programName: program.name, programId: program.id,
        programCode: 'QA', category: program.category, duration: program.duration || 60, price: program.price, status: 'confirmed', customerId: customer.id, kidsCount: 15, ...fields
    });
    // A column with kopecks comes from the driver as text, so a sum is always read as a number.
    const row = async id => (await db.query('SELECT * FROM bookings WHERE id = $1', [id])).rows.map(item => ({ ...item, price: Number(item.price) }))[0];
    // Everything of a booking except its version and the marks of the banquet it belongs to.
    const terms = ({ updated_at: _version, extra_data: extra, ...columns }) => {
        const { banquetGroup: _group, multiActivity: _set, ...rest } = extra || {};
        return { ...columns, extra: rest };
    };
    const money = async id => (await db.query('SELECT id, amount, date FROM finance_transactions WHERE booking_id = $1 ORDER BY id', [id])).rows;
    async function banquet(id) {
        const { status, data } = await api('GET', `/api/banquets/by-booking/${id}`);
        assert.equal(status, 200, JSON.stringify(data));
        assert.ok(data.group?.id, 'the bookings of one client, day and room are one banquet');
        return data;
    }
    async function save(snapshot, primaryPatch, activities = [], extra = {}) {
        return api('PUT', `/api/banquets/${snapshot.group.id}/booking-set`, {
            primaryBookingId: snapshot.group.primaryBookingId, primaryPatch, activities, expectedGroupUpdatedAt: snapshot.group.updatedAt, ...extra
        });
    }
    async function card(snapshot, id, graduationEdit, { version, actor, business, bookingId = id } = {}) {
        const updatedAtVersion = version || (await api('GET', `/api/bookings/detail/${id}`)).data.booking.updatedAtVersion;
        return api('PUT', `/api/banquets/${snapshot.group.id}/graduations/${bookingId}`, { graduationEdit, updatedAtVersion }, actor, business);
    }

    for (const [name, options] of [['from a quote', {}], ['with its own guests', { guests: true }]]) {
        await t.test(`a graduation ${name}: a note of the kitchen order changes nothing in it`, async () => {
            const place = await freshDay();
            const id = await graduation(place, options);
            const order = await kitchen(place);
            const before = await row(id);
            const group = await banquet(id);
            assert.equal(group.group.primaryBookingId, order);
            const { status, data } = await save(group, { notes: 'Торт о 13:30' });
            assert.equal(status, 200, JSON.stringify(data));
            assert.deepEqual(data.cancelledActivityBookingIds, []);
            assert.deepEqual(data.keptBookingIds, [id]);
            assert.deepEqual(terms(await row(id)), terms(before));
            assert.equal((await row(order)).notes, 'Торт о 13:30');
            assert.deepEqual((await banquet(id)).members.map(member => member.bookingId).sort(), [id, order].sort());
            const second = await row(id);
            const again = await save(await banquet(id), { notes: 'Торт о 13:45' });
            assert.equal(again.status, 200, JSON.stringify(again.data));
            assert.equal(String((await row(id)).updated_at), String(second.updated_at), 'an open card keeps its version');
        });
    }

    await t.test('the banquet form may name a graduation and its status, never its terms', async () => {
        const place = await freshDay();
        const id = await graduation(place, { guests: true });
        await kitchen(place);
        const before = await row(id);
        const listed = await save(await banquet(id), { notes: 'Є у списку' }, [{ bookingId: id, status: 'confirmed' }]);
        assert.equal(listed.status, 200, JSON.stringify(listed.data));
        for (const item of [{ bookingId: id, price: 2500 }, { bookingId: id, banquetGuests: null }, { bookingId: id, time: '15:00' }, { bookingId: id, date: '2099-07-01' }]) {
            const { status, data } = await save(await banquet(id), { notes: 'Не зберегти' }, [item]);
            assert.equal(status, 409, JSON.stringify(data));
            assert.equal(data.code, 'BANQUET_GRADUATION_OWN_CARD_REQUIRED');
        }
        const cancelled = await save(await banquet(id), {}, [{ bookingId: id, status: 'cancelled' }]);
        assert.equal(cancelled.status, 400);
        const removed = await save(await banquet(id), {}, [], { removedActivityIds: [id], shownParts: { programme: true, kitchen: false, comment: 'activity' } });
        assert.deepEqual([removed.status, removed.data.code], [400, 'BANQUET_BOOKING_SET_CANCELLED_MEMBER']);
        assert.deepEqual(terms(await row(id)), terms(before));
    });

    await t.test('the kitchen beside a graduation moves its start alone', async () => {
        const place = await freshDay();
        const id = await graduation(place);
        const order = await kitchen(place);
        const before = await row(id);
        const { status, data } = await save(await banquet(id), { time: '13:45' }, [],
            { removedActivityIds: [], shownParts: { programme: false, kitchen: true, comment: 'kitchen' } });
        assert.equal(status, 200, JSON.stringify(data));
        assert.deepEqual([(await row(order)).time, (await row(order)).banquet_menu], ['13:45', 'Піца 4 шт']);
        assert.deepEqual(terms(await row(id)), terms(before));
    });

    await t.test('a moved banquet takes the graduation with it: day and common room, nothing else', async () => {
        const place = await freshDay();
        const next = await freshDay();
        const id = await graduation(place, { guests: true });
        const order = await kitchen(place);
        await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)", [context, next.date, place.line]);
        const before = await row(id);
        const { status, data } = await save(await banquet(id), { date: next.date, room: next.room.name, roomResourceId: next.room.id });
        assert.equal(status, 200, JSON.stringify(data));
        const after = await row(id);
        const expected = structuredClone(terms(before));
        Object.assign(expected, { date: next.date, room: next.room.name, room_resource_id: next.room.id });
        expected.extra.eventDate = next.date;
        for (const segment of expected.extra.graduationSegments) Object.assign(segment, { roomResourceId: next.room.id, room: next.room.name });
        assert.deepEqual(terms(after), expected);
        assert.equal((await row(order)).date, next.date);
        const amounts = await money(id);
        assert.ok(amounts.every(item => Number(item.amount) === 25125), JSON.stringify(amounts));
    });

    await t.test('a graduation in its own room stays there when the kitchen changes the room', async () => {
        const place = await freshDay();
        const id = await graduation(place);
        await kitchen(place);
        const group = await banquet(id);
        const own = await card(group, id, { room: place.otherRoom.name, roomResourceId: place.otherRoom.id });
        assert.equal(own.status, 200, JSON.stringify(own.data));
        const before = await row(id);
        assert.equal(before.room_resource_id, place.otherRoom.id);
        assert.ok(before.extra_data.graduationSegments.every(segment => segment.roomResourceId === place.otherRoom.id));
        const third = await freshDay();
        const moved = await save(await banquet(id), { room: third.room.name, roomResourceId: third.room.id });
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        assert.deepEqual(terms(await row(id)), terms(before));
    });

    await t.test('an unclear day or a busy host stops the whole move and saves nothing', async () => {
        const place = await freshDay();
        const next = await freshDay();
        const id = await graduation(place);
        const order = await kitchen(place);
        const group = await banquet(id);
        await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)", [context, next.date, place.line]);
        const busy = await animation({ date: next.date, room: next.otherRoom, line: place.line }, { time: '12:00', customerId: null });
        const before = [await row(id), await row(order)];
        const move = { date: next.date, room: next.room.name, roomResourceId: next.room.id };
        const refused = await save(group, move);
        assert.equal(refused.status, 409, JSON.stringify(refused.data));
        assert.match(refused.data.error, /Ведучий випускного вже зайнятий/);
        assert.deepEqual([await row(id), await row(order)], before);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [busy]);
        await db.query('UPDATE bookings SET date = $2 WHERE id = $1', [id, '2099-06-30']);
        const unclear = await save(group, move);
        assert.equal(unclear.status, 409, JSON.stringify(unclear.data));
        assert.equal(unclear.data.code, 'BANQUET_GRADUATION_DATE_AMBIGUOUS');
        assert.equal((await row(order)).date, place.date);
    });

    await t.test('a new program cannot take the place of the graduation', async () => {
        const place = await freshDay();
        const id = await graduation(place);
        await kitchen(place);
        const add = time => ({
            time, lineId: place.line, programId: program.id, programCode: 'QA', programName: program.name, label: program.name,
            category: program.category, duration: 60, price: program.price, kidsCount: 15
        });
        const refused = await save(await banquet(id), {}, [add('12:30')]);
        assert.equal(refused.status, 409, JSON.stringify(refused.data));
        assert.match(refused.data.error, /ведучий випускного вже зайнятий/i);
        const accepted = await save(await banquet(id), {}, [add('14:00')]);
        assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
        assert.equal((await row(id)).status, 'confirmed');
    });

    await t.test('a preliminary banquet confirms its graduation once and writes its income', async () => {
        const place = await freshDay();
        const id = await graduation(place, { status: 'preliminary' });
        const order = await kitchen(place, { status: 'preliminary' });
        const before = await row(id);
        const { status, data } = await save(await banquet(id), { status: 'confirmed' });
        assert.equal(status, 200, JSON.stringify(data));
        assert.equal((await row(order)).status, 'confirmed');
        assert.deepEqual(terms(await row(id)), { ...terms(before), status: 'confirmed' });
        const { rows: [{ count }] } = await db.query(
            "SELECT count(*)::int FROM outbox_events WHERE aggregate_type = 'booking' AND aggregate_id = $1 AND event_type = 'booking.created'", [id]);
        assert.equal(count, 1);
    });

    await t.test('a graduation that leads the banquet: an old page is refused, a note and a move are saved', async () => {
        const place = await freshDay();
        const next = await freshDay();
        const id = await graduation(place, { guests: true, menu: 'Меню вписано вручну' });
        const show = await animation(place);
        const before = await row(id);
        const group = await banquet(id);
        assert.equal(group.group.primaryBookingId, id);
        const showBefore = await row(show);
        const old = await save(group, {
            notes: 'Стара сторінка', price: 25125, programBasePrice: 2500, kidsCount: 31, banquetGuests: null, banquetMenu: null,
            extraData: { bookingPackage: { programBasePrice: 2500, finalTotal: 2500 } }
        }, [{ bookingId: show }]);
        assert.equal(old.status, 409, JSON.stringify(old.data));
        assert.equal(old.data.code, 'BANQUET_GRADUATION_OWN_CARD_REQUIRED');
        const newer = await save(group, { roomResourceType: 'room', extraData: {}, status: 'confirmed' }, [{ bookingId: show, programId: program.id }],
            { removedActivityIds: [], shownParts: { programme: true, kitchen: false, comment: 'activity' } });
        assert.deepEqual([newer.status, newer.data.code], [409, 'BANQUET_GRADUATION_OWN_CARD_REQUIRED'], 'a tab with the form that did not know graduations');
        assert.deepEqual(await row(id), before);
        assert.deepEqual(await row(show), showBefore);
        const note = await save(group, { date: place.date, room: place.room.name, roomResourceId: place.room.id, customerId: customer.id, status: 'confirmed', notes: 'Нова примітка' }, [{ bookingId: show }]);
        assert.equal(note.status, 200, JSON.stringify(note.data));
        assert.deepEqual(terms(await row(id)), { ...terms(before), notes: 'Нова примітка' });
        assert.equal((await row(show)).price, showBefore.price);
        await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)", [context, next.date, place.line]);
        const moved = await save(await banquet(id), { date: next.date, room: next.room.name, roomResourceId: next.room.id },
            [{ bookingId: show, date: next.date, room: next.room.name, roomResourceId: next.room.id }]);
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        const after = await row(id);
        assert.deepEqual([after.date, after.room_resource_id, after.price, after.duration, after.banquet_guests, after.banquet_menu, after.payment_method],
            [next.date, next.room.id, 25125, 37, 31, 'Меню вписано вручну', 'cash']);
    });

    await t.test('the card of a member: start, children and note, with exact segments and one winner of two tabs', async () => {
        const place = await freshDay();
        const id = await graduation(place, { guests: true });
        const order = await kitchen(place);
        const second = `${id}-2`.slice(0, 50);
        await db.query(`INSERT INTO bookings (id, business_context, date, time, line_id, room, room_resource_id, label, category, duration, price, status, linked_to, created_by)
            VALUES ($1, $2, $3, '12:07', $4, $5, $6, 'Другий ведучий', 'graduation', 37, 0, 'confirmed', $7, $8)`,
        [second, context, place.date, `${place.line}-b`, place.room.name, place.room.id, id, manager.username]);
        const before = await row(id);
        const orderBefore = await row(order);
        const group = await banquet(id);
        const { data: { booking: { updatedAtVersion: version } } } = await api('GET', `/api/bookings/detail/${id}`);
        const edit = { time: '12:30', kidsCount: 24, notes: 'Прийдуть на 23 хвилини пізніше' };
        const answers = await Promise.all([card(group, id, edit, { version }), card(group, id, edit, { version })]);
        assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
        const loser = answers.find(answer => answer.status === 409).data;
        assert.equal(loser.conflict, true);
        assert.equal(loser.currentData.time, '12:30');
        const expected = structuredClone(terms(before));
        Object.assign(expected, { time: '12:30', kids_count: 24, notes: edit.notes });
        Object.assign(expected.extra, { kidsCount: 24, eventStartTime: '12:30', eventEndTime: '13:07' });
        Object.assign(expected.extra.graduationSegments[0], { startTime: '12:30', endTime: '12:47' });
        Object.assign(expected.extra.graduationSegments[1], { startTime: '12:47', endTime: '13:07' });
        assert.deepEqual(terms(await row(id)), expected);
        assert.equal((await row(second)).time, '12:30');
        assert.deepEqual(terms(await row(order)), terms(orderBefore));
        const repeat = await card(await banquet(id), id, edit);
        assert.equal(repeat.data.unchanged, true, JSON.stringify(repeat.data));
        const stale = await save(group, { notes: 'Стара форма банкету' });
        assert.equal(stale.status, 409);
        assert.equal(stale.data.code, 'BANQUET_BOOKING_SET_VERSION_CONFLICT');
    });

    await t.test('the card refuses the day, a busy place, other bookings, other people and other businesses', async () => {
        const place = await freshDay();
        const id = await graduation(place);
        const order = await kitchen(place);
        await animation({ ...place, room: place.otherRoom }, { time: '15:00', customerId: null });
        const group = await banquet(id);
        const before = await row(id);
        const day = await card(group, id, { date: '2099-06-29' });
        assert.deepEqual([day.status, day.data.code], [409, 'BANQUET_GRADUATION_SHARED_FIELD']);
        const busyHost = await card(group, id, { time: '15:10' });
        assert.equal(busyHost.status, 409, JSON.stringify(busyHost.data));
        assert.match(busyHost.data.error, /Ведучий випускного вже зайнятий/);
        const late = await card(group, id, { time: '23:40' });
        assert.equal(late.status, 400, JSON.stringify(late.data));
        const price = await card(group, id, { price: 1 });
        assert.equal(price.status, 400);
        const other = await card(group, id, { notes: 'x' }, { bookingId: order });
        assert.equal(other.status, 409, JSON.stringify(other.data));
        assert.equal((await card(group, id, { notes: 'x' }, { version: '2020-01-01 00:00:00.000' })).status, 409);
        assert.equal((await api('PUT', `/api/banquets/${group.group.id}/graduations/${id}`, { graduationEdit: { notes: 'x' } })).status, 409);
        assert.equal((await card(group, id, { notes: 'x' }, { actor: worker, version: 'x' })).status, 403);
        assert.ok([403, 404].includes((await card(group, id, { notes: 'x' }, { business: 'maysternya_dolya', version: 'x' })).status));
        assert.deepEqual(await row(id), before);
    });

    await t.test('cancelling one member or the whole banquet touches only what was cancelled', async () => {
        const cancel = (path, method = 'DELETE') => api(method, `/api/banquets/${path}`, method === 'POST' ? {} : undefined);
        const place = await freshDay();
        const id = await graduation(place);
        const order = await kitchen(place);
        const kept = await row(order);
        const group = await banquet(id);
        const alone = await api('DELETE', `/api/bookings/${id}`);
        assert.equal(alone.status, 409, 'a member is never cancelled past its banquet');
        const one = await cancel(`${group.group.id}/activities/${id}`);
        assert.equal(one.status, 200, JSON.stringify(one.data));
        assert.deepEqual([(await row(id)).status, (await row(id)).price, (await row(order)).status], ['cancelled', 25125, 'confirmed']);
        assert.deepEqual(terms(await row(order)), terms(kept));
        assert.deepEqual(await money(id), []);

        const led = await freshDay();
        const leader = await graduation(led, { guests: true, menu: 'Меню вписано вручну' });
        const show = await animation(led);
        const before = await row(leader);
        const both = await banquet(leader);
        assert.equal(both.group.primaryBookingId, leader);
        const activity = await cancel(`${both.group.id}/activities/${show}`);
        assert.equal(activity.status, 200, JSON.stringify(activity.data));
        assert.equal((await row(show)).status, 'cancelled');
        assert.deepEqual(terms(await row(leader)), terms(before), 'the graduation stays as agreed');

        const third = await freshDay();
        const last = await graduation(third);
        const lastOrder = await kitchen(third);
        const whole = await cancel(`${(await banquet(last)).group.id}/cancel`, 'POST');
        assert.equal(whole.status, 200, JSON.stringify(whole.data));
        assert.deepEqual([(await row(last)).status, (await row(lastOrder)).status], ['cancelled', 'cancelled']);
        assert.deepEqual(await money(last), []);
    });

    await t.test('a shift on the timeline moves the segments too', async () => {
        const place = await freshDay();
        const id = await graduation(place);
        const { status, data } = await api('POST', `/api/bookings/${id}/linked-atomic`, { main: { time: '12:22' }, linked: [] });
        assert.equal(status, 200, JSON.stringify(data));
        const { time, extra_data: extra, price, duration } = await row(id);
        assert.deepEqual([time, price, duration, extra.eventStartTime, extra.eventEndTime], ['12:22', 25125, 37, '12:22', '12:59']);
        assert.deepEqual(extra.graduationSegments.map(item => [item.startTime, item.endTime]), [['12:22', '12:39'], ['12:39', '12:59']]);
    });

    await t.test('the search for parties that lost a part finds nothing after all of these saves', async () => {
        const report = findLostParts(await loadParties(db, { businessContext: context, from: '2099-06-01', to: '2099-07-01' }));
        assert.ok(report.bookings > 20, String(report.bookings));
        assert.deepEqual(report.found, []);
    });
});
