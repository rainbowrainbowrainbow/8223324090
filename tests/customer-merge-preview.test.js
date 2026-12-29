'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { CUSTOMER_MERGE_RELATIONS, CustomerMergeError, validateMergeInput, mergeIdentities, customerProfileConflicts,
    readMergeSchema, publicCustomerMergePlan, previewCustomerMerge } = require('../services/customerMerge');

test('merge preview rejects malformed pairs and business contexts before acquiring a client', async () => {
    let connects = 0;
    const pool = { connect() { connects++; throw new Error('Unexpected client'); } };
    for (const value of [null, undefined, '', '1e2', ' 2', true, {}, [], 0, -2, 1.2, 'NaN', 2147483648]) {
        await assert.rejects(previewCustomerMerge(pool, 1, value, 'event_genix'), error => error.code === 'CUSTOMER_MERGE_INVALID_PAIR');
    }
    for (const context of ['all', 'park', '..', '', null]) {
        await assert.rejects(previewCustomerMerge(pool, 1, 2, context), error => error.code === 'CUSTOMER_MERGE_INVALID_CONTEXT');
    }
    await assert.rejects(previewCustomerMerge(pool, 1, 1, 'event_genix'), CustomerMergeError);
    assert.equal(connects, 0);
    assert.equal(validateMergeInput(1, 2, 'future_business').businessContext, 'future_business');
    assert.deepEqual(validateMergeInput('1', '2', 'dar'), { primaryId: 1, duplicateId: 2, businessContext: 'dar' });
});

test('profile review preserves channel identity and blocks conflicting or unsupported information', () => {
    const a = { channel: 'whatsapp', handle: '+380000000001' };
    const b = { channel: 'instagram', handle: 'fixture' };
    assert.deepEqual(mergeIdentities([a], [a, b]), [a, b]);
    assert.throws(() => mergeIdentities([a], [{ ...a, verified: true }]), /різні дані/);
    assert.throws(() => mergeIdentities([], [{}]), /уточнення/);
    assert.throws(() => mergeIdentities({}, []), /уточнення/);
    assert.throws(() => mergeIdentities([], Array.from({ length: 13 }, (_, n) => ({ channel: 'email', handle: 'fixture' + n }))), /12/);
    assert.deepEqual(customerProfileConflicts({ phone: '+380 (00) 01', instagram: '@Fixture' }, { phone: '3800001', instagram: 'fixture' }), []);
    assert.ok(customerProfileConflicts({ phone: '100' }, { phone: '200' }).some(row => row.code === 'CUSTOMER_MERGE_CONTACT_CONFLICT'));
    assert.ok(customerProfileConflicts({}, { custom_note: 'Keep this' }).some(row => row.code === 'CUSTOMER_MERGE_PROFILE_FIELD_UNSUPPORTED'));
});

test('schema review recognizes typed references and refuses unknown or noncanonical foreign keys', async () => {
    const client = { async query(sql) {
        if (sql.includes('information_schema')) return { rows: [
            { table_name: 'unknown_jobs', columns: ['id', 'source_entity_type', 'source_entity_id'] },
            { table_name: 'view_customers', columns: ['id', 'customer_id'] }
        ] };
        if (sql.includes('pg_constraint')) return { rows: [
            { schema_name: 'public', table_name: 'bookings', columns: ['customer_id'], referenced_columns: ['id'] },
            { schema_name: 'public', table_name: 'customer_tags', columns: ['customer_id'], referenced_columns: ['legacy_id'] }
        ] };
        return { rows: [{ relkind: sql && arguments[1][0].includes('view') ? 'v' : 'r' }] };
    } };
    const schema = await readMergeSchema(client);
    assert.deepEqual(schema.unknown, ['customer_tags', 'unknown_jobs']);
    assert.deepEqual([...schema.customerForeignKeys], ['bookings']);
});

