const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    CustomerChildrenError,
    LEGACY_CHILD_FIELD_POLICY,
    CUSTOMER_CHILD_DISPLAY_POLICY,
    validateChildBirthday,
    normalizeChildInput,
    listCustomerChildren,
    replaceCustomerChildren,
    buildCustomerChildrenProjection,
    buildLegacyChildSnapshot,
    customerChildrenNameDisplay,
    customerChildrenBirthdayDisplay,
    customerChildrenFullDisplay,
    firstCustomerChild,
    mapCustomerChildRow
} = require('../services/customerChildren');

const ROOT = path.resolve(__dirname, '..');

test('customer child browser smoke command covers live create-detail-search-cleanup flow', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const smoke = fs.readFileSync(path.join(ROOT, 'tests', 'browser', 'customer-child-create-browser-smoke.js'), 'utf8');

    assert.match(pkg.scripts['test:browser:customer-child-create'], /customer-child-create-browser-smoke\.js/);
    assert.match(smoke, /CUSTOMER_CHILD_BROWSER_SMOKE_ALLOW_PRODUCTION/);
    assert.match(smoke, /#addCustomerBtn/);
    assert.match(smoke, /#editAddChildBtn/);
    assert.match(smoke, /#editChildName0/);
    assert.match(smoke, /#saveCustomerBtn/);
    assert.match(smoke, /#customerDetailModal:not\(\.hidden\) #customerDetailContent/);
    assert.match(smoke, /assertSearchContains/);
    assert.match(smoke, /assertSearchDeleted/);
    assert.ok(smoke.includes('no /api/customers 500 responses'));
});

test('customer_children migration is additive idempotent and preserves source data', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '270_customer_children.sql'), 'utf8');

    assert.match(sql, /MIGRATION_KIND:\s*mixed/);
    assert.match(sql, /SAFETY:\s*Additive customer_children table/i);
    assert.match(sql, /ROLLBACK:\s*Export customer_children/i);
    assert.match(sql, /DATA_SCOPE:\s*customers\.child_name\/customers\.child_birthday and explicit leads\.celebrants/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS customer_children/i);
    assert.match(sql, /source_payload\s+JSONB NOT NULL DEFAULT '\{\}'::jsonb/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_customer_children_business_customer/i);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_children_legacy_customer_unique/i);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_children_lead_celebrant_unique/i);
    assert.match(sql, /source_kind,\s*source_payload,\s*sort_order[\s\S]*'legacy_customer_child'/i);
    assert.match(sql, /source_kind,\s*source_payload,\s*sort_order[\s\S]*'lead_celebrant'/i);
    assert.match(sql, /'source_columns', jsonb_build_object\([\s\S]*'child_name'[\s\S]*'child_birthday'/i);
    assert.match(sql, /'original_child_name_preserved', true/i);
    assert.match(sql, /'birthday_rejected', lcn\.birthday_text IS NOT NULL AND lcn\.normalized_birthday IS NULL/i);
    assert.match(sql, /WHERE NOT EXISTS \(/i);
    assert.doesNotMatch(sql, /\bUPDATE\s+customers\b/i);
    assert.doesNotMatch(sql, /\bDELETE\s+FROM\s+customers\b/i);
    assert.doesNotMatch(sql, /make_date\([^)]*age/i);
});

test('customer child dietary tags migration is additive and does not backfill free text', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '282_customer_child_dietary_tags.sql'), 'utf8');

    assert.match(sql, /MIGRATION_KIND:\s*schema/i);
    assert.match(sql, /SAFETY:\s*Additive customer_children dietary fields/i);
    assert.match(sql, /OPERATOR_APPROVAL:\s*required/i);
    assert.match(sql, /ROLLBACK:\s*Export customer_children\.dietary_tags/i);
    assert.match(sql, /DATA_SCOPE:\s*No destructive data changes/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS dietary_tags TEXT\[\] NOT NULL DEFAULT ARRAY\[\]::TEXT\[\]/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS dietary_note TEXT/i);
    assert.match(sql, /customer_children_dietary_tags_count_check/i);
    assert.match(sql, /customer_children_dietary_note_length_check/i);
    assert.match(sql, /DROP CONSTRAINT IF EXISTS customer_children_has_data_check/i);
    assert.match(sql, /OR cardinality\(dietary_tags\) > 0/i);
    assert.match(sql, /OR NULLIF\(BTRIM\(COALESCE\(dietary_note, ''\)\), ''\) IS NOT NULL/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_customer_children_dietary_tags_gin/i);
    assert.doesNotMatch(sql, /\bUPDATE\b/i);
    assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i);
    assert.doesNotMatch(sql, /children?\.note/i);
});

test('legacy child fields policy keeps customer_children as canonical truth', () => {
    const policyDoc = fs.readFileSync(path.join(ROOT, 'docs', 'CUSTOMER_CHILDREN_LEGACY_FIELDS_POLICY_2026-06-23.md'), 'utf8');

    assert.equal(LEGACY_CHILD_FIELD_POLICY.canonicalTruth, 'customer_children');
    assert.equal(LEGACY_CHILD_FIELD_POLICY.mode, 'compatibility_snapshot_only');
    assert.deepEqual(LEGACY_CHILD_FIELD_POLICY.legacyFields, ['customers.child_name', 'customers.child_birthday']);
    assert.match(LEGACY_CHILD_FIELD_POLICY.allowedWriters.customerApi, /replaceCustomerChildren/);
    assert.match(LEGACY_CHILD_FIELD_POLICY.allowedWriters.leadSync, /all lead celebrants/);
    assert.match(LEGACY_CHILD_FIELD_POLICY.allowedWriters.bookingCreate, /creating a new customer/);
    assert.ok(LEGACY_CHILD_FIELD_POLICY.rules.some(rule => /must not overwrite multiple canonical children/i.test(rule)));
    assert.ok(LEGACY_CHILD_FIELD_POLICY.rules.some(rule => /never infer birthday from age/i.test(rule)));

    assert.match(policyDoc, /`customer_children` is the canonical source of truth/);
    assert.match(policyDoc, /compatibility snapshots only/);
    assert.match(policyDoc, /Forbidden Patterns/);
    assert.match(policyDoc, /Creating a fake birthday from age/);
});

test('customer child display policy defines placeholder and printable summary behavior', () => {
    const policyDoc = fs.readFileSync(path.join(ROOT, 'docs', 'CUSTOMER_CHILDREN_DISPLAY_POLICY_2026-06-23.md'), 'utf8');

    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.storageTruth, 'customer_children');
    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.surfaces.bulkMessageChildName, 'joined_compact_names');
    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.surfaces.bulkMessageChildBirthday, 'joined_compact_birthdays');
    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.surfaces.birthdayReminders, 'one_row_per_child_birthday');
    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.surfaces.banquetSummary, 'full_children_list_with_single_child_compat_celebrant');
    assert.equal(CUSTOMER_CHILD_DISPLAY_POLICY.surfaces.vcardBday, 'first_explicit_birthday_only');
    assert.match(policyDoc, /Bulk message `\{childName\}` \| Compact joined child names/);
    assert.match(policyDoc, /Birthday reminders\/greetings \| One row per child birthday/);
    assert.match(policyDoc, /Do not use first child as storage truth/);
});

