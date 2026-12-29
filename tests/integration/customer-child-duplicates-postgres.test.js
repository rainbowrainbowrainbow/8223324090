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
        CREATE TABLE staff (id INT PRIMARY KEY);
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
        await saveLead(pool, 1, [{ ...DANA, note: 'other lead ' + round }], 11);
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

test('a lead that drops the kept child does not take away a child the other lead still lists', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    const kept = await addChild(pool, 1);
    await addChild(pool, 1, { lead: 11 });
    const sameLead = await addChild(pool, 3);
    await addChild(pool, 3);
    await cleanChildDuplicates(pool, APPROVED);

    await saveLead(pool, 1, [{ name: 'Fixture Other' }], 10);
    await saveLead(pool, 1, [DANA], 11);
    const rows = (await listCustomerChildren(1, PARK, { pool })).filter(child => !child.superseded);
    assert.deepEqual(rows.map(child => [child.name, child.needsReview]).sort(), [['Fixture Dana', true], ['Fixture Other', false]]);
    assert.ok(rows.some(child => String(child.id) === kept));

    await saveLead(pool, 3, [], 30);
    assert.ok(!(await shown(pool, 3)).includes(sameLead), 'one lead alone may still remove its child');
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

test('a new lead with a child the card already shows adds no second row', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    await saveLead(pool, 1, [DANA], 10);
    const [first] = await shown(pool, 1);
    for (let round = 0; round < 2; round += 1) await saveLead(pool, 1, [{ ...DANA, name: 'dana  FIXTURE' }], 11);
    assert.deepEqual(await shown(pool, 1), [first]);

    // The second lead drops the child and lists it again.
    await saveLead(pool, 1, [], 11);
    await saveLead(pool, 1, [DANA], 11);
    assert.deepEqual(await shown(pool, 1), [first]);

    // The first lead drops it while the second still lists it: the child stays, marked for a person.
    await saveLead(pool, 1, [], 10);
    assert.deepEqual((await listCustomerChildren(1, PARK, { pool })).map(child => [String(child.id), child.needsReview]), [[first, true]]);

    // A person removes the child: no lead brings it back.
    await saveCard(pool, 1, []);
    await saveLead(pool, 1, [DANA], 11);
    await saveLead(pool, 1, [DANA], 10);
    assert.deepEqual(await shown(pool, 1), []);

    // Both leads drop a child nobody touched: it goes, as before.
    await saveLead(pool, 2, [DANA], 20);
    await saveLead(pool, 2, [DANA], 21);
    await saveLead(pool, 2, [], 21);
    await saveLead(pool, 2, [], 20);
    assert.deepEqual(await shown(pool, 2), []);
});

test('a new lead still adds a child whenever it may be another one or says something new', { timeout: 60000 }, async t => {
    const { pool } = await createDatabase(t);
    const cases = [
        [DANA, { ...DANA, name: 'Fixture Diana' }], // a twin
        [DANA, { ...DANA, birthday: '2019-01-02' }],
        [DANA, { name: DANA.name }],
        [{ ...DANA, name: 'Дитина' }, { ...DANA, name: 'Дитина' }], // no real name
        [DANA, { ...DANA, note: 'new words from the parents' }]
    ];
    for (const [index, [known, listed]] of cases.entries()) {
        const id = index + 1;
        await saveLead(pool, id, [known], id * 10);
        await saveLead(pool, id, [listed], id * 10 + 1);
        assert.equal((await shown(pool, id)).length, 2, 'case ' + id);
    }
    // Another family and another business never match.
    await saveLead(pool, 9, [DANA], 90);
    await saveLead(pool, 20, [DANA], 201, 'dar');
    assert.deepEqual([(await shown(pool, 9)).length, (await shown(pool, 20, 'dar')).length], [1, 1]);
    // One lead that lists the child twice keeps both rows, as before.
    await saveLead(pool, 10, [DANA, DANA], 100);
    assert.equal((await shown(pool, 10)).length, 2);
    // A row edited or added on the card counts too, and is not changed by the new lead.
    await saveCard(pool, 11, [{ ...DANA, note: 'card', dietaryNote: 'fixture allergy' }]);
    const before = (await snapshot(pool)).customer_children;
    await saveLead(pool, 11, [{ ...DANA, note: 'card' }], 111);
    await saveLead(pool, 11, [DANA], 112);
    assert.deepEqual((await snapshot(pool)).customer_children, before);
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