test('successful review is never exposed as permission to merge and hides financial values', () => {
    const plan = { primary: { id: 1, name: 'Fixture', total_spent: 987654 }, duplicate: { id: 2, name: 'Fixture', notes: 'private', total_spent: 123456 },
        input: { businessContext: 'dar' }, blockers: [], references: [
            { table: 'bookings', label: 'Бронювання', mode: 'transfer', duplicate_count: 2 },
            { table: 'certificates', label: 'Захищені записи', mode: 'protected', duplicate_count: 1 }
        ] };
    const result = publicCustomerMergePlan(plan);
    assert.equal(result.canMerge, false);
    assert.equal(result.changesPerformed, false);
    assert.equal(result.reviewPassed, true);
    assert.equal(result.records.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /987654|123456|private|certificates/);
    assert.equal('previewKey' in result, false);
});

test('preview rolls back failures, uses PostgreSQL read-only transaction and releases its client', async () => {
    const queries = [];
    let released = 0;
    const client = { async query(sql) {
        queries.push(sql);
        if (sql.includes('SELECT * FROM customers')) throw Object.assign(new Error('Synthetic query failure'), { code: 'XX000' });
        return { rows: [] };
    }, release() { released++; } };
    await assert.rejects(previewCustomerMerge({ connect: async () => client }, 1, 2, 'event_genix'), /Synthetic/);
    assert.match(queries[0], /REPEATABLE READ READ ONLY/);
    assert.ok(queries.some(sql => sql.includes('lock_timeout')));
    assert.equal(queries.at(-1), 'ROLLBACK');
    assert.equal(released, 1);
    assert.ok(queries.every(sql => !/^(INSERT|UPDATE|DELETE|ALTER|DROP)\b/i.test(sql)));
});

// ---------- C-15 CUSTOMER-MERGE support ----------
const { CUSTOMER_MERGE_APPLY_ENABLED, mergedPrimaryProfile, mergeCustomers } = require('../services/customerMerge');

test('production blocker fields are supported: loyalty, birthday discount and archive columns', () => {
    const duplicate = { id: 2, phone: '0670000001', loyalty_tier_id: 3, birthday_discount_used: '2026-05-01', archived_at: '2026-12-01', archived_by: 7 };
    assert.deepEqual(customerProfileConflicts({ id: 1, phone: '+380670000001' }, duplicate), [], '0… equals +380… and the four columns are known');
    assert.ok(customerProfileConflicts({ id: 1, archived_at: '2026-12-01' }, { id: 2 }).some(row => row.code === 'CUSTOMER_MERGE_PRIMARY_ARCHIVED'));
});

test('«Це не дубль» marks (customer_id_low/high) are a known re-keyed reference, not an unknown FK', async () => {
    const client = { async query(sql) {
        if (sql.includes('information_schema')) return { rows: [
            { table_name: 'customer_duplicate_dismissals', columns: ['business_context', 'customer_id_high', 'customer_id_low', 'dismissed_at', 'dismissed_by'] }
        ] };
        if (sql.includes('pg_constraint')) return { rows: [
            { schema_name: 'public', table_name: 'customer_duplicate_dismissals', columns: ['customer_id_low'], referenced_columns: ['id'] },
            { schema_name: 'public', table_name: 'customer_duplicate_dismissals', columns: ['customer_id_high'], referenced_columns: ['id'] }
        ] };
        return { rows: [{ relkind: 'r' }] };
    } };
    const schema = await readMergeSchema(client);
    assert.deepEqual(schema.unknown, []);
    assert.deepEqual([...schema.customerForeignKeys], ['customer_duplicate_dismissals']);
});

test('merged profile fills only empty primary fields and appends notes', () => {
    const columns = new Set(['phone', 'instagram', 'source', 'lead_id', 'loyalty_tier_id', 'notes', 'social_identities',
        'birthday_discount_used', 'first_visit', 'child_name']);
    const primary = { name: 'A', phone: '+380670000001', instagram: '', notes: 'Перша', social_identities: [], loyalty_tier_id: null,
        birthday_discount_used: '2026-01-01', first_visit: '2025-05-01', child_name: null };
    const duplicate = { name: 'B', phone: '0670000001', instagram: 'fixture', notes: 'Друга', social_identities: [{ channel: 'instagram', handle: 'fixture' }],
        loyalty_tier_id: 2, birthday_discount_used: '2026-06-01', first_visit: '2024-01-01', lead_id: 5, child_name: 'Legacy' };
    const updates = mergedPrimaryProfile(primary, duplicate, columns);
    assert.deepEqual(updates, {
        instagram: 'fixture', lead_id: 5, loyalty_tier_id: 2, notes: 'Перша\n\nДруга',
        social_identities: [{ channel: 'instagram', handle: 'fixture' }],
        birthday_discount_used: '2026-06-01', first_visit: '2024-01-01'
    });
    assert.equal('name' in updates, false);
    assert.equal('phone' in updates, false);
    assert.equal('child_name' in updates, false, 'children move as rows, legacy fields are not copied');
    assert.deepEqual(mergedPrimaryProfile({ notes: 'Перша\n\nДруга' }, { notes: 'Друга' }, new Set(['notes'])), {});
});