test('customer closeout keeps duplicate merge disabled and booking legacy create ownership', () => {
    const customersRoute = fs.readFileSync(path.join(ROOT, 'routes', 'customers.js'), 'utf8');
    const bookingsRoute = fs.readFileSync(path.join(ROOT, 'routes', 'bookings.js'), 'utf8');
    const policyDoc = fs.readFileSync(path.join(ROOT, 'docs', 'CUSTOMER_CHILDREN_LEGACY_FIELDS_POLICY_2026-06-23.md'), 'utf8');

    const mergeStart = customersRoute.indexOf("router.post('/:primaryId/merge'");
    const mergeEnd = customersRoute.indexOf('// v30.4: CUSTOMER JOURNEY', mergeStart);
    assert.ok(mergeStart >= 0 && mergeEnd > mergeStart);
    const mergeRoute = customersRoute.slice(mergeStart, mergeEnd);
    assert.match(mergeRoute, /CUSTOMER_MERGE_DISABLED/);
    assert.doesNotMatch(mergeRoute, /pool\.connect|\.query\(|UPDATE|DELETE|INSERT/);
    assert.match(policyDoc, /duplicate merge \| Disabled in UI and API/);
    assert.match(policyDoc, /No data writes or child moves are allowed while merge is disabled/);

    assert.match(bookingsRoute, /INSERT INTO customers \(business_context, name, phone, instagram, child_name, child_birthday, source\)/);
    assert.doesNotMatch(bookingsRoute, /replaceCustomerChildren/);
    assert.doesNotMatch(bookingsRoute, /UPDATE customer_children/i);
    assert.match(policyDoc, /booking customer create \| Write `child_name` \/ `child_birthday` only when creating a brand-new customer/);
    assert.match(policyDoc, /Must not update an existing customer's canonical children from one booking legacy payload/);
});

test('customer children docs and QA artifacts keep UTF-8 child examples readable', () => {
    const relativeFiles = [
        'docs/CUSTOMER_CHILDREN_DATA_SAFETY_INVENTORY_2026-06-23.md',
        'docs/CUSTOMER_CHILDREN_MANUAL_QA_2026-06-23.md',
        'docs/CUSTOMER_CHILDREN_LEGACY_FIELDS_POLICY_2026-06-23.md',
        'docs/CUSTOMER_CHILDREN_DISPLAY_POLICY_2026-06-23.md',
        'docs/CUSTOMER_CHILDREN_INVENTORY_READONLY_2026-06-23.sql',
        'output/playwright/customer-children-manual-qa/harness.html',
        'tests/customer-children.test.js'
    ];
    const mojibakeMarkers = [
        '\u0420\u040e\u0420\u00b0\u0421\u20ac\u0420\u00b0',
        '\u0421\u0452\u0420\u0455\u0420\u0454\u0420\u0451'
    ];
    const readableExampleFiles = [];

    for (const relative of relativeFiles) {
        const fullPath = path.join(ROOT, relative);
        if (!fs.existsSync(fullPath)) {
            continue;
        }

        const content = fs.readFileSync(fullPath, 'utf8');
        const found = mojibakeMarkers.filter(marker => content.includes(marker));
        assert.deepEqual(found, [], `${relative} contains customer-children mojibake markers: ${found.join(', ')}`);

        if (content.includes('Саша 4 роки')) {
            readableExampleFiles.push(relative);
        }
    }

    assert.ok(readableExampleFiles.length >= 3, 'customer-children docs/QA should keep readable "Саша 4 роки" examples');
});

test('validateChildBirthday accepts only timezone-safe YYYY-MM-DD calendar dates', () => {
    assert.equal(validateChildBirthday('2019-05-20'), '2019-05-20');
    assert.equal(validateChildBirthday(''), null);
    assert.equal(validateChildBirthday(null), null);
    assert.throws(() => validateChildBirthday('20.05.2019'), CustomerChildrenError);
    assert.throws(() => validateChildBirthday('2019-02-29'), CustomerChildrenError);
});

test('mapCustomerChildRow keeps YYYY-MM-DD birthdays stable after reload mapping', () => {
    assert.equal(mapCustomerChildRow({ birthday: '2018-01-01T23:00:00.000Z' }).birthday, '2018-01-01');
    assert.equal(mapCustomerChildRow({ birthday: new Date(Date.UTC(2020, 2, 4, 0, 0, 0)) }).birthday, '2020-03-04');
});

test('normalizeChildInput preserves explicit fields without inventing birthday from age', () => {
    assert.deepEqual(normalizeChildInput({
        name: '  Sasha  ',
        birthday: '2019-05-20',
        ageSnapshot: '4',
        notes: '  note  ',
        dietaryTags: ['nuts', ' no_nuts ', 'lactose'],
        dietaryNote: '  no peanuts  '
    }), {
        name: 'Sasha',
        birthday: '2019-05-20',
        ageSnapshot: 4,
        note: 'note',
        dietaryTags: ['nuts', 'lactose'],
        dietaryNote: 'no peanuts'
    });

    assert.deepEqual(normalizeChildInput({ name: 'Mia', age: 5 }), {
        name: 'Mia',
        birthday: null,
        ageSnapshot: 5,
        note: null,
        dietaryTags: [],
        dietaryNote: null
    });
    assert.deepEqual(normalizeChildInput({ name: 'Age Only', ageSnapshot: 4 }), {
        name: 'Age Only',
        birthday: null,
        ageSnapshot: 4,
        note: null,
        dietaryTags: [],
        dietaryNote: null
    });
    assert.equal(normalizeChildInput({}), null);
    assert.throws(() => normalizeChildInput({ name: 'Mia', birthday: '2026-13-01' }), CustomerChildrenError);
    assert.throws(() => normalizeChildInput({ birthday: '2019-05-20' }, 0, { requireName: true }), CustomerChildrenError);
});

test('normalizeChildInput validates structured dietary fields separately from general child note', () => {
    assert.deepEqual(normalizeChildInput({
        name: 'Diet Child',
        note: 'seat near parent',
        dietary_tags: 'peanut; dairy_free; sugar_free; peanut',
        allergy_note: 'severe peanut allergy'
    }), {
        name: 'Diet Child',
        birthday: null,
        ageSnapshot: null,
        note: 'seat near parent',
        dietaryTags: ['peanuts', 'dairy', 'sugar'],
        dietaryNote: 'severe peanut allergy'
    });

    assert.deepEqual(normalizeChildInput({
        dietaryNote: 'only dietary detail'
    }), {
        name: null,
        birthday: null,
        ageSnapshot: null,
        note: null,
        dietaryTags: [],
        dietaryNote: 'only dietary detail'
    });

    assert.throws(
        () => normalizeChildInput({ name: 'Bad Tag', dietaryTags: ['***'] }),
        CustomerChildrenError
    );
    assert.throws(
        () => normalizeChildInput({ name: 'Too Many', dietaryTags: Array.from({ length: 21 }, (_, index) => `tag_${index}`) }),
        CustomerChildrenError
    );
});

test('buildLegacyChildSnapshot uses only explicit first-child compatibility data', () => {
    assert.deepEqual(buildLegacyChildSnapshot([
        { name: 'Anna', birthday: '2018-01-01', ageSnapshot: 8 },
        { name: 'Bohdan', birthday: '2019-02-03' },
        { name: 'Sofia', birthday: '2020-03-04' }
    ]), {
        childName: 'Anna',
        childBirthday: '2018-01-01'
    });

    assert.deepEqual(buildLegacyChildSnapshot([
        { name: 'Age Only', ageSnapshot: 4 }
    ]), {
        childName: 'Age Only',
        childBirthday: null
    });

    assert.deepEqual(buildLegacyChildSnapshot([
        { ageSnapshot: 4, note: 'legacy text said 4 years' },
        { name: 'Mia', birthday: '2019-05-20' }
    ]), {
        childName: 'Mia',
        childBirthday: '2019-05-20'
    });

    assert.deepEqual(buildLegacyChildSnapshot([], {
        childName: 'Legacy',
        childBirthday: '2017-07-08'
    }), {
        childName: 'Legacy',
        childBirthday: '2017-07-08'
    });
});

test('ambiguous legacy child text is projected as data, not as a fake birthday', () => {
    const children = buildCustomerChildrenProjection({
        id: 17,
        businessContext: 'event_genix',
        childName: 'Саша 4 роки',
        childBirthday: null
    }, []);

    assert.equal(children.length, 1);
    assert.equal(children[0].name, 'Саша 4 роки');
    assert.equal(children[0].birthday, null);
    assert.equal(children[0].ageSnapshot, null);
    assert.equal(children[0].sourceKind, 'legacy_customer_fields');
    assert.deepEqual(children[0].sourcePayload.source_table, 'customers');
});

test('buildCustomerChildrenProjection falls back to legacy customer fields only when canonical rows are missing', () => {
    const customer = {
        id: 12,
        businessContext: 'event_genix',
        leadId: 34,
        childName: 'Legacy Child',
        childBirthday: '2020-06-01'
    };

    assert.deepEqual(buildCustomerChildrenProjection(customer, []), [{
        id: null,
        businessContext: 'event_genix',
        customerId: 12,
        leadId: 34,
        bookingId: null,
        name: 'Legacy Child',
        birthday: '2020-06-01',
        ageSnapshot: null,
        note: null,
        sourceKind: 'legacy_customer_fields',
        sourcePayload: {
            source_table: 'customers',
            child_name: 'Legacy Child',
            child_birthday: '2020-06-01',
            fallback_projection: true
        },
        dietaryTags: [],
        dietaryNote: null,
        sortOrder: 0,
        createdAt: null,
        updatedAt: null,
        legacy: true
    }]);

    const canonical = buildCustomerChildrenProjection(customer, [{
        id: 7,
        business_context: 'event_genix',
        customer_id: 12,
        lead_id: 34,
        name: 'Canonical Child',
        birthday: '2019-01-02',
        age_snapshot: null,
        note: null,
        source_kind: 'lead_celebrant',
        source_payload: { source_table: 'leads' },
        sort_order: 10
    }]);
    assert.equal(canonical.length, 1);
    assert.equal(canonical[0].name, 'Canonical Child');
    assert.equal(canonical[0].sourceKind, 'lead_celebrant');
});

test('manual review rows supersede ambiguous legacy rows while preserving source payload audit', () => {
    const children = buildCustomerChildrenProjection({
        id: 12,
        businessContext: 'event_genix',
        childName: 'Sasha 4 years',
        childBirthday: null
    }, [
        {
            id: 7,
            business_context: 'event_genix',
            customer_id: 12,
            name: 'Sasha',
            birthday: null,
            age_snapshot: 4,
            source_kind: 'legacy_customer_child',
            source_payload: {
                source_columns: { child_name: 'Sasha 4 years', child_birthday: null },
                age_snapshot_from_name: true,
                original_child_name_preserved: true,
                manual_review: {
                    status: 'resolved',
                    superseded: true,
                    resolved_by: 5
                }
            },
            sort_order: 0
        },
        {
            id: 8,
            business_context: 'event_genix',
            customer_id: 12,
            name: 'Sasha',
            birthday: '2019-05-20',
            age_snapshot: 4,
            note: 'manual correction',
            source_kind: 'manual_review',
            source_payload: {
                copy_rule: 'manual_review_resolution',
                source_child_ids: [7],
                original_preserved_in_source_rows: true
            },
            sort_order: 100
        }
    ]);

    assert.equal(children.length, 1);
    assert.equal(children[0].name, 'Sasha');
    assert.equal(children[0].birthday, '2019-05-20');
    assert.equal(children[0].sourceKind, 'manual_review');

    const legacy = mapCustomerChildRow({
        id: 7,
        source_payload: {
            age_snapshot_from_name: true,
            manual_review: { superseded: true, status: 'resolved' }
        }
    });
    assert.equal(legacy.needsReview, true);
    assert.equal(legacy.superseded, true);
    assert.equal(legacy.manualReview.status, 'resolved');
});

test('customer children display helpers preserve multi-child projection for legacy consumers', () => {
    const children = buildCustomerChildrenProjection({
        id: 12,
        childName: 'Legacy',
        childBirthday: '2020-01-01'
    }, [
        { name: 'Anna', birthday: '2018-01-01', sort_order: 0 },
        { name: 'Bohdan', birthday: null, sort_order: 1 },
        { name: 'Sofia', birthday: '2020-03-04', sort_order: 2 }
    ]);

    assert.equal(firstCustomerChild(children).name, 'Anna');
    assert.equal(customerChildrenNameDisplay(children), 'Anna, Bohdan, Sofia');
    assert.equal(customerChildrenBirthdayDisplay(children), '2018-01-01, 2020-03-04');
    assert.equal(customerChildrenFullDisplay(children), 'Anna (2018-01-01), Bohdan, Sofia (2020-03-04)');
    assert.equal(customerChildrenNameDisplay(children, { limit: 2 }), 'Anna, Bohdan +1');
    assert.equal(customerChildrenFullDisplay(children, { limit: 2 }), 'Anna (2018-01-01), Bohdan +1');
});

test('listCustomerChildren maps canonical rows and falls back cleanly when storage is absent', async () => {
    const db = {
        async query(text, params) {
            assert.match(text, /FROM customer_children/);
            assert.deepEqual(params, [12, 'event_genix']);
            return {
                rows: [{
                    id: 1,
                    business_context: 'event_genix',
                    customer_id: 12,
                    lead_id: 34,
                    booking_id: null,
                    name: 'Anna',
                    birthday: '2018-03-04',
                    age_snapshot: 6,
                    note: 'prefers cake',
                    dietary_tags: ['dairy'],
                    dietary_note: 'no cold milk',
                    source_kind: 'lead_celebrant',
                    source_payload: { source_table: 'leads' },
                    sort_order: 10,
                    created_at: '2026-06-23T10:00:00.000Z',
                    updated_at: '2026-06-23T10:00:00.000Z'
                }]
            };
        }
    };

    const rows = await listCustomerChildren(12, 'event_genix', { db });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Anna');
    assert.equal(rows[0].birthday, '2018-03-04');
    assert.equal(rows[0].ageSnapshot, 6);
    assert.deepEqual(rows[0].dietaryTags, ['dairy']);
    assert.equal(rows[0].dietaryNote, 'no cold milk');

    const missingDb = {
        async query() {
            const err = new Error('relation "customer_children" does not exist');
            err.code = '42P01';
            throw err;
        }
    };
    assert.deepEqual(await listCustomerChildren(12, 'event_genix', { db: missingDb }), []);
});

test('replaceCustomerChildren validates children before writing', async () => {
    let called = false;
    const db = {
        async query() {
            called = true;
        }
    };
    await assert.rejects(
        () => replaceCustomerChildren(12, [{ name: 'Bad Date', birthday: '2026-99-99' }], 'event_genix', {}, { db }),
        CustomerChildrenError
    );
    assert.equal(called, false);
});

test('replaceCustomerChildren uses a provided pg transaction client directly', async () => {
    const calls = [];
    const savedRows = [];
    const client = {
        connect() {
            throw new Error('transaction client must not be used as a pool');
        },
        async query(text, params = []) {
            calls.push({ text, params });
            if (/SELECT id FROM customers[\s\S]*FOR NO KEY UPDATE/i.test(text)) return { rows: [{ id: params[0] }] };
            if (/FROM customer_child_removals/i.test(text)) return { rows: [] };
            if (/SET source_kind = \$4, source_payload/i.test(text)) return { rows: [], rowCount: 0 };
            if (/DELETE FROM customer_children[\s\S]*AND source_kind = \$3/i.test(text)) {
                assert.deepEqual(params, [321, 'event_genix', 'legacy_customer_child']);
                savedRows.length = 0;
                return { rows: [], rowCount: 0 };
            }
            if (/INSERT INTO customer_children/i.test(text)) {
                savedRows.push({
                    id: savedRows.length + 1,
                    business_context: params[0],
                    customer_id: params[1],
                    lead_id: params[2],
                    booking_id: params[3],
                    name: params[4],
                    birthday: params[5],
                    age_snapshot: params[6],
                    note: params[7],
                    source_kind: params[8],
                    source_payload: JSON.parse(params[9]),
                    sort_order: params[10],
                    dietary_tags: params[11],
                    dietary_note: params[12]
                });
                return { rows: [], rowCount: 1 };
            }
            if (/FROM customer_children/i.test(text)) {
                return { rows: savedRows.slice() };
            }
            throw new Error(`unexpected query: ${text}`);
        }
    };

    const result = await replaceCustomerChildren(
        321,
        [{ name: 'QA Child', dietaryTags: ['nuts'], dietaryNote: 'no peanuts' }],
        'event_genix',
        {
            sourceKind: 'legacy_customer_child',
            source: 'customers.create',
            copyRule: 'legacy_customer_fields_payload'
        },
        { client }
    );

    assert.equal(result.length, 1);
    assert.equal(result[0].name, 'QA Child');
    assert.deepEqual(result[0].dietaryTags, ['nuts']);
    assert.equal(result[0].dietaryNote, 'no peanuts');
    assert.ok(!calls.some(call => /^\s*BEGIN\b|\bCOMMIT\b|\bROLLBACK\b/i.test(call.text)));
});

test('replaceCustomerChildren replaces customer truth and returns all saved children', async () => {
    const calls = [];
    const savedRows = [];
    const db = {
        async query(text, params = []) {
            calls.push({ text, params });
            if (/SELECT id FROM customers[\s\S]*FOR NO KEY UPDATE/i.test(text)) return { rows: [{ id: params[0] }] };
            if (/FROM customer_child_removals/i.test(text)) return { rows: [] };
            if (/SET source_kind = \$4, source_payload/i.test(text)) return { rows: [], rowCount: 0 };
            if (/INSERT INTO customer_children/i.test(text)) {
                savedRows.push({
                    id: savedRows.length + 1,
                    business_context: params[0],
                    customer_id: params[1],
                    lead_id: params[2],
                    booking_id: params[3],
                    name: params[4],
                    birthday: params[5],
                    age_snapshot: params[6],
                    note: params[7],
                    source_kind: params[8],
                    source_payload: JSON.parse(params[9]),
                    sort_order: params[10]
                });
                return { rows: [], rowCount: 1 };
            }
            if (/FROM customer_children/i.test(text)) {
                return {
                    rows: savedRows
                        .slice()
                        .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id))
                };
            }
            throw new Error(`unexpected query: ${text}`);
        }
    };

    const result = await replaceCustomerChildren(
        12,
        [
            { name: 'Anna', birthday: '2018-01-01', ageSnapshot: 8 },
            { name: 'Bohdan', birthday: null, ageSnapshot: '6', note: 'allergy note' },
            { name: 'Sofia', birthday: '2020-03-04' }
        ],
        'event_genix',
        {
            sourceKind: 'customer_api',
            source: 'customers.test',
            copyRule: 'explicit_children_payload',
            requireName: true,
            replaceAllForCustomer: true
        },
        { db }
    );

    assert.equal(result.length, 3);
    assert.deepEqual(result.map(child => child.name), ['Anna', 'Bohdan', 'Sofia']);
    // Rows are removed by id only; a blanket delete would erase review history.
    assert.ok(!calls.some(call => /DELETE FROM customer_children/i.test(call.text)));
    assert.equal(calls.filter(call => /INSERT INTO customer_children/i.test(call.text)).length, 3);
});

