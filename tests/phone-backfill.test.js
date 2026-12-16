'use strict';

// X-01 (PHONE-BACKFILL): read-only dry-run classification, collision report
// and the drift-guarded apply path of scripts/phone-backfill.js.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    applyPhoneBackfillPlan,
    assertOutsideRepo,
    buildPhoneBackfillPlan,
    classifyPhone,
    fingerprint,
    formatPhoneBackfillPlan,
    parseArgs,
    readPhoneRows,
    validatePlan
} = require('../scripts/phone-backfill');

const compact = sql => String(sql).replace(/\s+/g, ' ').trim();

// Fake numbers only.
const customers = [
    { id: 1, phone: '+380670000001', archived: false },  // canonical
    { id: 2, phone: '0670000002', archived: false },     // convert
    { id: 3, phone: '380 67 000 0003', archived: true }, // convert (archived)
    { id: 4, phone: 'Нема', archived: false },           // junk
    { id: 5, phone: '12345', archived: false },          // junk
    { id: 6, phone: null, archived: false },             // empty
    { id: 7, phone: '   ', archived: false },            // empty
    { id: 8, phone: '+380670000008', archived: false },  // canonical, collides with 9
    { id: 9, phone: '067-000-00-08', archived: false },  // convert -> collision
    { id: 10, phone: '0670000010', archived: false },    // convert -> collision with 11
    { id: 11, phone: '380670000010', archived: false }   // convert -> collision with 10
];
const leads = [
    { id: 20, phone: '+380670000020', archived: false },
    { id: 21, phone: '0670000020', archived: false },    // collision with 20
    { id: 22, phone: '(067) 000 00 22', archived: false }
];

describe('phone backfill classification', () => {
    it('uses the S1 normalizer categories', () => {
        assert.equal(classifyPhone('+380670000001').kind, 'canonical');
        assert.equal(classifyPhone('0670000001').kind, 'convert');
        assert.equal(classifyPhone('0670000001').e164, '+380670000001');
        assert.equal(classifyPhone(' +380670000001 ').kind, 'convert');
        assert.equal(classifyPhone('Нема').kind, 'junk');
        assert.equal(classifyPhone('').kind, 'empty');
        assert.equal(classifyPhone(null).kind, 'empty');
        assert.equal(classifyPhone('+48 600 000 000').kind, 'convert');
    });

    it('counts per table, lists ids and skips collision groups', () => {
        const plan = buildPhoneBackfillPlan({ customers, leads }, { generatedAt: 'fixed' });
        const c = plan.tables.customers;
        assert.deepEqual(c.counts, { scanned: 11, canonical: 2, convert: 5, junk: 2, empty: 2, collisions: 3, archivedScanned: 1, planned: 2 });
        assert.deepEqual(c.convertIds, [2, 3]);
        assert.deepEqual(c.junkIds, [4, 5]);
        assert.deepEqual(c.collisionGroups, [[8, 9], [10, 11]]);
        const l = plan.tables.leads;
        assert.deepEqual(l.convertIds, [22]);
        assert.deepEqual(l.collisionGroups, [[20, 21]]);
        assert.equal(plan.businessContext, 'event_genix');
    });

    it('may convert lead collisions on explicit request, never customer collisions', () => {
        const plan = buildPhoneBackfillPlan({ customers, leads }, { convertLeadCollisions: true });
        assert.deepEqual(plan.tables.leads.convertIds, [21, 22]);
        assert.equal(plan.tables.leads.collisionsSkipped, false);
        assert.deepEqual(plan.tables.customers.convertIds, [2, 3]);
    });

    it('prints and stores only ids, counts and fingerprints, never phones', () => {
        const plan = buildPhoneBackfillPlan({ customers, leads });
        const text = formatPhoneBackfillPlan(plan);
        assert.match(text, /read-only/);
        assert.match(text, /\[customers\] scanned=11 \(archived=1\) canonical=2 convert=5 junk=2 empty=2/);
        assert.match(text, /collision groups: 8 \+ 9; 10 \+ 11/);
        const serialized = JSON.stringify(plan) + text;
        assert.doesNotMatch(serialized, /067|380670|Нема|12345/);
        assert.equal(plan.tables.customers.items[0].oldFingerprint, fingerprint('0670000002'));
        assert.equal(plan.tables.customers.items[0].newFingerprint, fingerprint('+380670000002'));
    });

    it('is read-only by default, scoped by business and needs a plan to apply', async () => {
        const args = parseArgs(['node', 'x']);
        assert.equal(args.apply, false);
        assert.equal(args.business, 'event_genix');
        assert.deepEqual(args.tables, ['customers', 'leads']);
        assert.equal(parseArgs(['node', 'x', '--business', 'dar', '--json']).business, 'dar');
        const queries = [];
        const db = { async query(sql, params) { queries.push({ sql: compact(sql), params }); return { rows: [] }; } };
        await readPhoneRows(db, 'customers', { businessContext: 'event_genix' });
        assert.match(queries[0].sql, /^SELECT id, phone, \(archived_at IS NOT NULL\) AS archived FROM customers WHERE COALESCE\(business_context, 'event_genix'\) = \$1/);
        await assert.rejects(readPhoneRows(db, 'users', { businessContext: 'event_genix' }), /Unsupported table/);
        const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'phone-backfill.js'), 'utf8');
        assert.match(source, /--apply needs --plan <file>/);
        assert.match(source, /require\('\.\.\/services\/phone'\)/);
    });

    it('refuses a rollback file inside the repository and unknown plans', () => {
        assert.throws(() => assertOutsideRepo(path.join(__dirname, 'rollback.json')), /outside the repository/);
        assert.equal(assertOutsideRepo(path.join(os.tmpdir(), 'rollback.json')), path.join(os.tmpdir(), 'rollback.json'));
        assert.throws(() => validatePlan({ version: 1, kind: 'other', tables: {} }), /Unsupported plan/);
        assert.throws(() => validatePlan({ version: 1, kind: 'phone-backfill', businessContext: 'event_genix', tables: { users: { items: [] } } }), /Unsupported table/);
    });
});

