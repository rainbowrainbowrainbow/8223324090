const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildCustomerSearchQuery } = require('../services/customerSearchQuery');

test('customer search query mirrors /api/customers/search matching rules', () => {
    const query = buildCustomerSearchQuery({
        query: '@Beli',
        businessContext: 'event_genix',
        user: { role: 'reception' },
        includeSocialIdentities: true
    });

    assert.ok(query);
    assert.match(query.sql, /regexp_replace\(c\.name, .*?\) ILIKE \$1/);
    assert.match(query.sql, /c\.phone ILIKE \$1/);
    assert.match(query.sql, /c\.instagram ILIKE \$1/);
    assert.match(query.sql, /regexp_replace\(c\.child_name, .*?\) ILIKE \$1/);
    assert.match(query.sql, /c\.notes/);
    assert.match(query.sql, /FROM customer_children cc_search/);
    assert.match(query.sql, /c\.social_identities::text ILIKE \$1/);
    assert.match(query.sql, /c\.instagram ILIKE \$2/);
    assert.match(query.sql, /LEFT JOIN LATERAL/);
    assert.match(query.sql, /b\.customer_id = c\.id/);
    assert.match(query.sql, /ORDER BY v\.real_last_visit DESC NULLS LAST\s+LIMIT 20/);
    assert.deepEqual(query.params.slice(0, 2), ['%@Beli%', '%Beli%']);
});

test('customer search query includes normalized phone digit search only when useful', () => {
    const query = buildCustomerSearchQuery({
        query: '+38 (097) 426',
        businessContext: 'event_genix',
        user: { role: 'reception' },
        includeSocialIdentities: false
    });

    assert.ok(query);
    assert.match(query.sql, /regexp_replace\(COALESCE\(c\.phone, ''\), '\\D', '', 'g'\)/);
    assert.match(query.sql, /WHEN [^\n]+ ~ '\^0\[0-9\]\{9\}\$' THEN '38' \|\|/);
    assert.match(query.sql, /END\) LIKE \$2/);
    assert.match(query.sql, /CASE WHEN c\.phone LIKE \$3/);
    assert.doesNotMatch(query.sql, /social_identities/);
    assert.equal(query.params[1], '%38097426%');
    // The cheap prefilter uses only the national part, so stored `0…` rows pass it too.
    assert.equal(query.params[2], '%0%9%7%4%2%6%');
});

test('customer phone search lifts 0… and spaced queries to canonical 380 digits (X-01)', () => {
    const build = query => buildCustomerSearchQuery({ query, businessContext: 'event_genix', user: { role: 'reception' }, includeSocialIdentities: false });
    for (const q of ['0671234567', '+380 67 123 45 67', '(067) 123-45-67', '380671234567']) {
        const query = build(q);
        assert.equal(query.params[1], '%380671234567%', q);
        assert.equal(query.params[2], '%0%6%7%1%2%3%4%5%6%7%', q);
        // Both stored formats pass the raw prefilter.
        const prefilter = new RegExp('^' + query.params[2].split('%').filter(Boolean).map(d => '.*' + d).join('') + '.*$');
        assert.ok(prefilter.test('0671234567'), `${q} vs 0…`);
        assert.ok(prefilter.test('+380 (67) 123-45-67'), `${q} vs +380…`);
    }
    const tail = build('45 67');
    assert.equal(tail.params[1], '%4567%');
    assert.doesNotMatch(build('Оля').sql, /END\) LIKE/);
});

test('customer search query returns null for route-level short searches', () => {
    assert.equal(buildCustomerSearchQuery({ query: 'X' }), null);
});

test('customers route uses the shared search query builder', () => {
    const routeCode = fs.readFileSync(path.join(__dirname, '..', 'routes', 'customers.js'), 'utf8');
    assert.match(routeCode, /buildCustomerSearchQuery/);
    assert.doesNotMatch(routeCode, /const normalizedPhoneSql = phoneDigits\.length >= 2/);
});

test('customers search route projects customer notes and child notes', () => {
    const routeCode = fs.readFileSync(path.join(__dirname, '..', 'routes', 'customers.js'), 'utf8');
    assert.match(routeCode, /loadCustomerChildrenMap\(result\.rows\.map\(row => row\.id\), businessContext\)/);
    assert.match(routeCode, /applyCustomerChildrenProjection\(/);
    assert.match(routeCode, /age_snapshot, note, source_kind/);
    assert.match(routeCode, /dietary_tags, dietary_note/);
});

test('one search snapshot uses mutually exclusive indexed and batch visit plans', () => {
    const query = buildCustomerSearchQuery({ query: 'Demo', user: { role: 'creator' } });
    const visits = query.sql.split('visits AS MATERIALIZED (')[1].split('), ranked')[0];
    const [batch, indexed] = visits.split('UNION ALL');
    assert.match(batch, /CROSS JOIN LATERAL/);
    assert.match(batch, /customer_id IN \(SELECT id FROM matched\)/);
    assert.match(indexed, /customer_id = ANY\(ARRAY\(SELECT id FROM matched\)\)/);
    const guard = indexed.match(/WHERE (\(SELECT COUNT\(\*\).*?<= (\d+)) AND/);
    assert.ok(guard);
    assert.ok(guard[1].includes('LIMIT ' + (Number(guard[2]) + 1)));
    assert.ok(batch.includes('AND NOT (' + guard[1] + ')'));
    for (const arm of [batch, indexed]) {
        assert.match(arm, /b\.business_context IS NULL/);
        assert.match(arm, /BTRIM\(b\.linked_to\)/);
        assert.match(arm, /NULLIF\(BTRIM\(b\.date::text\), ''\)::date/);
        assert.doesNotMatch(arm, /price|spent/);
    }
});