test('replaceCustomerChildren can replace only one source without truncating explicit rows', async () => {
    const calls = [];
    const savedRows = [
        {
            id: 1,
            business_context: 'event_genix',
            customer_id: 12,
            name: 'Anna',
            birthday: '2018-01-01',
            age_snapshot: 8,
            note: null,
            source_kind: 'customer_api',
            source_payload: {},
            sort_order: 0
        },
        {
            id: 2,
            business_context: 'event_genix',
            customer_id: 12,
            name: 'Old Legacy',
            birthday: null,
            age_snapshot: null,
            note: null,
            source_kind: 'legacy_customer_child',
            source_payload: {},
            sort_order: 0
        }
    ];
    const db = {
        async query(text, params = []) {
            calls.push({ text, params });
            if (/SELECT id FROM customers[\s\S]*FOR NO KEY UPDATE/i.test(text)) return { rows: [{ id: params[0] }] };
            if (/FROM customer_child_removals/i.test(text)) return { rows: [] };
            if (/SET source_kind = \$4, source_payload/i.test(text)) return { rows: [], rowCount: 0 };
            if (/DELETE FROM customer_children[\s\S]*AND source_kind = \$3/i.test(text)) {
                assert.deepEqual(params, [12, 'event_genix', 'legacy_customer_child']);
                for (let index = savedRows.length - 1; index >= 0; index--) {
                    if (savedRows[index].source_kind === params[2]) savedRows.splice(index, 1);
                }
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO customer_children/i.test(text)) {
                savedRows.push({
                    id: savedRows.length + 1,
                    business_context: params[0],
                    customer_id: params[1],
                    lead_id: params[2],
                    booking_id: params[3],
                    name: params[4],
                    birthday: params[5],
                    age_snapshot: params[6],
                    note: params[7],
                    source_kind: params[8],
                    source_payload: JSON.parse(params[9]),
                    sort_order: params[10]
                });
                return { rows: [], rowCount: 1 };
            }
            if (/FROM customer_children/i.test(text)) {
                return {
                    rows: savedRows
                        .slice()
                        .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id))
                };
            }
            throw new Error(`unexpected query: ${text}`);
        }
    };

    const result = await replaceCustomerChildren(
        12,
        [{ name: 'New Legacy', birthday: null }],
        'event_genix',
        {
            sourceKind: 'legacy_customer_child',
            source: 'customers.test',
            copyRule: 'legacy_customer_fields_payload'
        },
        { db }
    );

    assert.ok(calls.some(call => /AND source_kind = \$3/i.test(call.text)));
    assert.deepEqual(result.map(child => child.name), ['Anna', 'New Legacy']);
});

