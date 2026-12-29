'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { CONFIRM } = require('../../scripts/customer-child-duplicates');
const { listCustomerChildren, replaceCustomerChildren } = require('../../services/customerChildren');
const { cleanChildDuplicates, reportChildDuplicates, restoreChildDuplicates } = require('../../services/customerChildDuplicates');

const PARK = 'event_genix';
const DANA = { name: 'Fixture Dana', birthday: '2018-01-02' };
const APPROVED = { businessContext: PARK, maxRows: 100, maxFamilies: 100, actor: 'fixture operator' };

async function createDatabase(t) {
    const target = assertSafeTestDatabaseUrl(process.env.CHILD_DUPLICATES_TEST_DATABASE_URL, process.env);
    assert.equal(target.isLocal, true, 'This fixture only runs on loopback PostgreSQL');
    const database = 'child_duplicates_test_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ connectionString: target.url.href });
    let pool;
    t.after(async () => {
        await pool?.end();
        await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
        await admin.end();
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    const url = new URL(target.url.href);
    url.pathname = '/' + database;
    pool = new Pool({ connectionString: url.href });
    // Real child and education tables around minimal parents.
    await pool.query(`
        CREATE TABLE staff (id INT PRIMARY KEY, name TEXT);
        CREATE TABLE leads (id INT PRIMARY KEY, business_context TEXT, celebrants JSONB);
        CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, phone TEXT, child_name TEXT, child_birthday DATE,
            business_context TEXT, lead_id INT, total_bookings INT DEFAULT 0, total_spent INT DEFAULT 0, archived_at TIMESTAMPTZ);
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE bookings (id VARCHAR(50) PRIMARY KEY, customer_id INT REFERENCES customers(id), business_context TEXT);
        CREATE TABLE lead_customer_links (id INT PRIMARY KEY, customer_id INT, lead_id INT, business_context TEXT, link_type TEXT);
        INSERT INTO customers (id, name, business_context) SELECT n, 'Fixture family ' || n, CASE WHEN n = 20 THEN 'dar' ELSE 'event_genix' END FROM generate_series(1, 20) n;
        INSERT INTO leads SELECT n, CASE WHEN n >= 200 THEN 'dar' ELSE 'event_genix' END, '[]' FROM generate_series(10, 210) n;
        INSERT INTO bookings VALUES ('party', 5, 'event_genix'), ('lesson', 6, 'event_genix');`);
    const directory = path.join(__dirname, '../../db/migrations');
    for (const prefix of ['270_', '282_', '372_', '373_', '519_']) {
        await pool.query(fs.readFileSync(path.join(directory, fs.readdirSync(directory).find(name => name.startsWith(prefix))), 'utf8'));
    }
    await pool.query("INSERT INTO education_groups (id, business_context, name, capacity) VALUES (1, 'event_genix', 'Fixture group', 10)");
    return { pool, url: url.href };
}

async function addChild(pool, customerId, fields = {}) {
    const child = { context: PARK, lead: customerId * 10, booking: null, kind: 'lead_celebrant', payload: {}, tags: [], dietary: null, note: null, ...DANA, ...fields };
    const { rows } = await pool.query(
        `INSERT INTO customer_children (business_context, customer_id, lead_id, booking_id, name, birthday, note, source_kind, source_payload,
             dietary_tags, dietary_note, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '2026-05-01 10:00:00.123456+03', '2026-05-02 10:00:00.654321+03') RETURNING id`,
        [child.context, customerId, child.lead, child.booking, child.name, child.birthday, child.note, child.kind, child.payload, child.tags, child.dietary]);
    return rows[0].id;
}

async function snapshot(pool) {
    const result = {};
    for (const table of ['customers', 'leads', 'bookings', 'customer_children', 'customer_child_removals', 'education_groups', 'education_group_members', 'education_attendance']) {
        result[table] = (await pool.query(`SELECT to_jsonb(r) AS row FROM ${table} r ORDER BY to_jsonb(r)::text`)).rows.map(item => item.row);
    }
    return result;
}

const shown = async (pool, customerId, context = PARK) => (await listCustomerChildren(customerId, context, { pool }))
    .filter(child => !child.superseded).map(child => String(child.id)).sort();
const saveLead = (pool, customerId, children, leadId, context = PARK) => replaceCustomerChildren(customerId, children, context, {
    sourceKind: 'lead_celebrant', sourceLeadId: leadId, source: 'leads.celebrants', sortOrderBase: 10
}, { pool });
const saveCard = (pool, customerId, children) => replaceCustomerChildren(customerId, children, PARK, {
    sourceKind: 'customer_api', source: 'customers.update', requireName: true, replaceAllForCustomer: true
}, { pool });

test('cleanup hides exactly the certain duplicates and the undo returns the exact previous state', { timeout: 60000 }, async t => {
    const { pool, url } = await createDatabase(t);
    const expected = {};
    const hidden = [];
    const family = async (id, rows, hide = []) => {
        const ids = [];
        for (const fields of rows) ids.push(await addChild(pool, id, fields));
        expected[id] = ids.filter((_, index) => !hide.includes(index)).sort();
        hidden.push(...hide.map(index => ids[index]));
        return ids;
    };
    const twin = { name: 'Fixture Diana' };
    await family(1, [{}, { lead: 11 }], [1]); // the same child in two leads
    await family(2, [{}, twin]); // twins
    await family(3, [{}, { lead: 31, tags: ['nuts'], dietary: 'fixture' }], [0]); // allergy
    await family(4, [{ kind: 'customer_api', payload: { previous_source_kind: 'lead_celebrant' } }, {}, { ...twin }], [1]); // card edits and a twin
    await family(5, [{}, { lead: 51, booking: 'party' }], [0]); // booking
    const [, grouped] = await family(6, [{}, { lead: 61 }], [0]); // group
    const [, attended] = await family(7, [{}, { lead: 71 }], [0]); // attendance
    await family(8, [{ tags: ['nuts'] }, { lead: 81, tags: ['eggs'] }]); // doubtful: both hold data
    await family(9, [{}, { lead: 91, birthday: null }]); // doubtful: no birthday
    await family(10, [{ kind: 'legacy_customer_child' }, {}, { lead: 101 }], [1, 2]); // old card fields and two leads
    await pool.query(`INSERT INTO education_group_members (business_context, group_id, child_id, start_date) VALUES ('event_genix', 1, $1, '2026-01-01')`, [grouped]);
    await pool.query(`INSERT INTO education_attendance (business_context, booking_id, group_id, child_id, lesson_date) VALUES ('event_genix', 'lesson', 1, $1, '2026-01-02')`, [attended]);
    // Another business has its own duplicate, and a row whose business differs from its card.
    const other = [await addChild(pool, 20, { context: 'dar' }), await addChild(pool, 20, { context: 'dar', lead: 201 })];
    await addChild(pool, 1, { context: 'dar', lead: 202 });
    await pool.query("UPDATE customers SET archived_at = NOW() WHERE id = 11");
    await addChild(pool, 11); await addChild(pool, 11, { lead: 111 });
    const before = await snapshot(pool);

    const park = { certainRows: 8, certainFamilies: 7, doubtfulCases: 2, doubtfulFamilies: 2,
        doubtfulByReason: { several_rows_with_own_data: 1, same_name_birthday_missing: 1 }, affectedFamilies: 9, sameBirthdayOtherNamesPairs: 2 };
    const report = await reportChildDuplicates(pool);
    assert.deepEqual(report.businesses[PARK], park);
    assert.equal(report.businesses.dar.certainRows, 1);
    assert.doesNotMatch(JSON.stringify(report), /Fixture|2018/);

    await assert.rejects(cleanChildDuplicates(pool, { ...APPROVED, maxRows: 7 }), { code: 'MORE_THAN_EXPECTED' });
    await assert.rejects(cleanChildDuplicates(pool, { ...APPROVED, maxFamilies: 6 }), { code: 'MORE_THAN_EXPECTED' });
    assert.deepEqual(await snapshot(pool), before);

    // Through the real command, with the numbers from the report.
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '../../scripts/customer-child-duplicates.js'), ...args], {
        encoding: 'utf8', env: { ...process.env, CHILD_DUPLICATES_READONLY_DATABASE_URL: url, CHILD_DUPLICATES_WRITE_DATABASE_URL: url }
    }));
    assert.deepEqual(run('clean', '--business-context', PARK).businesses, { [PARK]: park });
    assert.deepEqual(await snapshot(pool), before, 'a preview writes nothing');
    const clean = ['clean', '--business-context', PARK, '--apply', '--max-rows', '8', '--max-families', '7', '--actor', 'fixture', '--confirm', CONFIRM.clean];
    const result = run(...clean);
    assert.deepEqual([result.hiddenRows, result.families], [8, 7]);

    for (const [id, ids] of Object.entries(expected)) assert.deepEqual(await shown(pool, Number(id)), ids, 'family ' + id);
    assert.deepEqual(await shown(pool, 20, 'dar'), other.sort());
    const after = await snapshot(pool);
    const untouched = state => state.customer_children.filter(child => !hidden.includes(String(child.id)));
    assert.equal(after.customer_children.length, before.customer_children.length, 'nothing is deleted');
    assert.deepEqual(untouched(after), untouched(before));
    const { customer_children: a, customer_child_removals: b, ...restAfter } = after;
    const { customer_children: c, customer_child_removals: d, ...restBefore } = before;
    assert.deepEqual(restAfter, restBefore);

    const again = run(...clean);
    assert.deepEqual([again.changesPerformed, again.runId], [false, null]);
    assert.deepEqual(await snapshot(pool), after, 'a second run changes nothing');

    const restore = ['restore', '--business-context', PARK, '--run-id', result.runId];
    assert.deepEqual([run(...restore).rows, run(...restore).families], [8, 7]);
    assert.deepEqual(await snapshot(pool), after);
    await assert.rejects(restoreChildDuplicates(pool, { businessContext: PARK, runId: result.runId, maxRows: 7, apply: true }), { code: 'MORE_THAN_EXPECTED' });
    assert.equal((await restoreChildDuplicates(pool, { businessContext: 'dar', runId: result.runId, maxRows: 8, apply: true })).restoredRows, 0);
    assert.equal(run(...restore, '--apply', '--max-rows', '8', '--confirm', CONFIRM.restore).restoredRows, 8);
    assert.deepEqual(await snapshot(pool), before, 'the undo returns every value, dates included');
    assert.equal(run(...restore, '--apply', '--max-rows', '8', '--confirm', CONFIRM.restore).changesPerformed, false);
});

