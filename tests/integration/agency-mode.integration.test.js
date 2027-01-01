'use strict';

// A mobile party agency: a party at an address, roads between parties, who sees an address.
// Spec: docs/specs/agency-mode.md. Who sees what: docs/access-decisions/ACCESS-2027-01-01-agency-visits.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { startAgencyApp } = require('../helpers/agency-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const DAY = '2031-06-14';
const WEDNESDAY = '2031-06-11';
const SECRET = 'вул. Вигадана Таємниця, 7';
const OTHER_ROLES = ['senior_instructor', 'instructor', 'accountant', 'art_director', 'marketer', 'security', 'cook', 'waiter', 'hr', 'it_specialist'];

test('a mobile party agency', { skip: !enabled && 'Run through scripts/run-isolated-postgres-tests.js', timeout: 240_000 }, async t => {
    const app = await startAgencyApp();
    t.after(() => app.stop());
    const { api, db, owner } = app;
    const sonia = await app.addPerson('animator', 'Соня Тестова');
    const lev = await app.addPerson('animator', 'Лев Тестовий');
    const manager = await app.addPerson('manager', 'Марта Менеджерка');
    for (const date of [DAY, WEDNESDAY, '2031-06-15', '2031-06-21', '2031-06-22']) await app.workOn(date, [sonia, lev]);
    for (const [id, category, minutes] of [['show-1', 'show', 60], ['anim-1', 'animation', 60]]) {
        await db.query(`INSERT INTO products (id, business_context, code, label, name, timeline_code, category, duration, price)
            VALUES ($1::text, 'event_genix', $1::text, $1::text, $1::text, UPPER($1::text), $2, $3, 3000) ON CONFLICT DO NOTHING`, [id, category, minutes]);
    }
    const visit = values => ({ placeKind: 'home', address: 'вул. Тестова, 1', roadMinutes: 40, ...values });
    const body = values => ({
        date: DAY, time: '12:00', lineId: sonia.lineId, programId: 'anim-1', programCode: 'A', programName: 'Піратська пригода', label: 'Пірати',
        duration: 60, price: 3000, category: 'animation', status: 'confirmed', visit: visit(), ...values
    });
    const create = (values, person = manager) => api(person, 'POST', '/api/bookings', body(values));
    const created = async values => {
        const result = await create(values);
        assert.ok(result.status < 300, result.text);
        return result.data.booking;
    };
    const clear = async () => { await db.query('DELETE FROM banquet_groups'); await db.query('DELETE FROM bookings'); };

    await t.test('two parties at once in different places, without a room, also with the same show', async () => {
        const first = await created({ programId: 'show-1', visit: visit({ address: SECRET, travelFee: 400 }) });
        assert.equal(first.room, 'У клієнта');
        await created({ programId: 'show-1', lineId: lev.lineId, visit: visit({ address: 'вул. Інша, 2' }) });
        const { rows } = await db.query('SELECT room_resource_id, price, extra_data::text AS extra FROM bookings ORDER BY created_at');
        assert.deepEqual(rows.map(row => [row.room_resource_id, Number(row.price)]), [['room-offsite', 3000], ['room-offsite', 3000]], 'the fee is not in the sum');
        assert.ok(rows.every(row => !String(row.extra).includes('Вигадана')));
        const day = (await api(manager, 'GET', `/api/visits/day?date=${DAY}`)).data.lines;
        assert.deepEqual([day[sonia.lineId][0].leaveAt, day[sonia.lineId][0].arriveAt, day[sonia.lineId][0].readyAt], [650, 690, 800]);
        assert.equal(day[sonia.lineId][0].visit.travelFee, 400);
        assert.equal(day[lev.lineId][0].visit.address, 'вул. Інша, 2');
    });

    await t.test('the hours of the company, not of the park', async () => {
        await created({ date: WEDNESDAY, time: '10:00' });
        assert.equal((await create({ date: WEDNESDAY, time: '20:30' })).data.code, 'BOOKING_OUTSIDE_WORKING_HOURS');
    });

    await t.test('an address is needed to confirm, not to save a preliminary party', async () => {
        await clear();
        assert.equal((await create({ visit: undefined })).data.code, 'VISIT_ADDRESS_REQUIRED');
        assert.equal((await db.query('SELECT 1 FROM bookings')).rowCount, 0, 'nothing is left of a refused party');
        const draft = await created({ status: 'preliminary', visit: { address: '', accessNote: 'Уточнити під’їзд' } });
        assert.equal((await api(manager, 'POST', `/api/bookings/${draft.id}/confirm`, {})).data.code, 'VISIT_ADDRESS_REQUIRED');
        const current = (await api(manager, 'GET', `/api/bookings/detail/${draft.id}`)).data;
        const saved = await api(manager, 'PUT', `/api/bookings/${draft.id}`, { ...(current.booking || current), visit: visit() });
        assert.equal(saved.status, 200, saved.text);
        assert.equal((await api(manager, 'POST', `/api/bookings/${draft.id}/confirm`, {})).status, 200);
    });

    await t.test('a host who does not make it is refused on every way to change a party', async () => {
        await clear();
        // 12:00 to 13:00, then 20 to pack, 40 on the road and 30 to set up: the next may start at 14:30.
        const first = await created({});
        const late = await create({ time: '14:15', visit: visit({ address: 'вул. Друга, 2', roadMinutes: 25 }) });
        assert.equal(late.status, 409, late.text);
        assert.equal(late.data.code, 'VISIT_ROAD_CONFLICT');
        assert.match(late.data.error, /Соня Тестова не встигає.*Бракує 15 хв/);
        assert.ok(!late.text.includes('вул.'), 'a refusal names no address');
        await created({ time: '13:00' }); // the same address needs no road
        const second = await created({ time: '15:30', visit: visit({ address: 'вул. Друга, 2', roadMinutes: 25 }) });
        const load = async id => { const { data } = await api(manager, 'GET', `/api/bookings/detail/${id}`); return data.booking || data; };
        const edited = await api(manager, 'PUT', `/api/bookings/${second.id}`, { ...(await load(second.id)), time: '15:00' });
        assert.equal(edited.data.code, 'VISIT_ROAD_CONFLICT', edited.text);
        const moved = await api(manager, 'POST', `/api/bookings/${second.id}/linked-atomic`, { main: { time: '15:15' } });
        assert.equal(moved.data.code, 'VISIT_ROAD_CONFLICT', moved.text);
        const other = await created({ time: '14:30', lineId: lev.lineId, visit: visit({ address: 'вул. Третя, 3' }) });
        const replaced = await api(manager, 'PUT', `/api/bookings/${other.id}`, { ...(await load(other.id)), lineId: sonia.lineId, time: '17:00' });
        assert.equal(replaced.data.code, 'VISIT_ROAD_CONFLICT', replaced.text);
        const farther = await api(manager, 'PUT', `/api/bookings/${first.id}`, { ...(await load(first.id)), visit: visit({ roadMinutes: 120 }) });
        assert.equal(farther.status, 200, 'the booking at 13:00 keeps its own address: ' + farther.text);
        const full = await api(manager, 'POST', '/api/bookings/full', { main: body({ time: '17:00', visit: undefined }), linked: [], visit: visit({ address: 'вул. Четверта, 4' }) });
        assert.equal(full.data.code, 'VISIT_ROAD_CONFLICT', full.text);
        assert.equal((await load(second.id)).time, '15:30');
    });

    await t.test('two people give one host clashing parties at the same moment: one is saved', async () => {
        await clear();
        const results = await Promise.all([1, 2, 3].map(number => create({ time: `1${number + 1}:15`, visit: visit({ address: `вул. Одночасна, ${number}` }) })));
        assert.deepEqual(results.map(result => result.status < 300).filter(Boolean).length, 1, results.map(result => result.text.slice(0, 200)).join('\n'));
    });

    await t.test('a saved address stays when a request does not carry one, and zones do not rewrite it', async () => {
        await clear();
        const zones = [{ name: 'Центр', minutes: 20, fee: 200 }, { name: 'Передмістя', minutes: 60, fee: 700 }];
        assert.equal((await api(manager, 'PUT', '/api/visits/zones', { zones })).status, 403);
        assert.equal((await api(owner, 'PUT', '/api/visits/zones', { zones })).status, 200);
        assert.equal((await api(owner, 'PUT', '/api/visits/zones', { zones: [...zones, { name: 'центр' }] })).status, 422);
        const booking = await created({ visit: { address: 'вул. Зонна, 1', zoneName: 'Центр' } });
        await api(owner, 'PUT', '/api/visits/zones', { zones: [{ name: 'Центр', minutes: 35, fee: 999 }] });
        const { data } = await api(manager, 'GET', `/api/bookings/detail/${booking.id}`);
        assert.equal((await api(manager, 'PUT', `/api/bookings/${booking.id}`, { ...(data.booking || data), notes: 'Змінено' })).status, 200);
        const { visit: kept } = (await api(manager, 'GET', `/api/visits/booking/${booking.id}`)).data;
        assert.deepEqual([kept.address, kept.roadMinutes, kept.travelFee], ['вул. Зонна, 1', 20, 200]);
    });

    await t.test('the parts of one party share its address, also after one of them leaves', async () => {
        await clear();
        const address = async id => (await api(manager, 'GET', `/api/visits/booking/${id}`)).data.visit?.address;
        const { rows: [customer] } = await db.query("INSERT INTO customers (name, business_context) VALUES ('Кіра Тестова', 'event_genix') RETURNING id");
        const customerId = customer.id;
        const first = await created({ customerId, time: '12:00' });
        const part = await api(manager, 'POST', '/api/banquets/from-source/activity-booking', {
            sourceBookingId: first.id, linkedBookings: [], banquetContext: { mode: 'new', guestArrivalTime: '12:00' },
            booking: body({ customerId, time: '13:30', lineId: lev.lineId, visit: undefined })
        });
        assert.ok(part.status < 300, part.text);
        const { rows: members } = await db.query('SELECT group_id, booking_id FROM banquet_group_bookings');
        assert.equal(members.length, 2);
        const second = members.find(row => row.booking_id !== first.id).booking_id;
        assert.equal(await address(second), 'вул. Тестова, 1');
        const { rows: [group] } = await db.query('SELECT id, primary_booking_id AS main, updated_at FROM banquet_groups');
        const moved = await api(manager, 'PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.main, primaryPatch: { notes: 'Переїхали' }, activities: [], removedActivityIds: [],
            shownParts: { programme: false, kitchen: false }, expectedGroupUpdatedAt: group.updated_at, visit: visit({ address: 'вул. Нова, 9' })
        });
        assert.equal(moved.status, 200, moved.text);
        assert.deepEqual([await address(first.id), await address(second)], ['вул. Нова, 9', 'вул. Нова, 9']);
        // Lev is busy with the part that has no address row of its own: the road is still counted.
        assert.equal((await create({ time: '15:00', lineId: lev.lineId, visit: visit({ address: 'вул. Далека, 5' }) })).data.code, 'VISIT_ROAD_CONFLICT');
        const left = await api(manager, 'DELETE', `/api/banquets/${group.id}/bookings/${second}`);
        assert.ok(left.status < 300, left.text);
        assert.deepEqual([await address(first.id), await address(second)], ['вул. Нова, 9', 'вул. Нова, 9']);
    });

    await t.test('the second host goes too', async () => {
        await clear();
        const full = await api(manager, 'POST', '/api/bookings/full', {
            main: body({}), visit: visit(),
            linked: [{ ...body({ lineId: lev.lineId, price: 0 }), visit: undefined }]
        });
        assert.ok(full.status < 300, full.text);
        const route = await api(lev, 'GET', `/api/visits/mine?date=${DAY}`);
        assert.equal(route.data.stops[0]?.visit.address, 'вул. Тестова, 1');
        assert.equal((await create({ time: '14:00', lineId: lev.lineId, visit: visit({ address: 'вул. Інша, 2' }) })).data.code, 'VISIT_ROAD_CONFLICT');
    });

    await t.test('a preliminary party without an address does not hide the road', async () => {
        await clear();
        await created({ time: '12:00', visit: visit({ address: 'вул. Перша, 1' }) });
        await created({ time: '13:00', duration: 30, status: 'preliminary', visit: undefined });
        const refused = await create({ time: '13:30', visit: visit({ address: 'вул. Друга, 2' }) });
        assert.deepEqual([refused.status, refused.data.code], [409, 'VISIT_ROAD_CONFLICT'], refused.text);
    });

    await t.test('who sees an address', async () => {
        await clear();
        const booking = await created({ visit: visit({ address: SECRET, contactPhone: '+380000000777', travelFee: 400 }) });
        const reception = await app.addPerson('reception', 'Рената Рецепція');
        const others = [];
        for (const role of OTHER_ROLES) others.push(await app.addPerson(role, `Тест ${role}`));
        const paths = [`/api/visits/day?date=${DAY}`, `/api/visits/booking/${booking.id}`, '/api/visits/zones'];
        for (const person of [...others, sonia, lev]) {
            for (const route of paths) assert.equal((await api(person, 'GET', route)).status, 403, `${person.role} ${route}`);
        }
        for (const route of paths) assert.equal((await api(null, 'GET', route)).status, 401);
        const seen = await api(reception, 'GET', paths[0]);
        assert.ok(seen.text.includes(SECRET));
        assert.ok(!/travelFee/.test(seen.text), 'the fee needs the right to see money');
        const own = await api(sonia, 'GET', `/api/visits/mine?date=${DAY}`);
        assert.equal(own.data.stops[0].visit.address, SECRET);
        assert.ok(!/travelFee|price/.test(own.text));
        assert.equal(own.data.stops[0].programs[0].lineId, String(sonia.lineId), 'the timeline of the host draws it on the own line');
        for (const person of [lev, ...others]) {
            assert.ok(!(await api(person, 'GET', `/api/visits/mine?date=${DAY}`)).text.includes('Вигадана'), person.role);
        }
        // Nothing else of the CRM carries it, not even for the owner.
        for (const person of [owner, manager, sonia, lev, ...others]) {
            for (const route of [`/api/bookings/${DAY}`, `/api/bookings/detail/${booking.id}`, '/api/history', `/api/search?q=${encodeURIComponent('Таємниця')}`,
                '/api/events', `/api/lines/${DAY}`, `/api/summary/${DAY}`, '/api/settings/travel_zones']) {
                const { text } = await api(person, 'GET', route);
                assert.ok(!text.includes('Вигадана') && !text.includes('380000000777'), `${person.role} ${route}`);
            }
        }
        const { rows: tables } = await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'booking_visits'");
        for (const { table_name: table } of tables) {
            const { rowCount } = await db.query(`SELECT 1 FROM "${table}" t WHERE t::text LIKE '%Вигадана%' LIMIT 1`);
            assert.equal(rowCount, 0, `${table} holds an address`);
        }
        // Seven days after the party the host does not see it any more.
        await db.query("UPDATE bookings SET date = to_char((now() AT TIME ZONE 'Europe/Kyiv')::date - 8, 'YYYY-MM-DD')");
        const { rows: [{ date }] } = await db.query('SELECT date FROM bookings');
        const old = await api(sonia, 'GET', `/api/visits/mine?date=${date}`);
        assert.deepEqual([old.data.closed, old.data.stops], [true, []]);
    });

    await t.test('another company of the same database', async () => {
        const { rows: [org] } = await db.query("SELECT organization_id AS id FROM businesses WHERE context_key = 'event_genix'");
        await db.query(`INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode, modules)
            VALUES ($1, 'dar', 'Інша компанія', 'Інша', 'membership', '["timeline","customers"]')`, [org.id]);
        const stranger = await app.addPerson('manager', 'Чужа Менеджерка', { context: 'dar' });
        for (const context of ['dar', 'event_genix']) {
            for (const route of [`/api/visits/day?date=${DAY}`, '/api/visits/zones', `/api/visits/mine?date=${DAY}`]) {
                const { status, text } = await api(stranger, 'GET', route, undefined, context);
                assert.ok([403, 404].includes(status), `${context} ${route}: ${status} ${text}`);
            }
        }
    });

    await t.test('a section comes back to the menu of everybody', async () => {
        const page = async () => (await fetch(app.origin + '/')).text();
        assert.match(await page(), /CrmOperatingProfile=\{"kind":"agency","sections":\[\]/);
        assert.equal((await api(manager, 'PUT', '/api/settings/agency-sections', { shown: ['kitchen'] })).status, 403);
        assert.equal((await api(owner, 'PUT', '/api/settings/agency-sections', { shown: ['payroll'] })).status, 400);
        assert.equal((await api(owner, 'PUT', '/api/settings/agency-sections', { shown: ['kitchen'] })).status, 200);
        assert.match(await page(), /"sections":\["kitchen"\]/);
        assert.equal((await api(owner, 'POST', '/api/settings', { key: 'operating_profile', value: '{"kind":"venue"}' })).status, 403);
    });
});

test('a company with its own venue has no agency mode', { skip: !enabled && 'Run through scripts/run-isolated-postgres-tests.js' }, async () => {
    const { getToken, request, BASE_URL } = require('../helpers');
    const token = await getToken();
    for (const route of [`/api/visits/day?date=${DAY}`, '/api/visits/zones', `/api/visits/mine?date=${DAY}`, '/api/settings/agency-sections']) {
        assert.equal((await request('GET', route, null, token)).status, 404, route);
    }
    assert.doesNotMatch(await (await fetch(BASE_URL + '/')).text(), /CrmOperatingProfile=/);
    for (const key of ['operating_profile', 'installation_profile', 'travel_zones']) {
        assert.equal((await request('POST', '/api/settings', { key, value: 'clean' }, token)).status, 403, key);
    }
});