test('replaceCustomerChildren can scope lead celebrant replacement to one lead', async () => {
    const calls = [];
    const savedRows = [
        {
            id: 1,
            business_context: 'event_genix',
            customer_id: 12,
            lead_id: 34,
            name: 'Old Lead Child',
            birthday: null,
            age_snapshot: null,
            note: null,
            source_kind: 'lead_celebrant',
            source_payload: { source_lead_id: 34 },
            sort_order: 10
        },
        {
            id: 2,
            business_context: 'event_genix',
            customer_id: 12,
            lead_id: 35,
            name: 'Other Lead Child',
            birthday: null,
            age_snapshot: null,
            note: null,
            source_kind: 'lead_celebrant',
            source_payload: { source_lead_id: 35 },
            sort_order: 10
        },
        {
            id: 3,
            business_context: 'event_genix',
            customer_id: 12,
            lead_id: null,
            name: 'Manual Child',
            birthday: null,
            age_snapshot: null,
            note: null,
            source_kind: 'customer_api',
            source_payload: {},
            sort_order: 0
        }
    ];
    const db = {
        async query(text, params = []) {
            calls.push({ text, params });
            if (/SELECT id FROM customers[\s\S]*FOR NO KEY UPDATE/i.test(text)) return { rows: [{ id: params[0] }] };
            if (/FROM customer_child_removals/i.test(text)) return { rows: [] };
            if (/SET source_kind = \$4, source_payload/i.test(text)) return { rows: [], rowCount: 0 };
            if (/DELETE FROM customer_children[\s\S]*AND source_kind = \$3[\s\S]*AND lead_id = \$4/i.test(text)) {
                assert.deepEqual(params, [12, 'event_genix', 'lead_celebrant', 34]);
                for (let index = savedRows.length - 1; index >= 0; index--) {
                    if (savedRows[index].source_kind === params[2] && savedRows[index].lead_id === params[3]) {
                        savedRows.splice(index, 1);
                    }
                }
                return { rows: [], rowCount: 1 };
            }
            if (/INSERT INTO customer_children/i.test(text)) {
                savedRows.push({
                    id: savedRows.length + 1,
                    business_context: params[0],
                    customer_id: params[1],
                    lead_id: params[2],
                    booking_id: params[3],
                    name: params[4],
                    birthday: params[5],
                    age_snapshot: params[6],
                    note: params[7],
                    source_kind: params[8],
                    source_payload: JSON.parse(params[9]),
                    sort_order: params[10]
                });
                return { rows: [], rowCount: 1 };
            }
            if (/FROM customer_children/i.test(text)) {
                return {
                    rows: savedRows
                        .slice()
                        .sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id))
                };
            }
            throw new Error(`unexpected query: ${text}`);
        }
    };

    const result = await replaceCustomerChildren(
        12,
        [{ name: 'New Lead Child', birthday: '2019-01-02' }],
        'event_genix',
        {
            sourceKind: 'lead_celebrant',
            sourceLeadId: 34,
            source: 'leads.celebrants',
            sortOrderBase: 10,
            sourcePayload: { lead_celebrants: [{ name: 'New Lead Child' }] }
        },
        { db }
    );

    assert.ok(calls.some(call => /AND lead_id = \$4/i.test(call.text)));
    assert.deepEqual(result.map(child => child.name), ['Manual Child', 'Other Lead Child', 'New Lead Child']);
    const newChild = result.find(child => child.name === 'New Lead Child');
    assert.equal(newChild.leadId, 34);
    assert.deepEqual(newChild.sourcePayload.lead_celebrants, [{ name: 'New Lead Child' }]);
});


