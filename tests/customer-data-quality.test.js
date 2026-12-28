'use strict';

// S1 of the clients/leads audit (2026-12-11): X-01, X-09, C-03, C-15, C-17, C-20,
// and the read-only QA records report. Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');

const ROOT = path.resolve(__dirname, '..');
const routeFile = path.join(ROOT, 'routes/customers.js');
const routeSource = fs.readFileSync(routeFile, 'utf8');
const nativeRequire = createRequire(routeFile);

const {
    SOURCE_CATALOG,
    listSelectableSources,
    resolveSourceKey,
    sourceCatalogForBusiness,
    sourceLabel,
    validateSourceInput
} = require('../services/sourceCatalog');
const { normalizeCustomerSource, getCustomerSourceLabel } = require('../services/customerSource');
const { escapeCsvCell } = require('../services/csvCell');
const { daysUntilBirthday, daysUntilBirthdaySql, birthdayInYear } = require('../services/birthdayDates');
const {
    buildCustomerDuplicatesQuery,
    normalizeDuplicatePair,
    parseDuplicatesPage,
    findCustomerDuplicates
} = require('../services/customerDuplicates');
const { customerProfileConflicts } = require('../services/customerMerge');
const { classifyQaRecords, isServiceAccount, isObviousTestName, isQaSource, hasInvalidPhone } = require('../services/qaRecordAudit');
const { validPhoneSql } = require('../services/phone');

// ---------- X-09 source catalog ----------

test('source catalog: one list per business, Maysternya sources only in Maysternya', () => {
    const park = listSelectableSources('event_genix').map(s => s.key);
    const md = listSelectableSources('maysternya_doli').map(s => s.key);
    assert.ok(park.includes('instagram') && park.includes('phone') && park.includes('walk-in'));
    assert.ok(!park.includes('maysternya_site') && !park.includes('maysternya_bot'));
    assert.ok(md.includes('maysternya_site') && md.includes('maysternya_bot'));
    for (const hidden of ['turbo', 'bnderoga', 'manual', 'lead', 'booking', 'landing', 'universal']) {
        assert.ok(!park.includes(hidden), `${hidden} is not offered in forms`);
    }
    const keys = SOURCE_CATALOG.map(entry => entry.key);
    assert.equal(new Set(keys).size, keys.length, 'catalog keys are unique');
});

