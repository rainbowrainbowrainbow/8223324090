'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// R01/R04: a quote becomes a booking whole or not at all, once, and only while it is alive.
test('a graduation quote becomes one complete booking', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager', 'manager', 'accountant', 'marketer', 'animator']);
    const { db, suffix } = app;
    t.after(() => db.end());
    await db.query("UPDATE businesses SET modules = modules || '[\"graduation\"]'::jsonb WHERE id = $1", [app.park.id]);
    const [manager, colleague, accountant, marketer, animator] = app.actors;
    const context = 'event_genix';

    const api = async (method, path, body, actor = manager, business = context) => app.api(actor, method, '/api/graduation' + path, body, business);
    const services = new Map((await db.query(
        "SELECT id, name, duration_min FROM graduation_services WHERE COALESCE(business_context, 'event_genix') = $1", [context]
    )).rows.map(row => [row.name, row]));
    const pick = (...names) => names.map(name => {
        const service = services.get(name);
        assert.ok(service, 'catalogue has ' + name);
        return { serviceId: service.id, name, price: 100 };
    });

    async function room(name, fields = {}) {
        const id = `qa-room-${name}-${suffix}`;
        await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, capacity, is_active)
            VALUES ($1, $2, 'room', $3, $4, $5)`, [context, id, `Зала ${name} ${suffix}`, fields.capacity ?? null, fields.active ?? true]);
        return { id, name: `Зала ${name} ${suffix}` };
    }
    let day = 0;
    /** A free day with its own host, so that the cases cannot disturb each other. */
    async function freshDay() {
        day += 1;
        const date = `2099-06-${String(day).padStart(2, '0')}`;
        const line = `qa-host-${suffix}-${day}`;
        await db.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
            VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)`, [context, date, line]);
        return { date, lineId: line };
    }
    const main = await room('Q1');
    const second = await room('Q2');
    const closed = await room('Q3', { active: false });
    const { rows: [customer] } = await db.query(
        "INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', '+380000000001') RETURNING id", [context]);

    async function quote(fields = {}) {
        const created = await api('POST', '/quotes', {
            kidsCount: 27, discountPercent: 0, totalPerChild: 981, totalAll: 26501.25, totalCost: 9000, totalProfit: 17501.25, profitMargin: 66,
            selectedServices: pick('Анімація', 'Вхід', 'Шоу Бульбашок'),
            customerId: customer.id, notes: 'Домовились про торт о 13:00',
            eventDate: '2099-05-20', eventStartTime: '12:00', eventEndTime: null, eventTimeMode: 'manual',
            serviceTiming: [
                { serviceId: services.get('Анімація').id, name: 'Анімація', startTime: '12:00', endTime: '13:00', durationMin: 60 },
                { serviceId: services.get('Шоу Бульбашок').id, name: 'Шоу Бульбашок', startTime: '13:00', endTime: '13:30', durationMin: 30 }
            ],
            ...fields
        });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const approved = await api('PATCH', `/quotes/${created.data.id}/status`, { status: 'approved' });
        assert.equal(approved.status, 200, JSON.stringify(approved.data));
        return approved.data;
    }
    const readQuote = async id => (await db.query('SELECT * FROM graduation_quotes WHERE id = $1', [id])).rows[0];
    const bookingsOf = async id => (await db.query("SELECT * FROM bookings WHERE extra_data->>'quoteId' = $1 ORDER BY id", [String(id)])).rows;
    const counter = async () => (await db.query('SELECT COALESCE(SUM(counter), 0)::int AS value FROM booking_counter')).rows[0].value;
    async function refused(quoteId, body, status, code, actor) {
        const before = await readQuote(quoteId);
        const numbers = await counter();
        const answer = await api('POST', `/quotes/${quoteId}/booking`, body, actor);
        assert.equal(answer.status, status, JSON.stringify(answer.data));
        if (code) assert.equal(answer.data.code, code, JSON.stringify(answer.data));
        if (status < 500 && status !== 403) assert.match(answer.data.error, /[а-яіїєґ]/i, 'the manager reads the reason in Ukrainian');
        const after = await readQuote(quoteId);
        assert.deepEqual(after, before, 'a refusal leaves the quote as it was');
        assert.equal(await counter(), numbers, 'a refusal uses no booking number');
        return answer.data;
    }

    await t.test('everything that was agreed reaches the booking', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const child = await api('POST', `/quotes/${saved.id}/children`, { fullName: 'Іваненко Марія' });
        assert.equal(child.status, 201);
        const answer = await api('POST', `/quotes/${saved.id}/booking`, {
            date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId, updatedAt: (await api('GET', `/quotes/${saved.id}`)).data.updatedAt
        });
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        assert.equal(answer.data.replayed, false);
        const [booking, ...extra] = await bookingsOf(saved.id);
        assert.equal(extra.length, 0);
        assert.equal(booking.id, answer.data.bookingId);
        assert.deepEqual(
            [booking.date, booking.time, booking.duration, booking.room, booking.room_resource_id, booking.line_id, booking.kids_count, booking.status, booking.category],
            [date, '14:00', 120, main.name, main.id, lineId, 27, 'confirmed', 'graduation']);
        assert.equal(booking.customer_id, customer.id, 'the customer stays linked');
        assert.equal(booking.notes, 'Домовились про торт о 13:00', 'the note stays');
        assert.match(booking.label, /Випускний/, 'the timeline has a title to show');
        assert.equal(booking.created_by, manager.username);
        assert.equal(Number(booking.price), 26501);
        const data = booking.extra_data;
        assert.equal(data.quotePrice, 26501.25, 'the exact agreed sum is kept next to the rounded one');
        assert.deepEqual(data.graduationSegments.map(item => [item.title, item.startOffsetMin, item.durationMin]),
            [['Анімація', 0, 60], ['Шоу Бульбашок', 60, 30]], 'the entry ticket takes no time');
        assert.deepEqual(data.serviceTiming.map(item => [item.name, item.startTime, item.endTime]),
            [['Анімація', '14:00', '15:00'], ['Шоу Бульбашок', '15:00', '15:30']], 'the programme moves together with the start');
        assert.deepEqual([data.eventStartTime, data.eventEndTime, data.kidsCount], ['14:00', '16:00', 27]);
        assert.ok(data.services.some(item => item.name === 'Вхід'), 'the entry ticket stays in the composition');
        assert.equal(data.timelineIdentity.resourceId, lineId);

        const row = await readQuote(saved.id);
        assert.deepEqual([row.status, row.booking_id, row.kids_count, row.total_all], ['booked', booking.id, 27, 26501.25]);
        assert.deepEqual([row.event_start_time, row.event_end_time], ['14:00', '16:00'], 'the quote knows the real time');
        const { rows: [links] } = await db.query(
            `SELECT (SELECT booking_id FROM graduation_child_packs WHERE id = $1) AS pack,
                    (SELECT booking_id FROM graduation_children WHERE id = $2) AS child`, [row.child_pack_id, child.data.id]);
        assert.deepEqual(links, { pack: booking.id, child: booking.id });
        const { rows: history } = await db.query("SELECT username FROM history WHERE action = 'create' AND data->>'id' = $1", [booking.id]);
        assert.deepEqual(history, [{ username: manager.username }], 'the journal has one creation');
        const { rows: finance } = await db.query("SELECT amount::float FROM finance_transactions WHERE booking_id = $1", [booking.id]);
        assert.deepEqual(finance, [{ amount: 26501 }]);
        const { rows: [visit] } = await db.query('SELECT first_visit::text FROM customers WHERE id = $1', [customer.id]);
        assert.equal(visit.first_visit, date);

        const listed = (await api('GET', '/quotes')).data.find(item => item.id === saved.id);
        assert.deepEqual([listed.booking.id, listed.booking.status, listed.booking.date, listed.booking.time, listed.booking.room],
            [booking.id, 'confirmed', date, '14:00', main.name]);
    });

    await t.test('a cancelled quote is not booked', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        await api('PATCH', `/quotes/${saved.id}/status`, { status: 'cancelled' });
        await refused(saved.id, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId }, 409, 'graduation_quote_cancelled');
        assert.equal((await bookingsOf(saved.id)).length, 0);
    });

    await t.test('a taken room or host stops the booking and nothing is left behind', async () => {
        const { date, lineId } = await freshDay();
        const first = await quote();
        const other = await quote();
        const taken = await api('POST', `/quotes/${first.id}/booking`, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId });
        assert.equal(taken.status, 201, JSON.stringify(taken.data));
        const room = await refused(other.id, { date, time: '15:00', endTime: '17:00', roomResourceId: main.id, lineId: null }, 409, 'graduation_room_busy');
        assert.equal(room.field, 'room');
        const host = await refused(other.id, { date, time: '15:00', endTime: '17:00', roomResourceId: second.id, lineId }, 409, 'graduation_host_busy');
        assert.equal(host.field, 'host');
        const next = await api('POST', `/quotes/${other.id}/booking`, { date, time: '16:00', endTime: '18:00', roomResourceId: main.id, lineId });
        assert.equal(next.status, 201, 'the next event may start when the first one ends: ' + JSON.stringify(next.data));
    });

    await t.test('two events without a host do not disturb each other', async () => {
        const { date } = await freshDay();
        const [first, other] = [await quote(), await quote()];
        const body = { date, time: '14:00', endTime: '16:00', lineId: null };
        const one = await api('POST', `/quotes/${first.id}/booking`, { ...body, roomResourceId: main.id });
        const two = await api('POST', `/quotes/${other.id}/booking`, { ...body, roomResourceId: second.id });
        assert.deepEqual([one.status, two.status], [201, 201], JSON.stringify([one.data, two.data]));
    });

    await t.test('repeated and simultaneous requests give one booking', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const { data: { updatedAt } } = await api('GET', `/quotes/${saved.id}`);
        const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId, updatedAt };
        const answers = await Promise.all(Array.from({ length: 6 }, (_, index) => api('POST', `/quotes/${saved.id}/booking`, body, index % 2 ? colleague : manager)));
        assert.deepEqual(answers.map(item => item.status).sort(), [200, 200, 200, 200, 200, 201], JSON.stringify(answers.map(item => item.data)));
        assert.equal(new Set(answers.map(item => item.data.bookingId)).size, 1);
        assert.equal(answers.filter(item => item.data.replayed).length, 5);
        assert.equal((await bookingsOf(saved.id)).length, 1);
        const moved = await refused(saved.id, { ...body, time: '17:00', endTime: '19:00' }, 409, 'graduation_quote_already_booked');
        assert.equal(moved.details.bookingId, answers[0].data.bookingId);
        assert.match(moved.error, /BK-\d{4}-\d+/);
    });

    await t.test('two different quotes cannot take the same room at the same moment', async () => {
        const { date } = await freshDay();
        const saved = [await quote(), await quote(), await quote()];
        const answers = await Promise.all(saved.map(item => api('POST', `/quotes/${item.id}/booking`,
            { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId: null })));
        assert.deepEqual(answers.map(item => item.status).sort(), [201, 409, 409]);
        assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM bookings WHERE date = $1', [date])).rows[0].count, 1);
    });

    await t.test('a failure in the last step takes everything back', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote({ notes: 'FAIL-LATE' });
        await db.query(`CREATE FUNCTION qa_fail_late() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.action = 'create' AND NEW.data::text LIKE '%FAIL-LATE%' THEN RAISE EXCEPTION 'qa failure'; END IF; RETURN NEW; END $$`);
        await db.query('CREATE TRIGGER qa_fail_late BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION qa_fail_late()');
        const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
        try {
            await refused(saved.id, body, 500);
            assert.equal((await bookingsOf(saved.id)).length, 0);
            assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM bookings WHERE date = $1', [date])).rows[0].count, 0);
        } finally {
            await db.query('DROP TRIGGER qa_fail_late ON history');
            await db.query('DROP FUNCTION qa_fail_late()');
        }
        const again = await api('POST', `/quotes/${saved.id}/booking`, body);
        assert.equal(again.status, 201, 'the same quote is booked once the failure is gone');
    });

    await t.test('impossible requests are explained and change nothing', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const good = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
        const cases = [
            [{ date: '' }, 400, 'graduation_booking_date_invalid', 'date'],
            [{ date: '2099-02-31' }, 400, 'graduation_booking_date_invalid', 'date'],
            [{ time: '25:00' }, 400, 'graduation_booking_time_invalid', 'time'],
            [{ endTime: '13:00' }, 400, 'graduation_booking_end_invalid', 'endTime'],
            [{ endTime: '15:00' }, 400, 'graduation_booking_end_invalid', 'endTime'],
            [{ time: '23:00', endTime: '23:50' }, 400, null, null],
            [{ time: '06:00', endTime: '08:00' }, 400, 'BOOKING_OUTSIDE_WORKING_HOURS', 'time'],
            [{ date: '2020-05-20' }, 409, 'graduation_booking_past', 'date'],
            [{ roomResourceId: null }, 400, 'ROOM_RESOURCE_REQUIRED', 'room'],
            [{ roomResourceId: 'no-such-room' }, 400, 'ROOM_RESOURCE_UNKNOWN', 'room'],
            [{ roomResourceId: closed.id }, 409, 'ROOM_RESOURCE_INACTIVE', 'room'],
            [{ lineId: 'no-such-host' }, 409, 'graduation_host_unavailable', 'host']
        ];
        for (const [fields, status, code, field] of cases) {
            const answer = await refused(saved.id, { ...good, ...fields }, status, code);
            if (field) assert.equal(answer.field, field, JSON.stringify([fields, answer]));
        }
        const past = await api('POST', `/quotes/${saved.id}/booking`, { ...good, date: '2020-05-20', lineId: null, confirmedPastDate: '2020-05-20' });
        assert.equal(past.status, 201, 'a past event is recorded after an explicit confirmation: ' + JSON.stringify(past.data));
    });

    await t.test('the programme sets the shortest time and the end is never stretched silently', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const answer = await api('POST', `/quotes/${saved.id}/booking`, { date, time: '14:00', roomResourceId: main.id, lineId });
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        const [booking] = await bookingsOf(saved.id);
        assert.equal(booking.duration, 90, 'without an end the event lasts as long as its programme');
        assert.equal(booking.extra_data.eventEndTime, '15:30');
    });

    await t.test('a quote changed in another tab is not booked blindly', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const stale = (await api('GET', `/quotes/${saved.id}`)).data.updatedAt;
        await db.query("UPDATE graduation_quotes SET kids_count = 12, updated_at = NOW() + INTERVAL '1 second' WHERE id = $1", [saved.id]);
        await refused(saved.id, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId, updatedAt: stale }, 409, 'graduation_quote_changed');
    });

    await t.test('an archived customer is not booked silently without a card', async () => {
        const { date, lineId } = await freshDay();
        const { rows: [gone] } = await db.query(
            "INSERT INTO customers (business_context, name) VALUES ($1, 'Архівний Клієнт') RETURNING id", [context]);
        const saved = await quote({ customerId: gone.id });
        await db.query('UPDATE customers SET archived_at = NOW() WHERE id = $1', [gone.id]);
        const answer = await refused(saved.id, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId }, 409, 'graduation_customer_unavailable');
        assert.equal(answer.field, 'customer');
    });

    await t.test('the status follows the booking', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const manual = await api('PATCH', `/quotes/${saved.id}/status`, { status: 'booked' });
        assert.equal(manual.status, 409, 'a quote is not called booked without a booking');
        assert.equal(manual.data.code, 'graduation_quote_needs_booking');
        const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
        const booked = await api('POST', `/quotes/${saved.id}/booking`, body);
        assert.equal(booked.status, 201);
        for (const status of ['draft', 'sent', 'approved', 'cancelled']) {
            const changed = await api('PATCH', `/quotes/${saved.id}/status`, { status });
            assert.equal(changed.status, 409, status);
            assert.equal(changed.data.code, 'graduation_quote_already_booked');
            assert.equal(changed.data.details.bookingId, booked.data.bookingId);
        }
        const edited = await api('PUT', `/quotes/${saved.id}`, { kidsCount: 10, updatedAt: booked.data.quote.updatedAt });
        assert.equal(edited.status, 409, 'a booked quote keeps the agreed composition');
        assert.equal((await readQuote(saved.id)).kids_count, 27);

        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [booked.data.bookingId]);
        const listed = (await api('GET', '/quotes')).data.find(item => item.id === saved.id);
        assert.equal(listed.booking.status, 'cancelled', 'the list shows that the booking is gone');
        const again = await api('POST', `/quotes/${saved.id}/booking`, body);
        assert.equal(again.status, 201, 'after a cancelled booking the quote can be booked again: ' + JSON.stringify(again.data));
        assert.notEqual(again.data.bookingId, booked.data.bookingId);
        assert.equal((await readQuote(saved.id)).booking_id, again.data.bookingId);
    });

    await t.test('the dialog gets free rooms, hosts and the real length before booking', async () => {
        const { date, lineId } = await freshDay();
        const small = await room('Q4', { capacity: 10 });
        const busy = await quote();
        assert.equal((await api('POST', `/quotes/${busy.id}/booking`, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId })).status, 201);
        const saved = await quote();
        const options = await api('GET', `/quotes/${saved.id}/booking-options?date=${date}&time=15:00&endTime=17:00`);
        assert.equal(options.status, 200, JSON.stringify(options.data));
        assert.deepEqual([options.data.program.duration, options.data.program.endTime, options.data.event.duration, options.data.issue], [90, '16:30', 120, null]);
        const byId = new Map(options.data.rooms.map(item => [item.id, item]));
        assert.equal(byId.get(main.id).free, false);
        assert.deepEqual(byId.get(main.id).busy, [{ time: '14:00', endTime: '16:00' }], 'only the time, not the customer of the other event');
        assert.equal(byId.get(second.id).free, true);
        assert.equal(byId.has(closed.id), false, 'a switched-off room is not offered');
        assert.deepEqual([byId.get(small.id).capacity, byId.get(small.id).tooSmall], [10, true]);
        const host = options.data.hosts.find(item => item.id === lineId);
        assert.equal(host.free, false);
        assert.ok(options.data.rooms.findIndex(item => !item.free) > options.data.rooms.findLastIndex(item => item.free), 'free rooms come first');
        const early = await api('GET', `/quotes/${saved.id}/booking-options?date=${date}&time=15:00&endTime=15:30`);
        assert.equal(early.data.issue.field, 'endTime');
    });

    const tasksOf = async id => Object.fromEntries((await db.query(
        `SELECT source_type, id, status, archive_reason, date FROM tasks WHERE source_id = $1 AND source_type LIKE 'grad_%' ORDER BY id`, [String(id)]
    )).rows.map(row => [row.source_type, row]));
    const openTasks = async id => Object.values(await tasksOf(id)).filter(row => row.status !== 'done').map(row => row.source_type).sort();
    const ALL_TASKS = ['grad_capsule_prep', 'grad_print_reminder', 'grad_roster_missing'];
    const prepared = { selectedServices: pick('Анімація', 'Видача дипломів та вітання класу на сцені', 'Капсула часу'), serviceTiming: [] };
    const drafted = async () => {
        const created = await api('POST', '/quotes', { kidsCount: 20, totalPerChild: 500, totalAll: 10000, customerId: customer.id,
            eventDate: '2099-05-20', eventStartTime: '12:00', eventTimeMode: 'manual', ...prepared });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        return created.data.id;
    };
    const setStatus = async (id, status) => {
        const changed = await api('PATCH', `/quotes/${id}/status`, { status });
        assert.equal(changed.status, 200, JSON.stringify(changed.data));
    };
    const hourly = () => require('../../services/graduationOpsAutomation')
        .syncGraduationOpsForUpcoming({ query: db, businessContext: context, limit: 500, skipHermesOutbox: true });

    await t.test('tasks start with the agreement, not with a draft', async () => {
        const id = await drafted();
        await hourly();
        assert.deepEqual(await openTasks(id), [], 'a draft gives the team nothing to do');
        await setStatus(id, 'sent');
        assert.deepEqual(await openTasks(id), []);
        await setStatus(id, 'approved');
        assert.deepEqual(await openTasks(id), ALL_TASKS);
        const first = await tasksOf(id);

        await setStatus(id, 'draft');
        assert.deepEqual(await openTasks(id), [], 'the customer changed their mind');
        await hourly();
        assert.deepEqual(await openTasks(id), []);
        await setStatus(id, 'approved');
        const again = await tasksOf(id);
        assert.deepEqual(Object.values(again).map(row => row.id), Object.values(first).map(row => row.id), 'the same tasks return');
    });

    await t.test('a draft booked at once gets its tasks', async () => {
        const { date, lineId } = await freshDay();
        const id = await drafted();
        const answer = await api('POST', `/quotes/${id}/booking`, { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId });
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        assert.deepEqual(await openTasks(id), ALL_TASKS);
    });

    await t.test('an old quote marked as booked by hand, without a booking, keeps its tasks', async () => {
        const id = await drafted();
        await db.query("UPDATE graduation_quotes SET status = 'booked' WHERE id = $1", [id]);
        await hourly();
        assert.deepEqual(await openTasks(id), ALL_TASKS);
    });

    await t.test('a task that was open before the rule stays and follows its draft', async () => {
        const id = await drafted();
        await setStatus(id, 'approved');
        await db.query("UPDATE graduation_quotes SET status = 'draft', event_date = '2099-05-25' WHERE id = $1", [id]);
        await db.query("UPDATE tasks SET status = 'done', completed_at = NOW() WHERE source_id = $1 AND source_type = 'grad_capsule_prep'", [String(id)]);
        await hourly();
        assert.deepEqual(await openTasks(id), ['grad_print_reminder', 'grad_roster_missing']);
        assert.equal((await tasksOf(id)).grad_print_reminder.date, '2099-05-24');
    });

    for (const [name, cancel] of [
        ['cancelled', id => app.api(manager, 'DELETE', `/api/bookings/${id}`, undefined, context)],
        ['deleted for good', id => db.query('DELETE FROM bookings WHERE id = $1', [id]).then(hourly).then(() => ({ status: 200 }))],
        ['cancelled by another program', id => db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]).then(hourly).then(() => ({ status: 200 }))]
    ]) {
        await t.test(`an event that is ${name} closes its open tasks and keeps finished work`, async () => {
            const { date, lineId } = await freshDay();
            const id = await drafted();
            const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
            const booked = await api('POST', `/quotes/${id}/booking`, body);
            assert.equal(booked.status, 201, JSON.stringify(booked.data));
            await db.query("UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = NOW() WHERE source_id = $1 AND source_type = 'grad_capsule_prep'", [String(id)]);
            const done = (await tasksOf(id)).grad_capsule_prep;
            const answer = await cancel(booked.data.bookingId);
            assert.equal(answer.status, 200, JSON.stringify(answer.data));
            const after = await tasksOf(id);
            assert.deepEqual(after.grad_capsule_prep, done, 'finished work stays finished');
            assert.deepEqual([after.grad_print_reminder, after.grad_roster_missing].map(row => [row.status, row.archive_reason]),
                [['done', 'graduation booking cancelled'], ['done', 'graduation booking cancelled']]);
            await hourly();
            assert.deepEqual(await openTasks(id), [], 'the hourly check does not bring them back');

            const again = await api('POST', `/quotes/${id}/booking`, body);
            assert.equal(again.status, 201, JSON.stringify(again.data));
            assert.deepEqual(await openTasks(id), ['grad_print_reminder', 'grad_roster_missing'], 'a new booking opens them again');
        });
    }

    await t.test('a cancelled event of another quote touches nobody else', async () => {
        const [one, two] = [await freshDay(), await freshDay()];
        const [first, other] = [await drafted(), await drafted()];
        const book = (id, place) => api('POST', `/quotes/${id}/booking`,
            { date: place.date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId: place.lineId });
        const booked = await book(first, one);
        assert.equal((await book(other, two)).status, 201);
        assert.equal((await app.api(manager, 'DELETE', `/api/bookings/${booked.data.bookingId}`, undefined, context)).status, 200);
        assert.deepEqual([await openTasks(first), await openTasks(other)], [[], ALL_TASKS]);
    });

    await t.test('the team hears about the booking once, like about an ordinary one', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
        const answers = await Promise.all([1, 2, 3].map(() => api('POST', `/quotes/${saved.id}/booking`, body)));
        const bookingId = answers.find(item => item.status === 201).data.bookingId;
        const events = async () => (await db.query(
            "SELECT payload FROM outbox_events WHERE aggregate_type = 'booking' AND aggregate_id = $1 AND event_type = 'booking.created'", [bookingId])).rows;
        const [event, ...extra] = await events();
        assert.equal(extra.length, 0);
        const payload = event.payload;
        assert.deepEqual([payload.booking_id, payload.business_context, payload.date, payload.time, payload.room, payload.status, payload.kids_count, payload.created_by],
            [bookingId, context, date, '14:00', main.name, 'confirmed', 27, manager.username]);
        assert.match(payload.program_name, /випускний/i);
        for (const secret of ['customer_id', 'phone', 'telegram_chat_id', 'telegramChatId']) assert.equal(secret in payload, false, secret);

        const refusedBefore = (await db.query("SELECT COUNT(*)::int AS count FROM outbox_events WHERE event_type = 'booking.created'")).rows[0].count;
        const other = await quote();
        await refused(other.id, body, 409, 'graduation_host_busy');
        assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM outbox_events WHERE event_type = 'booking.created'")).rows[0].count, refusedBefore,
            'a refusal says nothing');
    });

    await t.test('rights and companies', async () => {
        const { date, lineId } = await freshDay();
        const saved = await quote();
        const body = { date, time: '14:00', endTime: '16:00', roomResourceId: main.id, lineId };
        for (const actor of [accountant, marketer, animator]) await refused(saved.id, body, 403, null, actor);
        assert.equal((await api('POST', `/quotes/${saved.id}/booking`, body, manager, 'dar')).status, 403);
        await db.query("UPDATE graduation_quotes SET business_context = 'dar' WHERE id = $1", [saved.id]);
        assert.equal((await api('POST', `/quotes/${saved.id}/booking`, body)).status, 404, 'a quote of another company does not exist here');
        assert.equal((await api('GET', `/quotes/${saved.id}/booking-options?date=${date}&time=14:00`)).status, 404);
        assert.equal((await bookingsOf(saved.id)).length, 0);
    });
});