test('CLOSE child DATE preserves driver-parsed civil days across runtime timezones', () => {
    const {spawnSync}=require('node:child_process');
    const program=`const assert=require('node:assert/strict');const {mapCustomerChildRow,buildLegacyChildSnapshot}=require('./services/customerChildren');const parse=require('pg-types').getTypeParser(1082,'text');for(const day of ['2020-05-14','2024-02-29','2026-03-29','2026-10-25','2026-12-31','2027-01-01']){const birthday=parse(day);const row=mapCustomerChildRow({id:1,customer_id:2,name:'Synthetic child',birthday});assert.equal(row.birthday,day);assert.equal(buildLegacyChildSnapshot([row]).childBirthday,day);}`;
    for(const TZ of ['Europe/Kyiv','UTC','America/New_York']){const r=spawnSync(process.execPath,['-e',program],{cwd:ROOT,env:{...process.env,TZ},encoding:'utf8',windowsHide:true});assert.equal(r.status,0,TZ+': '+r.stderr);}
});

// Minimal customer_children table: ids grow like BIGSERIAL and are never reused.
function childIdTable(initial = []) {
    let rows = initial.map((row, index) => ({
        id: index + 1, business_context: 'event_genix', customer_id: 12, lead_id: 34, booking_id: null,
        name: null, birthday: null, age_snapshot: null, note: null, source_kind: 'lead_celebrant',
        source_payload: {}, sort_order: 10 + index, dietary_tags: [], dietary_note: null, ...row
    }));
    let nextId = rows.reduce((max, row) => Math.max(max, row.id), 0) + 1;
    let removals = [];
    let nextRemovalId = 1;
    return {
        rows: () => rows,
        removals: () => removals,
        async query(text, params = []) {
            const inScope = row => row.customer_id === params[0] && row.business_context === params[1];
            if (/INSERT INTO customer_child_removals/i.test(text)) {
                removals.push({
                    id: nextRemovalId++, business_context: params[0], customer_id: params[1], lead_id: params[2],
                    source_child: JSON.parse(params[3]), card_child: JSON.parse(params[4])
                });
                return { rows: [] };
            }
            if (/DELETE FROM customer_child_removals/i.test(text)) {
                removals = removals.filter(row => !(inScope(row) && params[2].includes(row.id)));
                return { rows: [] };
            }
            if (/FROM customer_child_removals/i.test(text)) {
                return { rows: removals.filter(row => inScope(row) && row.lead_id === params[2]) };
            }
            if (/^\s*DELETE FROM customer_children/i.test(text)) {
                if (/id = ANY/.test(text)) {
                    rows = rows.filter(row => !(inScope(row) && params[2].map(Number).includes(row.id)));
                    return { rows: [] };
                }
                const byLead = /lead_id = \$4/.test(text);
                const keep = /<> ALL/.test(text) ? params[params.length - 1].map(Number) : [];
                rows = rows.filter(row => !(inScope(row) && row.source_kind === params[2]
                    && (!byLead || row.lead_id === params[3]) && !keep.includes(row.id)));
            } else if (/^\s*UPDATE customer_children\s+SET source_kind = \$4/i.test(text)) {
                const row = rows.find(item => item.id === Number(params[0]) && item.customer_id === params[1] && item.business_context === params[2]);
                if (row) Object.assign(row, { source_kind: params[3], source_payload: JSON.parse(params[4]) });
            } else if (/^\s*UPDATE customer_children/i.test(text)) {
                const row = rows.find(item => item.id === Number(params[0])
                    && item.customer_id === params[1] && item.business_context === params[2]);
                assert.ok(row, 'an update must target a row of the same customer and business');
                const byCard = /source_kind = \$8/.test(text);
                Object.assign(row, {
                    name: params[3], birthday: params[4], age_snapshot: params[5], note: params[6],
                    ...(byCard ? { source_kind: params[7], source_payload: JSON.parse(params[8]) }
                        : { source_payload: JSON.parse(params[7]), sort_order: params[8] }),
                    dietary_tags: params[9], dietary_note: params[10]
                });
            } else if (/^\s*INSERT INTO customer_children/i.test(text)) {
                rows.push({
                    id: nextId++, business_context: params[0], customer_id: params[1], lead_id: params[2],
                    booking_id: params[3], name: params[4], birthday: params[5], age_snapshot: params[6],
                    note: params[7], source_kind: params[8], source_payload: JSON.parse(params[9]),
                    sort_order: params[10], dietary_tags: params[11], dietary_note: params[12]
                });
            } else if (/FROM customer_children/i.test(text)) {
                return { rows: rows.filter(inScope).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id) };
            }
            return { rows: [] };
        }
    };
}

