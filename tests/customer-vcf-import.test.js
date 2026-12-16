'use strict';

// C-03 (VCF-IMPORT): vCard parse + preview (no writes) and the confirmed-only
// commit. Fake contacts only (tests/fixtures/customer-import-sample.vcf).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');

const {
    CUSTOMER_VCF_IMPORT_ENABLED,
    VCF_IMPORT_SOURCE,
    classifyVcfContacts,
    commitVcfImport,
    parseSelectedIndexes,
    parseVcf,
    previewVcfImport,
    vcfFileHash
} = require('../services/customerVcfImport');
const { sourceEntry } = require('../services/sourceCatalog');

const ROOT = path.resolve(__dirname, '..');
const SAMPLE = fs.readFileSync(path.join(__dirname, 'fixtures', 'customer-import-sample.vcf'), 'utf8');
const compact = sql => String(sql).replace(/\s+/g, ' ').trim();

test('parser reads FN/N, folded lines, quoted-printable, several TEL and Instagram', () => {
    const contacts = parseVcf(SAMPLE);
    assert.equal(contacts.length, 8);
    assert.deepEqual(contacts.map(c => c.index), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(contacts[0].name, 'Тестова Мама Один');
    assert.equal(contacts[1].name, 'Олена Фіктивна');
    assert.equal(contacts[2].name, 'Тест');
    assert.equal(contacts[4].instagram, 'fixture.mom');
    assert.equal(contacts[7].name, 'Довге Ім\'я');
    assert.equal(contacts[1].phones.length, 2);
    assert.equal(parseVcf(SAMPLE.replace(/\r\n/g, '\n')).length, 8, 'LF files parse the same');
});

test('classification: create / skip_existing (phone, then Instagram, in-file) / invalid', () => {
    const existing = [{ id: 31, phone: '0670000003', instagram: null }, { id: 32, phone: null, instagram: '@Fixture.Mom' }];
    const { counts, items } = classifyVcfContacts(parseVcf(SAMPLE), existing);
    assert.deepEqual(counts, { total: 8, create: 3, skip_existing: 3, invalid: 2 });
    const byIndex = Object.fromEntries(items.map(item => [item.index, item]));
    assert.equal(byIndex[0].status, 'create');
    assert.equal(byIndex[0].phone, '+380670000001');
    assert.equal(byIndex[1].phone, '+380670000002', 'mobile number first');
    assert.deepEqual([byIndex[2].status, byIndex[2].reason, byIndex[2].existingCustomerId], ['skip_existing', 'phone', 31], '0… equals +380…');
    assert.deepEqual([byIndex[3].status, byIndex[3].reason], ['invalid', 'no_contact']);
    assert.deepEqual([byIndex[4].status, byIndex[4].reason, byIndex[4].existingCustomerId], ['skip_existing', 'instagram', 32]);
    assert.deepEqual([byIndex[5].status, byIndex[5].reason], ['skip_existing', 'duplicate_in_file']);
    assert.deepEqual([byIndex[6].status, byIndex[6].reason], ['invalid', 'invalid_phone']);
    assert.equal(byIndex[7].status, 'create');
});

test('preview only reads customers of the business', async () => {
    const queries = [];
    const db = { async query(sql, params) { queries.push({ sql: compact(sql), params }); return { rows: [{ id: 31, phone: '+380670000003', instagram: null }] }; } };
    const preview = await previewVcfImport(db, { text: SAMPLE, businessContext: 'event_genix' });
    assert.equal(preview.changesPerformed, false);
    assert.equal(preview.fileHash, vcfFileHash(SAMPLE));
    assert.equal(preview.counts.create, 4);
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /^SELECT id, phone, instagram FROM customers WHERE COALESCE\(business_context, 'event_genix'\) = \$1/);
    assert.doesNotMatch(queries[0].sql, /INSERT|UPDATE|DELETE/);
    assert.equal(queries[0].params[0], 'event_genix');
    assert.ok(queries[0].params[1].includes('380670000001'));
    await assert.rejects(previewVcfImport(db, { text: 'hello', businessContext: 'event_genix' }), error => error.code === 'vcf_invalid');
});

function mockPool(existingRows = []) {
    const queries = [];
    let nextId = 600;
    const client = {
        async query(sql, params) {
            const text = compact(sql);
            queries.push({ text, params });
            if (text.startsWith('SELECT id, phone, instagram FROM customers')) return { rows: existingRows };
            if (text.startsWith('INSERT INTO customers')) return { rows: [{ id: nextId++ }] };
            return { rows: [] };
        },
        release() { queries.push({ text: 'RELEASE' }); }
    };
    return { queries, pool: { async connect() { return client; } } };
}

test('commit creates only confirmed new contacts in one transaction with source «Імпорт»', async () => {
    const { pool, queries } = mockPool([{ id: 31, phone: '0670000003', instagram: null }]);
    const result = await commitVcfImport(pool, {
        text: SAMPLE, businessContext: 'event_genix', fileHash: vcfFileHash(SAMPLE),
        selected: JSON.stringify([0, 2, 3, 7])
    });
    assert.equal(result.created, 2);
    assert.deepEqual(result.createdIds, [600, 601]);
    assert.deepEqual(result.skippedItems.map(item => [item.index, item.status]), [[2, 'skip_existing'], [3, 'invalid']]);
    const texts = queries.map(query => query.text);
    assert.equal(texts[0], 'BEGIN');
    assert.ok(texts.some(text => /pg_advisory_xact_lock/.test(text)));
    assert.equal(texts.filter(text => text === 'COMMIT').length, 1);
    assert.ok(texts.indexOf('COMMIT') > texts.lastIndexOf(texts.find(text => text.startsWith('INSERT'))));
    const inserts = queries.filter(query => query.text.startsWith('INSERT INTO customers'));
    assert.deepEqual(inserts.map(insert => insert.params), [
        ['event_genix', 'Тестова Мама Один', '+380670000001', null, 'import'],
        ['event_genix', "Довге Ім'я", '+380670000007', null, 'import']
    ]);
    assert.ok(!queries.some(query => /^UPDATE/.test(query.text)), 'existing customers are never updated');
    assert.equal(VCF_IMPORT_SOURCE, 'import');
    assert.equal(sourceEntry('import').label, 'Імпорт');
});

