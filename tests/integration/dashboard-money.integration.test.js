'use strict';

// Sums of the money cards of «Пазл» against the running app and real PostgreSQL: they are the numbers of «Центр» and
// «Фінанси», and nobody without the right gets one of them. Permission: RED-EG-PUZZLE-MONEY-01 (display only).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { DASHBOARD_WIDGET_REGISTRY } = require('../../services/dashboardSignals');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const SEE_TODAY = ['director', 'vice_director', 'senior_manager', 'accountant'];
const SEE_WEEK = ['director'];
const SEE_NOTHING = ['manager', 'admin', 'animator'];
// Sums that no other number of this database can be.
const SUMS = { over: 41357, ahead: 26813, week: 53971, received: 17239 };

test('money cards of the dashboard', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture([...SEE_TODAY, ...SEE_NOTHING]);
    const { db, api } = f;
    t.after(() => db.end());
    const who = role => f.actors.find(actor => actor.role === role);
    await db.query(`UPDATE businesses SET modules = modules || '["leads","finance"]' WHERE id = $1`, [f.park.id]);
    const { rows: [{ today, before, long_ago: longAgo, tomorrow }] } = await db.query(`SELECT day::text AS today, (day - 2)::text AS before, (day - 7)::text AS long_ago, (day + 1)::text AS tomorrow
        FROM (SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date AS day) kyiv`);

    const insert = (table, row) => db.query(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, place) => `$${place + 1}`).join(', ')})`, Object.values(row));
    await insert('timeline_resources', { business_context: 'event_genix', resource_id: 'money_room', type: 'cabinet', name: 'Космос' });
    const booking = (id, price, extra = {}) => insert('bookings', { id, price, date: today, time: '00:00', duration: 0, line_id: 'money', status: 'confirmed', created_by: 'synthetic',
        program_name: 'Космічна пригода', room: 'Космос', room_resource_id: 'money_room', business_context: 'event_genix', ...extra });
    await booking('MN-over', SUMS.over);
    await booking('MN-night', SUMS.ahead, { time: '23:00', duration: 120 }); // ends after midnight: it is ahead at any hour
    await booking('MN-copy', 90001, { linked_to: 'MN-over' });
    await booking('MN-draft', 90002, { status: 'preliminary' });
    await booking('MN-off', 90003, { status: 'cancelled' });
    await booking('MN-dar', 90004, { business_context: 'dar' });
    await booking('MN-week', SUMS.week, { date: before });
    await booking('MN-old', 90005, { date: longAgo });
    await booking('MN-next', 90006, { date: tomorrow });
    const paid = (amount, extra = {}) => insert('finance_transactions', { type: 'payment', amount, date: today, payment_method: 'cash', business_context: 'event_genix', ...extra });
    await paid(17000, { booking_id: 'MN-week' });
    await paid(239, { type: 'income', payment_method: 'card' });
    await paid(90007, { date: before });
    await paid(90008, { business_context: 'dar' });

    const widget = async (person, type, context) => (await api(person, 'GET', `/api/dashboard/widgets/${type}`, undefined, context));

    await t.test('held and ahead make the day, received is the number of «Центр»', async () => {
        const director = who('director');
        const { data: { data } } = await widget(director, 'finance_today');
        assert.deepEqual(data.day, {
            held: { total: SUMS.over, count: 1 }, ahead: { total: SUMS.ahead, count: 1 }, received: { total: SUMS.received, count: 2 },
            sourceStates: { held: 'ready', received: 'ready' }
        });
        assert.equal(data.day.held.total + data.day.ahead.total, data.bookingValue, 'the same day total as before');
        const { data: { reconciliation } } = await api(director, 'GET', `/api/center/reconciliation?from=${today}&to=${today}`);
        assert.equal(reconciliation.payments.total_income, data.day.received.total);
    });

    await t.test('seven days end today and equal the days of «Фінанси»', async () => {
        const director = who('director');
        const { data: { data } } = await widget(director, 'director_pnl');
        const { days, sourceStates } = data.daily;
        assert.deepEqual(sourceStates, { days: 'ready' });
        assert.deepEqual([days.length, days[6].date, days[6].total], [7, today, SUMS.over + SUMS.ahead]);
        assert.deepEqual(days.filter(day => day.total).map(day => day.total), [SUMS.week, SUMS.over + SUMS.ahead]);
        const finance = (await api(director, 'GET', `/api/finance/dashboard?from=${days[0].date}&to=${today}`)).data;
        assert.equal(finance.totals.income - finance.totals.otherIncome, days.reduce((sum, day) => sum + day.total, 0));
    });

    await t.test('a role without the right gets a refusal and no sum in any answer of the dashboard', async () => {
        const secret = new RegExp([...Object.values(SUMS), 90001, 90004].join('|'));
        const dayTotal = new RegExp(String(SUMS.over + SUMS.ahead));
        const types = DASHBOARD_WIDGET_REGISTRY.map(entry => entry.type);
        for (const role of SEE_TODAY) assert.equal((await widget(who(role), 'finance_today')).status, 200, role);
        for (const role of [...SEE_TODAY, ...SEE_NOTHING]) assert.equal((await widget(who(role), 'director_pnl')).status, SEE_WEEK.includes(role) ? 200 : 403, role);
        for (const role of SEE_NOTHING) {
            assert.equal((await widget(who(role), 'finance_today')).status, 403, role);
            for (const type of types) {
                const answer = JSON.stringify((await widget(who(role), type)).data);
                assert.doesNotMatch(answer, secret, `${role}: ${type}`);
                // A manager holds view_revenue and has had the total of the day in quick_stats before; it stays as it was.
                if (role !== 'manager' || type !== 'quick_stats') assert.doesNotMatch(answer, dayTotal, `${role}: ${type}`);
            }
        }
        // Another business is another set of sums.
        assert.doesNotMatch(JSON.stringify((await widget(who('director'), 'finance_today')).data), /9000\d/);
    });

    await t.test('a person who sees only a part of the bookings gets «not applicable», not a wrong sum', async () => {
        const animator = who('animator');
        await db.query(`UPDATE business_memberships SET action_allowlist = ARRAY['dashboard.widget.finance_today', 'dashboard.widget.director_pnl', 'view_revenue'] WHERE user_id = $1`, [animator.id]);
        const { status, data: { data } } = await widget(animator, 'finance_today');
        assert.equal(status, 200);
        assert.deepEqual(data.day, { held: null, ahead: null, received: null, sourceStates: { held: 'not_applicable', received: 'not_applicable' } });
        assert.deepEqual((await widget(animator, 'director_pnl')).data.data.daily, { days: null, sourceStates: { days: 'not_applicable' } });
    });
});