test('a hidden duplicate does not return with lead or card saves', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    const [first] = [await addChild(pool, 1), await addChild(pool, 1, { lead: 11 })];
    // The card row was edited, then an old lead save added the child again.
    const source = { source_child: { ...DANA, ageSnapshot: null, note: null } };
    const edited = await addChild(pool, 2, { kind: 'customer_api', dietary: 'fixture', payload: { previous_source_kind: 'lead_celebrant', previous_source_payload: source } });
    await addChild(pool, 2, { payload: source });
    const repeated = await addChild(pool, 3, { payload: { input_index: 0 } });
    await addChild(pool, 3, { payload: { input_index: 1 } });
    assert.equal((await cleanChildDuplicates(pool, APPROVED)).hiddenRows, 3);

    for (let round = 0; round < 2; round += 1) {
        await saveLead(pool, 1, [DANA], 11);
        await saveLead(pool, 1, [{ ...DANA, note: 'round ' + round }], 10);
        await saveLead(pool, 1, [{ ...DANA, ageSnapshot: 7 + round }], 11);
        assert.deepEqual(await shown(pool, 1), [first]);
        await saveLead(pool, 2, [{ ...DANA, note: 'new ' + round }], 20);
        assert.deepEqual(await shown(pool, 2), [edited]);
        await saveLead(pool, 3, [DANA, DANA], 30);
        assert.deepEqual(await shown(pool, 3), [repeated]);
    }
    const [card] = (await listCustomerChildren(2, PARK, { pool })).filter(child => !child.superseded);
    assert.deepEqual([card.note, card.dietaryNote], ['new 1', 'fixture'], 'the kept row still follows its lead');

    // Removed by a person afterwards: neither its leads nor an undo bring it back.
    const { runId } = (await pool.query("SELECT source_payload #>> '{duplicate_cleanup,run_id}' AS \"runId\" FROM customer_children WHERE source_payload ? 'duplicate_cleanup' LIMIT 1")).rows[0];
    await saveCard(pool, 1, []);
    await saveLead(pool, 1, [DANA], 10);
    await saveLead(pool, 1, [DANA], 11);
    const undone = await restoreChildDuplicates(pool, { businessContext: PARK, runId, maxRows: 100, apply: true });
    assert.deepEqual([undone.restoredRows, undone.removedSince], [2, 1]);
    await saveLead(pool, 1, [DANA], 11);
    assert.deepEqual(await shown(pool, 1), []);
});

