'use strict';

// Birthday call queue over a migrated PostgreSQL database and the real API. Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { kyivDate } = require('../../services/birthdayDates');
const { replaceCustomerChildren } = require('../../services/customerChildren');
const { saveBookingChildren } = require('../../services/bookingChildren');
const calls = require('../../services/birthdayCalls');
const { runBirthdayCallTasks } = require('../../services/birthdayCallTasks');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PARK = 'event_genix';
const { addDays } = calls;

test('birthday call queue', { skip: !enabled, timeout: 240000 }, async t => {
    const { authRequest } = require('../helpers');
    const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    t.after(() => db.end());
    const real = kyivDate();
    const born = (days, today = real) => {
        const next = addDays(today, days);
        return `${Number(next.slice(0, 4)) - 8}${next.slice(4)}`;
    };

    let next = 1;
    const tx = async work => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally { client.release(); }
    };
    const family = async (children = [], { ctx = PARK, phone: samePhone } = {}) => {
        const n = next++;
        const phone = samePhone || `+38000${String(Date.now()).slice(-4)}${String(n).padStart(3, '0')}`;
        const id = (await db.query('INSERT INTO customers (name, phone, business_context) VALUES ($1, $2, $3) RETURNING id', [`QA Family ${n}`, phone, ctx])).rows[0].id;
        const lead = async () => (await db.query("INSERT INTO leads (client_name, phone, business_context) VALUES ('QA Lead', $1, $2) RETURNING id", [phone, ctx])).rows[0].id;
        const card = list => replaceCustomerChildren(id, list, ctx, { sourceKind: 'customer_api', source: 'customers.update', replaceAllForCustomer: true }, { pool: db });
        const sync = (leadId, list) => replaceCustomerChildren(id, list, ctx, { sourceKind: 'lead_celebrant', sourceLeadId: leadId, source: 'leads.celebrants', sortOrderBase: 10 }, { pool: db });
        const rows = async () => (await db.query('SELECT * FROM customer_children WHERE customer_id = $1 ORDER BY id', [id])).rows;
        if (children.length) await card(children);
        const booking = async (date, { status = 'confirmed', createdOn = null, linkedTo = null, program = 'QA Party' } = {}) => {
            const bookingId = `QA-CALL-${process.pid}-${next++}`;
            await db.query(
                `INSERT INTO bookings (id, date, time, line_id, room, room_resource_id, status, business_context, customer_id, linked_to, program_name, created_at)
                 VALUES ($1, $2, '12:00', 'line1', 'QA Room', 'qa-room', $3, $4, $5, $6, $7, COALESCE($8::timestamp, NOW() AT TIME ZONE 'UTC'))`,
                [bookingId, date, status, ctx, id, linkedTo, program, createdOn ? `${createdOn} 10:00:00` : null]
            );
            return bookingId;
        };
        const queue = async (today = real, leadDays = 30) => {
            const all = await calls.getBirthdayCallQueue(db, { businessContext: ctx, today, leadDays });
            return {
                cards: all.calls.filter(item => [item.customerId, ...item.otherCards.map(card => card.customerId)].includes(id)), questions: all.questions.filter(item => item.customerId === id),
                done: all.done.filter(item => [item.customerId, ...item.otherCards.map(card => card.customerId)].includes(id))
            };
        };
        // Names whose turn it is, card by card.
        const due = async today => (await queue(today)).cards.map(item => item.entries.map(entry => entry.names.join(' / ')));
        const answer = (list, { today = real, neverCall = false } = {}) => tx(client => calls.recordBirthdayCall(client, {
            businessContext: ctx, today, leadDays: 30, customerId: id, answers: list, neverCall, actor: { id: null, name: 'QA' }
        }));
        const say = async (result, extra = {}, { today = real, neverCall = false } = {}) => {
            const { cards } = await queue(today);
            return answer(cards[0].entries.filter(entry => entry.open).map(entry => ({ key: entry.key, result, ...extra })), { today, neverCall });
        };
        const saved = async () => (await db.query('SELECT * FROM birthday_calls WHERE customer_id = $1 ORDER BY id', [id])).rows;
        return { id, phone, lead, card, sync, rows, booking, queue, due, answer, say, saved };
    };
    const kid = (name, days, today) => ({ name, birthday: born(days, today) });
    const refuse = { refusalReason: 'at_home' };

    // Use a fixed qualifying booking aggregate so only family policy varies.
    async function repeatNeverCall(customer) {
        const { buildRepeatSalesQueries } = require('../../services/customerRepeatSales');
        const q = buildRepeatSalesQueries({
            businessContext: PARK, segment: 'regular', params: [customer.id, PARK],
            contextSql: 'c.business_context = $2',
            bookingAggSql: 'SELECT $1::int AS customer_id, 2 AS rfm_frequency, CURRENT_DATE AS rfm_last_visit, NULL::date AS next_booking_date, CURRENT_DATE AS metrics_as_of'
        });
        const { rows } = await db.query(q.sql, q.params);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].id, customer.id);
        return rows[0].never_call;
    }

    await t.test('a child enters 30 days before and not later than 7 days before', async () => {
        for (const [days, expected] of [[31, 0], [30, 1], [7, 1], [6, 0]]) {
            const f = await family([kid('Alpha', days)]);
            assert.equal((await f.due()).length, expected, `${days} days`);
        }
    });

    await t.test('reading the queue writes nothing', async () => {
        const f = await family([kid('Alpha', 20)]);
        await f.queue();
        assert.equal((await f.saved()).length, 0);
    });

    await t.test('a child found in time stays in the queue after 7 days are left', async () => {
        const f = await family([kid('Alpha', 8)]);
        await calls.recordQueueEntries(db, { today: real, leadDays: 30 });
        assert.equal((await f.due(addDays(real, 4))).length, 1);
        assert.equal((await f.due(addDays(real, 9))).length, 0, 'the birthday has passed');
    });

    await t.test('a birthday in January is found in December', async () => {
        const f = await family([kid('Alpha', 20, '2026-12-20')]);
        assert.equal((await f.due('2026-12-20')).length, 1);
        await f.say('refused', refuse, { today: '2026-12-20' });
        assert.equal((await f.due('2027-01-02')).length, 0, 'the refusal holds after New Year');
        assert.equal((await f.due('2027-12-20')).length, 1, 'and next year the family is asked again');
    });

    await t.test('a refusal ends the calls, also after a lead sync, a rename and a second lead', async () => {
        const f = await family();
        const [first, second] = [await f.lead(), await f.lead()];
        await f.sync(first, [kid('Dana', 20)]);
        await f.say('refused', refuse);
        assert.deepEqual(await f.due(), []);
        await f.sync(first, [kid('Dana', 20)]);
        assert.deepEqual(await f.due(), [], 'same lead saved again');
        await f.sync(second, [kid('Dana', 20)]);
        assert.deepEqual(await f.due(), [], 'second lead with the same child');
    });

    await t.test('a refusal follows a child whose lead only changed the name', async () => {
        const f = await family();
        const lead = await f.lead();
        await f.sync(lead, [kid('Dana', 20)]);
        await f.say('refused', refuse);
        await f.sync(lead, [kid('Diana', 20)]);
        assert.deepEqual((await f.rows()).map(row => row.name), ['Diana']);
        assert.deepEqual(await f.due(addDays(real, 1)), []);
    });

    await t.test('a refusal survives when the child row itself is replaced', async () => {
        const f = await family();
        const lead = await f.lead();
        await f.sync(lead, [kid('Dana', 20)]);
        await f.say('refused', refuse);
        await db.query('DELETE FROM customer_children WHERE customer_id = $1', [f.id]);
        await f.sync(lead, [kid('Dana', 20)]);
        assert.deepEqual(await f.due(), []);
    });

    await t.test('one child written in two leads is one call', async () => {
        const f = await family();
        await f.sync(await f.lead(), [kid('Dana', 20)]);
        await f.sync(await f.lead(), [kid('dana', 20)]);
        const { cards } = await f.queue();
        assert.equal(cards.length, 1);
        assert.equal(cards[0].entries.length, 1);
    });

    await t.test('a row its lead no longer lists shares one question and one answer with the new name', async () => {
        const f = await family();
        const lead = await f.lead();
        await f.sync(lead, [kid('Dana', 20)]);
        await f.card([{ ...(await f.rows())[0], ...kid('Dana', 20), dietaryTags: ['nuts'] }]);
        await f.sync(lead, [kid('Diana', 20)]);
        const { cards } = await f.queue();
        assert.equal(cards[0].entries.length, 1);
        assert.equal(cards[0].entries[0].sameChild, true);
        await f.say('refused', refuse);
        assert.deepEqual(await f.due(), []);
        assert.equal((await f.saved()).length, 2, 'both rows carry the answer');
    });

    await t.test('twins are two answers in one call', async () => {
        const f = await family([kid('Alpha', 20), kid('Beta', 20)]);
        const { cards } = await f.queue();
        assert.equal(cards.length, 1);
        assert.deepEqual(cards[0].entries.map(entry => entry.names), [['Alpha'], ['Beta']]);
        await f.answer([{ key: cards[0].entries[0].key, result: 'refused', ...refuse }]);
        const after = (await f.queue(addDays(real, 1))).cards[0];
        assert.deepEqual(after.entries.map(entry => entry.names), [['Beta']], 'only the other twin is still asked about');
    });

    await t.test('siblings less than 14 days apart share a call, others do not', async () => {
        const near = await family([kid('Alpha', 20), kid('Beta', 33)]);
        assert.deepEqual(await near.due(), [['Alpha', 'Beta']]);
        await near.say('refused', refuse);
        assert.deepEqual(await near.due(addDays(real, 5)), [], 'the second child is not called about separately');
        const far = await family([kid('Alpha', 10), kid('Beta', 24)]);
        assert.deepEqual(await far.due(), [['Alpha'], ['Beta']]);
    });

    await t.test('"never call" covers every child and can be undone', async () => {
        const f = await family([kid('Alpha', 10), kid('Beta', 29)]);
        await f.say('refused', refuse, { neverCall: true });
        assert.deepEqual(await f.due(addDays(real, 1)), []);
        await calls.allowBirthdayCalls(db, { customerId: f.id });
        assert.deepEqual(await f.due(addDays(real, 1)), [['Beta']]);
    });

    await t.test('only "allow calls" lifts "never call"; no other answer does', async () => {
        const f = await family([kid('Alpha', 9), kid('Beta', 28)]);
        const [alpha, beta] = (await f.queue()).cards.map(card => card.entries[0].key);
        await f.answer([{ key: alpha, result: 'no_answer' }]);
        await f.answer([{ key: beta, result: 'refused', ...refuse }], { neverCall: true });
        for (const answer of [{ result: 'no_answer' }, { result: 'wrong_number' }, { result: 'thinking', callbackOn: addDays(real, 1) }]) {
            for (const key of [alpha, beta]) await f.answer([{ key, ...answer }]);
            assert.deepEqual(await f.due(addDays(real, 1)), [], `${answer.result} keeps the family out`);
        }
        await calls.allowBirthdayCalls(db, { customerId: f.id });
        assert.equal((await f.due(addDays(real, 1))).length, 2);
    });

    // Two cards of one family, written with the same number in different ways.
    const twoCards = async (first, second, options = {}) => {
        const one = await family(first);
        return [one, await family(second, { phone: `0${one.phone.slice(4, 6)} ${one.phone.slice(6)}`, ...options })];
    };

    await t.test('two cards with one phone are one call and one answer for the same child', async () => {
        const [one, two] = await twoCards([kid('Alpha', 20)], [kid('alpha', 20), kid('Beta', 25)]);
        const { cards } = await one.queue();
        assert.equal(cards.length, 1);
        assert.deepEqual(cards[0].entries.map(entry => entry.names.length), [1, 1]);
        assert.deepEqual([cards[0].customerId, ...cards[0].otherCards.map(card => card.customerId)].sort((a, b) => a - b), [one.id, two.id]);
        await one.say('refused', refuse);
        assert.deepEqual([await one.due(addDays(real, 1)), await two.due(addDays(real, 1))], [[], []]);
        const owners = [...await one.saved(), ...await two.saved()];
        assert.equal(owners.length, 3, 'a record for every child row');
        const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM birthday_calls k JOIN customer_children c ON c.id = k.child_id WHERE c.customer_id <> k.customer_id');
        assert.equal(count, 0, 'each record stays with its own card');
        const results = await calls.getBirthdayCallResults(db, { from: real, to: real });
        await two.booking(addDays(real, 19));
        const after = await calls.getBirthdayCallResults(db, { from: real, to: real });
        assert.equal(after.conversations, results.conversations);
        assert.equal(after.parties, results.parties + 1, 'a party on the other card counts, once');
    });

    await t.test('one answer from two cards is one conversation', async () => {
        const count = async () => (await calls.getBirthdayCallResults(db, { from: real, to: real })).conversations;
        const before = await count();
        const [one] = await twoCards([kid('Alpha', 20)], [kid('Alpha', 20)]);
        await one.say('refused', refuse);
        assert.equal(await count(), before + 1);
    });

    await t.test('"never call" on one card stops every card with that phone, in this business only', async () => {
        const [one, two] = await twoCards([kid('Alpha', 20)], [kid('Beta', 20)]);
        await one.say('refused', refuse, { neverCall: true });
        const third = await family([kid('Gamma', 20)], { phone: one.phone });
        assert.deepEqual([await one.due(), await two.due(), await third.due(addDays(real, 1))], [[], [], []]);
        await calls.recordQueueEntries(db, { today: real, leadDays: 30 });
        assert.equal((await third.saved()).length, 0);
        const rows = [{ id: third.id, child_name: 'Gamma', child_birthday: born(20) }];
        assert.deepEqual(await calls.filterBirthdayReminder(db, rows, { today: real, leadDays: 30 }), []);
        await db.query("UPDATE customers SET phone = '+380000000999' WHERE id = $1", [one.id]);
        assert.deepEqual(await two.due(addDays(real, 1)), [], 'a corrected phone does not lose the refusal');
        const { rows: names } = await db.query('SELECT DISTINCT customer_id FROM customer_call_optouts WHERE customer_id = ANY($1::int[])', [[one.id, two.id, third.id]]);
        assert.deepEqual(names.map(row => row.customer_id).sort((a, b) => a - b), [one.id, two.id]);
        assert.equal(await repeatNeverCall(third), true);
        await calls.allowBirthdayCalls(db, { customerId: third.id });
        assert.equal(await repeatNeverCall(third), false);
        assert.equal((await third.due(addDays(real, 1))).length, 1);
        const [park, foreign] = await twoCards([kid('Alpha', 20)], [kid('Alpha', 20)], { ctx: 'maysternya_doli' });
        await db.query("INSERT INTO customer_call_optouts (business_context, customer_id) VALUES ('maysternya_doli', $1)", [foreign.id]);
        assert.equal(await repeatNeverCall(park), false, 'other business');
        const { cards } = await park.queue();
        assert.equal(cards.length, 1);
        assert.deepEqual(cards[0].otherCards, []);
    });

    await t.test('an archived card still says "never call"; cards without a real phone stay apart', async () => {
        const [one, two] = await twoCards([kid('Alpha', 20)], [kid('Alpha', 20)]);
        await db.query("INSERT INTO customer_call_optouts (business_context, customer_id) VALUES ('event_genix', $1)", [one.id]);
        await db.query('UPDATE customers SET archived_at = NOW() WHERE id = $1', [one.id]);
        assert.deepEqual(await two.due(), []);
        assert.equal(await repeatNeverCall(two), true, 'refusal on archived sibling card');
        const blank = [await family([kid('Alpha', 20)], { phone: 'немає' }), await family([kid('Alpha', 20)], { phone: 'немає' })];
        await blank[0].say('refused', refuse, { neverCall: true });
        assert.equal((await blank[1].due()).length, 1);
        assert.equal(await repeatNeverCall(blank[1]), false, 'invalid numbers are separate');
    });

    await t.test('a number on more than three cards belongs to nobody: every card is a family of its own', async () => {
        const first = await family([kid('Alpha', 20)]);
        const others = [];
        for (const name of ['Beta', 'Gamma']) others.push(await family([kid(name, 20)], { phone: first.phone }));
        assert.equal((await first.queue()).cards[0].otherCards.length, 2, 'three cards are still one family');
        others.push(await family([kid('Delta', 20)], { phone: first.phone }));
        assert.deepEqual([(await first.queue()).cards[0].otherCards, await first.due()], [[], [['Alpha']]]);
        await first.say('refused', refuse, { neverCall: true });
        const { rows: [{ count }] } = await db.query('SELECT COUNT(*)::int AS count FROM customer_call_optouts WHERE customer_id = ANY($1::int[])', [[first, ...others].map(f => f.id)]);
        assert.equal(count, 1);
        assert.deepEqual(await first.due(), []);
        assert.equal(await repeatNeverCall(first), true);
        assert.equal(await repeatNeverCall(others[0]), false, 'four cards sharing a phone are independent');
        for (const f of others) assert.equal((await f.due()).length, 1);
        await calls.recordQueueEntries(db, { today: real, leadDays: 30 });
        assert.deepEqual([(await first.saved()).length, (await others[2].saved()).length], [1, 1]);
        await others[0].say('no_answer');
        const party = await first.booking(addDays(real, 100));
        await assert.rejects(tx(client => saveBookingChildren(client, {
            bookingId: party, businessContext: PARK, customerId: first.id, choice: { childIds: [1, 2], notBirthday: false }
        })), { status: 409 });
        const stranger = Number((await others[0].rows())[0].id);
        await assert.rejects(tx(client => saveBookingChildren(client, {
            bookingId: party, businessContext: PARK, customerId: first.id, choice: { childIds: [stranger], notBirthday: false }
        })), { status: 409 });
        await calls.allowBirthdayCalls(db, { customerId: others[0].id });
        assert.deepEqual(await first.due(addDays(real, 1)), [], 'a stranger with the same number lifts nothing');
        const stub = [await family([kid('Alpha', 20)], { phone: '+380000000000' }), await family([kid('Beta', 20)], { phone: '0000000000' })];
        assert.deepEqual((await stub[0].queue()).cards[0].otherCards, [], 'a stub of equal digits');
    });

    await t.test('a party on one card answers for the child on the other', async () => {
        const [one, two] = await twoCards([kid('Alpha', 20)], [kid('Alpha', 20), kid('Beta', 22)]);
        const party = await one.booking(addDays(real, 21));
        const { cards, questions } = await two.queue();
        assert.deepEqual(cards, []);
        const all = (await calls.getBirthdayCallQueue(db, { today: real, leadDays: 30 })).questions.filter(item => item.bookingId === party);
        assert.equal(all.length, 1);
        const beta = all[0].children.find(child => child.names[0] === 'Beta');
        await tx(client => saveBookingChildren(client, { bookingId: party, businessContext: PARK, customerId: one.id, choice: { childIds: beta.childIds, notBirthday: false } }));
        assert.deepEqual(await two.due(), [['Alpha']]);
        assert.ok(questions.length <= 1);
    });

    await t.test('two people answering from two cards at once write one answer', async () => {
        const [one, two] = await twoCards([kid('Alpha', 20)], [kid('Alpha', 20)]);
        const key = (await one.queue()).cards[0].entries[0].key;
        const saved = await Promise.allSettled([one, two].map(card => card.answer([{ key, result: 'no_answer' }])));
        assert.ok(saved.some(item => item.status === 'fulfilled'), JSON.stringify(saved.map(item => String(item.reason))));
        assert.deepEqual([...await one.saved(), ...await two.saved()].map(row => row.attempts), [1, 1]);
    });

    await t.test('a lesson is not a party, by the kind of the record; a family with both keeps its party', async () => {
        const lesson = { mode: 'education_lesson', title: 'QA', groupId: 1, teacherId: '1', seriesId: 'QA-SERIES', seriesSize: 2, seriesIndex: 1 };
        const kinds = [
            { extra: { educationLesson: lesson } }, { extra: { education_lesson: { title: 'QA' } } }, { extra: { bookingWorkspace: { lesson } } },
            { code: 'LESSON' }, { category: 'education' }
        ];
        const make = async (f, date, { extra = null, code = null, category = null }, program = 'День народження') => {
            const id = await f.booking(date, { program });
            await db.query('UPDATE bookings SET extra_data = $2::jsonb, program_code = $3, category = $4 WHERE id = $1', [id, extra && JSON.stringify(extra), code, category]);
        };
        const items = async f => (await calls.getBirthdayCallResults(db, { from: real, to: real })).items.filter(item => item.customerId === f.id).length;
        for (const kind of kinds) {
            const label = JSON.stringify(kind);
            const pupil = await family([kid('Alpha', 20)]);
            for (const days of [-60, -53, 19, 26]) await make(pupil, addDays(real, days), kind);
            const { cards, questions } = await pupil.queue();
            assert.deepEqual([cards.length, cards[0]?.temperature, cards[0]?.lastParty, cards[0]?.pastParties, questions.length], [1, 'cold', null, 0, 0], label);
            await pupil.say('thinking', { callbackOn: addDays(real, 5) });
            await make(pupil, addDays(real, 33), kind);
            assert.equal(await items(pupil), 0, label);
            const guest = await family([kid('Alpha', 20)]);
            for (const days of [-200, -60, 19]) await make(guest, addDays(real, days), kind);
            await guest.booking(addDays(real, -200), { program: 'QA Party' });
            const [card] = (await guest.queue()).cards;
            assert.deepEqual([card.temperature, card.lastParty, card.pastParties], ['warm', { date: addDays(real, -200), program: 'QA Party' }, 1], label);
            await guest.booking(addDays(real, 19), { program: 'Урок магії' });
            assert.deepEqual(await guest.due(), [], `${label}: a party on the day of a lesson still answers for the child`);
        }
        // The name alone, and an empty lesson block that the booking form leaves, mean nothing.
        for (const extra of [null, { educationLesson: null, bookingWorkspace: { lesson: {} } }]) {
            const f = await family([kid('Alpha', 20)]);
            await make(f, addDays(real, 19), { extra, code: 'КВ1', category: 'quest' }, 'Заняття в школі магії');
            assert.deepEqual(await f.due(), [], JSON.stringify(extra));
        }
    });

    await t.test('a lesson becomes a party when a person marks the child, joins a program or turns it into a quest', async () => {
        const lesson = { mode: 'education_lesson', title: 'QA', teacherId: '1', teacherName: 'QA Teacher' };
        const asLesson = { educationLesson: lesson, bookingWorkspace: { lesson } };
        const set = (id, { extra = asLesson, code = 'LESSON', category = 'education', programId = null, label = 'Заняття' } = {}) => db.query(
            'UPDATE bookings SET extra_data = $2::jsonb, program_code = $3, category = $4, program_id = $5, label = $6 WHERE id = $1', [id, extra && JSON.stringify(extra), code, category, programId, label]);
        const day = addDays(real, 19);
        const pupil = async (fields, date = day) => {
            const f = await family([kid('Alpha', 20)]);
            const id = await f.booking(date, { program: 'QA' });
            await set(id, fields);
            return { f, id };
        };
        const party = async (f, expected, label) => assert.deepEqual(await f.due(), expected ? [] : [['Alpha']], label);

        // 1. "Whose party is it?" was answered with a child; "nobody's" leaves the lesson a lesson.
        const marked = await pupil();
        const mark = choice => tx(client => saveBookingChildren(client, { bookingId: marked.id, businessContext: PARK, customerId: marked.f.id, choice }));
        await party(marked.f, false, 'not marked yet');
        await mark({ childIds: [], notBirthday: true });
        await party(marked.f, false, 'marked as nobody\'s birthday');
        await mark({ childIds: [Number((await marked.f.rows())[0].id)], notBirthday: false });
        await party(marked.f, true, 'marked with the child');

        const visit = await family([kid('Alpha', 20)]);
        const visitId = await visit.booking(day, { program: 'Ігрова зона 2 год' });
        const markVisit = choice => tx(client => saveBookingChildren(client, { bookingId: visitId, businessContext: PARK, customerId: visit.id, choice }));
        await markVisit({ childIds: [], notBirthday: true });
        await party(visit, false, 'a visit that is nobody\'s birthday');
        await markVisit({ childIds: [Number((await visit.rows())[0].id)], notBirthday: false });
        await party(visit, true, 'a visit marked with the child');

        // 2. A joined program. A second teacher, an extra host, a menu, a visit, a lesson or a cancelled quest is not one.
        const quest = { extra: {}, code: 'КВ1', category: 'quest', programId: 'kv1' };
        const joined = await pupil({ code: 'МК1', category: 'masterclass', programId: 'mk1' });
        for (const [label, part, options] of [
            ['second teacher', { ...quest, code: 'МК1', category: 'masterclass', programId: 'mk1' }],
            ['extra host', { ...quest, code: '+Вед', category: 'animation', programId: 'anim_extra' }],
            ['menu', { ...quest, code: 'KITCHEN', category: 'kitchen', programId: null }],
            ['visit', { ...quest, code: 'ІЗ', category: 'custom', programId: 'zone' }, { program: 'Ігрова зона 2 год' }],
            ['another lesson', { programId: 'lesson2' }],
            ['cancelled quest', quest, { status: 'cancelled' }]
        ]) {
            await set(await joined.f.booking(day, { linkedTo: joined.id, ...options }), part);
            await party(joined.f, false, label);
        }
        await set(await joined.f.booking(day, { linkedTo: joined.id, program: 'QA Quest' }), quest);
        await party(joined.f, true, 'quest');

        // 3. Turned into a quest: the old lesson block stays in the record.
        const turned = { ...quest, extra: asLesson, label: 'КВ1(60)' };
        for (const category of ['quest', 'animation', 'show', 'pinata']) await party((await pupil({ ...turned, category })).f, true, category);
        for (const category of ['masterclass', 'custom', 'education', null]) await party((await pupil({ ...turned, category })).f, false, `still a lesson: ${category}`);
        for (const label of ['Заняття', 'Контроль', null]) await party((await pupil({ ...turned, label })).f, false, `a lesson made from a quest program: ${label}`);
        // The same through the real booking API, with what the form sends.
        const saved = await pupil();
        const { rows: [before] } = await db.query("UPDATE bookings SET room = 'Марвел', room_resource_id = 'room-marvel' WHERE id = $1 RETURNING *", [saved.id]);
        const response = await authRequest('PUT', `/api/bookings/${saved.id}`, {
            date: before.date, time: before.time, lineId: before.line_id, room: before.room, status: 'confirmed',
            programId: 'kv1', programCode: 'КВ1', programName: 'QA Quest', label: 'КВ1(60)', category: 'quest', duration: 60, price: 0, hosts: 1,
            customerId: saved.f.id, extraData: { bookingWorkspace: { lesson: null } }
        });
        assert.equal(response.status, 200, JSON.stringify(response.data));
        const { rows: [after] } = await db.query('SELECT category, customer_id, extra_data FROM bookings WHERE id = $1', [saved.id]);
        assert.deepEqual([after.category, after.customer_id, after.extra_data.educationLesson.mode], ['quest', saved.f.id, 'education_lesson']);
        await party(saved.f, true, 'turned into a quest through the API');

        const past = await pupil(turned, addDays(real, -200));
        assert.equal((await past.f.queue()).cards[0].temperature, 'warm');
    });

    await t.test('a visit is only the game zone and its duration, in any database locale', async () => {
        const visit = ['Ігрова зона', 'ІГРОВА ЗОНА', ' ігрова кімната ', 'Iгрова зона', 'Ігрова зона 2 год', 'Ігрова зона (1,5 години)', 'Ігрова зона — 120 хв.', '2 години ігрової зони'];
        const party = ['День народження в ігровій зоні', 'Квест + ігрова зона', 'Ігрова зона + квест', 'Ігрова програма', 'Ігрова зона, день народження', 'Ігрова зона Марко', ''];
        for (const collation of ['C', 'default']) {
            const { rows } = await db.query(`SELECT name FROM UNNEST($1::text[]) AS name WHERE name COLLATE "${collation}" ~ $2`, [[...visit, ...party], calls.GAME_ZONE_NAME]);
            assert.deepEqual(rows.map(row => row.name), visit, collation);
        }
    });

    await t.test('a game zone visit is not a party: not for the queue, not for the results, not for "warm"', async () => {
        for (const program of ['Ігрова зона', 'ІГРОВА ЗОНА, 2 години']) {
            const f = await family([kid('Alpha', 20)]);
            await f.booking(addDays(real, -50), { program });
            await f.booking(addDays(real, 21), { program });
            const { cards, questions } = await f.queue();
            assert.deepEqual([cards.length, cards[0]?.temperature, cards[0]?.lastParty, questions.length], [1, 'cold', null, 0], program);
            await f.say('refused', refuse);
            const items = async () => (await calls.getBirthdayCallResults(db, { from: real, to: real })).items.filter(item => item.customerId === f.id).length;
            assert.equal(await items(), 0, program);
            const root = await f.booking(addDays(real, 22), { program });
            await f.booking(addDays(real, 22), { linkedTo: root, program: 'QA Quest' });
            assert.equal(await items(), 1, 'a visit with a quest attached is a party');
        }
        for (const program of ['День народження в ігровій зоні', 'Квест + ігрова зона', 'Ігрова зона + квест', 'Ігрова програма']) {
            const f = await family([kid('Alpha', 20)]);
            await f.booking(addDays(real, 21), { program });
            assert.deepEqual(await f.due(), [], program);
        }
        const kitchen = await family([kid('Alpha', 20)]);
        const id = await kitchen.booking(addDays(real, 21), { program: 'Ігрова зона' });
        await db.query("UPDATE bookings SET program_code = 'KITCHEN' WHERE id = $1", [id]);
        assert.deepEqual(await kitchen.due(), [], 'a banquet in the game zone is a party');
    });

    await t.test('"never call" and refusals move with merged cards', async () => {
        const { CUSTOMER_MERGE_RELATIONS } = require('../../services/customerMerge');
        const source = CUSTOMER_MERGE_RELATIONS || require('node:fs').readFileSync(require.resolve('../../services/customerMerge'), 'utf8');
        for (const table of ['birthday_calls', 'customer_call_optouts']) {
            assert.match(JSON.stringify(source), new RegExp(`${table}[^}]*transfer`));
        }
        const [from, to] = [await family([kid('Alpha', 20)]), await family()];
        await from.say('refused', refuse, { neverCall: true });
        for (const table of ['customer_children', 'birthday_calls', 'customer_call_optouts']) {
            await db.query(`UPDATE ${table} SET customer_id = $2 WHERE customer_id = $1`, [from.id, to.id]);
        }
        assert.deepEqual(await to.due(), []);
        await calls.allowBirthdayCalls(db, { customerId: to.id });
        assert.deepEqual(await to.due(), [], 'the refusal itself is there too');
    });

    await t.test('three days without an answer close the child, a corrected day does not count', async () => {
        const f = await family([kid('Alpha', 25)]);
        await f.say('no_answer');
        assert.deepEqual(await f.due(), [], 'one try a day');
        const done = (await f.queue()).done[0].entries[0];
        assert.equal(done.answeredToday.result, 'no_answer');
        await f.answer([{ key: done.key, result: 'thinking', callbackOn: addDays(real, 1) }]);
        assert.equal((await f.saved())[0].attempts, 0, 'corrected the same day');
        for (const day of [1, 2, 3]) await f.say('no_answer', {}, { today: addDays(real, day) });
        assert.equal((await f.saved())[0].status, 'closed');
        assert.deepEqual(await f.due(addDays(real, 4)), []);
    });

    await t.test('"thinking" comes back on its day and needs a sensible one', async () => {
        const f = await family([kid('Alpha', 20)]);
        for (const callbackOn of [undefined, real, addDays(real, 21), '2026-02-31']) {
            await assert.rejects(f.say('thinking', { callbackOn }), /Оберіть день/);
        }
        await f.say('thinking', { callbackOn: addDays(real, 5) });
        assert.deepEqual(await f.due(addDays(real, 4)), []);
        assert.deepEqual(await f.due(addDays(real, 5)), [['Alpha']]);
    });

    await t.test('a wrong number is written down and the child stays', async () => {
        const f = await family([kid('Alpha', 20)]);
        await f.say('wrong_number');
        assert.deepEqual(await f.due(), [['Alpha']]);
        assert.equal((await f.queue()).cards[0].history[0].result, 'wrong_number');
    });

    await t.test('"booked" without a party comes back tomorrow, with a party it does not', async () => {
        const f = await family([kid('Alpha', 20)]);
        await f.say('booked');
        assert.deepEqual(await f.due(), []);
        assert.deepEqual(await f.due(addDays(real, 1)), [['Alpha']]);
        await f.booking(addDays(real, 18));
        assert.deepEqual(await f.due(addDays(real, 1)), []);
    });

    await t.test('an old answer cannot be saved twice', async () => {
        const f = await family([kid('Alpha', 20)]);
        const key = (await f.queue()).cards[0].entries[0].key;
        await f.answer([{ key, result: 'refused', ...refuse }], { today: addDays(real, -1) });
        await assert.rejects(f.answer([{ key, result: 'no_answer' }]), { status: 409 });
    });

    await t.test('a party near the birthday takes the only child out, a cancelled one does not', async () => {
        const f = await family([kid('Alpha', 20)]);
        await f.booking(addDays(real, 22), { status: 'cancelled' });
        await f.booking(addDays(real, 51));
        assert.equal((await f.due()).length, 1, 'cancelled, and one 31 days later');
        await f.booking(addDays(real, 22), { status: 'preliminary' });
        assert.equal((await f.due()).length, 0);
    });

    await t.test('with two children the queue asks whose party it is', async () => {
        const f = await family([kid('Alpha', 10), kid('Beta', 28)]);
        const party = await f.booking(addDays(real, 15));
        await f.booking(addDays(real, 15), { linkedTo: party });
        const { cards, questions } = await f.queue();
        assert.deepEqual(cards, []);
        assert.equal(questions.length, 1, 'one party is one question');
        const [alpha, beta] = questions[0].children.map(child => child.childIds);
        const say = choice => tx(client => saveBookingChildren(client, { bookingId: party, businessContext: PARK, customerId: f.id, choice }));
        await say({ childIds: alpha, notBirthday: false });
        assert.deepEqual(await f.due(), [['Beta']]);
        await say({ childIds: [...alpha, ...beta], notBirthday: false });
        assert.deepEqual(await f.due(), []);
        await say({ childIds: [], notBirthday: true });
        assert.deepEqual(await f.due(), [['Alpha'], ['Beta']]);
        assert.deepEqual((await f.queue()).questions, []);
        const other = await family([kid('Gamma', 20)]);
        await assert.rejects(say({ childIds: [Number((await other.rows())[0].id)], notBirthday: false }), { status: 409 });
    });

    await t.test('warm families go first and a family keeps its group', async () => {
        const cold = await family([kid('Alpha', 9)]);
        const warm = await family([kid('Beta', 29)]);
        await warm.booking(addDays(real, -200));
        const all = (await calls.getBirthdayCallQueue(db, { today: real, leadDays: 30 })).calls;
        const place = id => all.findIndex(item => item.customerId === id);
        assert.ok(place(warm.id) < place(cold.id));
        assert.deepEqual(all[place(warm.id)].lastParty, { date: addDays(real, -200), program: 'QA Party' });
        await cold.say('thinking', { callbackOn: addDays(real, 3) });
        await cold.booking(addDays(real, 1), { program: 'Game zone' });
        assert.equal((await cold.saved())[0].temperature, 'cold');
    });

    await t.test('another business never appears', async () => {
        const f = await family([kid('Alpha', 20)], { ctx: 'maysternya_doli' });
        const park = await calls.getBirthdayCallQueue(db, { today: real, leadDays: 30 });
        assert.ok(!park.calls.some(item => item.customerId === f.id));
        await assert.rejects(tx(client => calls.recordBirthdayCall(client, {
            today: real, leadDays: 30, customerId: f.id, answers: [{ key: '1', result: 'no_answer' }]
        })), { status: 404 });
    });

    await t.test('a party counts for the last conversation within 60 days, once', async () => {
        const talkDay = addDays(real, -100);
        const results = async f => (await calls.getBirthdayCallResults(db, { from: talkDay, to: real })).items.filter(item => item.customerId === f.id);
        const talked = async (days, result = 'thinking') => {
            const f = await family([kid('Alpha', 25, talkDay)]);
            await f.say(result, result === 'thinking' ? { callbackOn: addDays(talkDay, 5) } : {}, { today: talkDay });
            const party = await f.booking(addDays(talkDay, 90), { createdOn: addDays(talkDay, days) });
            return { ...f, party };
        };
        const inTime = await talked(60);
        assert.equal((await results(inTime)).length, 1, 'day 60');
        await inTime.booking(addDays(talkDay, 90), { createdOn: addDays(talkDay, 60) });
        assert.equal((await results(inTime)).length, 1, 'kitchen and animation of one party');
        await inTime.booking(addDays(talkDay, -3), { createdOn: addDays(talkDay, 1) });
        assert.equal((await results(inTime)).length, 1, 'an older party written down later');
        assert.equal((await results(await talked(61))).length, 0, 'day 61');
        assert.equal((await results(await talked(-1))).length, 0, 'booked before the call');
        assert.equal((await results(await talked(10, 'no_answer'))).length, 0, 'nobody talked');
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE customer_id = $1", [inTime.id]);
        assert.equal((await results(inTime)).length, 0, 'cancelled');
    });

    await t.test('the weekly reminder skips refused, booked and "never call" families', async () => {
        const make = async change => { const f = await family([kid('Alpha', 7)]); await change?.(f); return f; };
        const list = [
            await make(), await make(f => f.say('refused', refuse)), await make(f => f.booking(addDays(real, 7))),
            await make(f => f.say('no_answer', {}, { neverCall: true }))
        ];
        const elsewhere = await family([kid('Alpha', 7)], { ctx: 'maysternya_doli' });
        const rows = list.map(f => ({ id: f.id, child_name: 'Alpha', child_birthday: born(7) }));
        assert.deepEqual((await calls.filterBirthdayReminder(db, rows, { today: real, leadDays: 30 })).map(row => row.id), [list[0].id]);
        assert.deepEqual((await calls.dropNeverCall(db, rows)).map(row => row.id), list.slice(0, 3).map(f => f.id), 'also while the calls are off');
        const foreign = [{ id: elsewhere.id, child_name: 'Alpha', child_birthday: born(7) }];
        assert.equal((await calls.filterBirthdayReminder(db, foreign, { today: real, leadDays: 30 })).length, 1, 'other businesses keep their reminder');
    });

    await t.test('the day has one task; closing it does not bring another', async () => {
        const at = (day, hour) => new Date(`${addDays(real, day)}T${hour}:00:00Z`);
        const tasks = async () => (await db.query("SELECT * FROM tasks WHERE source_type = 'birthday_calls' ORDER BY id")).rows;
        await calls.saveBirthdayCallSettings(db, { enabled: false, leadDays: 30 });
        assert.equal((await runBirthdayCallTasks({ db, now: at(0, '10') })).created, 0, 'off by default');
        await calls.saveBirthdayCallSettings(db, { enabled: true, leadDays: 30 });
        await family([kid('Alpha', 25)]);
        assert.equal((await runBirthdayCallTasks({ db, now: at(0, '04') })).created, 0, 'too early');
        await Promise.all([runBirthdayCallTasks({ db, now: at(0, '10') }), runBirthdayCallTasks({ db, now: at(0, '10') })]);
        assert.equal((await tasks()).length, 1);
        await db.query("UPDATE tasks SET status = 'done' WHERE source_type = 'birthday_calls'");
        await runBirthdayCallTasks({ db, now: at(0, '12') });
        assert.equal((await tasks()).length, 1, 'closed today');
        for (const day of [1, 2]) assert.equal((await runBirthdayCallTasks({ db, now: at(day, '10') })).reason, undefined, `day ${day}`);
        assert.deepEqual((await tasks()).map(task => task.status), ['done', 'archived', 'todo']);
        await calls.saveBirthdayCallSettings(db, { enabled: false, leadDays: 30 });
        await runBirthdayCallTasks({ db, now: at(2, '12') });
        assert.equal((await tasks()).at(-1).status, 'archived', 'switched off');
    });

    await t.test('API: off by default, the switch, an answer, a birthday, another business', async () => {
        const api = (method, path = '', body, ctx = PARK) => authRequest(method, `/api/customers/birthday-calls${path}${path.includes('?') ? '&' : '?'}businessContext=${ctx}`, body);
        const off = await api('GET');
        assert.equal(off.status, 200, JSON.stringify(off.data));
        assert.equal(off.data.enabled, false);
        assert.equal(off.data.calls, undefined);
        assert.equal(typeof off.data.preview.cold, 'number');
        const f = await family([kid('Alpha', 20), { name: 'Beta', birthday: null }]);
        const body = key => ({ customerId: f.id, answers: [{ key, result: 'no_answer' }] });
        assert.equal((await api('POST', '/answers', body('1'))).status, 409, 'off');
        assert.equal((await api('PUT', '/settings', { enabled: true, leadDays: 5 })).status, 400);
        const on = await api('PUT', '/settings', { enabled: true, leadDays: 30 });
        assert.equal(on.status, 200, JSON.stringify(on.data));
        const card = on.data.calls.find(item => item.customerId === f.id);
        const answered = await api('POST', '/answers', body(card.entries[0].key));
        assert.equal(answered.status, 200, JSON.stringify(answered.data));
        assert.ok(answered.data.done.some(item => item.customerId === f.id));
        const beta = (await f.rows()).find(row => row.name === 'Beta');
        const dated = await api('POST', '/birthday', { customerId: f.id, childId: Number(beta.id), birthday: born(15) });
        assert.equal(dated.status, 200, JSON.stringify(dated.data));
        assert.deepEqual((await f.rows()).map(row => [Number(row.id) === Number(beta.id), row.name]), [[false, 'Alpha'], [true, 'Beta']], 'ids stay');
        assert.ok(dated.data.calls.some(item => item.customerId === f.id && item.entries.some(entry => entry.names[0] === 'Beta')));
        const party = await f.booking(addDays(real, 15));
        const question = await api('GET', `/party?customerId=${f.id}&bookingId=${party}`);
        assert.deepEqual([question.data.children.map(child => child.name), question.data.choice], [['Alpha', 'Beta'], null]);
        const partyFor = { childIds: question.data.children[1].childIds, notBirthday: false };
        assert.equal((await api('PUT', '/party', { bookingId: party, partyFor })).status, 200);
        assert.deepEqual((await api('GET', `/party?customerId=${f.id}&bookingId=${party}`)).data.choice, partyFor);
        const other = await family([kid('Gamma', 20)]);
        assert.equal((await api('GET', `/party?customerId=${other.id}&bookingId=${party}`)).data.choice, null, 'another family in the form');
        await db.query('UPDATE bookings SET customer_id = $2 WHERE id = $1', [party, other.id]);
        assert.deepEqual((await other.queue()).cards, [], 'the answer about the previous family does not count');
        assert.equal((await api('PUT', '/party', { bookingId: party, partyFor })).status, 409);
        const report = await api('GET', `/results?from=${addDays(real, -30)}&to=${real}`);
        assert.equal(report.status, 200, JSON.stringify(report.data));
        assert.equal((await api('GET', '', undefined, 'maysternya_doli')).status, 404);
        await api('PUT', '/settings', { enabled: false, leadDays: 30 });
    });
});