test('merge apply stays switched off; the route answers 409 before any write', async () => {
    assert.equal(CUSTOMER_MERGE_APPLY_ENABLED, false);
    const route = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes', 'customers.js'), 'utf8');
    const start = route.indexOf("router.post('/:primaryId/merge'");
    const body = route.slice(start, route.indexOf('// v30.4: CUSTOMER JOURNEY', start));
    assert.ok(body.indexOf('if (!isCustomerMergeApplyEnabled())') < body.indexOf('mergeCustomers('));
    assert.match(body, /CUSTOMER_MERGE_DISABLED/);
});

test('merge apply validates the pair before a client and refuses a blocked review', async () => {
    let connects = 0;
    await assert.rejects(mergeCustomers({ connect() { connects++; } }, 1, 1, 'event_genix'), error => error.code === 'CUSTOMER_MERGE_INVALID_PAIR');
    assert.equal(connects, 0);
    const queries = [];
    let released = 0;
    const client = { async query(sql) {
        queries.push(sql);
        if (sql.includes('SELECT * FROM customers')) return { rows: [{ id: 1, phone: '100' }, { id: 2, phone: '200' }] };
        if (sql.includes('information_schema')) return { rows: [{ table_name: 'customers', columns: ['id', 'phone', 'archived_at'] }] };
        return { rows: [] };
    }, release() { released++; } };
    await assert.rejects(mergeCustomers({ connect: async () => client }, 1, 2, 'event_genix'),
        error => error.code === 'CUSTOMER_MERGE_BLOCKED' && error.blockers.some(row => row.code === 'CUSTOMER_MERGE_CONTACT_CONFLICT'));
    assert.equal(queries[0], 'BEGIN');
    assert.ok(queries.some(sql => /FOR UPDATE/.test(sql)));
    assert.equal(queries.at(-1), 'ROLLBACK');
    assert.ok(!queries.some(sql => /^\s*(UPDATE|DELETE|INSERT)\b/.test(sql)));
    assert.equal(released, 1);
});

test('every table that refers to a customer is known to the merge', () => {
    // One unknown table blocks every merge, so a new migration must also decide
    // in CUSTOMER_MERGE_RELATIONS what happens to its rows.
    const dbRoot = path.join(__dirname, '../db');
    const migrations = path.join(dbRoot, 'migrations');
    const sql = [path.join(dbRoot, 'index.js'), ...fs.readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()
        .map(name => path.join(migrations, name))].map(file => fs.readFileSync(file, 'utf8')).join('\n;\n')
        .replace(/--[^\n]*/g, '');
    const refersToCustomer = body => /\bcustomer_id\b\s+(?:int|bigint|text|varchar)/i.test(body)
        || /REFERENCES\s+(?:public\.)?customers\b/i.test(body)
        || (/\bsource_entity_type\b/i.test(body) && /\bsource_entity_id\b/i.test(body));
    const found = new Set();
    const pattern = /\b(CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?(?:public\.)?"?(\w+)"?([^;]*)/gi;
    for (const [, action, table, body] of sql.matchAll(pattern)) {
        if (/^DROP/i.test(action)) found.delete(table);
        else if (refersToCustomer(body)) found.add(table);
    }
    const known = new Set(CUSTOMER_MERGE_RELATIONS.map(relation => relation.table));
    assert.ok(found.size >= 15, 'the scan must still see the existing tables: ' + [...found].sort().join(', '));
    assert.deepEqual([...found].filter(table => !known.has(table)).sort(), []);
});