test('a lead that drops or corrects the kept child gives the child of the other lead back', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    await addChild(pool, 1);
    const copy = await addChild(pool, 1, { lead: 11 });
    await addChild(pool, 2);
    await addChild(pool, 2, { lead: 21 });
    const sameLead = await addChild(pool, 3);
    await addChild(pool, 3);
    await cleanChildDuplicates(pool, APPROVED);

    await saveLead(pool, 1, [{ name: 'Fixture Other' }], 10);
    await saveLead(pool, 1, [DANA], 11);
    const rows = (await listCustomerChildren(1, PARK, { pool })).filter(child => !child.superseded);
    assert.deepEqual(rows.map(child => [child.name, child.needsReview]).sort(), [['Fixture Dana', false], ['Fixture Other', false]]);
    assert.ok(rows.some(child => String(child.id) === copy));
    await saveLead(pool, 1, [], 11);
    assert.equal((await shown(pool, 1)).length, 1, 'both leads dropped the child');

    await saveLead(pool, 2, [{ ...DANA, birthday: '2018-01-12' }], 20);
    const birthdays = (await listCustomerChildren(2, PARK, { pool })).filter(child => !child.superseded).map(child => child.birthday);
    assert.deepEqual(birthdays.sort(), ['2018-01-02', '2018-01-12']);

    await saveLead(pool, 3, [], 30);
    assert.ok(!(await shown(pool, 3)).includes(sameLead), 'one lead alone may still remove its child');
});