test('commit refuses a changed file or an empty selection and rolls back on failure', async () => {
    const { pool, queries } = mockPool();
    await assert.rejects(commitVcfImport(pool, { text: SAMPLE, businessContext: 'event_genix', fileHash: 'x', selected: [0] }), error => error.code === 'vcf_preview_stale');
    await assert.rejects(commitVcfImport(pool, { text: SAMPLE, businessContext: 'event_genix', fileHash: vcfFileHash(SAMPLE), selected: [] }), error => error.code === 'vcf_selection_required');
    await assert.rejects(commitVcfImport(pool, { text: SAMPLE, businessContext: 'event_genix', fileHash: vcfFileHash(SAMPLE), selected: [99] }), error => error.code === 'vcf_selection_invalid');
    assert.equal(queries.length, 0);
    assert.throws(() => parseSelectedIndexes(['-1']), /Некоректний/);

    const failing = {
        queries: [],
        async connect() {
            const self = this;
            return {
                async query(sql) {
                    const text = compact(sql);
                    self.queries.push(text);
                    if (text.startsWith('INSERT')) throw Object.assign(new Error('synthetic'), { code: 'XX000' });
                    return { rows: [] };
                },
                release() {}
            };
        }
    };
    await assert.rejects(commitVcfImport(failing, { text: SAMPLE, businessContext: 'event_genix', fileHash: vcfFileHash(SAMPLE), selected: [0, 1] }), /synthetic/);
    assert.equal(failing.queries.at(-1), 'ROLLBACK');
    assert.ok(!failing.queries.includes('COMMIT'));
});

// ---------- Routes ----------

const routeFile = path.join(ROOT, 'routes/customers.js');
const routeSource = fs.readFileSync(routeFile, 'utf8');
const nativeRequire = createRequire(routeFile);

function createRouter(state) {
    const auth = nativeRequire('../middleware/auth');
    const module = { exports: {} };
    const db = {
        pool: {
            async connect() {
                state.connections++;
                throw new Error('No DB client expected in these tests');
            },
            async query(sql, params) {
                state.queries.push({ sql: compact(sql), params });
                if (/^SELECT id, phone, instagram FROM customers/.test(compact(sql))) return { rows: [{ id: 31, phone: '0670000003', instagram: null }] };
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

test('routes: multipart preview works for managers, commit stays switched off', async t => {
    const state = { connections: 0, queries: [] };
    const app = express();
    app.use(express.json());
    const router = createRouter(state);
    app.use('/api/customers', (req, res, next) => {
        // Production mounts the router behind authenticateToken in server.js.
        const role = req.headers['x-test-role'];
        if (!role) return res.status(401).json({ error: 'Authentication required' });
        req.user = { id: 7, role };
        next();
    }, router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const base = `http://127.0.0.1:${server.address().port}/api/customers`;

    const form = () => {
        const body = new FormData();
        body.append('vcf', new Blob([SAMPLE], { type: 'text/vcard' }), 'contacts.vcf');
        return body;
    };
    let res = await fetch(base + '/import-vcf/preview?businessContext=event_genix', { method: 'POST', headers: { 'x-test-role': 'creator' }, body: form() });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.importEnabled, false);
    assert.equal(data.changesPerformed, false);
    assert.equal(data.counts.total, 8);
    assert.equal(data.items.find(item => item.index === 2).status, 'skip_existing');
    assert.equal(state.connections, 0, 'preview never opens a write transaction');
    assert.ok(state.queries.every(query => !/INSERT|UPDATE|DELETE/.test(query.sql)));

    res = await fetch(base + '/import-vcf/preview?businessContext=event_genix', { method: 'POST', headers: { 'x-test-role': 'reception' }, body: form() });
    assert.equal(res.status, 403);

    res = await fetch(base + '/import-vcf/preview?businessContext=event_genix', { method: 'POST', headers: { 'x-test-role': 'creator', 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'vcf_file_required');

    const before = state.queries.length;
    res = await fetch(base + '/import-vcf?businessContext=event_genix', { method: 'POST', headers: { 'x-test-role': 'creator' }, body: form() });
    assert.equal(res.status, 410);
    assert.equal((await res.json()).code, 'customer_vcf_import_disabled');
    assert.equal(state.queries.length, before);
    assert.equal(CUSTOMER_VCF_IMPORT_ENABLED, false);
});

test('UI keeps the menu item hidden behind a flag and reads the created count', () => {
    const ui = fs.readFileSync(path.join(ROOT, 'js/customers-page.js'), 'utf8');
    assert.match(ui, /const CUSTOMER_VCF_IMPORT_UI_ENABLED = false;/);
    assert.match(ui, /document\.getElementById\('importVcfBtn'\)\.style\.display = 'none';/);
    assert.match(ui, /if \(!CUSTOMER_VCF_IMPORT_UI_ENABLED\) return;/);
    assert.match(ui, /\/api\/customers\/import-vcf\/preview/);
    assert.match(ui, /Створено: \$\{data\.created \|\| 0\}/);
    assert.doesNotMatch(ui, /data\.imported|data\.updated/);
});