describe('phone backfill apply (mocked pool)', () => {
    function mockDb(state, { collisionIds = [] } = {}) {
        const calls = [];
        return {
            calls,
            async query(sql, params) {
                const text = compact(sql);
                calls.push({ text, params });
                if (text.startsWith('SELECT id, phone FROM')) {
                    const table = /FROM (\w+)/.exec(text)[1];
                    return { rows: params[0].filter(id => state[table].has(id)).map(id => ({ id, phone: state[table].get(id) })) };
                }
                if (text.startsWith('SELECT 1 FROM')) return { rows: collisionIds.includes(params[0]) ? [{}] : [] };
                if (text.startsWith('UPDATE')) {
                    const table = /UPDATE (\w+)/.exec(text)[1];
                    const [id, next, old, business] = params;
                    assert.equal(business, 'event_genix');
                    if (state[table].get(id) !== old) return { rowCount: 0 };
                    state[table].set(id, next);
                    return { rowCount: 1 };
                }
                throw new Error('Unexpected query ' + text);
            }
        };
    }

    it('writes the rollback file first, updates one row per statement and skips drift', async () => {
        const plan = buildPhoneBackfillPlan({ customers, leads });
        const state = {
            customers: new Map(customers.map(row => [row.id, row.phone])),
            leads: new Map(leads.map(row => [row.id, row.phone]))
        };
        state.customers.set(3, '0670000099'); // changed after the dry-run
        const db = mockDb(state);
        const events = [];
        const originalQuery = db.query.bind(db);
        db.query = async (sql, params) => { events.push(compact(sql).split(' ')[0]); return originalQuery(sql, params); };
        let rollback = null;
        const summary = await applyPhoneBackfillPlan(db, plan, {
            rollbackPath: '/outside/rollback.json',
            writeRollback: (file, payload) => { events.push('ROLLBACK_FILE'); rollback = { file, payload }; }
        });
        assert.equal(events.indexOf('ROLLBACK_FILE') < events.indexOf('UPDATE'), true);
        assert.deepEqual(rollback.payload.rows.map(row => [row.table, row.id]), [['customers', 2], ['customers', 3], ['leads', 22]]);
        assert.equal(rollback.payload.rows[0].phone, '0670000002');
        assert.equal(summary.changed, 2);
        assert.equal(summary.skipped, 1);
        assert.deepEqual(summary.tables.customers.changed, [2]);
        assert.deepEqual(summary.tables.customers.skipped, [{ id: 3, reason: 'phone_changed' }]);
        assert.equal(state.customers.get(2), '+380670000002');
        assert.equal(state.leads.get(22), '+380670000022');
        const updates = db.calls.filter(call => call.text.startsWith('UPDATE'));
        assert.equal(updates.length, 2);
        for (const update of updates) {
            assert.match(update.text, /SET phone = \$2 WHERE id = \$1 AND phone = \$3 AND COALESCE\(business_context, 'event_genix'\) = \$4$/);
        }
        assert.doesNotMatch(JSON.stringify(summary), /067|\+380/);
    });

    it('skips rows that now collide or are missing, and lost update races', async () => {
        const plan = buildPhoneBackfillPlan({ customers: [{ id: 2, phone: '0670000002' }, { id: 12, phone: '0670000012' }, { id: 13, phone: '0670000013' }] });
        const state = { customers: new Map([[2, '0670000002'], [13, '0670000013']]) };
        const db = mockDb(state, { collisionIds: [2] });
        const summary = await applyPhoneBackfillPlan(db, plan, { rollbackPath: 'x', writeRollback() {} });
        assert.deepEqual(summary.tables.customers.skipped, [{ id: 2, reason: 'collision' }, { id: 12, reason: 'missing' }]);
        assert.deepEqual(summary.tables.customers.changed, [13]);
    });

    it('does not touch data when the rollback file cannot be written', async () => {
        const plan = buildPhoneBackfillPlan({ customers: [{ id: 2, phone: '0670000002' }] });
        const state = { customers: new Map([[2, '0670000002']]) };
        const db = mockDb(state);
        await assert.rejects(applyPhoneBackfillPlan(db, plan, { rollbackPath: 'x', writeRollback() { throw new Error('disk full'); } }), /disk full/);
        assert.equal(db.calls.some(call => call.text.startsWith('UPDATE')), false);
        assert.equal(state.customers.get(2), '0670000002');
    });
});