const NUTS = 'fixture nut allergy';
const notesOnCard = async (pool, id) => (await listCustomerChildren(id, PARK, { pool }))
    .filter(child => !child.superseded).map(child => child.note).filter(Boolean).sort();

test('an allergy written into any lead at any time is visible on the card', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    // Without the cleanup: written later, and another lead changes its own note.
    await saveLead(pool, 1, [DANA], 10);
    await saveLead(pool, 1, [DANA], 11);
    await saveLead(pool, 1, [{ ...DANA, note: NUTS }], 11);
    await saveLead(pool, 1, [{ ...DANA, note: 'dogs' }], 10);
    assert.deepEqual(await notesOnCard(pool, 1), ['dogs', NUTS]);

    // After the cleanup: written into the lead of a hidden copy, then into the kept one.
    const both = async (id, note = null) => { await addChild(pool, id, { note }); await addChild(pool, id, { lead: id * 10 + 1, note }); };
    await both(2); await both(3, NUTS); await both(4, NUTS); await both(5); await both(6);
    // One lead that lists the child twice.
    await addChild(pool, 7, { note: NUTS }); await addChild(pool, 7, { note: NUTS });
    await addChild(pool, 8); await addChild(pool, 8);
    assert.equal((await cleanChildDuplicates(pool, APPROVED)).hiddenRows, 7);

    await saveLead(pool, 2, [{ ...DANA, note: NUTS }], 21);
    assert.deepEqual(await notesOnCard(pool, 2), [NUTS]);
    await saveLead(pool, 2, [{ ...DANA, note: 'dogs' }], 20);
    assert.deepEqual(await notesOnCard(pool, 2), ['dogs', NUTS]);

    await saveLead(pool, 3, [{ ...DANA, note: 'dogs' }], 30);
    assert.deepEqual(await notesOnCard(pool, 3), ['dogs', NUTS], 'the other lead still says it');
    await saveLead(pool, 4, [], 40);
    assert.deepEqual(await notesOnCard(pool, 4), [NUTS]);

    // The card already says the same, then stops.
    await saveLead(pool, 5, [{ ...DANA, note: NUTS }], 50);
    await saveLead(pool, 5, [{ ...DANA, note: NUTS }], 51);
    await saveLead(pool, 5, [DANA], 50);
    assert.deepEqual(await notesOnCard(pool, 5), [NUTS]);

    // The kept row was replaced by a manual review.
    await pool.query("UPDATE customer_children SET source_payload = source_payload || '{\"manual_review\":{\"superseded\":true}}', source_kind = 'manual_review_source' WHERE customer_id = 6 AND lead_id = 60");
    await addChild(pool, 6, { kind: 'manual_child_review', lead: null });
    await saveLead(pool, 6, [{ ...DANA, note: NUTS }], 61);
    assert.deepEqual(await notesOnCard(pool, 6), [NUTS]);

    await saveLead(pool, 7, [{ ...DANA, note: 'dogs' }, { ...DANA, note: NUTS }], 70);
    assert.ok((await notesOnCard(pool, 7)).includes(NUTS));
    await saveLead(pool, 8, [DANA, { ...DANA, note: NUTS }], 80);
    assert.deepEqual(await notesOnCard(pool, 8), [NUTS]);
});