test('source catalog labels are Ukrainian (brand names aside) and without emoji', () => {
    const brands = new Set(['Instagram', 'Telegram', 'Facebook', 'Viber', 'TikTok', 'Google', 'Turbo']);
    for (const entry of SOURCE_CATALOG) {
        assert.doesNotMatch(entry.label, /\p{Extended_Pictographic}/u, entry.key);
        if (!brands.has(entry.label)) assert.match(entry.label, /^[А-ЯҐЄІЇа-яґєії ʼ'-]+$/u, entry.key);
    }
    const catalog = sourceCatalogForBusiness('event_genix');
    assert.equal(catalog.labels.unknown, 'Не вказано');
    assert.equal(catalog.labels['walk-in'], 'Прийшли особисто');
});

test('lead and customer source keys resolve to the same catalog entries', () => {
    // Keys stored by the lead form today.
    for (const key of ['telegram', 'facebook', 'instagram', 'viber', 'tiktok', 'turbo', 'bnderoga', 'google',
        'recommendation', 'site', 'maysternya_site', 'maysternya_bot', 'phone', 'walk-in', 'manual', 'landing', 'universal']) {
        assert.equal(resolveSourceKey(key), key, key);
    }
    // Keys and aliases stored by the customer and booking forms today.
    assert.equal(resolveSourceKey('Повторний клієнт'), 'repeat');
    assert.equal(resolveSourceKey('Рекомендація'), 'recommendation');
    assert.equal(resolveSourceKey('Прийшли'), 'walk-in');
    assert.equal(resolveSourceKey(''), 'unknown');
    assert.equal(resolveSourceKey('щось нове'), null);
    assert.equal(sourceLabel('щось нове'), 'Інше');
    // Existing customer helpers keep their contract and now know lead keys.
    assert.equal(normalizeCustomerSource('phone'), 'phone');
    assert.equal(normalizeCustomerSource('walk-in'), 'walk-in');
    assert.equal(normalizeCustomerSource('some-new-raw-source'), 'other');
    assert.equal(getCustomerSourceLabel('site'), 'Сайт');
});

test('source validation rejects unknown text and sources of another business', () => {
    assert.deepEqual(validateSourceInput('', { businessContext: 'event_genix' }), { ok: true, key: null });
    assert.deepEqual(validateSourceInput('Instagram', { businessContext: 'event_genix' }), { ok: true, key: 'instagram' });
    assert.equal(validateSourceInput('щось', { businessContext: 'event_genix' }).code, 'source_unknown');
    assert.equal(validateSourceInput('maysternya_site', { businessContext: 'event_genix' }).code, 'source_not_allowed');
    assert.equal(validateSourceInput('maysternya_site', { businessContext: 'maysternya_doli' }).ok, true);
    assert.equal(validateSourceInput('turbo', { businessContext: 'event_genix' }).code, 'source_not_allowed');
    assert.equal(validateSourceInput('turbo', { businessContext: 'event_genix', currentKey: 'turbo' }).ok, true);
});

// ---------- C-17 CSV formula guard ----------

test('CSV cells never start a formula and keep phones as text', () => {
    assert.equal(escapeCsvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
    assert.equal(escapeCsvCell('+380671234567'), "'+380671234567");
    assert.equal(escapeCsvCell('-5'), "'-5");
    assert.equal(escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(escapeCsvCell('\tcmd'), "'\tcmd");
    assert.equal(escapeCsvCell('Олена; мама'), '"Олена; мама"');
    assert.equal(escapeCsvCell('рядок\nдругий'), '"рядок\nдругий"');
    assert.equal(escapeCsvCell('звичайний'), 'звичайний');
    assert.equal(escapeCsvCell(null), '');
    assert.equal(escapeCsvCell(''), '');
});

test('customer exports use the guard and the menu offers Excel', () => {
    assert.match(routeSource, /function escapeCsv\(str\) \{\s+\/\/ C-17[^\n]*\n\s+return escapeCsvCell\(str\);/);
    assert.match(routeSource, /sheet\.getColumn\('phone'\)\.numFmt = '@'/);
    assert.match(routeSource, /function csvCell\(value\) \{[\s\S]{0,200}\/\^\[=\+\\-@\\t\\r\]\/\.test\(raw\)/);
    const html = fs.readFileSync(path.join(ROOT, 'customers.html'), 'utf8');
    assert.match(html, /id="exportCsvBtn"[^>]*>Експорт Excel: усі активні клієнти</);
    const ui = fs.readFileSync(path.join(ROOT, 'js/customers-page.js'), 'utf8');
    assert.match(ui, /customerApiUrl\('\/api\/customers\/export-xlsx'\)/);
    assert.match(ui, /document\.getElementById\('importVcfBtn'\)\.style\.display = 'none';/);
});

// ---------- C-20 birthdays ----------

test('29 February birthdays never build an impossible date', () => {
    assert.equal(birthdayInYear('2020-02-29', 2027).toISOString().slice(0, 10), '2027-02-28');
    assert.equal(birthdayInYear('2020-02-29', 2028).toISOString().slice(0, 10), '2028-02-29');
    assert.equal(daysUntilBirthday('2020-02-29', '2027-02-27'), 1);
    assert.equal(daysUntilBirthday('2020-02-29', '2027-02-28'), 0);
    assert.equal(daysUntilBirthday('2020-02-29', '2027-03-01'), 365);
    assert.equal(daysUntilBirthday('2020-02-29', '2028-02-28'), 1);
    assert.equal(daysUntilBirthday('2019-12-31', '2026-12-31'), 0);
    assert.equal(daysUntilBirthday('2019-01-01', '2026-12-31'), 1);
    const sql = daysUntilBirthdaySql('c.child_birthday');
    assert.match(sql, /make_date\(/);
    assert.match(sql, /LEAST\(EXTRACT\(DAY FROM c\.child_birthday\)::int/);
    assert.doesNotMatch(sql, /TO_DATE/);
    assert.doesNotMatch(routeSource, /TO_DATE\(EXTRACT\(YEAR FROM CURRENT_DATE\)/, 'old 29.02-unsafe expression is gone');
});

test('RFM and birthday lists are paged on the server', () => {
    assert.match(routeSource, /function parseCustomerListPage\(query = \{\}\)/);
    const rfm = routeSource.slice(routeSource.indexOf("router.get('/rfm'"), routeSource.indexOf("router.get('/repeat-sales'"));
    assert.match(rfm, /SELECT id, recency_days FROM cohort\s+ORDER BY recency_days ASC NULLS LAST, id/);
    assert.ok(rfm.includes('LIMIT $${params.push(page.limit)} OFFSET $${params.push(page.offset)}'));
    assert.match(rfm, /calculateRFMScores\(summary\.cohort\.map/);
    assert.match(rfm, /customers: rows\.map/);
    assert.match(routeSource, /WHERE days_until_birthday <= \$\{windowDays\}/);
    assert.match(routeSource, /hasMore: page\.offset \+ filtered\.length < upcoming\.length/);
});

// ---------- C-15 duplicates ----------

test('duplicate query compares canonical phones, Instagram and skips dismissed pairs', () => {
    const query = buildCustomerDuplicatesQuery({ businessContext: 'dar', limit: 10, offset: 20 });
    assert.deepEqual(query.params, ['dar']);
    assert.match(query.sql, /FROM customers c1/);
    assert.match(query.sql, /c1\.business_context/);
    assert.match(query.sql, /c2\.business_context/);
    assert.match(query.sql, /WHEN [^\n]+ ~ '\^0\[0-9\]\{9\}\$' THEN '38' \|\|/);
    assert.match(query.sql, /WHERE a\.phone_valid AND b\.phone_valid/);
    assert.match(query.sql, /regexp_replace\(TRIM\(COALESCE\(c1\.instagram, ''\)\), '\^@\+', ''\)/);
    assert.match(query.sql, /customer_duplicate_dismissals d/);
    assert.match(query.sql, /LIMIT 11 OFFSET 20/);
    assert.doesNotMatch(query.sql, /LOWER\(TRIM\(c1\.phone\)\) = LOWER\(TRIM\(c2\.phone\)\)/);
});

test('duplicate paging and pair input are bounded', () => {
    assert.deepEqual(parseDuplicatesPage({}), { limit: 100, offset: 0 });
    assert.deepEqual(parseDuplicatesPage({ limit: '9999', offset: '-4' }), { limit: 200, offset: 0 });
    assert.deepEqual(parseDuplicatesPage({ limit: 'x; DROP', offset: '3' }), { limit: 100, offset: 3 });
    assert.deepEqual(normalizeDuplicatePair({ id1: 42, id2: '41' }), { low: 41, high: 42 });
    for (const body of [{}, { id1: 1, id2: 1 }, { id1: 'a', id2: 2 }, { id1: -1, id2: 2 }]) {
        assert.throws(() => normalizeDuplicatePair(body), /Потрібні два різні клієнти/);
    }
});

test('findCustomerDuplicates reports hasMore from one extra row', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ id1: i + 1, id2: i + 10 }));
    const page = await findCustomerDuplicates({ query: async () => ({ rows }) }, { businessContext: 'event_genix', limit: 2 });
    assert.equal(page.count, 2);
    assert.equal(page.hasMore, true);
});

test('valid phone SQL excludes junk from duplicate keys', () => {
    const sql = validPhoneSql('c1.phone');
    assert.match(sql, /'\^\\\+\?\[0-9 \(\)\.\\\/-\]\+\$'/);
    assert.match(sql, /'\^380\[0-9\]\{9\}\$'/);
});

test('merge preview treats 0… and +380… of one number as the same contact', () => {
    assert.deepEqual(customerProfileConflicts({ phone: '067 123 45 67' }, { phone: '+380671234567' }), []);
    assert.ok(customerProfileConflicts({ phone: '0671234567' }, { phone: '0501234567' })
        .some(row => row.code === 'CUSTOMER_MERGE_CONTACT_CONFLICT'));
});

// ---------- QA records report ----------

test('QA records classification finds service accounts, QA sources, junk phones and test names', () => {
    assert.equal(isServiceAccount({ username: 'codex_verifier', name: 'Codex Verifier' }), true);
    assert.equal(isServiceAccount({ username: 'hermes', name: 'Hermes Integration Bot' }), true);
    assert.equal(isServiceAccount({ username: 'tmanager', name: 'Test Manager' }), true);
    assert.equal(isServiceAccount({ username: 'olena.k', name: 'Олена Коваль' }), false);
    assert.equal(isQaSource('codex_live_qa'), true);
    assert.equal(isQaSource('maysternya_site_test'), true);
    assert.equal(isQaSource('instagram'), false);
    assert.equal(hasInvalidPhone('Нема'), true);
    assert.equal(hasInvalidPhone('0671234567'), false);
    assert.equal(hasInvalidPhone(''), false);
    assert.equal(isObviousTestName('22132'), true);
    assert.equal(isObviousTestName('1'), true);
    assert.equal(isObviousTestName('QA lost 7'), true);
    assert.equal(isObviousTestName('Марія'), false);

    const report = classifyQaRecords({
        users: [{ id: 1, username: 'codex_verifier' }, { id: 2, username: 'olena.k', name: 'Олена' }],
        leads: [
            { id: 10, business_context: 'event_genix', client_name: 'Марія', phone: '0671234567', source: 'instagram' },
            { id: 11, business_context: 'event_genix', client_name: '22132', phone: 'Нема', source: 'codex_live_qa' },
            { id: 12, business_context: 'maysternya_doli', client_name: 'Іра', phone: '+380501234567', source_channel: 'maysternya_site_test', assigned_to: 1 }
        ],
        customers: [
            { id: 20, business_context: 'event_genix', name: 'Оля', phone: '12345' },
            { id: 21, business_context: 'event_genix', name: 'Оксана', phone: '+380931234567' }
        ]
    });
    assert.deepEqual(report.serviceAccounts.ids, [1]);
    assert.deepEqual(report.leads.candidates.ids, [11, 12]);
    assert.deepEqual(report.leads.qaSource.ids, [11, 12]);
    assert.deepEqual(report.leads.assignedToServiceAccount.ids, [12]);
    assert.deepEqual(report.customers.invalidPhone.ids, [20]);
    assert.equal(report.byBusiness.maysternya_doli['leads.qaSource'].count, 1);
    const serialized = JSON.stringify(report);
    for (const pii of ['Марія', '22132', 'Нема', '0671234567', 'Оля', '12345', 'codex_verifier']) {
        assert.ok(!serialized.includes(pii), `report must not contain ${pii}`);
    }
});

test('QA records script is read-only', () => {
    const script = fs.readFileSync(path.join(ROOT, 'scripts/audit-qa-records.js'), 'utf8');
    const service = fs.readFileSync(path.join(ROOT, 'services/qaRecordAudit.js'), 'utf8');
    assert.match(service, /BEGIN TRANSACTION READ ONLY/);
    for (const source of [script, service]) {
        assert.doesNotMatch(source, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b\s/);
    }
});

// ---------- Routes: X-01 create, X-09 catalog, C-03, «Це не дубль» ----------

function createRouter(state) {
    const auth = nativeRequire('../middleware/auth');
    const module = { exports: {} };
    const db = {
        pool: {
            async connect() {
                state.connections++;
                if (state.client) return state.client;
                throw new Error('No DB client expected in these tests');
            },
            async query(sql, params) {
                state.queries.push({ sql, params });
                if (state.client && /^\s*(ALTER TABLE customers|DO )/.test(sql)) return { rows: [] };
                if (/SELECT COUNT\(\*\)::int AS found FROM customers/.test(sql)) return { rows: [{ found: state.found ?? 2 }] };
                if (/INSERT INTO customer_duplicate_dismissals/.test(sql)) return { rows: [] };
                if (/DELETE FROM customer_duplicate_dismissals/.test(sql)) return { rows: [] };
                throw new Error('Unexpected query');
            }
        }
    };
    vm.runInNewContext(routeSource, {
        module,
        exports: module.exports,
        require(id) {
            if (id === '../db') return db;
            if (id === '../middleware/auth') {
                return {
                    ...auth,
                    authenticateToken(req, res, next) {
                        const role = req.headers['x-test-role'];
                        if (!role) return res.status(401).json({ error: 'Authentication required' });
                        req.user = { id: 7, role };
                        next();
                    }
                };
            }
            if (id === '../utils/logger') return { createLogger: () => ({ info() {}, warn() {}, error() {} }) };
            return nativeRequire(id);
        },
        Buffer, console, process, setTimeout, clearTimeout
    }, { filename: routeFile });
    return module.exports;
}

async function withServer(t, state) {
    const app = express();
    app.use(express.json());
    app.use('/api/customers', createRouter(state));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return `http://127.0.0.1:${server.address().port}/api/customers`;
}

test('customer routes: phone, source, catalog, vCard import and «Це не дубль»', async t => {
    const state = { connections: 0, queries: [] };
    const base = await withServer(t, state);
    const headers = { 'Content-Type': 'application/json', 'x-test-role': 'creator' };
    const post = (url, body, extra = {}) => fetch(base + url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });

    await t.test('create rejects a junk phone before touching the database', async () => {
        for (const phone of ['Нема', '12345', 'Олена']) {
            const res = await post('?businessContext=event_genix', { name: 'Тестовий клієнт', phone });
            assert.equal(res.status, 400, phone);
            const data = await res.json();
            assert.equal(data.code, 'invalid_phone');
            assert.match(data.error, /Перевірте номер телефону/);
        }
        assert.equal(state.connections, 0);
    });

    await t.test('create and update reject sources outside the catalog of the business', async () => {
        let res = await post('?businessContext=event_genix', { name: 'Клієнт', phone: '0671234567', source: 'щось нове' });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'source_unknown');
        res = await post('?businessContext=event_genix', { name: 'Клієнт', phone: '0671234567', source: 'maysternya_site' });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'source_not_allowed');
        res = await fetch(base + '/5?businessContext=event_genix', { method: 'PUT', headers, body: JSON.stringify({ name: 'Клієнт', source: 'maysternya_bot' }) });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'source_not_allowed');
        assert.equal(state.connections, 0);
    });

    await t.test('source catalog endpoint follows the active business', async () => {
        const park = await (await fetch(base + '/source-catalog?businessContext=event_genix', { headers })).json();
        assert.equal(park.success, true);
        assert.ok(park.options.some(o => o.key === 'instagram'));
        assert.ok(!park.options.some(o => o.key === 'maysternya_site'));
        const md = await (await fetch(base + '/source-catalog?businessContext=maysternya_doli', { headers })).json();
        assert.ok(md.options.some(o => o.key === 'maysternya_site'));
        assert.equal((await fetch(base + '/source-catalog?businessContext=event_genix')).status, 401);
    });

    await t.test('vCard import is switched off with 410', async () => {
        const res = await post('/import-vcf?businessContext=event_genix', { vcfData: 'BEGIN:VCARD\nFN:Синтетичний\nEND:VCARD' });
        assert.equal(res.status, 410);
        const data = await res.json();
        assert.equal(data.code, 'customer_vcf_import_disabled');
        assert.equal(state.queries.length, 0);
    });

    await t.test('«Це не дубль» stores a sorted pair for managers only', async () => {
        assert.equal((await post('/duplicates/dismiss?businessContext=event_genix', { id1: 42, id2: 41 }, { 'x-test-role': 'reception' })).status, 403);
        assert.equal((await post('/duplicates/dismiss?businessContext=event_genix', { id1: 41, id2: 41 })).status, 400);
        const res = await post('/duplicates/dismiss?businessContext=event_genix', { id1: 42, id2: 41 });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true, id1: 41, id2: 42, dismissed: true });
        const insert = state.queries.find(q => /INSERT INTO customer_duplicate_dismissals/.test(q.sql));
        assert.deepEqual(Array.from(insert.params), ['event_genix', 41, 42, 7]);
        state.found = 1;
        const foreign = await post('/duplicates/dismiss?businessContext=event_genix', { id1: 41, id2: 99 });
        assert.equal(foreign.status, 404);
        state.found = 2;
        const undo = await fetch(base + '/duplicates/dismiss?businessContext=event_genix', { method: 'DELETE', headers, body: JSON.stringify({ id1: 41, id2: 42 }) });
        assert.equal(undo.status, 200);
        assert.equal((await undo.json()).dismissed, false);
    });
});

