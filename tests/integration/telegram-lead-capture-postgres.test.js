'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

const migrationsDir = path.join(__dirname, '../../db/migrations');

// Statements of migration 207 that reshape the leads external-id unique index.
function migration207LeadStatements() {
    const sql = fs.readFileSync(path.join(migrationsDir, '207_crm_business_context_scope.sql'), 'utf8');
    // Strip comments first: header comments may contain semicolons.
    return sql.replace(/--[^\n]*/g, '').split(';')
        .map(statement => statement.trim())
        .filter(statement => /^ALTER TABLE leads\b/i.test(statement)
            || /idx_leads_external_id|idx_leads_business_external_id/.test(statement));
}

// Opt-in, loopback-only disposable database. Never use DATABASE_URL or production credentials.
test('Telegram lead capture creates leads after migration 207 and dedups repeat contacts (X-02)', { timeout: 60000 }, async t => {
    const configuredUrl = process.env.TELEGRAM_LEAD_CAPTURE_TEST_DATABASE_URL;
    assert.ok(configuredUrl, 'TELEGRAM_LEAD_CAPTURE_TEST_DATABASE_URL is required');
    assert.ok(!process.env.RAILWAY_PROJECT_ID && process.env.NODE_ENV !== 'production');

    const rootUrl = new URL(configuredUrl);
    const socketHost = rootUrl.searchParams.get('host');
    if (process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true') {
        assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
        assertSafeTestDatabaseUrl(configuredUrl, process.env);
    } else {
        assert.notEqual(configuredUrl, process.env.DATABASE_URL);
        assert.ok(
            ['127.0.0.1', 'localhost', '[::1]'].includes(rootUrl.hostname)
                || socketHost === '/var/run/postgresql',
            'test database must use loopback or the local PostgreSQL Unix socket'
        );
        assert.match(rootUrl.pathname, /(?:^|[_/-])(test|testing|ci|disposable)(?:[_-]|$)/i);
    }

    const database = `telegram_lead_capture_test_${randomUUID().replaceAll('-', '')}`;
    assert.match(database, /^telegram_lead_capture_test_[a-f0-9]{32}$/);
    const admin = new Pool({ connectionString: rootUrl.href, connectionTimeoutMillis: 5000 });
    let pool;
    let created = false;

    t.after(async () => {
        await pool?.end().catch(() => {});
        if (created) {
            const cleanup = new Pool({ connectionString: rootUrl.href, connectionTimeoutMillis: 5000 });
            try {
                await cleanup.query(`DROP DATABASE "${database}"`);
            } finally {
                await cleanup.end().catch(() => {});
            }
        }
        await admin.end().catch(() => {});
    });

    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    const testUrl = new URL(rootUrl.href);
    testUrl.pathname = `/${database}`;
    pool = new Pool({ connectionString: testUrl.href, max: 4, connectionTimeoutMillis: 5000 });

    // Leads table as of migration 024, then the real 053 and 207 lead statements.
    await pool.query(`
        CREATE TABLE leads (
            id SERIAL PRIMARY KEY,
            client_name VARCHAR(200),
            phone VARCHAR(30),
            telegram_id BIGINT,
            source VARCHAR(50),
            notes TEXT,
            status VARCHAR(30) DEFAULT 'new',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            last_contact_at TIMESTAMPTZ
        , archived_at TIMESTAMPTZ, archived_by INTEGER);
    `);
    await pool.query(fs.readFileSync(path.join(migrationsDir, '053_lead_capture.sql'), 'utf8'));
    for (const statement of migration207LeadStatements()) await pool.query(statement);

    const indexes = (await pool.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'leads' ORDER BY indexname`
    )).rows.map(row => row.indexname);
    assert.ok(indexes.includes('idx_leads_business_external_id'));
    assert.ok(!indexes.includes('idx_leads_external_id'));

    const { captureTelegramLead } = require('../../services/telegramLeadCapture');
    const message = (text, id = 910001) => ({
        message_id: 1,
        chat: { id, type: 'private' },
        from: { id, first_name: 'Синтетичний', last_name: 'Контакт' },
        text,
    });

    // First contact creates a lead.
    const first = await captureTelegramLead(pool, message('Хочу свято'), { businessContext: 'event_genix' });
    assert.equal(first.status, 'created');
    assert.equal(first.lead.business_context, 'event_genix');
    assert.equal(first.lead.external_id, 'tg_910001');

    // Repeat contact appends to the open lead.
    const repeat = await captureTelegramLead(pool, message('Ще питання'), { businessContext: 'event_genix' });
    assert.equal(repeat.status, 'appended');
    assert.equal(repeat.lead.id, first.lead.id);
    let rows = (await pool.query(`SELECT id, notes FROM leads WHERE external_id = 'tg_910001'`)).rows;
    assert.equal(rows.length, 1);
    assert.match(rows[0].notes, /\n\[TG\] Ще питання$/);

    // A closed lead with the same external id hits the conflict target instead of throwing.
    await pool.query(`UPDATE leads SET status = 'lost' WHERE id = $1`, [first.lead.id]);
    const afterClosed = await captureTelegramLead(pool, message('Знову я'), { businessContext: 'event_genix' });
    assert.equal(afterClosed.status, 'duplicate');
    rows = (await pool.query(`SELECT id FROM leads WHERE external_id = 'tg_910001'`)).rows;
    assert.equal(rows.length, 1);

    // The same Telegram user in another business gets its own lead.
    const otherBusiness = await captureTelegramLead(pool, message('Привіт'), { businessContext: 'dar' });
    assert.equal(otherBusiness.status, 'created');
    assert.notEqual(otherBusiness.lead.id, first.lead.id);

    // Concurrent first contacts never produce two leads.
    const concurrent = await Promise.all([1, 2, 3].map(() =>
        captureTelegramLead(pool, message('Одночасно', 910002), { businessContext: 'event_genix' })));
    assert.equal(concurrent.filter(result => result.status === 'created').length, 1);
    rows = (await pool.query(`SELECT id FROM leads WHERE external_id = 'tg_910002'`)).rows;
    assert.equal(rows.length, 1);
});