test('a note written later does not bring back a child a person removed, or a note a person erased', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    for (const id of [1, 2]) { await addChild(pool, id, { note: NUTS }); await addChild(pool, id, { lead: id * 10 + 1, note: NUTS }); }
    const { runId } = await cleanChildDuplicates(pool, APPROVED);
    await saveCard(pool, 1, []);
    for (const lead of [11, 10, 11]) await saveLead(pool, 1, [{ ...DANA, note: 'later ' + lead }], lead);
    assert.deepEqual(await shown(pool, 1), []);

    const [kept] = await shown(pool, 2);
    await saveCard(pool, 2, [{ ...DANA, id: Number(kept), dietaryNote: 'moved here' }]);
    await saveLead(pool, 2, [{ ...DANA, note: NUTS }], 21);
    await saveLead(pool, 2, [{ ...DANA, note: NUTS }], 20);
    assert.deepEqual(await shown(pool, 2), [kept]);

    // A copy that came back by itself is no longer part of the undo.
    await saveLead(pool, 2, [{ ...DANA, note: 'new words' }], 21);
    assert.equal((await shown(pool, 2)).length, 2);
    const undone = await restoreChildDuplicates(pool, { businessContext: PARK, runId, maxRows: 100, apply: true });
    assert.deepEqual([undone.restoredRows, undone.removedSince, undone.changedSince], [0, 1, 0]);
});

// The real Telegram jobs with a recording sender: who would be named on this day.
async function remindedNames(pool, month, day) {
    const dbId = require.resolve('../../db');
    const schedulerId = require.resolve('../../services/scheduler');
    const cached = { db: require.cache[dbId], scheduler: require.cache[schedulerId] };
    require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: { ...cached.db.exports, pool } };
    delete require.cache[schedulerId];
    const telegram = require('../../services/telegram');
    const booking = require('../../services/booking');
    const original = { telegram: { ...telegram }, booking: { ...booking } };
    const sent = [];
    let time = '09:00';
    let today = new Date(2026, month - 1, day, 12);
    const iso = () => [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    try {
        Object.assign(telegram, { getConfiguredChatId: async () => 'fixture-chat', sendTelegramMessage: async (chat, text) => { sent.push(text); } });
        Object.assign(booking, { getKyivDate: () => today, getKyivDateStr: iso, getKyivTimeStr: () => time });
        await pool.query('DELETE FROM settings');
        const scheduler = require('../../services/scheduler');
        await scheduler.checkBirthdayGreetings();
        time = '09:30';
        today = new Date(2026, month - 1, day - 7, 12);
        await scheduler.checkBirthdayReminders();
    } finally {
        Object.assign(telegram, original.telegram);
        Object.assign(booking, original.booking);
        require.cache[dbId] = cached.db;
        if (cached.scheduler) require.cache[schedulerId] = cached.scheduler;
        else delete require.cache[schedulerId];
    }
    return sent.map(text => (text.match(/Fixture Dana/g) || []).length);
}