test('customer PUT accepts only the same legacy phone or a valid replacement', async t => {
    const calls = [];
    const state = {
        connections: 0, queries: [],
        client: {
            release() {},
            async query(sql, params) {
                const text = sql.trim().replace(/\s+/g, ' ');
                calls.push({ text, params });
                if (/^SELECT phone FROM customers/.test(text)) {
                    assert.match(text, /WHERE id = \$1 AND COALESCE\(business_context, 'event_genix'\) = \$2 AND archived_at IS NULL FOR UPDATE/);
                    assert.deepEqual(Array.from(params), [5, 'event_genix']);
                    return { rows: [{ phone: state.stored }] };
                }
                if (/^UPDATE customers SET name/.test(text)) {
                    return { rows: [{ id: 5, name: params[0], phone: params[1], business_context: 'event_genix' }] };
                }
                if (/^(BEGIN|COMMIT|ROLLBACK|SELECT|WITH|SAVEPOINT|RELEASE)/.test(text)) return { rows: [] };
                throw new Error('Unexpected fixture write: ' + text.slice(0, 35));
            }
        }
    };
    const base = await withServer(t, state);
    const canonical = '+380000000123';
    for (const [label, stored, phone, expected, status = 200] of [
        ['valid to invalid', canonical, '123', null, 400],
        ['legacy to other invalid', 'legacy', 'other', null, 400],
        ['do not trust a supplied original number', canonical, 'other', null, 400],
        ['reject an array', canonical, [canonical], null, 400],
        ['reject an object', canonical, {}, null, 400],
        ['malformed international prefix', canonical, '++48000000000', null, 400],
        ['legacy except outer spaces', '  legacy ', 'legacy', '  legacy '],
        ['unchanged formatted legacy', '000 000 01 23', '000 000 01 23', '000 000 01 23'],
        ['omitted phone', canonical, undefined, canonical],
        ['explicit clear', canonical, null, null],
        ['correct legacy', 'legacy', '000 000 01 23', canonical],
        ['international', canonical, '+48 000 000 000', '+48000000000'],
        ['international 00 prefix', canonical, '0048 000 000 000', '+48000000000']
    ]) {
        await t.test(label, async () => {
            calls.length = 0;
            state.stored = stored;
            const res = await fetch(base + '/5?businessContext=event_genix', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-test-role': 'creator' },
                body: JSON.stringify({ name: 'Synthetic', phone, originalPhone: phone })
            });
            const data = await res.json();
            assert.equal(res.status, status);
            const updates = calls.filter(call => /^UPDATE customers SET name/.test(call.text));
            if (status === 400) {
                assert.equal(data.code, 'invalid_phone');
                assert.equal(updates.length, 0);
                assert.ok(!calls.some(call => call.text === 'COMMIT'));
            } else {
                assert.equal(updates.length, 1);
                assert.equal(updates[0].params[1], expected);
                assert.equal(data.phone, expected);
                assert.equal(calls.at(-1).text, 'COMMIT');
            }
        });
    }
});