const syncLead = (db, children, overrides = {}) => replaceCustomerChildren(12, children, 'event_genix', {
    sourceKind: 'lead_celebrant', sourceLeadId: 34, source: 'leads.celebrants', sortOrderBase: 10, ...overrides
}, { db });
const idByName = db => Object.fromEntries(db.rows().map(row => [row.name, row.id]));

test('repeated lead sync keeps child ids and follows a child when the list is reordered', async () => {
    const db = childIdTable();
    const anna = { name: 'Anna', birthday: '2018-01-02' };
    const bohdan = { name: 'Bohdan', birthday: '2020-03-04' };
    await syncLead(db, [anna, bohdan]);
    const before = idByName(db);
    await syncLead(db, [anna, bohdan]);
    assert.deepEqual(idByName(db), before);
    await syncLead(db, [bohdan, { name: 'Vira' }, anna]);
    assert.deepEqual(idByName(db), { ...before, Vira: 3 });
    assert.deepEqual(db.rows().slice().sort((a, b) => a.sort_order - b.sort_order).map(row => row.name), ['Bohdan', 'Vira', 'Anna']);
});

test('lead sync keeps the id through a birthday correction, a spelling variant and a filled-in name', async () => {
    const db = childIdTable([
        { name: 'Anna', birthday: '2018-01-02' },
        { name: "Fixture Mar'yana", birthday: '2020-03-04' },
        { age_snapshot: 5 }
    ]);
    await syncLead(db, [
        { name: 'anna ', birthday: '2018-01-12' },
        { name: 'mar’yana  fixture', birthday: '2020-03-04' },
        { name: 'Vira', birthday: '2021-05-06', ageSnapshot: 5 }
    ]);
    assert.deepEqual(idByName(db), { anna: 1, 'mar’yana  fixture': 2, Vira: 3 });
    assert.equal(db.rows()[0].birthday, '2018-01-12');
});

test('lead sync never hands the id of one child to another', async () => {
    const replaced = childIdTable([{ name: 'Anna' }]);
    await syncLead(replaced, [{ name: 'Bohdan' }]);
    assert.deepEqual(idByName(replaced), { Bohdan: 2 });

    const conflicting = childIdTable([{ name: 'Anna', birthday: '2018-01-02' }]);
    await syncLead(conflicting, [{ name: 'Bohdan', birthday: '2020-03-04' }]);
    assert.deepEqual(idByName(conflicting), { Bohdan: 2 });

    // Two candidates share the birthday, so the old row cannot be attributed.
    const twins = childIdTable([{ name: 'Anna', birthday: '2018-01-02' }]);
    await syncLead(twins, [{ name: 'Hanna', birthday: '2018-01-02' }, { name: 'Bohdan', birthday: '2018-01-02' }]);
    assert.deepEqual(idByName(twins), { Hanna: 2, Bohdan: 3 });

    const removed = childIdTable([{ name: 'Anna' }, { name: 'Bohdan' }]);
    await syncLead(removed, [{ name: 'Bohdan' }]);
    assert.deepEqual(idByName(removed), { Bohdan: 2 });
});

test('lead sync leaves rows of other businesses, customers, leads and sources untouched', async () => {
    const foreign = [
        { business_context: 'dar', name: 'Anna' }, { customer_id: 13, name: 'Anna' },
        { lead_id: 35, name: 'Anna' }, { source_kind: 'customer_api', name: 'Anna' }
    ];
    const db = childIdTable(foreign);
    const before = structuredClone(db.rows());
    await syncLead(db, [{ name: 'Anna' }]);
    assert.deepEqual(db.rows().slice(0, 4), before);
    assert.equal(db.rows()[4].id, 5);
});

test('lead sync keeps allergies, booking link and an unchanged review decision', async () => {
    const review = { status: 'resolved', superseded: true };
    const db = childIdTable([
        { name: 'Anna', booking_id: 'BK-QA', dietary_tags: ['nuts'], dietary_note: 'QA note', source_payload: { manual_review: review } }
    ]);
    await syncLead(db, [{ name: 'Anna' }]);
    let [row] = db.rows();
    assert.deepEqual([row.id, row.booking_id, row.dietary_tags, row.dietary_note], [1, 'BK-QA', ['nuts'], 'QA note']);
    assert.deepEqual(row.source_payload.manual_review, review);

    // New lead data has not been reviewed yet, so the child is shown again.
    await syncLead(db, [{ name: 'Anna', birthday: '2018-01-02' }]);
    [row] = db.rows();
    assert.equal(row.id, 1);
    assert.equal(row.source_payload.manual_review, undefined);
    assert.deepEqual(row.source_payload.previous_manual_review, review);
});

test('legacy child fields keep the child id between saves', async () => {
    const db = childIdTable([{ lead_id: 34, source_kind: 'legacy_customer_child', name: 'Anna', sort_order: 0 }]);
    const save = child => replaceCustomerChildren(12, [child], 'event_genix', { sourceKind: 'legacy_customer_child', source: 'customers.update' }, { db });
    await save({ name: 'Anna', birthday: '2018-01-02' });
    await save({ name: 'ANNA', birthday: '2018-01-12' });
    assert.deepEqual(db.rows().map(row => [row.id, row.name, row.lead_id]), [[1, 'ANNA', 34]]);
});

test('lead sync reports missing storage before touching the transaction further', async () => {
    const calls = [];
    const missing = Object.assign(new Error('relation "customer_children" does not exist'), { code: '42P01' });
    const db = { async query(text) { calls.push(text); throw missing; } };
    await assert.rejects(syncLead(db, [{ name: 'Anna' }]), error => error === missing);
    assert.equal(calls.length, 1);
});

const editCard = (db, children) => replaceCustomerChildren(12, children, 'event_genix', {
    sourceKind: 'customer_api', source: 'customers.update', requireName: true, replaceAllForCustomer: true
}, { db });
const shown = db => db.rows().map(row => [row.id, row.name, row.birthday]);

test('a child edited on the customer card is not added again by the next lead saves', async () => {
    const db = childIdTable();
    const lead = [{ name: 'Bodan', birthday: '2020-03-04' }, { name: 'Anna' }];
    await syncLead(db, lead);
    await editCard(db, [{ id: 1, name: 'Bohdan', birthday: '2020-03-05', note: 'QA note' }, { id: 2, name: 'Anna' }]);
    const edited = structuredClone(db.rows());
    await syncLead(db, lead);
    await syncLead(db, lead);
    assert.deepEqual(db.rows().map(row => [row.id, row.name, row.birthday, row.note, row.source_kind]), [
        [1, 'Bohdan', '2020-03-05', 'QA note', 'customer_api'], [2, 'Anna', null, null, 'lead_celebrant']
    ]);
    assert.deepEqual(db.rows()[0], edited[0]);
});