test('Telegram never names a hidden copy: child removed or birthday corrected after the cleanup', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    // The reminders also ask the birthday call queue who must never be called.
    await pool.query('CREATE TABLE users (id INT PRIMARY KEY); ALTER TABLE customers ADD COLUMN instagram TEXT');
    await pool.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/520_birthday_calls.sql'), 'utf8'));
    await addChild(pool, 1); await addChild(pool, 1, { lead: 11 });
    await cleanChildDuplicates(pool, APPROVED);
    assert.deepEqual(await remindedNames(pool, 1, 2), [1, 1], 'once on the day and once a week before');

    await saveCard(pool, 1, [{ ...DANA, id: Number((await shown(pool, 1))[0]), birthday: '2018-07-08' }]);
    assert.deepEqual(await remindedNames(pool, 1, 2), [], 'nothing on the old date');
    assert.deepEqual(await remindedNames(pool, 7, 8), [1, 1]);

    await saveCard(pool, 1, []);
    assert.deepEqual(await remindedNames(pool, 7, 8), []);
    assert.deepEqual(await remindedNames(pool, 1, 2), []);
});

test('a hidden copy comes back when no visible row shows its child any more', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    // The lead held three rows; now it names the child once, without a birthday.
    await addChild(pool, 1, { birthday: '2019-02-02' }); await addChild(pool, 1); await addChild(pool, 1);
    await cleanChildDuplicates(pool, APPROVED);
    await saveLead(pool, 1, [{ name: DANA.name }], 10);
    assert.ok((await shown(pool, 1)).length > 0);

    // The kept row of the first run was itself hidden by a second run, then both later leads drop the child.
    await saveLead(pool, 2, [DANA, DANA], 20);
    await cleanChildDuplicates(pool, APPROVED);
    await addChild(pool, 2, { lead: 21, note: 'dogs' });
    await cleanChildDuplicates(pool, APPROVED);
    assert.equal((await shown(pool, 2)).length, 1);
    await saveLead(pool, 2, [], 21);
    assert.equal((await shown(pool, 2)).length > 0, true);
});

test('education groups never take a hidden copy and keep a child already enrolled', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    const kept = await addChild(pool, 1);
    const copy = await addChild(pool, 1, { lead: 11 });
    await cleanChildDuplicates(pool, APPROVED);
    const ids = ['../../db', '../../services/educationGroups', '../../routes/education-groups'].map(id => require.resolve(id));
    const cached = ids.map(id => require.cache[id]);
    t.after(() => ids.forEach((id, index) => { if (cached[index]) require.cache[id] = cached[index]; else delete require.cache[id]; }));
    require.cache[ids[0]] = { id: ids[0], filename: ids[0], loaded: true, exports: { ...cached[0]?.exports, pool } };
    delete require.cache[ids[1]]; delete require.cache[ids[2]];
    const groups = require('../../services/educationGroups');
    await assert.rejects(groups.enrollChild(PARK, 1, { childId: copy, startDate: '2026-01-01' }), { status: 404 });
    const member = await groups.enrollChild(PARK, 1, { childId: kept, startDate: '2026-01-01' });

    const router = require('../../routes/education-groups');
    const search = router.stack.find(layer => layer.route?.path === '/children/search').route.stack.at(-1).handle;
    const response = { status() { return this; }, json(body) { this.body = body; return this; }, setHeader() {}, set() { return this; } };
    const user = { id: 1, role: 'director', business_context: PARK, businessContexts: [PARK] };
    await search({ query: { q: 'Dana', businessContext: PARK }, headers: {}, body: {}, user, businessContext: PARK }, response);
    assert.deepEqual(response.body.children?.map(child => String(child.id)), [kept], JSON.stringify(response.body));

    // A child enrolled before its row was hidden stays in the group and can still leave it.
    await pool.query("UPDATE customer_children SET source_payload = '{\"manual_review\":{\"superseded\":true}}' WHERE id = $1", [kept]);
    assert.match(JSON.stringify(await groups.getGroup(PARK, 1)), /Fixture Dana/);
    assert.ok(await groups.endMembership(PARK, 1, member.id, '2026-02-01'));
});

