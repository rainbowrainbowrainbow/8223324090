'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { mergeCustomers, previewCustomerMerge } = require('../../services/customerMerge');
const { listCustomerChildren, replaceCustomerChildren } = require('../../services/customerChildren');

async function applyMigrations(pool, prefixes) {
    const directory = path.join(__dirname, '../../db/migrations');
    for (const prefix of prefixes) {
        const file = fs.readdirSync(directory).find(name => name.startsWith(prefix));
        await pool.query(fs.readFileSync(path.join(directory, file), 'utf8'));
    }
}

async function createFixtureDatabase(t) {
    const configuredUrl = process.env.CUSTOMER_MERGE_TEST_DATABASE_URL;
    assert.ok(configuredUrl, 'CUSTOMER_MERGE_TEST_DATABASE_URL required; no production fallback');
    const target = assertSafeTestDatabaseUrl(configuredUrl, process.env);
    assert.equal(target.isLocal, true, 'This fixture only runs on loopback PostgreSQL');
    const database = 'customer_merge_test_' + randomUUID().replaceAll('-', '');
    assert.match(database, /^customer_merge_test_[a-f0-9]{32}$/);
    const admin = new Pool({ connectionString: target.url.href, connectionTimeoutMillis: 5000 });
    let pool;
    let created = false;
    t.after(async () => {
        await pool?.end();
        try { if (created) await admin.query(`DROP DATABASE "${database}"`); }
        finally { await admin.end(); }
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    const fixtureUrl = new URL(target.url.href);
    fixtureUrl.pathname = '/' + database;
    pool = new Pool({ connectionString: fixtureUrl.href, connectionTimeoutMillis: 5000 });
    return pool;
}

test('merge reference preview uses real PostgreSQL without changing customer data', { timeout: 60000 }, async t => {
    const pool = await createFixtureDatabase(t);
    await pool.query(`
        CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, phone TEXT, instagram TEXT,
            child_name TEXT, child_birthday DATE, social_identities JSONB DEFAULT '[]', business_context TEXT,
            lead_id INT, total_bookings INT DEFAULT 88, total_spent INT DEFAULT 99999, loyalty_tier_id INT, birthday_discount_used DATE, archived_at TIMESTAMPTZ, archived_by INTEGER);
        CREATE TABLE leads (id INT PRIMARY KEY, business_context TEXT, archived_at TIMESTAMPTZ, archived_by INTEGER);
        CREATE TABLE bookings (id VARCHAR(50) PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
            business_context TEXT, date VARCHAR(20), price INT, linked_to VARCHAR(50), status TEXT);
        CREATE TABLE conversations (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id), lead_id INT REFERENCES leads(id), business_context TEXT);
        CREATE TABLE customer_children (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE CASCADE,
            business_context TEXT, lead_id INT REFERENCES leads(id), booking_id VARCHAR(50) REFERENCES bookings(id),
            name TEXT, birthday DATE, source_kind TEXT, source_payload JSONB DEFAULT '{}');
        CREATE UNIQUE INDEX children_legacy ON customer_children (business_context, customer_id, source_kind) WHERE source_kind = 'legacy_customer_child';
        CREATE TABLE lead_customer_links (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE CASCADE,
            lead_id INT REFERENCES leads(id), business_context TEXT, link_type TEXT, metadata JSONB DEFAULT '{}',
            UNIQUE (business_context, customer_id, lead_id, link_type));
        CREATE TABLE event_reviews (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
            booking_id VARCHAR(50) REFERENCES bookings(id), rating INT);
        CREATE TABLE communication_log (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE CASCADE, summary TEXT);
        CREATE TABLE customer_tags (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id) ON DELETE CASCADE, tag TEXT, UNIQUE(customer_id, tag));
        CREATE TABLE support_tickets (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id));
        CREATE TABLE banquet_groups (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id), primary_booking_id VARCHAR(50) REFERENCES bookings(id));
        CREATE TABLE certificates (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id), amount INT);
        CREATE TABLE discount_usage (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id), discount_amount INT);
        CREATE TABLE banquet_deposits (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id), amount INT);
        CREATE TABLE graduation_quotes (id INT PRIMARY KEY, customer_id INT, total_price INT);
        CREATE TABLE customer_retention_log (id INT PRIMARY KEY, customer_id INT);
        CREATE TABLE tasks (id INT PRIMARY KEY, source_entity_type TEXT, source_entity_id VARCHAR(120), business_context TEXT);
        CREATE TABLE hermes_jobs (id INT PRIMARY KEY, source_entity_type TEXT, source_entity_id VARCHAR(120), business_context TEXT);
        CREATE TABLE trusted_qa_runs (id INT PRIMARY KEY, required_customer_id VARCHAR(120), business_context TEXT);
        CREATE TABLE customer_duplicate_dismissals (business_context VARCHAR(50) NOT NULL,
            customer_id_low INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
            customer_id_high INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
            dismissed_by INTEGER, dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (business_context, customer_id_low, customer_id_high), CHECK (customer_id_low < customer_id_high));
    `);
    const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).rows.map(row => row.tablename);
    async function reset() {
        await pool.query('TRUNCATE ' + tables.join(', ') + ' CASCADE');
        await pool.query("INSERT INTO customers (id, name, phone, business_context) VALUES (1, 'Fixture A', '+380000000001', 'event_genix'), (2, 'Fixture B', '+380000000001', 'event_genix'), (3, 'Other business', '+380000000001', 'dar')");
    }
    async function snapshot() {
        const result = {};
        for (const table of tables) result[table] = (await pool.query(`SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text), '[]'::jsonb) AS rows FROM ${table} r`)).rows[0].rows;
        return result;
    }
    async function previewUnchanged() {
        const before = await snapshot();
        const result = await previewCustomerMerge(pool, 1, 2, 'event_genix');
        assert.deepEqual(await snapshot(), before, 'Preview must not write customer, child, task, review, tag or journal data');
        assert.equal(result.canMerge, false);
        assert.equal(result.changesPerformed, false);
        return result;
    }
    await t.test('empty pair is reviewed but merging is never enabled', async () => {
        await reset();
        const preview = await previewUnchanged();
        assert.equal(preview.reviewPassed, true);
        assert.ok(preview.records.every(row => row.count === 0));
    });
    await t.test('counts every stored relation including journal tables without business_context', async () => {
        await reset();
        await pool.query(`
            INSERT INTO leads VALUES (10, 'event_genix');
            INSERT INTO bookings VALUES ('fixture', 2, 'event_genix', '2026-10-03', 700, NULL, 'confirmed');
            INSERT INTO conversations VALUES (10, 2, 10, 'event_genix');
            INSERT INTO customer_children VALUES (10, 2, 'event_genix', 10, 'fixture', 'Fixture child', '2018-10-01', 'manual', '{}');
            INSERT INTO lead_customer_links VALUES (10, 2, 10, 'event_genix', 'customer_card', '{}');
            INSERT INTO event_reviews VALUES (10, 2, 'fixture', 5);
            INSERT INTO communication_log VALUES (10, 2, 'Fixture note');
            INSERT INTO customer_tags VALUES (10, 2, 'VIP');
            INSERT INTO support_tickets VALUES (10, 2);
            INSERT INTO banquet_groups VALUES (10, 2, 'fixture');
        `);
        const preview = await previewUnchanged();
        for (const table of ['bookings','conversations','customer_children','lead_customer_links','event_reviews','communication_log','customer_tags','support_tickets','banquet_groups']) {
            assert.equal(preview.records.find(row => row.key === table).count, 1, table);
        }
        assert.equal(preview.reviewPassed, true);
    });
    for (const [table, extra] of [['certificates','amount'],['discount_usage','discount_amount'],['banquet_deposits','amount'],['graduation_quotes','total_price']]) {
        await t.test('flags protected history in ' + table + ' without disclosing amounts', async () => {
            await reset();
            await pool.query(`INSERT INTO ${table} (id, customer_id, ${extra}) VALUES (10, 2, 7654321)`);
            const preview = await previewUnchanged();
            assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_PROTECTED_HISTORY'));
            assert.doesNotMatch(JSON.stringify(preview), /7654321|amount|total_price/);
        });
    }
    for (const table of ['tasks','hermes_jobs']) {
        await t.test('finds typed text customer references in ' + table, async () => {
            await reset();
            await pool.query(`INSERT INTO ${table} VALUES (10, 'customer', '2', 'event_genix'), (11, 'lead', '2', 'event_genix')`);
            const preview = await previewUnchanged();
            assert.equal(preview.records.find(row => row.key === table).count, 1);
            assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_UNTYPED_REFERENCE'));
        });
    }
    await t.test('finds retention and trusted QA references', async () => {
        await reset();
        await pool.query("INSERT INTO customer_retention_log VALUES (10, 2); INSERT INTO trusted_qa_runs VALUES (10, '2', 'event_genix')");
        const preview = await previewUnchanged();
        assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_UNTYPED_REFERENCE'));
        assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_PROTECTED_HISTORY'));
    });
    await t.test('rejects foreign business pairs and reports poisoned linked parents', async () => {
        await reset();
        await assert.rejects(previewCustomerMerge(pool, 1, 3, 'event_genix'), error => error.status === 404);
        await pool.query("INSERT INTO leads VALUES (10, 'dar'); INSERT INTO lead_customer_links VALUES (10, 2, 10, 'event_genix', 'customer_card', '{}')");
        const preview = await previewUnchanged();
        assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_PARENT_REFERENCE'));
        await pool.query("INSERT INTO bookings (id, customer_id, business_context) VALUES ('foreign', 2, 'dar')");
        assert.ok((await previewUnchanged()).blockers.some(row => row.code === 'CUSTOMER_MERGE_FOREIGN_REFERENCE'));
    });
    await t.test('reports child, tag, legacy child and lead link collisions', async () => {
        await reset();
        await pool.query(`INSERT INTO leads VALUES (10, 'event_genix');
            INSERT INTO customer_children (id, customer_id, business_context, name, birthday, source_kind)
            VALUES (10, 1, 'event_genix', 'Fixture', '2018-01-01', 'manual'), (11, 2, 'event_genix', 'Fixture', '2018-01-01', 'manual');
            INSERT INTO customer_tags VALUES (10, 1, 'VIP'), (11, 2, 'VIP');
            INSERT INTO lead_customer_links VALUES (10, 1, 10, 'event_genix', 'customer_card', '{}'), (11, 2, 10, 'event_genix', 'customer_card', '{}');`);
        const codes = (await previewUnchanged()).blockers.map(row => row.code);
        for (const code of ['CUSTOMER_MERGE_CHILD_CONFLICT','CUSTOMER_MERGE_TAG_CONFLICT','CUSTOMER_MERGE_LEAD_LINK_CONFLICT']) assert.ok(codes.includes(code));
        await reset();
        await pool.query("UPDATE customers SET child_name = 'Legacy fixture' WHERE id = 2");
        assert.ok((await previewUnchanged()).blockers.some(row => row.code === 'CUSTOMER_MERGE_LEGACY_CHILD'));
    });
    await t.test('unknown FK and unknown typed reference are reported, not silently ignored', async () => {
        await reset();
        await pool.query("CREATE TABLE unknown_customer_link (id INT PRIMARY KEY, owner_id INT REFERENCES customers(id)); CREATE TABLE unknown_customer_job (id INT, source_entity_type TEXT, source_entity_id TEXT)");
        const preview = await previewUnchanged();
        assert.ok(preview.blockers.some(row => row.code === 'CUSTOMER_MERGE_REFERENCE_UNSUPPORTED'));
        await pool.query('DROP TABLE unknown_customer_link, unknown_customer_job');
    });
    await t.test('PostgreSQL itself prevents writes inside the service transaction and releases after error', async () => {
        await reset();
        const connection = await pool.connect();
        let releaseCount = 0;
        const wrapped = { connect: async () => ({
            async query(sql, params) {
                const result = await connection.query(sql, params);
                if (sql.startsWith('BEGIN')) await connection.query("UPDATE customers SET name = 'Must not change' WHERE id = 1");
                return result;
            }, release() { releaseCount++; connection.release(); }
        }) };
        const before = await snapshot();
        await assert.rejects(previewCustomerMerge(wrapped, 1, 2, 'event_genix'), error => error.code === '25006');
        assert.equal(releaseCount, 1);
        assert.deepEqual(await snapshot(), before);
        assert.equal((await previewUnchanged()).canMerge, false, 'Failed transaction does not poison a pooled client');
    });
    await t.test('C-15: loyalty, birthday-discount, archive fields and «Це не дубль» marks no longer block', async () => {
        await reset();
        await pool.query(`INSERT INTO customers (id, name, phone, business_context) VALUES (4, 'Fixture D', '+380000000004', 'event_genix');
            UPDATE customers SET phone = '0000000001', loyalty_tier_id = 2, birthday_discount_used = '2026-05-01' WHERE id = 2;
            INSERT INTO customer_duplicate_dismissals (business_context, customer_id_low, customer_id_high) VALUES ('event_genix', 1, 2), ('event_genix', 2, 4);`);
        const preview = await previewUnchanged();
        assert.deepEqual(preview.blockers, [], JSON.stringify(preview.blockers));
        assert.equal(preview.reviewPassed, true);
        assert.equal(preview.records.find(row => row.key === 'customer_duplicate_dismissals').count, 2);
    });
    await t.test('C-15: merge moves references, re-keys marks and archives the duplicate in one transaction', async () => {
        await reset();
        await pool.query(`
            INSERT INTO customers (id, name, phone, business_context) VALUES (4, 'Fixture D', '+380000000004', 'event_genix');
            UPDATE customers SET loyalty_tier_id = 2, birthday_discount_used = '2026-05-01', lead_id = 10, instagram = 'fixture_b',
                social_identities = '[{"channel":"instagram","handle":"fixture_b"}]' WHERE id = 2;
            INSERT INTO leads VALUES (10, 'event_genix');
            UPDATE customers SET lead_id = 10 WHERE id = 2;
            INSERT INTO bookings VALUES ('fixture', 2, 'event_genix', '2026-10-03', 700, NULL, 'confirmed');
            INSERT INTO conversations VALUES (10, 2, 10, 'event_genix');
            INSERT INTO customer_children VALUES (10, 2, 'event_genix', 10, 'fixture', 'Fixture child', '2018-10-01', 'manual', '{}');
            INSERT INTO lead_customer_links VALUES (10, 2, 10, 'event_genix', 'customer_card', '{}');
            INSERT INTO event_reviews VALUES (10, 2, 'fixture', 5);
            INSERT INTO communication_log VALUES (10, 2, 'Fixture note');
            INSERT INTO customer_tags VALUES (10, 2, 'VIP');
            INSERT INTO support_tickets VALUES (10, 2);
            INSERT INTO banquet_groups VALUES (10, 2, 'fixture');
            INSERT INTO customer_duplicate_dismissals (business_context, customer_id_low, customer_id_high) VALUES ('event_genix', 1, 2), ('event_genix', 2, 4);
        `);
        const preview = await previewUnchanged();
        assert.deepEqual(preview.blockers, []);
        const expectedCounts = Object.fromEntries(preview.records.map(row => [row.key, row.count]));
        const result = await mergeCustomers(pool, 1, 2, 'event_genix', { userId: 5, expectedCounts });
        assert.equal(result.merged, true);
        for (const table of ['bookings', 'conversations', 'customer_children', 'lead_customer_links', 'event_reviews',
            'communication_log', 'customer_tags', 'support_tickets', 'banquet_groups']) {
            assert.equal(result.moved[table], 1, table);
            const rows = (await pool.query(`SELECT customer_id FROM ${table}`)).rows;
            assert.deepEqual(rows.map(row => row.customer_id), [1], table);
        }
        const marks = (await pool.query('SELECT customer_id_low, customer_id_high FROM customer_duplicate_dismissals ORDER BY 1, 2')).rows;
        assert.deepEqual(marks, [{ customer_id_low: 1, customer_id_high: 4 }]);
        const [primary, duplicate] = (await pool.query('SELECT * FROM customers WHERE id IN (1, 2) ORDER BY id')).rows;
        assert.equal(primary.name, 'Fixture A', 'primary name is never overwritten');
        assert.equal(primary.phone, '+380000000001');
        assert.equal(primary.instagram, 'fixture_b');
        assert.equal(primary.lead_id, 10);
        assert.equal(primary.loyalty_tier_id, 2);
        assert.deepEqual(primary.social_identities, [{ channel: 'instagram', handle: 'fixture_b' }]);
        assert.equal(primary.archived_at, null);
        assert.ok(duplicate.archived_at, 'duplicate is archived, not deleted');
        assert.equal(duplicate.archived_by, 5);
        assert.equal(duplicate.lead_id, null);
        assert.deepEqual(duplicate.social_identities, []);
        assert.equal(duplicate.name, 'Fixture B');
    });
    await t.test('C-15: a blocked or stale merge writes nothing', async () => {
        await reset();
        await pool.query("INSERT INTO certificates (id, customer_id, amount) VALUES (10, 2, 100); INSERT INTO bookings VALUES ('fixture', 2, 'event_genix', '2026-10-03', 700, NULL, 'confirmed')");
        let before = await snapshot();
        await assert.rejects(mergeCustomers(pool, 1, 2, 'event_genix'), error => error.code === 'CUSTOMER_MERGE_BLOCKED'
            && error.blockers.some(row => row.code === 'CUSTOMER_MERGE_PROTECTED_HISTORY'));
        assert.deepEqual(await snapshot(), before);
        await pool.query('DELETE FROM certificates');
        before = await snapshot();
        await assert.rejects(mergeCustomers(pool, 1, 2, 'event_genix', { expectedCounts: { bookings: 0 } }), error => error.code === 'CUSTOMER_MERGE_PREVIEW_STALE');
        assert.deepEqual(await snapshot(), before);
        await pool.query("UPDATE customers SET archived_at = NOW() WHERE id = 1");
        await assert.rejects(mergeCustomers(pool, 1, 2, 'event_genix'), error => error.blockers?.some(row => row.code === 'CUSTOMER_MERGE_PRIMARY_ARCHIVED'));
    });
});

// The real children and education tables around minimal customers, leads and bookings.
async function createChildrenDatabase(t) {
    const pool = await createFixtureDatabase(t);
    await pool.query(`
        CREATE TABLE staff (id INT PRIMARY KEY);
        CREATE TABLE leads (id INT PRIMARY KEY, business_context TEXT, celebrants JSONB);
        CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, phone TEXT, instagram TEXT, child_name TEXT, child_birthday DATE,
            social_identities JSONB DEFAULT '[]', business_context TEXT, lead_id INT, archived_at TIMESTAMPTZ, archived_by INT);
        CREATE TABLE bookings (id VARCHAR(50) PRIMARY KEY, customer_id INT REFERENCES customers(id), business_context TEXT);
        CREATE TABLE lead_customer_links (id INT PRIMARY KEY, customer_id INT REFERENCES customers(id),
            lead_id INT REFERENCES leads(id), business_context TEXT, link_type TEXT, metadata JSONB DEFAULT '{}');
        INSERT INTO leads VALUES (10, 'event_genix', '[{"name":"Fixture A","birthday":"2018-01-02"},{"name":"Fixture B"}]'), (20, 'dar', '[]');
        INSERT INTO customers (id, name, phone, business_context) VALUES (1, 'Primary', '+380000000001', 'event_genix'),
            (2, 'Duplicate', '+380000000001', 'event_genix'), (3, 'Other business', '+380000000001', 'dar');
        INSERT INTO lead_customer_links VALUES (10, 2, 10, 'event_genix', 'customer_card', '{}');
    `);
    // Rows start exactly as the original backfill wrote them.
    await applyMigrations(pool, ['270_', '282_', '372_', '373_', '519_']);
    return pool;
}

const syncLeadChildren = (pool, customerId, children, context = 'event_genix', leadId = 10) => replaceCustomerChildren(customerId, children, context, {
    sourceKind: 'lead_celebrant', sourceLeadId: leadId, source: 'leads.celebrants', sortOrderBase: 10
}, { pool });
const childIds = async (pool, customerId, context = 'event_genix') => Object.fromEntries(
    (await listCustomerChildren(customerId, context, { pool })).map(child => [child.name, String(child.id)])
);

const editCardChildren = (options, customerId, children) => replaceCustomerChildren(customerId, children, 'event_genix', {
    sourceKind: 'customer_api', source: 'customers.update', requireName: true, replaceAllForCustomer: true
}, options);

test('a child keeps its id through lead syncs, a customer merge and a foreign business (real table)', { timeout: 60000 }, async t => {
    const pool = await createChildrenDatabase(t);
    // Stands for any history that points at a child.
    await pool.query('CREATE TABLE child_history (child_id BIGINT REFERENCES customer_children(id) ON DELETE RESTRICT)');

    const sync = (...args) => syncLeadChildren(pool, ...args);
    const ids = (...args) => childIds(pool, ...args);
    const a = { name: 'Fixture A', birthday: '2018-01-02' };
    const b = { name: 'Fixture B' };
    const original = await ids(2);
    assert.equal(Object.keys(original).length, 2);
    await pool.query('INSERT INTO child_history SELECT id FROM customer_children');

    await sync(2, [a, b]);
    await sync(2, [{ ...b, birthday: '2020-03-04' }, a]);
    assert.deepEqual(await ids(2), original);

    await sync(3, [a], 'dar', 20);
    const foreign = (await pool.query('SELECT * FROM customer_children WHERE customer_id = 3')).rows;
    // The same lead and customer numbers under another business must match nothing.
    await sync(3, [], 'event_genix', 20);
    await sync(2, [], 'dar', 10);
    assert.deepEqual((await pool.query('SELECT * FROM customer_children WHERE customer_id = 3')).rows, foreign);
    assert.deepEqual(await ids(2), original);

    await mergeCustomers(pool, 1, 2, 'event_genix');
    assert.deepEqual(await ids(1), original, 'merge moves the same children');
    assert.deepEqual(await ids(2), {});
    await sync(1, [a, { ...b, birthday: '2020-03-04' }, { name: 'Fixture C' }]);
    const merged = await ids(1);
    assert.equal(merged['Fixture A'], original['Fixture A']);
    assert.equal(merged['Fixture B'], original['Fixture B']);
    assert.equal(Object.keys(merged).length, 3);

    await sync(1, [a, { ...b, birthday: '2020-03-04' }]);
    assert.deepEqual(await ids(1), original, 'only the child gone from the lead is removed');

    await Promise.all(Array.from({ length: 4 }, () => sync(1, [a, { ...b, birthday: '2020-03-04' }])));
    assert.deepEqual(await ids(1), original, 'parallel syncs do not duplicate or renumber');

    // Edited on the card: one row, same id, the edit survives the next lead saves.
    await replaceCustomerChildren(1, [{ id: Number(original['Fixture A']), name: 'Fixture Edited', birthday: '2018-01-02' }, { id: Number(original['Fixture B']), name: 'Fixture B', birthday: '2020-03-04' }],
        'event_genix', { sourceKind: 'customer_api', source: 'customers.update', requireName: true, replaceAllForCustomer: true }, { pool });
    await sync(1, [a, { ...b, birthday: '2020-03-04' }]);
    assert.deepEqual(await ids(1), { 'Fixture Edited': original['Fixture A'], 'Fixture B': original['Fixture B'] });
});

test('a child in an education group or attendance stays when the lead drops it (real tables)', { timeout: 60000 }, async t => {
    const pool = await createChildrenDatabase(t);
    const sync = children => syncLeadChildren(pool, 2, children);
    const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(letter => ({ name: 'Fixture ' + letter }));
    await sync([a, b, c, d]);
    const before = await childIds(pool, 2);
    await pool.query(`INSERT INTO bookings VALUES ('lesson', 2, 'event_genix');
        INSERT INTO education_groups (id, business_context, name, capacity) VALUES (1, 'event_genix', 'Fixture group', 10)`);
    await pool.query("INSERT INTO education_group_members (business_context, group_id, child_id, start_date) VALUES ('event_genix', 1, $1, '2026-01-01')", [before['Fixture B']]);
    await pool.query("INSERT INTO education_attendance (business_context, booking_id, group_id, child_id, lesson_date) VALUES ('event_genix', 'lesson', 1, $1, '2026-01-02')", [before['Fixture C']]);

    await sync([a]);
    const { 'Fixture D': removed, ...kept } = before;
    assert.ok(removed);
    assert.deepEqual(await childIds(pool, 2), kept);
    assert.equal((await pool.query('SELECT 1 FROM education_group_members')).rowCount, 1);
    await sync([a, b]);
    assert.deepEqual(await childIds(pool, 2), kept, 'a returned child gets the same row back');
});

test('removing children on the card: education is explained, a removal survives lead saves and a merge (real tables)', { timeout: 60000 }, async t => {
    const pool = await createChildrenDatabase(t);
    const [a, b] = ['A', 'B'].map(letter => ({ name: 'Fixture ' + letter }));
    await syncLeadChildren(pool, 2, [a, b]);
    const before = await childIds(pool, 2);
    await pool.query(`INSERT INTO education_groups (id, business_context, name, capacity) VALUES (1, 'event_genix', 'Fixture group', 10)`);
    await pool.query("INSERT INTO education_group_members (business_context, group_id, child_id, start_date) VALUES ('event_genix', 1, $1, '2026-01-01')", [before['Fixture B']]);

    await assert.rejects(editCardChildren({ pool }, 2, [{ ...a, note: 'edited' }]), error => error.status === 409
        && error.code === 'CUSTOMER_CHILD_IN_USE' && error.details.childId === Number(before['Fixture B']) && /«Fixture B»/.test(error.message));
    assert.deepEqual(await childIds(pool, 2), before);
    assert.equal((await pool.query('SELECT 1 FROM customer_child_removals')).rowCount, 0);

    await editCardChildren({ pool }, 2, [b]);
    await syncLeadChildren(pool, 2, [a, b]);
    const { 'Fixture B': kept } = before;
    assert.deepEqual(await childIds(pool, 2), { 'Fixture B': kept });
    await mergeCustomers(pool, 1, 2, 'event_genix');
    await syncLeadChildren(pool, 1, [a, b]);
    assert.deepEqual(await childIds(pool, 1), { 'Fixture B': kept });

    // The lead renames the grouped child: the row stays for review, the new name gets its own.
    await syncLeadChildren(pool, 1, [a, { name: 'Fixture Bb' }]);
    const renamed = await listCustomerChildren(1, 'event_genix', { pool });
    assert.deepEqual(renamed.map(row => [row.name, row.needsReview]), [['Fixture B', true], ['Fixture Bb', false]]);
    assert.equal(String(renamed[0].id), kept);
});

test('parallel saves neither duplicate a child nor block each other (real tables)', { timeout: 60000 }, async t => {
    const pool = await createChildrenDatabase(t);
    const child = { name: 'Fixture A', birthday: '2018-01-02' };
    await Promise.all(Array.from({ length: 6 }, () => syncLeadChildren(pool, 1, [child])));
    assert.equal((await listCustomerChildren(1, 'event_genix', { pool })).length, 1);

    // The card holds the customer first; the lead save updates the customer last.
    await syncLeadChildren(pool, 2, [child]);
    const [card, lead] = [await pool.connect(), await pool.connect()];
    try {
        await card.query('BEGIN');
        await lead.query('BEGIN');
        await card.query('SELECT phone FROM customers WHERE id = 2 FOR UPDATE');
        const leadSave = replaceCustomerChildren(2, [child], 'event_genix', { sourceKind: 'lead_celebrant', sourceLeadId: 10 }, { client: lead })
            .then(() => lead.query("UPDATE customers SET child_name = 'Fixture A' WHERE id = 2"))
            .then(() => lead.query('COMMIT'));
        await new Promise(resolve => setTimeout(resolve, 300));
        const cardSave = editCardChildren({ client: card }, 2, [{ ...child, note: 'card' }]).then(() => card.query('COMMIT'));
        const results = await Promise.allSettled([leadSave, cardSave]);
        assert.deepEqual(results.map(result => result.reason?.code || result.status), ['fulfilled', 'fulfilled']);
    } finally {
        await Promise.all([card, lead].map(client => client.query('ROLLBACK').catch(() => {})));
        card.release();
        lead.release();
    }
    const saved = await listCustomerChildren(2, 'event_genix', { pool });
    assert.deepEqual(saved.map(row => [row.name, row.note]), [['Fixture A', 'card']]);
});

test('promo code uses block a merge instead of moving, and nobody else is blocked (real table)', { timeout: 60000 }, async t => {
    const pool = await createChildrenDatabase(t);
    await pool.query(`CREATE TABLE discount_codes (id SERIAL PRIMARY KEY, code TEXT);
        INSERT INTO discount_codes (code) VALUES ('FIXTURE')`);
    const migration = fs.readFileSync(path.join(__dirname, '../../db/migrations/514_promotion_rules.sql'), 'utf8');
    await pool.query(migration.match(/CREATE TABLE IF NOT EXISTS promotion_uses \([\s\S]*?\n\);/)[0]);
    const addUse = customerId => pool.query(`INSERT INTO promotion_uses
        (business_context, kind, reference, rule_id, customer_id, state, source_name, original_minor, discount_minor, offer)
        VALUES ('event_genix', 'booking', 'fixture-' || $1::int, 1, $1::int, 'paid', 'Fixture', 1000, 100, '{}')`, [customerId]);
    const uses = async () => (await pool.query('SELECT * FROM promotion_uses ORDER BY id')).rows;

    await addUse(2);
    const before = await uses();
    await assert.rejects(mergeCustomers(pool, 1, 2, 'event_genix'),
        error => error.blockers?.some(row => row.code === 'CUSTOMER_MERGE_PROTECTED_HISTORY'));
    assert.deepEqual(await uses(), before);

    await pool.query('DELETE FROM promotion_uses');
    await addUse(1);
    const primaryUses = await uses();
    await mergeCustomers(pool, 1, 2, 'event_genix');
    assert.deepEqual(await uses(), primaryUses, 'uses of the kept card are neither lost nor doubled');
});