test('the card wins for the fields it changed and the lead can still update the others', async () => {
    const db = childIdTable();
    await syncLead(db, [{ name: 'Anna', ageSnapshot: 7 }]);
    await editCard(db, [{ id: 1, name: 'Hanna', ageSnapshot: 7, dietaryTags: ['nuts'] }]);
    await syncLead(db, [{ name: 'Anna', ageSnapshot: 7, birthday: '2019-05-06' }]);
    assert.deepEqual(shown(db), [[1, 'Hanna', '2019-05-06']]);
    await syncLead(db, [{ name: 'Anna', birthday: '2019-06-06' }]);
    assert.deepEqual(shown(db), [[1, 'Hanna', '2019-06-06']]);
    assert.deepEqual(db.rows()[0].dietary_tags, ['nuts']);
});

test('children known only by age keep the names given on the card', async () => {
    const db = childIdTable();
    const lead = [{ ageSnapshot: 5 }, { ageSnapshot: 5 }];
    await syncLead(db, lead);
    // The card requires a name, so both children are named there.
    await editCard(db, [{ id: 1, name: 'Anna', ageSnapshot: 5 }, { id: 2, name: 'Bohdan', ageSnapshot: 5 }]);
    await syncLead(db, lead);
    assert.deepEqual(shown(db), [[1, 'Anna', null], [2, 'Bohdan', null]]);
    await syncLead(db, [{ name: 'Anna', ageSnapshot: 5 }, { name: 'Vira', ageSnapshot: 5 }]);
    assert.deepEqual(shown(db), [[1, 'Anna', null], [2, 'Bohdan', null], [3, 'Vira', null]]);
});

test('rows edited on the card before this fix are recognised by the stored lead data', async () => {
    const lead = [{ name: 'Bodan', birthday: '2020-03-04' }];
    const old = payload => childIdTable([{
        name: 'Bohdan', birthday: '2021-01-01', source_kind: 'customer_api',
        source_payload: { previous_source_kind: 'lead_celebrant', previous_source_payload: payload }
    }]);
    for (const payload of [
        { input_index: 1, lead_celebrants: [{ name: 'Anna' }, { name: 'Bodan', birthday: '2020-03-04' }] },
        { celebrant_index: 1, celebrant: { childName: 'Bodan', birthDate: '2020-03-04' } }
    ]) {
        const db = old(payload);
        await syncLead(db, lead);
        assert.deepEqual(shown(db), [[1, 'Bohdan', '2021-01-01']]);
    }
});

test('existing duplicates stay as they are and a new sibling gets a row of its own', async () => {
    const lead = { name: 'Bohdan', birthday: '2020-03-04' };
    const db = childIdTable([
        { ...lead, note: 'card', source_kind: 'customer_api',
            source_payload: { previous_source_kind: 'lead_celebrant', previous_source_payload: { source_child: { ...lead, ageSnapshot: null, note: null } } } },
        { ...lead }
    ]);
    await syncLead(db, [lead]);
    assert.deepEqual(db.rows().map(row => row.id), [1, 2]);
    await syncLead(db, [lead, { name: 'Twin', birthday: '2020-03-04' }]);
    assert.deepEqual(db.rows().map(row => [row.id, row.name]), [[1, 'Bohdan'], [2, 'Bohdan'], [3, 'Twin']]);
});

test('an edited child of another lead is never taken over, and a future lead date changes nothing', async () => {
    const db = childIdTable();
    await syncLead(db, [{ name: 'Anna', birthday: '2018-01-02' }]);
    await editCard(db, [{ id: 1, name: 'Anna', birthday: '2018-01-02', note: 'card' }]);
    const before = structuredClone(db.rows());
    await syncLead(db, [{ name: 'Anna', birthday: '2999-01-02' }]);
    assert.deepEqual(db.rows(), before);
    await syncLead(db, [{ name: 'Anna', birthday: '2018-01-02' }], { sourceLeadId: 35 });
    assert.deepEqual(db.rows(), before, 'the card already shows this child: no copy and no change');
    assert.deepEqual(db.removals().map(row => [row.lead_id, row.card_child.duplicate_of]), [[35, '1']]);
    await syncLead(db, [{ name: 'Anya', birthday: '2018-01-02' }], { sourceLeadId: 36 });
    assert.deepEqual(db.rows().map(row => [row.id, row.lead_id]), [[1, 34], [2, 36]]);
});

test('an equal birthday is not a rename: a twin gets a row of its own', async () => {
    // The lead lists the twin instead of a child whose allergy was added on the card.
    const swapped = childIdTable();
    await syncLead(swapped, [{ name: 'Anna', birthday: '2018-01-02' }]);
    await editCard(swapped, [{ id: 1, name: 'Anna', birthday: '2018-01-02', dietaryTags: ['nuts'] }]);
    await syncLead(swapped, [{ name: 'Bohdan', birthday: '2018-01-02' }]);
    assert.deepEqual(swapped.rows().map(row => [row.id, row.name, row.dietary_tags]), [[1, 'Anna', ['nuts']], [2, 'Bohdan', []]]);

    // One twin was edited on the card, the other left the lead: neither row is up for grabs.
    const twins = childIdTable();
    await syncLead(twins, [{ name: 'Anna', birthday: '2018-01-02' }, { name: 'Bohdan', birthday: '2018-01-02' }]);
    await editCard(twins, [{ id: 1, name: 'Anna', birthday: '2018-01-02', dietaryTags: ['nuts'] }, { id: 2, name: 'Bohdan', birthday: '2018-01-02' }]);
    await syncLead(twins, [{ name: 'Anya', birthday: '2018-01-02' }]);
    assert.deepEqual(shown(twins), [[1, 'Anna', '2018-01-02'], [3, 'Anya', '2018-01-02']]);
});

test('a different name with the same birthday is always another child', async () => {
    const keeps = async (before, after) => {
        const db = childIdTable([{ name: before, birthday: '2018-01-02' }]);
        await syncLead(db, [{ name: after, birthday: '2018-01-02' }]);
        return db.rows()[0].id === 1;
    };
    for (const [left, right] of [
        ['Мар\'яна Приклад', 'мар’яна  приклад'], ['Приклад Анна', 'Анна Приклад'], [' Анна', 'АННА'], [null, 'Анна']
    ]) {
        assert.equal(await keeps(left, right), true, `${left} / ${right}`);
        assert.equal(await keeps(right, left), true, `${right} / ${left}`);
    }
    for (const [left, right] of [
        ['Дана Приклад', 'Діана Приклад'], ['Віта', 'Віталій'], ['Марк', 'Маркіян'], ['Анна', 'Анна-Марія'], ['Макс', 'Максим'],
        ['Марина', 'Мартина'], ['Ілона', 'Ілана'], ['Bodan', 'Bohdan'], ['Приклад', 'Приклад Анна'], ['Саша', 'Паша']
    ]) {
        assert.equal(await keeps(left, right), false, `${left} / ${right}`);
        assert.equal(await keeps(right, left), false, `${right} / ${left}`);
    }
});