test('a child with a birthday call or a marked party is never hidden, with or without those tables', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    // The child columns of migration 520 of the birthday call queue.
    await pool.query(`
        CREATE TABLE birthday_calls (id BIGSERIAL PRIMARY KEY, child_id BIGINT REFERENCES customer_children(id) ON DELETE SET NULL);
        CREATE TABLE booking_children (id BIGSERIAL PRIMARY KEY, child_id BIGINT REFERENCES customer_children(id) ON DELETE SET NULL);`);
    const use = (table, child) => pool.query(`INSERT INTO ${table} (child_id) VALUES ($1)`, [child]);
    const pair = async id => [await addChild(pool, id), await addChild(pool, id, { lead: id * 10 + 1 })];
    const [called, party, split, plain] = [await pair(1), await pair(2), await pair(3), await pair(4)];
    await use('birthday_calls', called[1]);
    await use('booking_children', party[1]);
    await use('birthday_calls', split[0]); await use('booking_children', split[1]);

    assert.deepEqual((await reportChildDuplicates(pool)).businesses[PARK].doubtfulByReason, { several_rows_with_own_data: 1 });
    assert.equal((await cleanChildDuplicates(pool, APPROVED)).hiddenRows, 3);
    assert.deepEqual([await shown(pool, 1), await shown(pool, 2), await shown(pool, 3), await shown(pool, 4)],
        [[called[1]], [party[1]], split, [plain[0]]]);
});

test('unsafe situations stop the run without a trace', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    await addChild(pool, 1);
    const copy = await addChild(pool, 1, { lead: 11 });
    const before = await snapshot(pool);

    // A group enrolment that is still being saved makes the run wait, then the child counts as grouped.
    const enrolment = await pool.connect();
    try {
        await enrolment.query('BEGIN');
        await enrolment.query("INSERT INTO education_group_members (business_context, group_id, child_id, start_date) VALUES ('event_genix', 1, $1, '2026-01-01')", [copy]);
        const cleaning = cleanChildDuplicates(pool, APPROVED);
        await new Promise(resolve => setTimeout(resolve, 300));
        await enrolment.query('COMMIT');
        assert.equal((await cleaning).hiddenRows, 1);
    } finally {
        enrolment.release();
    }
    assert.deepEqual(await shown(pool, 1), [copy]);
    const { rows: [{ run }] } = await pool.query("SELECT source_payload #>> '{duplicate_cleanup,run_id}' AS run FROM customer_children WHERE source_payload ? 'duplicate_cleanup'");

    // One copy edited since does not stop the undo of the others.
    await pool.query("UPDATE customer_children SET source_kind = 'customer_api' WHERE source_payload ? 'duplicate_cleanup'");
    const skipped = await restoreChildDuplicates(pool, { businessContext: PARK, runId: run, maxRows: 1, apply: true });
    assert.deepEqual([skipped.restoredRows, skipped.changedSince], [0, 1]);
    await pool.query("UPDATE customer_children SET source_kind = 'lead_celebrant_duplicate' WHERE source_kind = 'customer_api'");
    await restoreChildDuplicates(pool, { businessContext: PARK, runId: run, maxRows: 1, apply: true });
    assert.deepEqual((await snapshot(pool)).customer_children, before.customer_children);

    const parallel = await Promise.all([1, 2, 3].map(() => cleanChildDuplicates(pool, APPROVED)));
    assert.deepEqual(parallel.map(result => result.hiddenRows).sort(), [0, 0, 1]);

    await assert.rejects(cleanChildDuplicates(pool, { ...APPROVED, businessContext: 'all' }), { code: 'INVALID_CONTEXT' });
    await pool.query('CREATE TABLE party_children (child_id BIGINT REFERENCES customer_children(id))');
    await assert.rejects(reportChildDuplicates(pool), { code: 'UNKNOWN_CHILD_REFERENCE' });
    await assert.rejects(cleanChildDuplicates(pool, APPROVED), { code: 'UNKNOWN_CHILD_REFERENCE' });
});