test('a child renamed in the lead keeps an allergy, a booking or card edits for manual review', async () => {
    for (const own of [
        { dietary_tags: ['nuts'] }, { dietary_note: 'QA note' }, { booking_id: 'BK-QA' },
        { source_kind: 'customer_api', source_payload: { previous_source_kind: 'lead_celebrant', previous_source_payload: { source_child: { name: 'Dana', birthday: '2018-01-02', ageSnapshot: null, note: null } } } }
    ]) {
        const db = childIdTable([{ name: 'Dana', birthday: '2018-01-02', ...own }]);
        await syncLead(db, [{ name: 'Diana', birthday: '2018-01-02' }]);
        const [kept, added] = db.rows();
        assert.deepEqual([kept.id, kept.name, kept.source_payload.needs_review], [1, 'Dana', true]);
        for (const [field, value] of Object.entries(own)) if (field !== 'source_payload') assert.deepEqual(kept[field], value);
        assert.deepEqual([added.id, added.name, added.dietary_tags, added.booking_id], [2, 'Diana', [], null]);

        // The lead lists the child again: the mark goes away.
        await syncLead(db, [{ name: 'Dana', birthday: '2018-01-02' }]);
        assert.deepEqual(db.rows().map(row => [row.id, row.name, Boolean(row.source_payload.needs_review)]), [[1, 'Dana', false]]);
    }

    const plain = childIdTable([{ name: 'Dana', birthday: '2018-01-02' }]);
    await syncLead(plain, [{ name: 'Diana', birthday: '2018-01-02' }]);
    assert.deepEqual(shown(plain), [[2, 'Diana', '2018-01-02']]);
});

test('a kept child is marked once: a card save answers the question', async () => {
    const db = childIdTable([{ name: 'Dana', dietary_tags: ['nuts'] }]);
    await syncLead(db, [{ name: 'Diana' }]);
    await editCard(db, [{ id: 1, name: 'Dana', note: 'checked', dietaryTags: ['nuts'] }, { id: 2, name: 'Diana' }]);
    await syncLead(db, [{ name: 'Diana' }]);
    assert.deepEqual(db.rows().map(row => [row.id, Boolean(row.source_payload.needs_review)]), [[1, false], [2, false]]);
});

test('another child in the legacy card fields does not take over an allergy', async () => {
    const db = childIdTable([{ source_kind: 'legacy_customer_child', name: 'Dana', birthday: '2018-01-02', dietary_tags: ['nuts'], sort_order: 0 }]);
    const save = children => replaceCustomerChildren(12, children, 'event_genix', { sourceKind: 'legacy_customer_child', source: 'customers.update' }, { db });
    await save([{ name: 'Diana', birthday: '2018-01-02' }]);
    assert.deepEqual(db.rows().map(row => [row.id, row.name, row.dietary_tags]), [[1, 'Dana', ['nuts']], [2, 'Diana', []]]);
    // Only one row per customer may have this source (unique index).
    assert.equal(db.rows().filter(row => row.source_kind === 'legacy_customer_child').length, 1);
});

test('a row known only by age is not taken by a child of a different age', async () => {
    const db = childIdTable([{ age_snapshot: 4, dietary_tags: ['nuts'] }]);
    await syncLead(db, [{ name: 'Anna', ageSnapshot: 9 }]);
    assert.deepEqual(db.rows().map(row => [row.id, row.name, row.dietary_tags]), [[1, null, ['nuts']], [2, 'Anna', []]]);
});

test('the same child listed twice in a lead keeps both ids', async () => {
    const db = childIdTable();
    const lead = [{ name: 'Anna', birthday: '2018-01-02' }, { name: 'Anna', birthday: '2018-01-02' }];
    await syncLead(db, lead);
    await syncLead(db, lead);
    assert.deepEqual(db.rows().map(row => row.id), [1, 2]);
});

test('a value erased in the lead stays on a card that was edited', async () => {
    const db = childIdTable();
    await syncLead(db, [{ name: 'Anna', birthday: '2018-01-02' }]);
    await editCard(db, [{ id: 1, name: 'Anna', birthday: '2018-01-02', dietaryTags: ['nuts'] }]);
    await syncLead(db, [{ name: 'Anna' }]);
    assert.deepEqual(shown(db), [[1, 'Anna', '2018-01-02']]);
    await syncLead(db, [{ name: 'Anna', birthday: '2018-01-12' }]);
    assert.deepEqual(shown(db), [[1, 'Anna', '2018-01-12']]);
});

test('a child removed on the card stays removed until the lead drops it and lists it again', async () => {
    const db = childIdTable();
    const anna = { name: 'Anna', birthday: '2018-01-02' };
    const bohdan = { name: 'Bohdan', birthday: '2020-03-04' };
    await syncLead(db, [anna, bohdan]);
    await editCard(db, [{ id: 1, ...anna }]);
    await syncLead(db, [anna, bohdan]);
    await syncLead(db, [bohdan, { ...anna, note: 'changed' }]);
    assert.deepEqual(shown(db), [[1, 'Anna', '2018-01-02']]);

    // Another lead of the family and a namesake with another birthday are not affected.
    await syncLead(db, [bohdan], { sourceLeadId: 35 });
    await syncLead(db, [anna, bohdan, { name: 'Bohdan', birthday: '2015-05-05' }]);
    assert.deepEqual(db.rows().map(row => [row.id, row.lead_id, row.birthday]), [[1, 34, '2018-01-02'], [3, 35, '2020-03-04'], [4, 34, '2015-05-05']]);

    await syncLead(db, [anna]);
    assert.deepEqual(db.removals(), []);
    await syncLead(db, [anna, { ...bohdan, birthday: '2020-03-05' }]);
    assert.deepEqual(db.rows().map(row => row.id), [1, 3, 5]);
    await syncLead(db, [anna]);
    await syncLead(db, [anna, bohdan]);
    assert.deepEqual(db.rows().map(row => row.id), [1, 3], 'the other lead already shows this one');
});

test('a removed child can be added back on the card without a second row from the lead', async () => {
    const db = childIdTable();
    const lead = [{ name: 'Bodan', birthday: '2020-03-04' }, { ageSnapshot: 5 }];
    await syncLead(db, lead);
    // Renamed on the card first: the lead still knows the child under the old name.
    await editCard(db, [{ id: 1, name: 'Bohdan Fixture', birthday: '2020-03-05' }, { id: 2, name: 'Vira', ageSnapshot: 5 }]);
    await editCard(db, []);
    await syncLead(db, lead);
    assert.deepEqual(db.rows(), []);
    await editCard(db, [{ name: 'Bohdan Fixture', birthday: '2020-03-05' }]);
    await syncLead(db, lead);
    assert.deepEqual(shown(db), [[3, 'Bohdan Fixture', '2020-03-05']]);
});

test('removing a child in use on the card explains why instead of failing blindly', async () => {
    const db = childIdTable([{ name: 'Anna' }]);
    const query = db.query;
    db.query = async (text, params) => {
        if (/^\s*DELETE FROM customer_children/i.test(text)) {
            throw Object.assign(new Error('violates foreign key constraint'), {
                code: '23503', detail: 'Key (id)=(1) is still referenced from table "education_group_members".'
            });
        }
        return query.call(db, text, params);
    };
    await assert.rejects(editCard(db, []), error => {
        assert.ok(error instanceof CustomerChildrenError);
        assert.equal(error.status, 409);
        assert.match(error.message, /«Anna» не можна прибрати/);
        return true;
    });
});
